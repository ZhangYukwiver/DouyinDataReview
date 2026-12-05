// Submits updated sitemap URLs to IndexNow (Bing, Yandex and other participating engines).
// Use `--dry-run` locally to validate key, scope and payload without making any HTTP request.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/u;
export const DEFAULT_ENDPOINTS = ["https://api.indexnow.org/indexnow"];

const XML_ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

const decodeXmlEntities = (value) =>
  String(value).replace(/&(?:amp|lt|gt|quot|#39);/gu, (entity) => XML_ENTITIES[entity]);

export function parseSitemapUrls(xml) {
  const urls = [];
  for (const match of String(xml || "").matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/giu)) {
    const raw = decodeXmlEntities(match[1]);
    if (!urls.includes(raw)) urls.push(raw);
  }
  return urls;
}

export async function discoverIndexNowKey(docsDir, explicitKeyFile = null) {
  const candidates = explicitKeyFile
    ? [path.basename(explicitKeyFile)]
    : (await readdir(docsDir)).filter((name) => /^[a-f0-9]{16,128}\.txt$/iu.test(name));

  const valid = [];
  for (const filename of candidates) {
    const expectedKey = filename.replace(/\.txt$/iu, "");
    if (!KEY_PATTERN.test(expectedKey)) continue;
    const fullPath = explicitKeyFile ? path.resolve(docsDir, explicitKeyFile) : path.join(docsDir, filename);
    const content = (await readFile(fullPath, "utf8")).trim();
    if (content === expectedKey) {
      valid.push({ key: content, filename: path.basename(fullPath), path: fullPath });
    }
  }
  if (valid.length === 0) {
    throw new Error("No valid IndexNow key file (<key>.txt whose contents match <key>) found in docs/");
  }
  if (valid.length > 1) {
    throw new Error(`Multiple IndexNow key files found in docs/: ${valid.map((v) => v.filename).join(", ")}. Specify --key-file.`);
  }
  return valid[0];
}

export function buildIndexNowPayload({ siteUrl, key, keyFilename, urlList }) {
  if (!KEY_PATTERN.test(String(key || ""))) {
    throw new Error("IndexNow key must be 8-128 characters matching [A-Za-z0-9-]");
  }
  const base = new URL(siteUrl);
  if (base.protocol !== "https:" || !base.pathname.endsWith("/")) {
    throw new Error("siteUrl must be an HTTPS directory URL ending with '/'");
  }
  if (!Array.isArray(urlList) || urlList.length === 0) {
    throw new Error("urlList must contain at least one URL from sitemap.xml");
  }
  const keyLocation = new URL(keyFilename, base).href;
  const scopePrefix = base.href;
  const normalizedUrls = [];
  for (const raw of urlList) {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") {
      throw new Error(`IndexNow URL must use HTTPS: ${raw}`);
    }
    if (parsed.host !== base.host) {
      throw new Error(`IndexNow URL host mismatch (${parsed.host} !== ${base.host}): ${raw}`);
    }
    // IndexNow requires submitted URLs to live under the directory hosting keyLocation.
    if (!parsed.href.startsWith(scopePrefix)) {
      throw new Error(`IndexNow URL falls outside keyLocation directory (${scopePrefix}): ${raw}`);
    }
    if (!normalizedUrls.includes(parsed.href)) {
      normalizedUrls.push(parsed.href);
    }
  }
  return {
    host: base.host,
    key,
    keyLocation,
    urlList: normalizedUrls,
  };
}

export async function prepareIndexNowSubmission({
  root = DEFAULT_ROOT,
  keyFile = null,
  sitemapPath = "docs/sitemap.xml",
  geoContentPath = "docs/geo-content.json",
  endpoints = DEFAULT_ENDPOINTS,
} = {}) {
  const geo = JSON.parse(await readFile(path.join(root, geoContentPath), "utf8"));
  const docsDir = path.join(root, "docs");
  const { key, filename } = await discoverIndexNowKey(docsDir, keyFile);
  const sitemapXml = await readFile(path.join(root, sitemapPath), "utf8");
  const urlList = parseSitemapUrls(sitemapXml);
  const payload = buildIndexNowPayload({
    siteUrl: geo.siteUrl,
    key,
    keyFilename: filename,
    urlList,
  });
  return { endpoints, payload };
}

export async function submitIndexNow({
  payload,
  endpoints = DEFAULT_ENDPOINTS,
  dryRun = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  const results = [];
  for (const endpoint of endpoints) {
    if (dryRun) {
      results.push({ endpoint, dryRun: true, ok: true, status: null, body: "" });
      continue;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const body = await response.text().catch(() => "");
      // IndexNow returns 200 (OK) or 202 (Accepted).
      const ok = response.status === 200 || response.status === 202;
      results.push({ endpoint, dryRun: false, ok, status: response.status, body });
    } catch (error) {
      results.push({ endpoint, dryRun: false, ok: false, status: null, body: error instanceof Error ? error.message : String(error) });
    } finally {
      clearTimeout(timer);
    }
  }
  return results;
}

export function parseCliArgs(argv) {
  const dryRun = argv.includes("--dry-run");
  const softFail = argv.includes("--soft-fail");
  const keyFileArg = argv.find((arg) => arg.startsWith("--key-file="));
  const endpointsArg = argv.find((arg) => arg.startsWith("--endpoints="));
  const endpoints = endpointsArg
    ? endpointsArg.slice("--endpoints=".length).split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ENDPOINTS;
  return {
    dryRun,
    softFail,
    keyFile: keyFileArg ? keyFileArg.slice("--key-file=".length) : null,
    endpoints,
  };
}

export async function runCli(argv = process.argv.slice(2), { root = DEFAULT_ROOT, fetchImpl = globalThis.fetch } = {}) {
  const { dryRun, softFail, keyFile, endpoints } = parseCliArgs(argv);
  const { payload } = await prepareIndexNowSubmission({ root, keyFile, endpoints });
  const results = await submitIndexNow({ payload, endpoints, dryRun, fetchImpl });

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          endpoints,
          payload,
          note: "Dry-run only: no HTTP request was sent.",
        },
        null,
        2,
      ),
    );
    return results;
  }

  const failures = results.filter((item) => !item.ok);
  for (const item of results) {
    const label = item.ok ? "OK" : "FAILED";
    console.log(`[IndexNow] ${label} ${item.endpoint} (status=${item.status ?? "network-error"}) ${item.body ? `- ${item.body}` : ""}`.trim());
  }
  if (failures.length) {
    if (softFail) {
      console.warn(`[IndexNow] ${failures.length}/${results.length} endpoint(s) failed; continuing due to --soft-fail.`);
    } else {
      process.exitCode = 1;
    }
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
