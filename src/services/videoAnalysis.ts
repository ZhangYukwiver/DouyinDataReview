import { loadAssistantConfig, loadVideoModelConfig, resolveVideoModel, type AssistantConfig, type VideoModelConfig } from "./assistant";
import type { ExploreConnection } from "./explorer";
import { collectorFetch, LocalCollectorError } from "./localCollector";

export type VideoAnalysisKind = "transcript" | "script" | "notes" | "ocr";
export type VideoAnalysisEngine = "bcut" | "qwen" | "local";
export type SavedVideoAnalysisEngine = VideoAnalysisEngine | "cloud";

export type VideoAnalysisJobStatus = "running" | "completed" | "failed" | "cancelled";

export interface VideoAnalysisEntry {
  startMs: number;
  endMs?: number;
  title?: string;
  text: string;
  /** 学习笔记这一章的配图（原片截图的 data URI） */
  figure?: string;
}

export interface VideoAnalysisResult {
  key: string;
  kind: VideoAnalysisKind;
  engine: SavedVideoAnalysisEngine;
  withFrames: boolean;
  model: string | null;
  createdAt: string;
  entries: VideoAnalysisEntry[];
  markdown: string;
  /** 分镜脚本是模型看整段视频拆的；没有就是按关键帧拆的 */
  source?: "video";
  sourceUrl?: string;
  article?: { title: string; overview: string; summary: string; sourceUrl: string };
}

export interface FavoriteSummaryResult {
  key: string;
  kind: "collection-summary";
  batchId?: string;
  title: string;
  createdAt: string;
  itemCount: number;
  entries: Array<{ title: string; text: string; source: number }>;
  sources?: Array<{ number: number; recordId: string; title: string; platform: "douyin";
    mediaType: "video" | "image"; sourceUrl?: string; resultKey: string }>;
  exportItems?: Array<{ recordId: string; title: string; resultKey: string }>;
  article: { title: string; overview: string; summary: string };
  markdown: string;
}

export interface VideoAnalysisJob {
  id: string;
  status: VideoAnalysisJobStatus;
  stage: string;
  message: string;
  kind: VideoAnalysisKind;
  engine: VideoAnalysisEngine;
  withFrames: boolean;
  errorCode?: string;
  resultKey?: string;
  /** 降级或回退说明（如改用必剪、整段视频退回关键帧、缩小识图批次）；改用必剪时 engine 和 resultKey 也会同步切换 */
  note?: string;
}

export interface VideoAnalysisResponse {
  job: VideoAnalysisJob | null;
  results: VideoAnalysisResult[];
  durationSeconds?: number;
}

export type SavedVideoNote = Pick<VideoAnalysisResult, "key" | "engine" | "withFrames" | "model" | "createdAt"> & { videoId: string; title: string };

export interface StartVideoAnalysisInput {
  kind: Exclude<VideoAnalysisKind, "ocr">;
  title?: string;
  engine: VideoAnalysisEngine;
  withFrames: boolean;
  config?: AssistantConfig | Pick<AssistantConfig, "runtime" | "model">;
  videoConfig?: VideoModelConfig;
}

/** 批量解析的一条，关闭页面后采集器仍会继续执行。 */
export interface VideoAnalysisBatchItem {
  videoId: string;
  title: string;
  mediaType?: "video" | "image";
  resultKey?: string;
  status: "waiting" | VideoAnalysisJobStatus;
  skipped?: boolean;
  /** 正在做的是当前进度，失败的是原因，完成的是换了转写服务之类的说明 */
  message: string;
}

export interface VideoAnalysisBatch {
  id: string;
  kind: VideoAnalysisKind;
  status: "running" | "paused" | "done";
  archived?: boolean;
  credentialsRequired?: boolean;
  summary?: { status: "completed"; key: string };
  items: VideoAnalysisBatchItem[];
}

type BatchStart = StartVideoAnalysisInput & { items: Array<Pick<VideoAnalysisBatchItem, "videoId" | "title">> };

function route(videoId: string, accountId?: string | null, action?: "source"): string {
  const value = videoId.trim();
  if (!value) throw new LocalCollectorError("invalid_video", "缺少视频编号，暂时不能解析。");
  const account = accountId?.trim();
  const external = /^(bilibili|kuaishou):([\w-]+)$/u.exec(value);
  const path = external ? `/v1/platform-video-analysis/${external[1]}/${external[2]}` : `/v1/video-analysis/${encodeURIComponent(value)}`;
  return path + (action ? `/${action}` : "") + (account ? `?account=${encodeURIComponent(account)}` : "");
}

export async function preparePlatformAnalysis(connection: ExploreConnection, videoId: string, accountId: string | null | undefined, src: string | null, signal: AbortSignal) {
  const path = route(videoId, accountId, "source");
  const status = await collectorFetch(connection, path, { signal });
  const value = await status.json();
  if (!status.ok) throw new Error(value.message || "无法读取原片缓存。");
  if (value.present) return;
  // 旧采集器会把任何 POST 正文当成视频保存，确认支持后才发送 JSON。
  let source: { streamKey?: string; url?: string } | undefined;
  if (value.canResolveSource && videoId.trim().startsWith("bilibili:")) {
    source = {};
    if (src) {
      try { source.streamKey = new URL(src, "http://localhost").searchParams.get("key") || undefined; } catch { /* 可按 BVID 获取 */ }
    }
  } else if (value.canResolveSource && videoId.trim().startsWith("kuaishou:") && src && /^https:\/\//iu.test(src)) {
    source = { url: src };
  }
  if (source) {
    const result = await collectorFetch(connection, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(source),
      signal,
    });
    if (result.ok) return;
    if (result.status !== 415) {
      const payload = await result.json().catch(() => null) as { message?: string } | null;
      throw new Error(payload?.message || "无法保存解析原片。");
    }
  }
  if (!src) throw new Error("请等视频加载完成后再解析。");
  const media = await fetch(src, { signal, referrerPolicy: "no-referrer" });
  if (!media.ok) throw new Error("无法读取正在播放的原片。");
  const result = await collectorFetch(connection, path, { method: "POST", body: await media.blob(), signal });
  if (!result.ok) throw new Error(((await result.json().catch(() => null)) as { message?: string } | null)?.message || "无法保存解析原片。");
}

function readAnalysis(value: Partial<VideoAnalysisResponse> | null): VideoAnalysisResponse {
  if (!value || !Array.isArray(value.results)) throw new LocalCollectorError("invalid_response", "视频解析返回的数据格式无效，请更新应用。");
  return { job: value.job ?? null, results: value.results, durationSeconds: value.durationSeconds };
}

async function request<T>(connection: ExploreConnection, videoId: string, read: (value: Partial<VideoAnalysisResponse> & { notes?: SavedVideoNote[]; batch?: VideoAnalysisBatch | null; recovery?: string } | null) => T, init: RequestInit, signal?: AbortSignal, accountId?: string | null): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, 120_000);
  try {
    signal?.throwIfAborted();
    const response = await collectorFetch(connection, route(videoId, accountId), {
      ...init,
      signal: controller.signal,
      headers: { "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) },
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) throw new LocalCollectorError(value?.error ?? `video_analysis_${response.status}`, value?.message ?? "视频解析失败，请稍后重试。", response.status);
    return read(value);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalCollectorError) throw error;
    throw new LocalCollectorError("video_analysis_unreachable", "解析服务暂时没有响应，请检查采集器连接后重试。");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

export function getVideoAnalysis(connection: ExploreConnection, videoId: string, signal?: AbortSignal, accountId?: string | null): Promise<VideoAnalysisResponse> {
  return request(connection, videoId, readAnalysis, {}, signal, accountId);
}

export function getSavedVideoNotes(connection: ExploreConnection, signal: AbortSignal, accountId: string): Promise<SavedVideoNote[]> {
  return request(connection, "notes", value => {
    if (!Array.isArray(value?.notes)) throw new LocalCollectorError("invalid_response", "无法读取已保存笔记，请更新采集器。");
    return value.notes;
  }, {}, signal, accountId);
}

export function startVideoAnalysis(connection: ExploreConnection, videoId: string, input: StartVideoAnalysisInput, signal?: AbortSignal, accountId?: string | null): Promise<VideoAnalysisResponse> {
  return request(connection, videoId, readAnalysis, { method: "POST", body: JSON.stringify(input) }, signal, accountId);
}

export function cancelVideoAnalysis(connection: ExploreConnection, videoId: string, signal?: AbortSignal, accountId?: string | null): Promise<VideoAnalysisResponse> {
  return request(connection, videoId, readAnalysis, { method: "DELETE" }, signal, accountId);
}

/**
 * 批量那一队：不带 body 是看现在这批（没有就是 null）；带 items 开一批；带 retry 把没成的重新排上
 * （true 是全部，视频编号是单独一条）；stop 是停掉整批。
 */
export function videoAnalysisBatch(connection: ExploreConnection, action: "stop" | "pause" | "resume" | { retry: string | true } | BatchStart | null,
  signal?: AbortSignal, accountId?: string | null, needCredentials = false): Promise<VideoAnalysisBatch | null> {
  const command = action === "resume" ? { resume: true } : action === "pause" ? { pause: true } : action;
  let body: unknown = command;
  if (needCredentials && command && typeof command === "object" && ("resume" in command || "retry" in command)) {
    const config = loadAssistantConfig();
    const videoConfig = resolveVideoModel(loadVideoModelConfig(), { ...config, runtime: "api" });
    body = { ...command, credentials: { config: { ...config, runtime: "api" }, videoConfig } };
  }
  return request(connection, "batch", value => {
    if (!value || !("batch" in value)) throw new LocalCollectorError("invalid_response", "这个版本的采集器还不能批量解析，请更新应用。");
    if (value.recovery) throw new LocalCollectorError("batch_recovery_required", value.recovery);
    return value.batch ?? null;
  }, action === null ? {} : action === "stop" ? { method: "DELETE" } : { method: "POST", body: JSON.stringify(body) }, signal, accountId);
}

export async function getCollectionSummary(connection: ExploreConnection, batchId: string, signal?: AbortSignal, accountId?: string | null): Promise<FavoriteSummaryResult> {
  const account = accountId?.trim();
  const response = await collectorFetch(connection, `/v1/video-analysis/collections/${encodeURIComponent(batchId)}${account ? `?account=${encodeURIComponent(account)}` : ""}`, {
    signal: signal ?? AbortSignal.timeout(20_000),
  });
  const value = await response.json().catch(() => null) as { summary?: FavoriteSummaryResult; message?: string } | null;
  if (!response.ok || !value?.summary) throw new LocalCollectorError(`http_${response.status}`, value?.message ?? "无法读取收藏夹主题综述。");
  return value.summary;
}

export async function exportVideoAnalysisBatch(connection: ExploreConnection, signal?: AbortSignal, accountId?: string | null, batchId?: string): Promise<Blob> {
  const account = accountId?.trim();
  const collection = batchId ? `collections/${encodeURIComponent(batchId)}` : "batch";
  const route = `/v1/video-analysis/${collection}/export${account ? `?account=${encodeURIComponent(account)}` : ""}`;
  const response = await collectorFetch(connection, route, { signal: signal ?? AbortSignal.timeout(120_000) });
  if (!response.ok) {
    const value = await response.json().catch(() => null) as { message?: string } | null;
    throw new LocalCollectorError(`http_${response.status}`, value?.message ?? "无法导出这一批解析结果。");
  }
  return response.blob();
}

export function downloadAnalysisFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = Object.assign(document.createElement("a"), { href: url, download: filename });
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
