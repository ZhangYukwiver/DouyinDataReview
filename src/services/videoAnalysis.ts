import { loadAssistantConfig, loadVideoModelConfig, resolveVideoModel, type AssistantConfig, type VideoModelConfig } from "./assistant";
import type { ExploreConnection } from "./explorer";
import { collectorFetch, LocalCollectorError } from "./localCollector";

export type VideoAnalysisKind = "transcript" | "script" | "notes" | "ocr";
export type VideoAnalysisEngine = "bcut" | "qwen" | "cloud";
export type VideoAnalysisJobStatus = "running" | "completed" | "failed" | "cancelled" | "awaiting_confirmation";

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
  engine: VideoAnalysisEngine;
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
  chargedPoints?: number;
  refundedPoints?: number;
  billingPending?: boolean;
  /** 首选的 Qwen3-ASR 没转写成功、改用了必剪时的一句说明；这时 engine 和 resultKey 已经是必剪的 */
  note?: string;
}

export interface VideoAnalysisResponse {
  job: VideoAnalysisJob | null;
  results: VideoAnalysisResult[];
  durationSeconds?: number;
}

export type SavedVideoNote = Pick<VideoAnalysisResult, "key" | "engine" | "withFrames" | "model" | "createdAt"> & { videoId: string; title: string };

export interface StartVideoAnalysisInput {
  kind: VideoAnalysisKind;
  title?: string;
  engine: VideoAnalysisEngine;
  withFrames: boolean;
  config?: AssistantConfig | Pick<AssistantConfig, "runtime" | "model">;
  mediaType?: "video" | "image";
  platform?: "douyin";
  sourceUrl?: string;
  durationSeconds?: number | null;
  confirmedPoints?: number;
  includeSummary?: boolean;
  /** 分镜脚本另配的视频模型（设置 → AI 里填了才有） */
  videoConfig?: VideoModelConfig;
}

/** 批量解析的一条，关闭页面后采集器仍会继续执行。 */
export interface VideoAnalysisBatchItem {
  videoId: string;
  title: string;
  durationSeconds?: number;
  mediaType?: "video" | "image";
  platform?: "douyin";
  sourceUrl?: string;
  status: "waiting" | VideoAnalysisJobStatus;
  chargedPoints?: number;
  refundedPoints?: number;
  billingPending?: boolean;
  skipped?: boolean;
  /** 正在做的是当前进度，失败的是原因，完成的是换了转写服务之类的说明 */
  message: string;
}

export interface VideoAnalysisBatch {
  id: string;
  kind: VideoAnalysisKind;
  status: "running" | "paused" | "done" | "awaiting_confirmation";
  concurrency?: 1 | 3;
  membership?: "monthly" | "annual" | null;
  chargedPoints?: number;
  refundedPoints?: number;
  skippedCount?: number;
  credentialsRequired?: boolean;
  quote?: VideoAnalysisBatchEstimate | null;
  summary?: { status: "waiting" | "running" | "paused" | "completed" | "failed" | "awaiting_confirmation"; key?: string; title: string; itemCount?: number; createdAt?: string; message?: string } | null;
  items: VideoAnalysisBatchItem[];
}

export type VideoAnalysisBatchInputItem = Pick<VideoAnalysisBatchItem, "videoId" | "title" | "durationSeconds" | "mediaType" | "platform" | "sourceUrl">;
export type FolderDigestSelection = { items: VideoAnalysisBatchInputItem[]; pendingCount?: number };

type BatchApproval = Pick<VideoAnalysisBatchEstimate, "summaryPoints" | "items">;
type BatchStart = Omit<StartVideoAnalysisInput, "confirmedPoints"> & {
  items: VideoAnalysisBatchInputItem[];
  confirmedPoints?: BatchApproval;
};

function route(videoId: string, accountId?: string | null, action?: "source" | "estimate"): string {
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
  if (!src) throw new Error("请等视频加载完成后再解析。");
  const media = await fetch(src, { signal, referrerPolicy: "no-referrer" });
  if (!media.ok) throw new Error("无法读取正在播放的原片。");
  const result = await collectorFetch(connection, path, { method: "POST", body: await media.blob(), signal });
  if (!result.ok) throw new Error((await result.json()).message || "无法保存解析原片。");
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
    if (!response.ok) throw new LocalCollectorError(value?.error ?? `video_analysis_${response.status}`, value?.message ?? "视频解析失败，请稍后重试。");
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
export function videoAnalysisBatch(connection: ExploreConnection, action: "stop" | "pause" | "resume" | { retry: string | true } | { retrySummary: true; allowPartialSummary?: boolean }
  | { resume: true; confirmedPoints?: BatchApproval & { count: number } } | BatchStart | null,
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

export async function selectFolderDigest(connection: ExploreConnection, candidates: VideoAnalysisBatchInputItem[], accountId?: string | null, signal?: AbortSignal): Promise<FolderDigestSelection> {
  const batch = await videoAnalysisBatch(connection, null, signal, accountId);
  if (batch && batch.status !== "done") return { items: [] };
  const byId = new Map(candidates.map(item => [item.videoId, item]));
  const query = accountId ? `?account=${encodeURIComponent(accountId)}` : "";
  const response = await collectorFetch(connection, `/v1/video-analysis/batch/pending${query}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    body: JSON.stringify({ items: [...byId.values()].map(({ videoId, mediaType }) => ({ videoId, mediaType })) }),
  });
  const value = await response.json().catch(() => null) as { videoIds?: string[]; pendingCount?: number; message?: string } | null;
  if (!response.ok || !Array.isArray(value?.videoIds) || value.pendingCount === undefined)
    throw new LocalCollectorError(`http_${response.status}`, value?.message ?? "无法读取收藏夹待消化项。");
  return { pendingCount: value.pendingCount, items: value.videoIds.flatMap(id => byId.has(id) ? [byId.get(id)!] : []) };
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

export interface VideoAnalysisBatchEstimate {
  totalPoints: number;
  summaryPoints: number;
  needsCloud: boolean;
  balance: number | null;
  trialAvailable?: boolean;
  membership: "monthly" | "annual" | null;
  affordableCount: number;
  items: Array<{ videoId: string; points: number; skipped: boolean }>;
}

export async function estimateVideoAnalysisBatch(connection: ExploreConnection,
  input: StartVideoAnalysisInput & { items: Pick<VideoAnalysisBatchItem, "videoId" | "title" | "durationSeconds" | "mediaType" | "platform" | "sourceUrl">[] },
  signal?: AbortSignal, accountId?: string | null): Promise<VideoAnalysisBatchEstimate> {
  return estimateVideoAnalysis(connection, "batch", input, signal, accountId);
}

export async function estimateVideoAnalysis(connection: ExploreConnection, videoId: string, input: StartVideoAnalysisInput,
  signal?: AbortSignal, accountId?: string | null): Promise<VideoAnalysisBatchEstimate> {
  const response = await collectorFetch(connection, route(videoId, accountId, "estimate"), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    signal: signal ?? AbortSignal.timeout(60_000),
  });
  const value = await response.json().catch(() => null) as (Partial<VideoAnalysisBatchEstimate> & { error?: string; message?: string }) | null;
  if (!response.ok) throw new LocalCollectorError(value?.error ?? `http_${response.status}`, value?.message ?? "无法预估批量解析积分。");
  if (!value || !Number.isFinite(value.totalPoints) || typeof value.needsCloud !== "boolean" || !Array.isArray(value.items)
      || (value.needsCloud && !Number.isFinite(value.balance)))
    throw new LocalCollectorError("invalid_response", "采集器没有返回可用的积分预估。");
  return { totalPoints: value.totalPoints!, summaryPoints: value.summaryPoints ?? 0, needsCloud: value.needsCloud, balance: value.balance ?? null,
    trialAvailable: value.trialAvailable ?? (value.needsCloud ? false : undefined),
    membership: value.membership ?? null, affordableCount: value.affordableCount ?? 0, items: value.items };
}
