import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { extractBundleAudio, extractFrameAt, inspectBundleSource } from "./videoAnalysisMedia.mjs";

const MIB = 1024 * 1024;
const ZIP_LIMIT = 64 * MIB;
const ZIP_ENTRY_LIMIT = 520;
const UNPACKED_LIMIT = 100 * MIB;
const MANIFEST_LIMIT = 128 * 1024;
const MAX_SECONDS = 7200;
const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const skipped = message => ({ state: "skipped", message });

function requestItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 40) {
    throw fail("bundle_item_count", "每个素材包请选择 1 至 40 条作品。");
  }
  const seen = new Set();
  return items.map((item, index) => {
    const { videoId, mediaType, title: rawTitle } = item ?? {};
    const title = (typeof rawTitle === "string" ? rawTitle.replace(/\s+/gu, " ").trim().slice(0, 200).toWellFormed() : "") || `作品 ${index + 1}`;
    let reason;
    if (mediaType === "image" || mediaType === "article") reason = "图文作品";
    else if (mediaType === "live") reason = "直播记录";
    else if (typeof videoId !== "string" || !/^\d{1,24}$/u.test(videoId)) reason = "缺少有效作品编号";
    else if (seen.has(videoId)) reason = "重复作品";
    if (!reason) seen.add(videoId);
    return { videoId, title, ...(reason ? skipped(reason) : { state: "waiting" }) };
  });
}

async function readAsset(file, limit) {
  const info = await lstat(file);
  if (!info.isFile() || info.size < 1 || info.size > limit) throw fail("bundle_asset_size", "导出的媒体文件为空或超过大小上限。");
  return readFile(file);
}

async function prepareItem(row, index, directory, resolveSource, signal, onStage) {
  const source = await resolveSource(row.videoId, signal);
  const original = await lstat(source);
  if (!original.isFile() || !original.size) return skipped("原片文件不可用");
  const info = await inspectBundleSource(source, signal);
  if (!info.hasAudio) return skipped("原片没有音轨");
  const durationSec = info.durationSeconds;
  if (durationSec <= 0 || durationSec > MAX_SECONDS) return skipped("原片时长须大于 0 秒且不超过 2 小时");
  onStage("正在提取音轨");
  const audio = await extractBundleAudio(source, directory, signal);
  if (audio.durationSeconds <= 0 || audio.durationSeconds > MAX_SECONDS || Math.abs(audio.durationSeconds - durationSec) > Math.max(1, durationSec * 0.03)) {
    return skipped("音轨与原片时长不符");
  }

  const id = `item_${String(index + 1).padStart(2, "0")}`;
  const audioName = path.basename(audio.file);
  const prefix = `items/${id}/`;
  const files = { [audioName]: await readAsset(audio.file, 40 * MIB) };
  const entry = { id, type: "video", title: row.title, durationSec, audioPath: prefix + audioName };
  if (Number.isSafeInteger(original.size)) entry.originalBytes = original.size;
  const keyframes = [];
  if (info.hasVideo) {
    onStage("正在提取关键帧");
    const digests = new Set();
    const count = Math.min(12, Math.max(2, Math.ceil(durationSec / 5)));
    const frameFile = path.join(directory, "frame.jpg");
    const start = Math.min(info.durationMs, Math.max(0, info.videoStartMs || 0));
    for (let frame = 0; frame < count; frame += 1) {
      const timeMs = Math.floor(start + (info.durationMs - start) * frame / count);
      if (timeMs > durationSec * 1000 || timeMs <= (keyframes.at(-1)?.timeMs ?? -1)) continue;
      await rm(frameFile, { force: true });
      try {
        await extractFrameAt(source, frameFile, timeMs, signal, { bundle: true });
        const bytes = await readAsset(frameFile, 5 * MIB);
        if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) continue;
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (digests.has(digest)) continue;
        digests.add(digest);
        const name = `kf_${String(keyframes.length + 1).padStart(4, "0")}.jpg`;
        keyframes.push({ path: prefix + name, timeMs });
        files[name] = bytes;
      } catch { signal.throwIfAborted(); }
    }
  }
  if (keyframes.length) entry.keyframes = keyframes;
  return { id, entry, files };
}

export async function exportClientBundle(items, options) {
  return writeClientBundle(requestItems(items), options);
}

async function writeClientBundle(rows, { resolveSource, save, signal, onProgress = () => {} }) {
  const directory = await mkdtemp(path.join(tmpdir(), "ddrpack-"));
  const files = Object.create(null);
  const manifest = { schemaVersion: 1, exportedFrom: "DouyinDataReview-OSS", items: [] };
  let size = 0, overhead = 22, entryCount = 1; // The root manifest also counts toward the ZIP entry limit.
  const entryOverhead = name => 76 + 2 * name.length;
  let manifestBytes;
  const progress = (index, update) => { Object.assign(rows[index], update); onProgress(index, update); };
  try {
    for (const [index, row] of rows.entries()) {
      signal.throwIfAborted();
      if (row.state === "skipped") { onProgress(index, skipped(row.message)); continue; }
      progress(index, { state: "processing", message: "正在读取原片" });
      const itemDirectory = await mkdtemp(path.join(directory, "item-"));
      let item;
      try { item = await prepareItem(row, index, itemDirectory, resolveSource, signal, message => progress(index, { message })); }
      catch (error) {
        signal.throwIfAborted();
        item = skipped(error.code === "not_video" ? "没有取得所选作品的视频" : error.code === "bundle_asset_size" ? error.message
          : error.code === "tool_missing" || error.cause?.code === "ENOENT" ? "找不到 FFmpeg 或 ffprobe" : "无法读取原片或提取音轨");
      } finally { await rm(itemDirectory, { recursive: true, force: true }); }
      if (item.state === "skipped") { progress(index, item); continue; }

      // Forty items can carry one audio track and twelve frames each. Only the last frame can exceed the ZIP entry limit.
      if (entryCount + Object.keys(item.files).length > ZIP_ENTRY_LIMIT) {
        const frame = item.entry.keyframes.pop();
        delete item.files[path.basename(frame.path)];
      }
      const manifestCandidate = Buffer.from(JSON.stringify({ ...manifest, items: [...manifest.items, item.entry] }), "utf8");
      const assets = Object.entries(item.files);
      const itemBytes = assets.reduce((total, [, bytes]) => total + bytes.length, 0);
      const itemOverhead = assets.reduce((total, [name]) => total + entryOverhead(`items/${item.id}/${name}`), 0);
      const totalBytes = size + itemBytes + manifestCandidate.length;
      if (manifestCandidate.length > MANIFEST_LIMIT || totalBytes > UNPACKED_LIMIT
          || totalBytes + overhead + itemOverhead + entryOverhead("manifest.json") > ZIP_LIMIT) {
        progress(index, skipped("加入这条后素材包会超过大小上限，可另开一批"));
        continue;
      }
      manifest.items.push(item.entry);
      manifestBytes = manifestCandidate;
      for (const [name, bytes] of assets) files[`items/${item.id}/${name}`] = bytes;
      entryCount += assets.length;
      size += itemBytes;
      overhead += itemOverhead;
      progress(index, { state: "prepared", message: undefined, frameCount: item.entry.keyframes?.length ?? 0 });
    }
    signal.throwIfAborted();
    if (!manifest.items.length) return { saved: null, rows };
    const archive = zipSync({ "manifest.json": manifestBytes, ...files }, { level: 0 });
    if (archive.length > ZIP_LIMIT) throw fail("bundle_size", "素材包超过 64 MiB，请减少本批作品。", 413);
    const fileName = `抖音素材-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}.ddrpack.zip`;
    const file = path.join(directory, fileName);
    await writeFile(file, archive, { flag: "wx", mode: 0o600, signal });
    signal.throwIfAborted();
    const filePath = await save(file, fileName, signal);
    return { saved: { filePath, fileName: path.basename(filePath), bytes: archive.length, itemCount: manifest.items.length }, rows };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export class ClientBundleExport {
  job = null;

  constructor(options) { this.options = options; }

  start(items, account) {
    if (this.job?.view.status === "running") throw fail("bundle_busy", "已有一批素材正在导出。", 409);
    const rows = requestItems(items);
    const view = { id: randomUUID(), status: "running", rows: rows.map(({ videoId, ...row }) => row), saved: null };
    const controller = new AbortController();
    const job = { account, view, controller };
    this.job = job;
    job.done = writeClientBundle(rows, { ...this.options(account), signal: controller.signal,
      onProgress: (index, update) => Object.assign(view.rows[index], update) })
      .then(({ saved }) => Object.assign(view, { status: "done", saved }), () => Object.assign(view, controller.signal.aborted
        ? { status: "cancelled" } : { status: "failed", message: "无法保存素材包，请检查下载目录和磁盘空间后重试。" }));
    return view;
  }

  view(account) { return this.job && this.job.account === account ? this.job.view : null; }

  async stop(account = this.job?.account) {
    const job = this.job;
    if (!job || job.account !== account || job.view.status !== "running") return;
    job.controller.abort();
    await job.done;
  }
}
