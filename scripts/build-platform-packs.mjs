import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipSync } from "fflate";
import { OPTIONAL_PLATFORMS, packFilename } from "../collector/platformPacks.mjs";
import { appFeedbackEndpoint } from "../desktop/feedbackEndpoint.mjs";
import { get as getExpoEnv } from "@expo/env";

const root = fileURLToPath(new URL("../", import.meta.url));
export async function buildPlatformPack(id, extraFiles = {}) {
  assert(OPTIONAL_PLATFORMS.includes(id));
  const collector = path.join(root, "collector");
  const files = {};
  for (const name of (await readdir(collector)).sort()) {
    if (name.startsWith(id) && name.endsWith(".mjs") && !name.endsWith(".test.mjs")) {
      files["collector/" + name] = Buffer.from((await readFile(path.join(collector, name), "utf8")).replaceAll("\r\n", "\n"));
    }
  }
  assert(Object.keys(files).length, "Missing collector for " + id);
  const bytes = Buffer.from(zipSync({ ...files, ...extraFiles }, { mtime: new Date(2000, 0, 1), level: 9 }));
  return { bytes, entry: { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length } };
}

async function main() {
  process.env.NODE_ENV ??= "production";
  const configured = process.env.EXPO_PUBLIC_FEEDBACK_URL ?? getExpoEnv(root, { silent: true }).env.EXPO_PUBLIC_FEEDBACK_URL;
  const endpoint = appFeedbackEndpoint(configured);
  if (!endpoint) throw new Error("无效的反馈服务地址，请使用 https://域名/v1/feedback");
  await writeFile(path.join(root, "dist", "feedback.json"), JSON.stringify({ endpoint }));
  const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const build = path.join(root, "build");
  const out = path.join(build, "platform-packs");
  const web = "_expo/static/js/web";
  const bundles = path.join(root, "dist", web);
  const names = await readdir(bundles);
  const packs = {};
  const packedChunks = [];
  await mkdir(out, { recursive: true });
  for (const id of OPTIONAL_PLATFORMS) {
    const files = {};
    const chunks = names.filter(name => name.startsWith(id + "Pack-") && name.endsWith(".js"));
    assert.equal(chunks.length, 1, "Unexpected workspace bundles for " + id);
    for (const name of chunks) files[web + "/" + name] = await readFile(path.join(bundles, name));
    if (id === "bilibili") {
      for (const file of ["extension/bili.js", "extension/bili-content-scripts.json"]) files[file] = await readFile(path.join(root, file));
    }
    const { bytes, entry } = await buildPlatformPack(id, files);
    await writeFile(path.join(out, packFilename(id, version)), bytes);
    packs[id] = entry;
    packedChunks.push(...chunks);
  }
  await writeFile(path.join(build, "platform-packs.json"), JSON.stringify({ version, packs }) + "\n");
  await Promise.all(packedChunks.map(name => rm(path.join(bundles, name))));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
