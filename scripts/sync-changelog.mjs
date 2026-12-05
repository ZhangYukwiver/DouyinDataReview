// Builds static release changelog data (docs/changelog-data.json) from .github/release-notes.md
// and merged git v* tags (with fallback merge from existing changelog-data.json on shallow clones).
// No network calls are made.
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_NOTES_PATH = ".github/release-notes.md";
const CHANGELOG_DATA_PATH = "docs/changelog-data.json";
const DEFAULT_LIMIT = 15;

export function parseReleaseNoteMarkdown(markdown) {
  const entries = [];
  const normalized = `\n\n${String(markdown || "").replace(/\r\n/gu, "\n")}`;
  for (const section of normalized.split("\n\n## ")) {
    const [head = "", ...lines] = section.split("\n");
    const match = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s+(.+)$/u.exec(head.trim());
    if (!match) continue;
    const [, version, title] = match;
    if (entries.some((item) => item.version === version)) continue;
    const notes = lines
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2).replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1").replace(/\*\*|`/gu, "").trim())
      .filter(Boolean);
    entries.push({ version, tag: `v${version}`, title: title.trim(), notes });
  }
  return entries;
}

export function compareSemverDesc(a, b) {
  const parse = (ver) => {
    const [core = "", pre = ""] = String(ver).replace(/^v/u, "").split("-", 2);
    const parts = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return { major: parts[0] || 0, minor: parts[1] || 0, patch: parts[2] || 0, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.major !== pb.major) return pb.major - pa.major;
  if (pa.minor !== pb.minor) return pb.minor - pa.minor;
  if (pa.patch !== pb.patch) return pb.patch - pa.patch;
  if (!pa.pre && pb.pre) return -1;
  if (pa.pre && !pb.pre) return 1;
  return pb.pre.localeCompare(pa.pre);
}

export function mergeReleaseEntries(sources, { repository, limit = DEFAULT_LIMIT } = {}) {
  const byVersion = new Map();
  for (const entry of sources) {
    if (!entry?.version || !entry?.title) continue;
    const version = String(entry.version).replace(/^v/u, "");
    const tag = `v${version}`;
    const existing = byVersion.get(version);
    const notes = Array.isArray(entry.notes) && entry.notes.length ? entry.notes : existing?.notes ?? [];
    const date = entry.date || existing?.date || "";
    const url = entry.url || existing?.url || (repository ? `${repository}/releases/tag/${tag}` : "");
    byVersion.set(version, {
      version,
      tag,
      title: String(entry.title).trim(),
      date,
      url,
      notes,
    });
  }
  return [...byVersion.values()]
    .sort((a, b) => compareSemverDesc(a.version, b.version))
    .slice(0, limit);
}

function runGit(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

export async function collectChangelogEntries({ root = DEFAULT_ROOT, limit = DEFAULT_LIMIT, fromJsonPath = null } = {}) {
  const geo = JSON.parse(await readFile(path.join(root, "docs/geo-content.json"), "utf8"));
  const repository = geo.repository;
  const collected = [];

  if (fromJsonPath) {
    const imported = JSON.parse(await readFile(path.resolve(root, fromJsonPath), "utf8"));
    const items = Array.isArray(imported) ? imported : imported.releases ?? [];
    for (const item of items) {
      collected.push({
        version: item.version ?? String(item.tag_name ?? "").replace(/^v/u, ""),
        title: item.title ?? item.name ?? item.tag_name ?? "",
        date: item.date ?? (typeof item.published_at === "string" ? item.published_at.slice(0, 10) : ""),
        url: item.url ?? item.html_url ?? "",
        notes: Array.isArray(item.notes) ? item.notes : [],
      });
    }
  } else {
    // 1. Existing changelog-data.json keeps history intact even on shallow clones.
    try {
      const existing = JSON.parse(await readFile(path.join(root, CHANGELOG_DATA_PATH), "utf8"));
      if (Array.isArray(existing.releases)) {
        collected.push(...existing.releases);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    // 2. Git tags (authoritative release dates and historical release notes).
    let tags = [];
    try {
      tags = runGit(root, ["tag", "--list", "v*", "--merged", "HEAD", "--sort=-v:refname"])
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, limit + 5);
    } catch {
      tags = [];
    }

    const tagDates = new Map();
    for (const tag of tags) {
      try {
        const date = runGit(root, ["log", "-1", "--format=%cs", tag]).trim();
        tagDates.set(tag, date);
        const md = runGit(root, ["show", `${tag}:${RELEASE_NOTES_PATH}`]);
        const parsed = parseReleaseNoteMarkdown(md).find((entry) => entry.tag === tag) ?? parseReleaseNoteMarkdown(md)[0];
        if (parsed) {
          collected.push({
            ...parsed,
            date,
            url: `${repository}/releases/tag/${parsed.tag}`,
          });
        }
      } catch {
        // Older tags before .github/release-notes.md existed are skipped gracefully.
      }
    }

    // 3. Working-tree .github/release-notes.md takes precedence for the current version.
    try {
      const currentMd = await readFile(path.join(root, RELEASE_NOTES_PATH), "utf8");
      let headDate = "";
      try {
        headDate = runGit(root, ["log", "-1", "--format=%cs", "HEAD"]).trim();
      } catch {
        headDate = new Date().toISOString().slice(0, 10);
      }
      for (const parsed of parseReleaseNoteMarkdown(currentMd)) {
        collected.push({
          ...parsed,
          date: tagDates.get(parsed.tag) || headDate,
          url: `${repository}/releases/tag/${parsed.tag}`,
        });
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  return {
    source: "git-tags + .github/release-notes.md",
    repository,
    releases: mergeReleaseEntries(collected, { repository, limit }),
  };
}

export async function runCli(argv = process.argv.slice(2), root = DEFAULT_ROOT) {
  const check = argv.includes("--check");
  const checkCurrent = argv.includes("--check-current");
  const limitArg = argv.find((arg) => arg.startsWith("--limit="));
  const fromJsonArg = argv.find((arg) => arg.startsWith("--from-json="));
  const limit = limitArg ? Math.max(1, Number.parseInt(limitArg.split("=")[1], 10) || DEFAULT_LIMIT) : DEFAULT_LIMIT;
  const fromJsonPath = fromJsonArg ? fromJsonArg.slice("--from-json=".length) : null;

  const targetFile = path.join(root, CHANGELOG_DATA_PATH);

  if (checkCurrent) {
    const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const existing = JSON.parse(await readFile(targetFile, "utf8"));
    const found = Array.isArray(existing.releases) && existing.releases.some((item) => item.version === pkg.version);
    if (!found) {
      console.error(`docs/changelog-data.json 缺少当前版本 v${pkg.version}，请先运行 npm run sync:changelog && npm run sync:geo`);
      process.exitCode = 1;
      return;
    }
    console.log(`verified current release v${pkg.version} in ${CHANGELOG_DATA_PATH}`);
    return;
  }

  const data = await collectChangelogEntries({ root, limit, fromJsonPath });
  if (!data.releases.length) {
    throw new Error("No release entries found for changelog prerendering");
  }
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  const previous = await readFile(targetFile, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });

  if (previous.replace(/\r\n/g, "\n") === serialized) {
    console.log(`${check ? "checked" : "synced"} ${CHANGELOG_DATA_PATH} (${data.releases.length} releases)`);
    return;
  }
  if (check) {
    console.error(`${CHANGELOG_DATA_PATH} 未同步。请运行 npm run sync:changelog && npm run sync:geo`);
    process.exitCode = 1;
    return;
  }
  await writeFile(targetFile, serialized, "utf8");
  console.log(`synced ${CHANGELOG_DATA_PATH} (${data.releases.length} releases)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
