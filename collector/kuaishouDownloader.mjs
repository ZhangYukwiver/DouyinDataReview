import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { zipSync } from "fflate";
import { KUAISHOU_ORIGIN, KuaishouError, isHostInSuffixes, resolveKuaishouDirectory } from "./kuaishouApi.mjs";
import { readKuaishouDetail } from "./kuaishouContent.mjs";
import downloadQualities from "./downloadQualities.json" with { type: "json" };

const MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_TITLE_LENGTH = 80;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const MAX_MEDIA_REDIRECTS = 8;

const MEDIA_HOST_SUFFIXES = [
  "kwimgs.com",
  "kwaicdn.com",
  "yximgs.com",
  "gifshow.com",
  "kuaishou.com",
  "ksapisrv.com",
  "kwai.net",
];

export function isAllowedKuaishouMediaUrl(value) {
  if (typeof value !== "string" || value.length > 4_096) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && isHostInSuffixes(url.hostname, MEDIA_HOST_SUFFIXES)
      && !url.username
      && !url.password
      && (!url.port || url.port === "443");
  } catch {
    return false;
  }
}

export function sanitizeFileName(title, photoId, extension = ".mp4") {
  const cleaned = String(title ?? "")
    .replace(/[\u0000-\u001f\\/:*?"<>|]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, MAX_TITLE_LENGTH);
  const base = cleaned || `kuaishou-${photoId}`;
  return `${base}-${photoId}${extension}`;
}

export function pickKuaishouQuality(qualities, preference = "auto") {
  const valid = (Array.isArray(qualities) ? qualities : []).filter((item) => isAllowedKuaishouMediaUrl(item?.url));
  if (!valid.length) return null;
  const sortedDesc = [...valid].sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
  const sortedAsc = [...valid].sort((a, b) => ((a.height || 99999) - (b.height || 99999)) || ((a.bitrate || 9e12) - (b.bitrate || 9e12)));
  if (preference === "smallest") return sortedAsc[0];
  if (preference === "highest") return sortedDesc[0];
  if (preference === "1080p") {
    return sortedDesc.find((item) => item.height > 0 && item.height <= 1080) ?? sortedDesc[0];
  }
  if (preference === "720p") {
    return sortedDesc.find((item) => item.height > 0 && item.height <= 720) ?? sortedAsc[0];
  }
  return sortedDesc.find((item) => !/hevc|h265|hvc1/iu.test(item.codecs ?? "") && item.key !== "h265") ?? sortedDesc[0];
}

async function fetchToFile(url, destination, { fetchImpl = fetch, headers = {}, signal, onProgress, maxBytes = MAX_MEDIA_BYTES, maxRedirects = MAX_MEDIA_REDIRECTS } = {}) {
  let currentUrl = url;
  for (let hop = 0; ; hop += 1) {
    if (!isAllowedKuaishouMediaUrl(currentUrl)) {
      throw new KuaishouError("unsafe_media_url", "视频媒体地址不在快手官方域名白名单内。", 400);
    }
    const response = await fetchImpl(currentUrl, {
      method: "GET",
      headers,
      redirect: "manual",
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!next) throw new KuaishouError("download_failed", "快手媒体链接重定向缺失。", 502);
      if (hop >= maxRedirects) throw new KuaishouError("download_failed", "快手媒体链接重定向次数过多。", 502);
      try {
        currentUrl = new URL(next, currentUrl).href;
      } catch {
        throw new KuaishouError("unsafe_media_url", "视频媒体地址不在快手官方域名白名单内。", 400);
      }
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new KuaishouError("download_failed", `媒体文件下载失败（HTTP ${response.status}）。`, 502);
    }
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new KuaishouError("media_too_large", "视频体积超过 2 GB 上限。", 413);
    }
    let received = 0;
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > maxBytes) {
          callback(new KuaishouError("media_too_large", "视频体积超过 2 GB 上限。", 413));
          return;
        }
        onProgress?.(received, contentLength || null);
        callback(null, chunk);
      },
    });
    const temporary = `${destination}.${randomUUID()}.part`;
    try {
      await pipeline(Readable.fromWeb(response.body), counter, createWriteStream(temporary, { mode: 0o600 }));
      await rename(temporary, destination);
      return { size: received, contentType: response.headers.get("content-type") || "video/mp4" };
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
}

export async function downloadKuaishouAnalysisSource(url, destination, { signal, maxBytes = MAX_MEDIA_BYTES, fetchImpl = fetch } = {}) {
  if (!isAllowedKuaishouMediaUrl(url)) {
    throw new KuaishouError("unsafe_media_url", "视频媒体地址不在快手官方域名白名单内。", 400);
  }
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const effectiveSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return fetchToFile(url, destination, {
    fetchImpl,
    headers: { Referer: `${KUAISHOU_ORIGIN}/` },
    signal: effectiveSignal,
    maxBytes,
  });
}

async function fetchBuffer(url, { fetchImpl, headers, signal }) {
  if (!isAllowedKuaishouMediaUrl(url)) {
    throw new KuaishouError("unsafe_media_url", "图文媒体地址不在快手官方域名白名单内。", 400);
  }
  const response = await fetchImpl(url, { method: "GET", headers, redirect: "follow", signal });
  if (!response.ok) throw new KuaishouError("download_failed", `图片下载失败（HTTP ${response.status}）。`, 502);
  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > 32 * 1024 * 1024) {
    throw new KuaishouError("media_too_large", "单张图片体积超出限制。", 413);
  }
  return new Uint8Array(arrayBuffer);
}

export class KuaishouDownloader {
  constructor({
    dataDirectory,
    accountDirectory = null,
    getApi,
    fetchImpl = fetch,
    saveCopy = null,
  }) {
    this.dataDirectory = dataDirectory;
    this.accountDirectory = accountDirectory;
    this.getApi = getApi;
    this.fetchImpl = fetchImpl;
    this.saveCopy = saveCopy;
    this.jobs = new Map();
    this.tempDirectories = new Set();
  }

  hasActive() {
    for (const job of this.jobs.values()) {
      if (job.status === "queued" || job.status === "running") return true;
    }
    return false;
  }

  snapshot(job) {
    return {
      id: job.id,
      url: job.url,
      photo_id: job.photoId,
      title: job.title,
      author: job.author,
      quality: job.quality,
      selected_quality: job.selectedQuality,
      status: job.status,
      progress: job.progress,
      received_bytes: job.receivedBytes,
      total_bytes: job.totalBytes,
      file_name: job.fileName,
      saved_path: job.savedPath,
      is_atlas: job.isAtlas,
      error: job.error,
      created_at: job.createdAt,
      finished_at: job.finishedAt,
    };
  }

  list() {
    return [...this.jobs.values()].reverse().map((job) => this.snapshot(job));
  }

  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new KuaishouError("download_not_found", "找不到该下载任务。", 404);
    return this.snapshot(job);
  }

  async getFile(id) {
    const job = this.jobs.get(id);
    if (!job) throw new KuaishouError("download_not_found", "找不到该下载任务。", 404);
    if (job.status !== "complete" || !job.filePath) {
      throw new KuaishouError("download_not_ready", "视频尚未下载完成。", 409);
    }
    const info = await stat(job.filePath);
    return {
      filePath: job.filePath,
      fileName: job.fileName,
      size: info.size,
      contentType: job.contentType,
    };
  }

  start(urlOrId, { quality = "auto" } = {}) {
    if (typeof urlOrId !== "string" || !urlOrId.trim()) {
      throw new KuaishouError("invalid_request", "请提供快手视频链接或作品 ID。", 400);
    }
    if (typeof quality !== "string" || !Object.hasOwn(downloadQualities, quality)) {
      throw new KuaishouError("invalid_quality", "不支持的下载清晰度选项。", 400);
    }
    const id = randomUUID();
    const job = {
      id,
      url: urlOrId.trim(),
      photoId: null,
      title: null,
      author: null,
      quality,
      selectedQuality: null,
      status: "queued",
      progress: 0,
      receivedBytes: 0,
      totalBytes: null,
      filePath: null,
      fileName: null,
      savedPath: null,
      contentType: "video/mp4",
      isAtlas: false,
      error: null,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      controller: new AbortController(),
    };
    this.jobs.set(id, job);
    if (this.jobs.size > 40) {
      const oldestKey = this.jobs.keys().next().value;
      const oldest = this.jobs.get(oldestKey);
      if (oldest && ["complete", "failed"].includes(oldest.status)) {
        this.jobs.delete(oldestKey);
        if (oldest.tempDir) void rm(oldest.tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
    void this.run(job);
    return this.snapshot(job);
  }

  async run(job) {
    const timeout = setTimeout(() => job.controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      job.status = "running";
      const api = await this.getApi({ signal: job.controller.signal });
      const detail = await readKuaishouDetail(api, { url: job.url }, { signal: job.controller.signal });
      job.photoId = detail.photo_id;
      job.title = detail.title;
      job.author = detail.author;
      job.isAtlas = detail.is_atlas;

      const baseDir = resolveKuaishouDirectory(this.dataDirectory, this.accountDirectory);
      const root = path.join(baseDir, "downloads");
      await mkdir(root, { recursive: true, mode: 0o700 });
      const tempDir = await mkdtemp(path.join(root, `ks-${job.photoId}-`));
      job.tempDir = tempDir;
      this.tempDirectories.add(tempDir);

      const headers = {
        "User-Agent": api.session.userAgent,
        Referer: `${KUAISHOU_ORIGIN}/`,
      };

      if (detail.is_atlas && detail.images.length) {
        const archive = {};
        for (let index = 0; index < detail.images.length; index += 1) {
          const imageBytes = await fetchBuffer(detail.images[index], {
            fetchImpl: this.fetchImpl,
            headers,
            signal: job.controller.signal,
          });
          archive[`${String(index + 1).padStart(2, "0")}.jpg`] = imageBytes;
          job.progress = Math.round(((index + 1) / detail.images.length) * 100);
        }
        const zipped = zipSync(archive, { level: 0 });
        job.fileName = sanitizeFileName(detail.title, detail.photo_id, ".zip");
        job.filePath = path.join(tempDir, job.fileName);
        job.contentType = "application/zip";
        await writeFile(job.filePath, zipped, { mode: 0o600 });
        job.receivedBytes = zipped.byteLength;
        job.totalBytes = zipped.byteLength;
      } else {
        const picked = pickKuaishouQuality(detail.qualities, job.quality);
        if (!picked) {
          throw new KuaishouError("media_unavailable", "未在该快手作品中找到可用的无水印视频直链。", 404);
        }
        job.selectedQuality = picked.label;
        job.fileName = sanitizeFileName(detail.title, detail.photo_id, ".mp4");
        job.filePath = path.join(tempDir, job.fileName);
        const candidates = [picked.url, ...(picked.backupUrls ?? [])].filter(isAllowedKuaishouMediaUrl);
        let downloaded = null;
        let lastError = null;
        for (const candidate of candidates) {
          try {
            downloaded = await fetchToFile(candidate, job.filePath, {
              fetchImpl: this.fetchImpl,
              headers,
              signal: job.controller.signal,
              onProgress: (received, total) => {
                job.receivedBytes = received;
                job.totalBytes = total;
                if (total && total > 0) job.progress = Math.min(99, Math.round((received / total) * 100));
              },
            });
            break;
          } catch (error) {
            lastError = error;
            if (job.controller.signal.aborted) throw error;
          }
        }
        if (!downloaded) throw lastError ?? new KuaishouError("download_failed", "快手视频下载失败。", 502);
        job.contentType = downloaded.contentType;
        job.receivedBytes = downloaded.size;
        job.totalBytes = downloaded.size;
      }

      if (this.saveCopy) {
        try {
          const saved = await this.saveCopy([{ filePath: job.filePath, fileName: job.fileName }]);
          if (Array.isArray(saved) && saved[0]) job.savedPath = saved[0];
        } catch { /* 保存副本失败不阻塞浏览器取文件 */ }
      }
      job.progress = 100;
      job.status = "complete";
      job.finishedAt = new Date().toISOString();
    } catch (error) {
      job.status = "failed";
      job.error = error instanceof Error ? error.message : "快手视频下载失败。";
      job.finishedAt = new Date().toISOString();
    } finally {
      clearTimeout(timeout);
    }
  }

  async close() {
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.all([...this.tempDirectories].map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
    this.tempDirectories.clear();
  }
}
