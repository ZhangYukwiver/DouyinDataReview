import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pageNeedsVerification, prepareReadOnlyPage } from "./readOnlyPage.mjs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Zip, ZipPassThrough } from "fflate";
import { saveVideoCopy } from "../desktop/videoDownloads.mjs";
import { makeVideoDetailEvidence, makeVideoMediaEvidence } from "./videoEvidence.mjs";
import { probeVideo } from "./videoAnalysisMedia.mjs";
import downloadModes from "./downloadModes.json" with { type: "json" };

const MAX_SOURCE_URL_LENGTH = 2_048;
const MAX_TITLE_LENGTH = 90;
const MAX_MEDIA_BYTES = 512 * 1024 * 1024;
export const ANALYSIS_MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_PAGE_TIMEOUT_MS = 45_000;
const DEFAULT_MEDIA_WAIT_MS = 25_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1_000;
export const ANALYSIS_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1_000;
const MAX_MEDIA_REDIRECTS = 8;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const PAGE_HOSTS = [
  "douyin.com",
  "iesdouyin.com",
];

const MEDIA_HOSTS = [
  "douyinvod.com",
  "zjcdn.com",
  "ibytedtos.com",
  "byteimg.com",
  "snssdk.com",
  // 部分作品只给这个地址（不带登录 Cookie 回 403）；只放这一个子域，不放开整个 douyin.com
  "video-web-cn.douyin.com",
];

// 图片和原声 CDN 不参与视频地址挑选。
const IMAGE_HOSTS = ["douyinpic.com"];
const MUSIC_HOSTS = ["douyinstatic.com"];

const DETAIL_PATH_PATTERN = /\/aweme\/v1\/web\/aweme\/detail\//iu;
const VIDEO_ID_PATTERN = /\/(?:video|note|article|share\/(?:video|note|item))\/(\d+)/iu;

export class VideoDownloadError extends Error {
  constructor(code, message, { retryable = true } = {}) {
    super(message);
    this.name = "VideoDownloadError";
    this.code = code;
    this.retryable = retryable;
  }
}

function isHostInList(hostname, suffixes) {
  const host = String(hostname ?? "").toLocaleLowerCase();
  return suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function invalidSource(message = "请输入有效的抖音视频链接。") {
  return new VideoDownloadError("invalid_url", message, { retryable: false });
}

function mediaTooLarge(maxBytes, kind = "视频") {
  const limit = maxBytes >= 1024 ** 3 ? `${maxBytes / 1024 ** 3} GB` : `${Math.ceil(maxBytes / 1024 ** 2)} MB`;
  const hint = maxBytes === MAX_MEDIA_BYTES ? "可在桌面端单独下载。" :
    kind === "视频" ? "请尝试较低清晰度或仅下载音频。" : "未保存不完整的文件。";
  return new VideoDownloadError("media_too_large", `${kind}超过 ${limit} 上限。${hint}`, { retryable: false });
}

/**
 * Accept only HTTPS Douyin share/page URLs. This is also the SSRF boundary for
 * the local download API; media URLs are validated separately below.
 */
export function normalizeDouyinVideoUrl(value) {
  if (typeof value !== "string") throw invalidSource();
  const text = value.trim();
  if (!text || text.length > MAX_SOURCE_URL_LENGTH) throw invalidSource();

  let url;
  try {
    url = new URL(text);
  } catch {
    throw invalidSource();
  }
  if (url.protocol !== "https:" || !isHostInList(url.hostname, PAGE_HOSTS) || (url.port && url.port !== "443") || url.username || url.password) {
    throw invalidSource("只支持 HTTPS 抖音视频链接。");
  }

  const pathname = url.pathname.replace(/\/+$/u, "") || "/";
  const shortHost = /^(?:v|m)\.douyin\.com$/iu.test(url.hostname)
    || /^(?:v|m)\.iesdouyin\.com$/iu.test(url.hostname);
  const concretePath = /^\/(?:video|note|article|share\/(?:video|note|item))\/\d+/iu.test(pathname);
  const modalVideo = url.hostname.endsWith("douyin.com")
    && /^\/$/u.test(pathname)
    && /^\d+$/u.test(url.searchParams.get("modal_id") ?? "");
  if (!shortHost && !concretePath && !modalVideo) {
    throw invalidSource("链接不是可识别的抖音视频页面。");
  }

  url.hash = "";
  return url.toString();
}

function isHttpsUrlOn(value, hosts) {
  if (typeof value !== "string" || value.length > MAX_SOURCE_URL_LENGTH * 2) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && isHostInList(url.hostname, hosts)
      && (!url.port || url.port === "443")
      && !url.username
      && !url.password;
  } catch {
    return false;
  }
}

async function fetchAllowedMedia({
  url,
  hosts,
  signal,
  headersForUrl,
  maxRedirects = MAX_MEDIA_REDIRECTS,
}) {
  if (!isHttpsUrlOn(url, hosts)) {
    throw new VideoDownloadError("invalid_media_url", "抖音媒体地址不在允许范围内。", { retryable: false });
  }
  let currentUrl = url;
  for (let hop = 0; ; hop += 1) {
    signal?.throwIfAborted();
    const headers = await headersForUrl(currentUrl, hop);
    const response = await fetch(currentUrl, {
      redirect: "manual",
      signal,
      headers,
    });
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      let nextUrl = null;
      if (location) {
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          nextUrl = null;
        }
      }
      if (!nextUrl || !isHttpsUrlOn(nextUrl, hosts)) {
        throw new VideoDownloadError("media_redirect_blocked", "抖音媒体地址重定向到了不受支持的域名。", { retryable: false });
      }
      if (hop >= maxRedirects) {
        throw new VideoDownloadError("media_redirect_blocked", "抖音媒体地址重定向次数过多。", { retryable: false });
      }
      currentUrl = nextUrl;
      continue;
    }
    const resolvedUrl = response.url || currentUrl;
    if (!isHttpsUrlOn(resolvedUrl, hosts)) {
      await response.body?.cancel().catch(() => undefined);
      throw new VideoDownloadError("media_redirect_blocked", "抖音媒体地址重定向到了不受支持的域名。", { retryable: false });
    }
    return { response, url: resolvedUrl };
  }
}

export function isAllowedMediaUrl(value) {
  return isHttpsUrlOn(value, MEDIA_HOSTS);
}

const list = (value) => Array.isArray(value) ? value : [];

const missingAudio = () => new VideoDownloadError("track_missing", "没有可用的独立音轨，已跳过，未下载视频。", { retryable: false });

// 只认作品详情明确提供的音轨。play_addr 可能是完整视频，music 也可能只是借用的配乐。
function audioCandidates(detail, durationSeconds) {
  const tracks = new Map();
  const add = (url, extension, hosts, size = 0) => {
    if (isHttpsUrlOn(url, hosts) && !tracks.has(url)) {
      tracks.set(url, { url, type: "audio", source: "detail-json", extension, totalBytes: size, durationSeconds });
    }
  };
  for (const track of list(detail.video?.bit_rate_audio)) {
    const meta = track?.audio_meta;
    if (meta?.media_type !== "audio") continue;
    for (const url of [meta.url_list?.main_url, meta.url_list?.backup_url]) {
      add(url, ".m4a", MEDIA_HOSTS, numberOrZero(meta.size));
    }
  }
  const music = detail.music;
  if (music?.is_original_sound === true && durationSeconds && music.duration > 0 && Math.abs(music.duration - durationSeconds) <= 2) {
    for (const url of list(music.play_url?.url_list)) add(url, ".mp3", MUSIC_HOSTS);
  }
  return [...tracks.values()];
}

/**
 * 图文作品：每张图取无水印地址（有 jpeg 用 jpeg），实况照片带上它那段短视频，再加上配乐。
 * 不是图文返回 null。图文的 video.play_addr 是配乐，实况短视频也会出现在页面请求里，都不能当成作品本身。
 */
export function extractDouyinAlbum(payload) {
  const detail = payload?.aweme_detail ?? payload;
  const images = list(detail?.images).flatMap((image) => {
    const urls = list(image?.url_list).filter((url) => isHttpsUrlOn(url, IMAGE_HOSTS));
    const url = urls.find((item) => /\.jpe?g$/iu.test(new URL(item).pathname)) ?? urls[0];
    const live = list(image?.video?.play_addr?.url_list).find(isAllowedMediaUrl);
    return url ? [{ url, ...(live ? { live } : {}) }] : [];
  });
  if (!images.length) return null;
  return { images, music: musicOf(detail) };
}

const musicOf = (detail) => [...list(detail?.music?.play_url?.url_list), ...list(detail?.video?.play_addr?.url_list)]
  .find((url) => isHttpsUrlOn(url, MUSIC_HOSTS)) ?? null;

/**
 * 抖音文章（aweme_type 163，/article/<id>）：正文是 article_info.article_content 里的 Markdown，
 * video.play_addr 只是背景音乐。不是文章返回 null。
 */
export function extractDouyinArticle(payload) {
  const detail = payload?.aweme_detail ?? payload;
  const info = detail?.article_info;
  let content;
  try { content = JSON.parse(info?.article_content ?? ""); } catch { return null; }
  const markdown = typeof content?.markdown === "string" ? content.markdown.replace(/<br\s*\/?>/giu, "\n").trim().slice(0, 200_000) : "";
  if (!markdown) return null;
  const title = String(info.article_title || detail.desc || "").trim().slice(0, 200);
  return { article: { title, markdown, minutes: numberOrZero(info.read_time) || null }, music: musicOf(detail) };
}

function isLikelyMediaUrl(value, contentType = "") {
  if (!isAllowedMediaUrl(value)) return false;
  const lowerUrl = value.toLocaleLowerCase();
  if (/cover|poster|thumbnail|avatar|logo/iu.test(lowerUrl)) return false;
  const lowerType = String(contentType).toLocaleLowerCase();
  return lowerType.startsWith("video/")
    || lowerType.startsWith("audio/")
    || /\/aweme\/v1\/play\//iu.test(value)
    || /media-(?:video|audio)-/iu.test(value)
    || /\.(?:mp4|m4s|webm)(?:[?#]|$)/iu.test(value);
}

function isBlockedMediaPath(value) {
  return /cover|poster|thumbnail|avatar|logo/iu.test(String(value ?? ""));
}

function mediaTypeForUrl(value, contentType = "", pathHint = "") {
  const lowerUrl = String(value).toLocaleLowerCase();
  const lowerType = String(contentType).toLocaleLowerCase();
  const lowerHint = String(pathHint).toLocaleLowerCase();
  if (lowerType.startsWith("audio/") || /media-audio-|audio/iu.test(`${lowerUrl} ${lowerHint}`)) return "audio";
  if (/media-video-/iu.test(lowerUrl)) return "video";
  return "video+audio";
}

function numberOrZero(value) {
  const number = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+(?:\.\d+)?$/u.test(value.trim())
      ? Number(value)
      : 0;
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function pushCandidate(candidates, candidate) {
  if (!candidate || !isAllowedMediaUrl(candidate.url)) return;
  const url = String(candidate.url).replaceAll("\\u0026", "&");
  const trustedDetailCandidate = candidate.source === "detail-json";
  if (isBlockedMediaPath(url) || (!trustedDetailCandidate && !isLikelyMediaUrl(url, candidate.contentType))) return;
  const normalized = {
    url,
    type: candidate.type ?? mediaTypeForUrl(url, candidate.contentType, candidate.pathHint),
    width: numberOrZero(candidate.width),
    height: numberOrZero(candidate.height),
    resolution: candidate.resolution ?? Math.min(numberOrZero(candidate.width), numberOrZero(candidate.height)),
    fps: numberOrZero(candidate.fps),
    bitrate: numberOrZero(candidate.bitrate),
    totalBytes: numberOrZero(candidate.totalBytes),
    source: candidate.source ?? "unknown",
  };
  const existing = candidates.find((item) => item.url === normalized.url);
  if (!existing) {
    candidates.push(normalized);
    return;
  }
  // 同一地址可能也出现在作品级 play_addr 中，具体转码的档位比继承的作品尺寸更可靠。
  if (normalized.resolution && (!existing.resolution || candidate.rendition)) existing.resolution = normalized.resolution;
  for (const key of ["width", "height", "fps", "bitrate", "totalBytes"]) {
    existing[key] = Math.max(existing[key] ?? 0, normalized[key] ?? 0);
  }
  if (existing.type === "audio" && normalized.type !== "audio") existing.type = normalized.type;
}

/** Collect URLs from the detail response without retaining the full payload. */
export function collectDouyinMediaCandidates(payload, candidates = []) {
  const detail = payload?.aweme_detail ?? payload;
  const video = detail?.video;
  if (!video || typeof video !== "object") return candidates;

  const seen = new Set();
  const walk = (node, inherited = {}, pathParts = [], depth = 0) => {
    if (!node || typeof node !== "object" || depth > 12 || seen.has(node)) return;
    seen.add(node);
    const pathText = pathParts.join(".");
    if (/cover|poster|thumbnail|avatar|dynamic_cover|origin_cover/iu.test(pathText)) return;
    const ownResolution = Math.min(numberOrZero(node.width), numberOrZero(node.height));
    const gearResolution = String(node.gear_name ?? "").match(/(?:^|_)(\d{3,4})p?(?:_|$)/u)?.[1];
    const metadata = {
      resolution: ownResolution || numberOrZero(gearResolution) || inherited.resolution || 0,
      width: numberOrZero(node.width ?? inherited.width),
      height: numberOrZero(node.height ?? inherited.height),
      fps: numberOrZero(node.fps ?? node.FPS ?? node.video_fps ?? inherited.fps),
      bitrate: numberOrZero(node.bit_rate ?? node.bitrate ?? inherited.bitrate),
      totalBytes: numberOrZero(node.data_size ?? node.file_size ?? inherited.totalBytes),
    };
    const urlList = node.url_list ?? node.urlList ?? node.urls;
    if (Array.isArray(urlList)) {
      for (const rawUrl of urlList) {
        if (typeof rawUrl !== "string") continue;
        const ratio = rawUrl.match(/[?&]ratio=(\d{3,4})p(?:&|$)/iu)?.[1];
        pushCandidate(candidates, {
          url: rawUrl,
          type: mediaTypeForUrl(rawUrl, "", pathText),
          ...metadata,
          resolution: ownResolution || numberOrZero(ratio) || metadata.resolution,
          rendition: pathParts.includes("bit_rate"),
          pathHint: pathText,
          source: "detail-json",
        });
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "url_list" || key === "urlList" || key === "urls") continue;
      if (Array.isArray(child)) {
        // bit_rate 里的每一项都是独立转码，作品的总宽高不能当作该档位的尺寸。
        const parent = key === "bit_rate" ? { ...metadata, resolution: 0 } : metadata;
        for (const item of child) walk(item, parent, [...pathParts, key], depth + 1);
      } else if (child && typeof child === "object") {
        walk(child, metadata, [...pathParts, key], depth + 1);
      }
    }
  };
  walk(video, {
    width: numberOrZero(video.width),
    height: numberOrZero(video.height),
  }, ["video"]);
  return candidates;
}

export function extractDouyinMetadata(payload, canonicalUrl = "") {
  const detail = payload?.aweme_detail ?? payload;
  if (!detail || typeof detail !== "object") return {};
  const author = detail.author && typeof detail.author === "object" ? detail.author : {};
  const statistics = detail.statistics && typeof detail.statistics === "object" ? detail.statistics : {};
  const videoId = String(detail.aweme_id ?? detail.item_id ?? "").trim()
    || canonicalUrl.match(VIDEO_ID_PATTERN)?.[1]
    || null;
  const title = String(detail.desc ?? "").trim().slice(0, MAX_TITLE_LENGTH);
  const duration = numberOrZero(detail.duration ?? detail.video?.duration);
  const createTime = numberOrZero(detail.create_time);
  const tags = [...new Set((Array.isArray(detail.text_extra) ? detail.text_extra : [])
    .map((item) => String(item?.hashtag_name ?? "").trim()).filter(Boolean))].slice(0, 20);
  const cover = [detail.video?.cover, detail.video?.origin_cover].flatMap((image) => image?.url_list ?? [])
    .find((url) => typeof url === "string" && url.startsWith("https://")) ?? null;
  return {
    videoId,
    title,
    tags,
    cover,
    author: String(author.nickname ?? "").trim().slice(0, MAX_TITLE_LENGTH) || null,
    // The web detail payload reports duration in milliseconds; a few older
    // responses use seconds. Values at or above one second in the millisecond
    // range are normalized here while keeping ordinary short second values.
    durationSeconds: duration >= 1_000 ? Math.round(duration / 1_000) : Math.round(duration),
    publishedAt: createTime > 0 ? new Date(createTime * 1_000).toISOString() : null,
    stats: {
      playCount: numberOrZero(statistics.play_count ?? statistics.vv),
      diggCount: numberOrZero(statistics.digg_count ?? statistics.digg),
      commentCount: numberOrZero(statistics.comment_count),
      shareCount: numberOrZero(statistics.share_count ?? statistics.share),
      collectCount: numberOrZero(statistics.collect_count),
    },
  };
}

function candidateScore(candidate, target, mode) {
  const shortEdge = candidate.resolution ?? Math.min(candidate.width || 0, candidate.height || 0);
  // 指定档位先取不超过目标的最高档，其次取更高档中最小的，未知尺寸排最后。
  let qualityRank = shortEdge;
  if (target && !shortEdge) qualityRank = -Infinity;
  else if (target && shortEdge > target) qualityRank = -shortEdge;
  return [
    mode !== "video" && candidate.type === "video+audio" ? 1 : 0,
    qualityRank,
    (candidate.width || 0) * (candidate.height || 0),
    candidate.bitrate || 0,
    candidate.fps || 0,
    candidate.totalBytes || 0,
  ];
}

export function rankDouyinMediaCandidates(candidates, quality = "auto", mode = "combined", { maxBytes } = {}) {
  const target = Number.parseInt(quality, 10);
  const playable = (Array.isArray(candidates) ? candidates : [])
    .filter((candidate) => candidate?.type !== "audio" && isAllowedMediaUrl(candidate?.url));
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 0;
  playable.sort((left, right) => {
    if (limit) {
      const leftOver = (left.totalBytes || 0) > limit;
      const rightOver = (right.totalBytes || 0) > limit;
      if (leftOver !== rightOver) return leftOver ? 1 : -1;
      if (leftOver && rightOver && left.totalBytes !== right.totalBytes) return left.totalBytes - right.totalBytes;
    }
    const a = candidateScore(left, target, mode);
    const b = candidateScore(right, target, mode);
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] !== b[index]) return b[index] - a[index];
    }
    return 0;
  });
  return playable;
}

export function selectDouyinMediaCandidate(candidates, quality = "auto", mode = "combined", options) {
  return rankDouyinMediaCandidates(candidates, quality, mode, options)[0] ?? null;
}

async function runtimeMediaCandidates(page) {
  if (!page || typeof page.evaluate !== "function") return [];
  return page.evaluate(() => {
    const values = [];
    const add = (url, source, totalBytes = 0) => {
      if (typeof url !== "string" || !url) return;
      values.push({ url, source, totalBytes });
    };
    for (const element of document.querySelectorAll("video")) {
      add(element.currentSrc || element.src, "video-current-src");
    }
    for (const entry of performance.getEntriesByType("resource")) {
      add(entry.name, "performance-resource", entry.encodedBodySize || entry.transferSize || 0);
    }
    return values;
  }).catch(() => []);
}

function bodyText(page) {
  const locator = page?.locator?.("body");
  if (!locator || typeof locator.innerText !== "function") return Promise.resolve("");
  return locator.innerText({ timeout: 3_000 }).catch(() => "");
}

function emitEvidence(onEvidence, evidence) {
  if (typeof onEvidence !== "function") return;
  try { onEvidence(evidence); } catch { /* Evidence must never interrupt the download flow. */ }
}

export function videoIdFromUrl(value) {
  try {
    const url = new URL(value);
    return url.pathname.match(VIDEO_ID_PATTERN)?.[1]
      ?? (/^\d+$/u.test(url.searchParams.get("modal_id") ?? "") ? url.searchParams.get("modal_id") : null);
  } catch {
    return null;
  }
}

function classifyDetailPayload(payload, expectedVideoId) {
  if (typeof payload?.status_code === "number" && payload.status_code !== 0) {
    return { accessible: false, reason: "request_failed" };
  }
  const filterReason = String(payload?.filter_reason ?? payload?.aweme_detail?.filter_reason ?? "").toLowerCase();
  if (/self_see|private|self_only|visibility|permission|forbidden/u.test(filterReason)) {
    return { accessible: false, reason: "visibility_restricted" };
  }
  const detail = Object.hasOwn(payload ?? {}, "aweme_detail") ? payload.aweme_detail : payload;
  if (!detail || typeof detail !== "object") return { accessible: false, reason: "detail_missing" };
  const actualId = String(detail.aweme_id ?? detail.item_id ?? "").trim();
  if (!actualId) return { accessible: false, reason: "detail_missing" };
  if (expectedVideoId && actualId !== expectedVideoId) return { accessible: false, reason: "id_mismatch" };
  return { accessible: true, reason: null };
}

function isCompleteContentRange(status, contentRange, declaredLength) {
  if (status !== 206) return true;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/iu.exec(String(contentRange ?? "").trim());
  if (!match) return false;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  return start === 0 && Number.isSafeInteger(end) && Number.isSafeInteger(total)
    && end + 1 === total && (!declaredLength || declaredLength === total);
}

/** 作品链接取出作品 ID；v.douyin.com 这类短链接跟着跳转（不带页面、最多 5 次），完整链接不发请求。 */
export async function resolveDirectVideoId(api, sourceUrl, signal) {
  let canonicalUrl = normalizeDouyinVideoUrl(sourceUrl);
  let videoId;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const url = new URL(canonicalUrl);
    videoId = url.pathname.match(VIDEO_ID_PATTERN)?.[1] ?? url.searchParams.get("modal_id");
    if (videoId) break;
    signal?.throwIfAborted();
    const context = await api.context();
    const response = await context.get(canonicalUrl, { maxRedirects: 0, maxRetries: 0, timeout: 20_000 });
    try {
      const location = response.headers().location;
      if (![301, 302, 303, 307, 308].includes(response.status()) || !location) throw invalidSource("分享链接未返回可识别的作品地址。");
      canonicalUrl = normalizeDouyinVideoUrl(new URL(location, canonicalUrl).toString());
    } finally { await response.dispose(); }
  }
  if (!/^\d{5,30}$/u.test(videoId ?? "")) throw invalidSource("分享链接未返回可识别的作品 ID。");
  return { videoId, canonicalUrl };
}

/** Resolve through the signed HTTP client after login, without loading a page. */
async function discoverDirectVideo(api, sourceUrl, { signal, onEvidence, quality, mode, maxBytes } = {}) {
  const { videoId, canonicalUrl } = await resolveDirectVideoId(api, sourceUrl, signal);
  let payload;
  try {
    payload = await api.request("/aweme/v1/web/aweme/detail/", { query: { aweme_id: videoId }, referer: canonicalUrl, signal });
  } catch (error) {
    emitEvidence(onEvidence, makeVideoDetailEvidence({ observedAt: new Date().toISOString(), reason: "request_failed" }));
    throw error;
  }
  const detailAccess = classifyDetailPayload(payload, videoId);
  emitEvidence(onEvidence, makeVideoDetailEvidence({
    observedAt: new Date().toISOString(),
    accessible: detailAccess.accessible,
    reason: detailAccess.reason,
    businessStatus: typeof payload?.status_code === "number" ? payload.status_code : undefined,
  }));
  if (!detailAccess.accessible) {
    // status_deleted、status_self_see 这类原因说的是作品自己的状态，才算作品没了；空详情没说原因，不能当成已删除
    if (/^status_/u.test(payload?.filter_detail?.filter_reason ?? "")) throw new VideoDownloadError("content_removed", "作品已删除或不可见。", { retryable: false });
    throw new VideoDownloadError("content_unavailable", "当前详情接口未确认该作品可访问，已停止下载。", { retryable: false });
  }
  const metadata = extractDouyinMetadata(payload, canonicalUrl);
  const album = extractDouyinAlbum(payload);
  const article = album ? null : extractDouyinArticle(payload);
  if (mode === "audio") {
    if (album || article) throw missingAudio();
    const candidates = audioCandidates(payload.aweme_detail ?? payload, metadata.durationSeconds);
    if (!candidates.length) throw missingAudio();
    return { sourceUrl: normalizeDouyinVideoUrl(sourceUrl), canonicalUrl, ...metadata, media: candidates[0], candidates };
  }
  const candidates = collectDouyinMediaCandidates(payload);
  const media = album || article ? null : selectDouyinMediaCandidate(candidates, quality, mode, { maxBytes });
  if (!media && !album && !article) throw new VideoDownloadError("media_not_found", "作品接口没有返回可播放的媒体地址。");
  return { sourceUrl: normalizeDouyinVideoUrl(sourceUrl), canonicalUrl, ...metadata, media, ...album, ...article, candidates };
}

export async function discoverDouyinVideo(context, sourceUrl, {
  pageTimeoutMs = DEFAULT_PAGE_TIMEOUT_MS,
  mediaWaitMs = DEFAULT_MEDIA_WAIT_MS,
  signal,
  onEvidence,
  quality = "auto",
  mode = "combined",
  maxBytes,
} = {}) {
  signal?.throwIfAborted();
  if (context?.directApi) return discoverDirectVideo(context, sourceUrl, { signal, onEvidence, quality, mode, maxBytes });
  // 打开作品页会触发播放器拉取视频，音频任务只走详情接口。
  if (mode === "audio") throw missingAudio();
  const normalizedSourceUrl = normalizeDouyinVideoUrl(sourceUrl);
  if (!context || typeof context.newPage !== "function") {
    throw new VideoDownloadError("browser_unavailable", "登录会话当前不可用。");
  }

  const page = await context.newPage();
  const abort = () => { void page.close().catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  const candidates = [];
  const pending = new Set();
  let detailMeta = {};
  let album = null;
  let detailAccess = "unknown";
  const add = (candidate) => pushCandidate(candidates, candidate);
  const onResponse = (response) => {
    const task = (async () => {
      const responseUrl = response.url();
      const headers = typeof response.headers === "function" ? response.headers() : {};
      const contentType = headers?.["content-type"] ?? "";
      if (DETAIL_PATH_PATTERN.test(responseUrl)) {
        const requestUrl = new URL(responseUrl);
        const expectedVideoId = videoIdFromUrl(normalizedSourceUrl) || videoIdFromUrl(page.url());
        const requestVideoId = requestUrl.searchParams.get("aweme_id")
          ?? requestUrl.searchParams.get("item_id")
          ?? requestUrl.searchParams.get("modal_id");
        if (requestVideoId && expectedVideoId && requestVideoId !== expectedVideoId) return;
        const responseStatus = typeof response.status === "function" ? response.status() : null;
        const observedAt = new Date().toISOString();
        if (!response.ok()) {
          detailAccess = "denied";
          emitEvidence(onEvidence, makeVideoDetailEvidence({
            observedAt,
            status: responseStatus,
            accessible: false,
            reason: "request_failed",
          }));
        } else {
          const declaredLength = numberOrZero(headers?.["content-length"]);
          if (declaredLength <= 24 * 1024 * 1024) {
            const payload = await response.json().catch(() => null);
            if (payload) {
              const access = classifyDetailPayload(payload, expectedVideoId);
              emitEvidence(onEvidence, makeVideoDetailEvidence({
                observedAt,
                status: responseStatus,
                accessible: access.accessible,
                reason: access.reason,
                businessStatus: typeof payload?.status_code === "number" ? payload.status_code : undefined,
              }));
              if (!access.accessible) {
                detailAccess = "denied";
              } else if (detailAccess !== "denied") {
                detailAccess = "accessible";
                collectDouyinMediaCandidates(payload, candidates);
                detailMeta = { ...detailMeta, ...extractDouyinMetadata(payload, page.url()) };
                album ??= extractDouyinAlbum(payload);
              }
            } else {
              emitEvidence(onEvidence, makeVideoDetailEvidence({ observedAt, status: responseStatus, reason: "detail_unconfirmed" }));
            }
          } else {
            emitEvidence(onEvidence, makeVideoDetailEvidence({ observedAt, status: responseStatus, reason: "detail_unconfirmed" }));
          }
        }
      }
      if (isLikelyMediaUrl(responseUrl, contentType)) {
        add({
          url: responseUrl,
          contentType,
          type: mediaTypeForUrl(responseUrl, contentType),
          totalBytes: numberOrZero(headers?.["content-length"]),
          source: "media-response",
        });
      }
    })();
    pending.add(task);
    task.catch(() => undefined).finally(() => pending.delete(task));
  };

  page.on("response", onResponse);
  try {
    await prepareReadOnlyPage(page);
    signal?.throwIfAborted();
    try {
      await page.goto(normalizedSourceUrl, {
        waitUntil: "domcontentloaded",
        timeout: pageTimeoutMs,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.name === "TimeoutError") {
        throw new VideoDownloadError("page_timeout", "抖音视频页面加载超时，请稍后重试。");
      }
      throw new VideoDownloadError("page_load_failed", "抖音视频页面加载失败，请检查网络后重试。");
    }
    let landingUrl;
    try {
      landingUrl = new URL(page.url());
    } catch {
      throw new VideoDownloadError("page_redirect_blocked", "抖音页面跳转到了无法识别的地址。", { retryable: false });
    }
    if (landingUrl.protocol !== "https:" || !isHostInList(landingUrl.hostname, PAGE_HOSTS) || (landingUrl.port && landingUrl.port !== "443")) {
      throw new VideoDownloadError("page_redirect_blocked", "抖音页面跳转到了不受支持的域名。", { retryable: false });
    }

    const deadline = Date.now() + mediaWaitMs;
    let firstCandidateAt = null;
    while (Date.now() < deadline && !album) {
      if (candidates.length > 0) {
        firstCandidateAt ??= Date.now();
        if (Date.now() - firstCandidateAt >= 1_500) break;
      }
      await delay(250, undefined, { signal });
    }
    await Promise.allSettled([...pending]);
    signal?.throwIfAborted();

    if (detailAccess !== "accessible") {
      throw new VideoDownloadError("content_unavailable", "当前详情接口未确认该作品对登录账号可访问，已停止下载。", { retryable: false });
    }

    for (const candidate of await runtimeMediaCandidates(page)) add(candidate);
    const canonicalUrl = page.url();
    const selected = album ? null : selectDouyinMediaCandidate(candidates, quality, mode, { maxBytes });
    if (!selected && !album) {
      const text = await bodyText(page);
      if (await pageNeedsVerification(page)) {
        throw new VideoDownloadError("verification_required", "抖音要求完成安全验证，请稍后重试或先在浏览器中验证。", { retryable: true });
      }
      if (/作品不存在|视频不见了|已删除|暂无权限|私密作品/iu.test(text)) {
        throw new VideoDownloadError("content_unavailable", "该抖音作品不存在、已删除或当前不可访问。", { retryable: false });
      }
      throw new VideoDownloadError("media_not_found", "没有捕获到可下载的抖音视频媒体地址，请稍后重试。");
    }

    return {
      sourceUrl: normalizedSourceUrl,
      canonicalUrl,
      videoId: detailMeta.videoId || canonicalUrl.match(VIDEO_ID_PATTERN)?.[1] || null,
      title: detailMeta.title || (await page.title().catch(() => "")) || "抖音视频",
      author: detailMeta.author ?? null,
      durationSeconds: detailMeta.durationSeconds || null,
      publishedAt: detailMeta.publishedAt ?? null,
      stats: detailMeta.stats ?? null,
      tags: detailMeta.tags ?? [],
      cover: detailMeta.cover ?? null,
      media: selected,
      ...album,
      candidates: candidates.map((candidate) => ({ ...candidate })),
    };
  } finally {
    signal?.removeEventListener("abort", abort);
    page.off("response", onResponse);
    // 抖音页面偶尔关不掉（close 一直不返回），限时放手，别卡住后面所有播放和下载；留下的标签页随浏览器会话一起关
    await Promise.race([page.close().catch(() => undefined), delay(5_000, undefined, { ref: false })]);
  }
}

function truncateFileSegment(value, maxLength) {
  let result = "";
  for (const character of value.toWellFormed()) {
    if (result.length + character.length > maxLength) break;
    result += character;
  }
  return result;
}

function cleanFileSegment(value, fallback = "抖音视频") {
  const cleaned = String(value ?? "")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/gu, "_")
    .replace(/\s+/gu, " ")
    .replace(/^[. ]+|[. ]+$/gu, "")
    .trim();
  return truncateFileSegment(cleaned, MAX_TITLE_LENGTH) || fallback;
}

export function makeVideoFileName({ title, videoId, sourceUrl } = {}) {
  const safeTitle = cleanFileSegment(title);
  const safeId = truncateFileSegment(cleanFileSegment(videoId, "").replace(/[^\p{L}\p{N}._-]/gu, ""), 40);
  const digest = createHash("sha256").update(String(sourceUrl ?? "")).digest("hex").slice(0, 10);
  return `${safeTitle}-${safeId || digest}.mp4`;
}

async function hasVideoSignature(filePath) {
  let handle;
  try {
    handle = await open(filePath, "r");
    const buffer = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead >= 8 && buffer.subarray(4, 8).toString("ascii") === "ftyp") return true;
    return bytesRead >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function cookieHeader(cookies) {
  return (Array.isArray(cookies) ? cookies : [])
    .filter((cookie) => cookie && typeof cookie.name === "string" && typeof cookie.value === "string")
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

async function fetchCookieHeader(context, url) {
  if (!context || typeof context.cookies !== "function") return "";
  return cookieHeader(await context.cookies(url).catch(() => []));
}

/** Stream one selected media URL to a private, atomically-renamed local file. */
export async function downloadMediaFile({
  context,
  media,
  outputDirectory,
  fileName,
  backup = false,
  referer = "https://www.douyin.com/",
  userAgent,
  signal,
  onProgress,
  onEvidence,
  maxBytes = MAX_MEDIA_BYTES,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
} = {}) {
  const audio = media?.type === "audio";
  const hosts = audio && media.extension === ".mp3" ? MUSIC_HOSTS : MEDIA_HOSTS;
  if (!media || !isHttpsUrlOn(media.url, hosts)) {
    throw new VideoDownloadError("invalid_media_url", "抖音媒体地址不在允许范围内。", { retryable: false });
  }
  if (!outputDirectory || !fileName) {
    throw new VideoDownloadError("invalid_output", "下载目录或文件名无效。", { retryable: false });
  }
  const safeName = (() => {
    const basename = path.basename(String(fileName));
    const cleaned = basename.replace(/[<>:"/\\|?*\u0000-\u001F]/gu, "_").trim();
    return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "douyin-video.mp4";
  })();
  const finalPath = path.join(outputDirectory, safeName);
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  if (!backup && !audio) {
    try {
      const existing = await stat(finalPath);
      if (existing.size > 0 && existing.size <= maxBytes && await hasVideoSignature(finalPath)) {
        return { filePath: finalPath, fileName: safeName, bytes: existing.size, skipped: true };
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(signal?.reason ?? new Error("download_aborted"));
  if (signal) {
    if (signal.aborted) abortFromCaller();
    else signal.addEventListener("abort", abortFromCaller, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error("download_timeout")), timeoutMs);
  const temporaryPath = backup ? path.join(outputDirectory, `.backup-${process.pid}-${randomUUID()}.part`)
    : `${finalPath}.${process.pid}.${Date.now()}.part`;
  let bytes = 0;
  let requestStartedAt = null;
  let responseReceivedAt = null;
  let responseStatus = null;
  let responseHeaders = null;
  let declaredBytes = null;
  let evidenceOutcome = "network_error";
  let evidence = null;
  const recordEvidence = (outcome = evidenceOutcome, sha256 = null) => {
    if (evidence) return evidence;
    evidence = makeVideoMediaEvidence({
      mediaUrl: media.url,
      mediaSource: media.source,
      requestStartedAt,
      responseReceivedAt,
      responseStatus,
      responseHeaders,
      outcome,
      bytes,
      declaredBytes,
      sha256,
    });
    evidence.limitBytes = maxBytes;
    if (Number.isSafeInteger(media.resolution) && media.resolution > 0) evidence.resolution = media.resolution;
    emitEvidence(onEvidence, evidence);
    return evidence;
  };
  let digest = null;
  try {
    requestStartedAt = new Date().toISOString();
    const { response } = await fetchAllowedMedia({
      url: media.url,
      hosts,
      signal: controller.signal,
      headersForUrl: async (targetUrl) => {
        const cookies = audio ? "" : await fetchCookieHeader(context, targetUrl);
        return {
          Accept: audio ? "audio/*,video/mp4,*/*;q=0.8" : "video/mp4,video/*;q=0.9,*/*;q=0.8",
          Referer: referer,
          ...(userAgent ? { "User-Agent": userAgent } : {}),
          ...(cookies ? { Cookie: cookies } : {}),
        };
      },
    });
    responseReceivedAt = new Date().toISOString();
    responseStatus = response.status;
    responseHeaders = response.headers;
    if (!response.ok || !response.body) {
      evidenceOutcome = "http_error";
      await response.body?.cancel().catch(() => undefined);
      throw new VideoDownloadError("media_http_error", `抖音媒体地址返回 HTTP ${response.status}。`);
    }
    const declaredLength = numberOrZero(response.headers.get("content-length"));
    declaredBytes = declaredLength || null;
    if (!isCompleteContentRange(response.status, response.headers.get("content-range"), declaredLength)) {
      evidenceOutcome = "incomplete_response";
      await response.body.cancel().catch(() => undefined);
      throw new VideoDownloadError("media_incomplete_response", "媒体服务只返回了部分内容，未将其保存为完整视频。", { retryable: true });
    }
    if (declaredLength > maxBytes) {
      evidenceOutcome = "media_too_large";
      await response.body.cancel().catch(() => undefined);
      throw mediaTooLarge(maxBytes, audio ? "音频" : "视频");
    }

    const hash = createHash("sha256");
    const limiter = new Transform({
      transform(chunk, encoding, callback) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          callback(mediaTooLarge(maxBytes, audio ? "音频" : "视频"));
          return;
        }
        hash.update(chunk);
        onProgress?.(bytes, declaredBytes);
        callback(null, chunk, encoding);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body),
      limiter,
      createWriteStream(temporaryPath, { flags: "wx", mode: 0o600 }),
    );
    if (declaredLength && bytes !== declaredLength && !response.headers.get("content-encoding")) {
      throw new VideoDownloadError("media_incomplete_response", "文件大小与媒体服务声明不符，请重新下载。");
    }
    if (audio) {
      // CDN 的独立 AAC 也会标 video/mp4，以实际轨道和时长为准。
      const info = await probeVideo(temporaryPath, controller.signal).catch(() => null);
      controller.signal.throwIfAborted();
      if (info?.audioOnlyCodec !== (media.extension === ".mp3" ? "mp3" : "aac")
        || !info.durationMs || (media.durationSeconds && Math.abs(info.durationMs / 1000 - media.durationSeconds) > 2)
        || (media.totalBytes && bytes !== media.totalBytes)) throw missingAudio();
    } else if (!(await hasVideoSignature(temporaryPath))) {
      evidenceOutcome = "invalid_media";
      throw new VideoDownloadError("invalid_media", "下载结果不是可识别的视频文件。", { retryable: false });
    }
    digest = hash.digest("hex");
    // 备份目录归用户所有，已有同名文件要保留，不能复用或覆盖。
    let savedName = safeName;
    if (backup) {
      savedName = await saveVideoCopy(outputDirectory, temporaryPath, safeName);
      await rm(temporaryPath);
    } else {
      await rm(finalPath, { force: true });
      await rename(temporaryPath, finalPath);
    }
    evidenceOutcome = "downloaded";
    recordEvidence(evidenceOutcome, digest);
    return { filePath: path.join(outputDirectory, savedName), fileName: savedName, bytes, skipped: false, evidence };
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    if (evidenceOutcome === "network_error" && error instanceof VideoDownloadError) {
      evidenceOutcome = error.code === "media_redirect_blocked" ? "redirect_blocked" : error.code;
    }
    if (error instanceof VideoDownloadError) throw error;
    if (controller.signal.aborted) {
      const code = controller.signal.reason?.message === "download_timeout" ? "download_timeout" : "download_aborted";
      evidenceOutcome = code;
      throw new VideoDownloadError(code, code === "download_timeout" ? "视频下载超时，请稍后重试。" : "视频下载已取消。");
    }
    if (backup && error.syscall) throw error;
    evidenceOutcome = "network_error";
    throw new VideoDownloadError("media_download_failed", "视频文件下载失败，请稍后重试。");
  } finally {
    recordEvidence();
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

/** 图文打成一个 zip：01.jpg、02.jpg…，实况照片的短视频用同一个序号的 .mp4。图片本来就压缩过，zip 只存不压。 */
async function downloadImageAlbum({ images, outputDirectory, fileName, referer, signal, onProgress, maxBytes = MAX_MEDIA_BYTES }) {
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  const filePath = path.join(outputDirectory, fileName);
  const temporaryPath = path.join(outputDirectory, `${randomUUID()}.part`);
  let bytes = 0;
  // 图文可能包含多段实况视频，按磁盘写入进度逐块拉取，不把整份作品和 ZIP 同时放进内存。
  async function* archive() {
    const chunks = [];
    const zip = new Zip((error, chunk) => {
      if (error) throw error;
      chunks.push(chunk);
    });
    for (const [index, image] of images.entries()) {
      const name = String(index + 1).padStart(2, "0");
      const still = /\.(webp|png|gif|heic)$/iu.exec(new URL(image.url).pathname)?.[1].toLowerCase() ?? "jpg";
      const parts = [[image.url, IMAGE_HOSTS, still], ...(image.live ? [[image.live, MEDIA_HOSTS, "mp4"]] : [])];
      for (const [url, hosts, extension] of parts) {
        const response = await fetchMediaStream({ url, referer, signal, hosts });
        if (bytes + numberOrZero(response.headers.get("content-length")) > maxBytes) {
          await response.body?.cancel().catch(() => undefined);
          throw mediaTooLarge(maxBytes, "图文");
        }
        const entry = new ZipPassThrough(`${name}.${extension}`);
        zip.add(entry);
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > maxBytes) throw mediaTooLarge(maxBytes, "图文");
          entry.push(chunk);
          yield* chunks.splice(0);
          onProgress?.(bytes);
        }
        entry.push(new Uint8Array(), true);
        yield* chunks.splice(0);
      }
    }
    zip.end();
    yield* chunks;
  }
  try {
    await pipeline(archive(), createWriteStream(temporaryPath, { flags: "wx", mode: 0o600 }), { signal });
    signal?.throwIfAborted();
    await rename(temporaryPath, filePath);
    return { filePath, fileName, bytes: (await stat(filePath)).size, skipped: false };
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    if (error instanceof VideoDownloadError) throw error;
    signal?.throwIfAborted();
    throw new VideoDownloadError("media_download_failed", "图文图片下载失败，请稍后重试。");
  }
}

async function downloadAudioTrack(options, candidates) {
  let lastError;
  for (const media of candidates) {
    options.signal?.throwIfAborted();
    try {
      // 转写结束会删除临时文件，不能与用户同时保存的音轨共用路径。
      const file = await downloadMediaFile({ ...options, media, fileName: randomUUID() + media.extension,
        maxBytes: Math.min(options.maxBytes, media.totalBytes || Infinity) });
      return { ...file, media, fileName: path.parse(options.fileName).name + "-音频" + media.extension };
    } catch (error) {
      if (!(error instanceof VideoDownloadError) || error.code === "download_aborted") throw error;
      // 只有音轨元数据比响应小，并不代表超过本机上限。
      lastError = error.code === "media_too_large" && media.totalBytes && media.totalBytes < options.maxBytes ? missingAudio() : error;
    }
  }
  throw lastError ?? missingAudio();
}

// 在任务自己的目录内逐轨封装，保留编码和时间戳。整组文件准备好之后才交给保存端。
async function downloadSelectedTracks(options, mode) {
  const { fileName, outputDirectory, signal } = options;
  const { Input, MP4, MATROSKA, FilePathSource, Output, Mp4OutputFormat, PathedTarget, FilePathTarget, Conversion } = await import("mediabunny");
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(path.join(outputDirectory, "tracks-"));
  try {
    const source = await downloadMediaFile({ ...options, outputDirectory: directory, fileName: "source.mp4" });
    const input = new Input({ formats: [MP4, MATROSKA], source: new FilePathSource(source.filePath) });
    const files = [];
    try {
      for (const kind of mode === "split" ? ["video", "audio"] : [mode]) {
        signal?.throwIfAborted();
        const audio = kind === "audio";
        const track = audio ? await input.getPrimaryAudioTrack() : await input.getPrimaryVideoTrack();
        if (!track) throw new VideoDownloadError("track_missing", audio ? "这个视频没有音轨。" : "这个文件没有视频轨。", { retryable: false });
        const extension = audio ? ".m4a" : ".mp4";
        const filePath = path.join(directory, kind + extension);
        const conversion = await Conversion.init({
          input,
          output: new Output({
            format: new Mp4OutputFormat({ fastStart: false }),
            target: new PathedTarget(filePath, () => new FilePathTarget(filePath)),
          }),
          tracks: "primary", video: { discard: audio }, audio: { discard: !audio },
          trim: { start: 0 }, copy: { mode: "forced" }, tags: {}, showWarnings: false,
        });
        if (!conversion.isValid) throw new VideoDownloadError("unsupported_track", "该媒体编码暂不支持音画分离。", { retryable: false });
        const cancel = () => { void conversion.cancel().catch(() => {}); };
        signal?.throwIfAborted();
        signal?.addEventListener("abort", cancel, { once: true });
        try { await conversion.execute(); }
        catch (error) {
          await conversion.output.cancel();
          throw error;
        }
        finally { signal?.removeEventListener("abort", cancel); }
        files.push({ filePath, fileName: path.parse(fileName).name + (audio ? "-音频" : "-画面") + extension, bytes: (await stat(filePath)).size });
      }
    } finally { input.dispose(); }
    await rm(source.filePath);
    return { ...files[0], files, trackDirectory: directory, bytes: files.reduce((sum, file) => sum + file.bytes, 0) };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    if (signal?.aborted) throw new VideoDownloadError("download_aborted", "视频下载已取消。");
    if (error instanceof VideoDownloadError) throw error;
    throw new VideoDownloadError("track_export_failed", "音画分离失败，请检查视频文件和可用磁盘空间。");
  }
}

export async function downloadDouyinVideo({
  context,
  sourceUrl,
  outputDirectory,
  backup = false,
  signal,
  onProgress,
  pageTimeoutMs,
  mediaWaitMs,
  timeoutMs,
  onEvidence,
  quality = "auto",
  mode = "combined",
  maxBytes = MAX_MEDIA_BYTES,
} = {}) {
  if (typeof mode !== "string" || !Object.hasOwn(downloadModes, mode)) throw new VideoDownloadError("invalid_mode", "请选择支持的下载方式。", { retryable: false });
  const parsed = await discoverDouyinVideo(context, sourceUrl, { pageTimeoutMs, mediaWaitMs, signal, onEvidence, quality, mode, maxBytes });
  signal?.throwIfAborted();
  if (parsed.article) throw new VideoDownloadError("not_video", "这是抖音文章，没有视频可以下载。", { retryable: false });
  if (backup && parsed.images) throw new VideoDownloadError("not_video", "这是图文作品，暂时只能备份视频。", { retryable: false });
  const fileName = makeVideoFileName({
    title: parsed.title,
    videoId: parsed.videoId,
    sourceUrl: parsed.sourceUrl,
  });
  const nameFor = media => quality === "auto" ? fileName
    : fileName.replace(/\.mp4$/u, media.resolution ? `-${media.resolution}p.mp4` : "-清晰度未知.mp4");
  const referer = parsed.canonicalUrl || "https://www.douyin.com/";
  const options = { context, outputDirectory, referer, signal, onProgress, onEvidence, maxBytes, timeoutMs };
  if (mode === "audio") return { ...parsed, ...await downloadAudioTrack({ ...options, fileName }, parsed.candidates) };
  if (parsed.images) {
    if (mode !== "combined") throw new VideoDownloadError("not_video", "这是图文作品，请选择默认下载方式保存图片。", { retryable: false });
    const downloaded = await downloadImageAlbum({
      images: parsed.images, outputDirectory, fileName: fileName.replace(/\.mp4$/u, ".zip"), referer, signal, onProgress, maxBytes,
    });
    return { ...parsed, ...downloaded };
  }
  const tried = new Set();
  const candidates = parsed.media
    ? [parsed.media, ...rankDouyinMediaCandidates(parsed.candidates, quality, mode, { maxBytes })]
    : rankDouyinMediaCandidates(parsed.candidates, quality, mode, { maxBytes });
  let lastError;
  for (const media of candidates) {
    if (!media?.url || tried.has(media.url)) continue;
    tried.add(media.url);
    try {
      const selected = { ...options, media, fileName: nameFor(media) };
      const downloaded = mode === "combined" ? await downloadMediaFile({ ...selected, backup }) : await downloadSelectedTracks(selected, mode);
      return { ...parsed, media, ...downloaded };
    } catch (error) {
      if (!(error instanceof VideoDownloadError) || error.code !== "media_too_large") throw error;
      lastError = error;
    }
  }
  throw lastError;
}

/** Playback streams straight from the CDN, so only the media URL and its cookies are kept. */
export async function resolveDouyinStream({ context, sourceUrl, signal, pageTimeoutMs, mediaWaitMs } = {}) {
  const parsed = await discoverDouyinVideo(context, sourceUrl, { pageTimeoutMs, mediaWaitMs, signal });
  signal?.throwIfAborted();
  const referer = parsed.canonicalUrl || "https://www.douyin.com/";
  // 图文的图片和配乐浏览器能直接加载；实况照片的短视频要带抖音来源才给，由 /stream?live=序号 转发
  if (parsed.images) return { images: parsed.images, music: parsed.music, referer };
  // 文章：正文和背景音乐都交给播放器直接显示、加载
  if (parsed.article) return { article: parsed.article, music: parsed.music };
  return { url: parsed.media.url, referer, cookie: await fetchCookieHeader(context, parsed.media.url) };
}

/** Forward one (range) request to the allowed media host; the caller pipes the body. */
export async function fetchMediaStream({ url, referer, cookie, range, signal, hosts = MEDIA_HOSTS }) {
  if (!isHttpsUrlOn(url, hosts)) {
    throw new VideoDownloadError("invalid_media_url", "抖音媒体地址不在允许范围内。", { retryable: false });
  }
  const initialOrigin = new URL(url).origin;
  const { response } = await fetchAllowedMedia({
    url,
    hosts,
    signal,
    headersForUrl: (targetUrl) => ({
      Accept: "video/mp4,video/*;q=0.9,*/*;q=0.8",
      "Accept-Encoding": "identity",
      Referer: referer,
      ...(cookie && new URL(targetUrl).origin === initialOrigin ? { Cookie: cookie } : {}),
      ...(range ? { Range: range } : {}),
    }),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new VideoDownloadError("media_http_error", `抖音媒体地址返回 HTTP ${response.status}。`);
  }
  return response;
}

export const videoDownloadLimits = Object.freeze({
  maxSourceUrlLength: MAX_SOURCE_URL_LENGTH,
  maxMediaBytes: MAX_MEDIA_BYTES,
  analysisMaxMediaBytes: ANALYSIS_MAX_MEDIA_BYTES,
  defaultPageTimeoutMs: DEFAULT_PAGE_TIMEOUT_MS,
  defaultMediaWaitMs: DEFAULT_MEDIA_WAIT_MS,
  defaultDownloadTimeoutMs: DEFAULT_DOWNLOAD_TIMEOUT_MS,
  analysisDownloadTimeoutMs: ANALYSIS_DOWNLOAD_TIMEOUT_MS,
});
