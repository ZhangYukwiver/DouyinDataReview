import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { unzipSync } from "fflate";
import { DOWNLOAD_MIRRORS, RELEASE_REPOSITORY } from "../docs/downloadSources.mjs";

export const OPTIONAL_PLATFORMS = ["bilibili", "kuaishou", "heybox", "xiaohongshu"];
export const packFilename = (id, version) => `platform-${id}-${version}.zip`;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const error = (status, message) => Object.assign(new Error(message), { status });

// 已校验的模块直接从内存加载。相对引用先在同一个包里找，共用依赖由应用自身的 collector 解析。
const moduleSources = new Map();
const loadModule = createRequire(import.meta.url);
let hooks;
function packImporter(files, digest) {
  const root = new URL(`./.platform-packs/${digest}/`, import.meta.url).href;
  for (const [file, bytes] of Object.entries(files)) {
    if (/^collector\/[a-zA-Z0-9]+\.mjs$/u.test(file)) moduleSources.set(root + path.posix.basename(file), bytes);
  }
  hooks ??= registerHooks({
    resolve(specifier, context, next) {
      const target = path.isAbsolute(specifier) ? pathToFileURL(specifier).href : specifier;
      if (moduleSources.has(target)) return { url: target, shortCircuit: true };
      if (moduleSources.has(context.parentURL)) {
        if (specifier.startsWith(".")) {
          const url = new URL(specifier, context.parentURL).href;
          if (moduleSources.has(url)) return { url, shortCircuit: true };
        }
        return next(specifier, { ...context, parentURL: import.meta.url });
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      const source = moduleSources.get(url);
      return source ? { format: "module", source, shortCircuit: true } : next(url, context);
    },
  });
  return name => loadModule(fileURLToPath(root + name + ".mjs"));
}

async function download(url, entry, fetchImpl) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > entry.size) throw new Error("文件大小与此版本不符");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (size !== entry.size || hash(bytes) !== entry.sha256) throw new Error("文件校验失败");
  return bytes;
}

export async function openPlatformPacks({ dataDirectory, prepare, disabled = [], fetchImpl = fetch, catalog }) {
  if (!catalog) {
    try { catalog = JSON.parse(await readFile(new URL("../build/platform-packs.json", import.meta.url), "utf8")); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  const directory = path.join(dataDirectory, "platform-packs");
  const archives = new Map();
  const pending = new Map();
  const status = new Map();
  const archivePath = id => path.join(directory, id + ".zip");
  const available = id => OPTIONAL_PLATFORMS.includes(id) && !disabled.includes(id);
  const list = () => OPTIONAL_PLATFORMS.filter(available).map(id => ({
    id, status: pending.has(id) ? "installing" : status.get(id) ?? "available", downloadable: Boolean(catalog?.packs[id]),
  }));
  async function open(id, bytes) {
    const entry = catalog?.packs[id];
    if (!entry || bytes.length !== entry.size || hash(bytes) !== entry.sha256) throw new Error("平台包需要更新。");
    const files = unzipSync(bytes);
    const runtime = await prepare(id, packImporter(files, entry.sha256));
    return { runtime, files };
  }
  for (const id of OPTIONAL_PLATFORMS.filter(available)) {
    let bytes;
    try {
      bytes = await readFile(archivePath(id));
      archives.set(id, await open(id, bytes));
      status.set(id, "installed");
    } catch (e) {
      if (bytes || e.code !== "ENOENT") {
        console.warn(`无法加载平台包 ${id}`, e.message);
        status.set(id, "update");
      }
    }
  }
  async function install(id, source) {
    if (!available(id) || !["github", "mirror"].includes(source)) throw error(400, "请选择可用的平台和下载源。");
    if (status.get(id) === "installed") return list();
    if (status.get(id) === "removing") throw error(409, "重启应用完成移除后，可再次添加。");
    if (pending.has(id)) return pending.get(id);
    const entry = catalog?.packs[id];
    if (!entry) throw error(503, "此采集器缺少平台包清单，请使用完整的桌面版本。");
    const task = (async () => {
      const name = packFilename(id, catalog.version);
      const official = `https://github.com/${RELEASE_REPOSITORY}/releases/download/v${catalog.version}/${name}`;
      const urls = source === "github" ? [official] : DOWNLOAD_MIRRORS.map(prefix => prefix + official);
      let bytes;
      let failure;
      for (const url of urls) {
        try { bytes = await download(url, entry, fetchImpl); break; }
        catch (e) { failure = e; }
      }
      if (!bytes) throw error(502, `平台包下载失败（${failure?.message ?? "网络不可用"}），可更换下载源重试。`);
      const archive = await open(id, bytes);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = path.join(directory, randomUUID() + ".tmp");
      try {
        await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
        await rename(temporary, archivePath(id));
      } finally { await rm(temporary, { force: true }); }
      archives.set(id, archive);
      status.set(id, "installed");
    })().finally(() => pending.delete(id)).then(list);
    pending.set(id, task);
    return task;
  }
  return {
    list, install, get: id => archives.get(id)?.runtime,
    asset(file) {
      for (const archive of archives.values()) {
        if (Object.hasOwn(archive.files, file)) return Buffer.from(archive.files[file]);
      }
      return null;
    },
    async remove(id) {
      if (!available(id)) throw error(400, "没有这个可选平台。");
      if (pending.has(id)) throw error(409, "请等待平台包下载完成。");
      // 正在运行的采集可继续完成；下次启动不再加载这个包。只移除归档，保留账号和内容。
      const previous = status.get(id);
      status.set(id, "removing");
      try { await rm(archivePath(id), { force: true }); }
      catch (e) { status.set(id, previous); throw e; }
      if (!archives.has(id)) status.delete(id);
      return list();
    },
  };
}
