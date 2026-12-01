import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildPlatformPack } from "../../scripts/build-platform-packs.mjs";

export async function installedPlatformPacks(dataDirectory, ...ids) {
  const directory = path.join(dataDirectory, "platform-packs");
  await mkdir(directory, { recursive: true });
  const packs = {};
  for (const id of ids) {
    const { bytes, entry } = await buildPlatformPack(id);
    await writeFile(path.join(directory, id + ".zip"), bytes);
    packs[id] = entry;
  }
  return { catalog: { version: "1.0.0", packs } };
}
