import type { ExploreConnection } from "./explorer";
import { collectorFetch, LocalCollectorError } from "./localCollector";

export type BilibiliListKey = "favorites" | "history";
export const BILIBILI_LIST_LABEL: Record<BilibiliListKey, string> = { favorites: "收藏夹", history: "观看历史" };

export interface BilibiliAccount {
  platform: "bilibili";
  accountId: string;
  mid: string;
  uname: string;
  avatar: string | null;
  isLogin: boolean;
}

export interface BilibiliFolder {
  id: string;
  title: string;
  mediaCount: number;
  isDefault: boolean;
}

export interface BilibiliItem {
  platform: "bilibili";
  accountId: string;
  key: string;
  bvid: string;
  aid: string | null;
  title: string;
  author: string | null;
  authorId: string | null;
  cover: string | null;
  url: string;
  durationSeconds: number | null;
  publishedAt: string | null;
  watchedAt: string | null;
  /** 收藏时间（收藏夹接口的 fav_time）；旧快照没有 */
  favoritedAt?: string | null;
  /** 看到第几秒；看完的记成时长（B站接口用 -1 表示看完） */
  progress: number | null;
  /** 分区名（观看历史和视频详情的 tname）；收藏夹接口或旧快照不给 */
  category?: string | null;
  /** 观看历史里 B站标的「看完了」；不知道是 null */
  completed?: boolean | null;
  sources: string[];
  folderIds: string[];
  stats: { playCount: number | null; likeCount: number | null; commentCount: number | null };
  savedAt: string | null;
}

export interface BilibiliSnapshot {
  schemaVersion: 1;
  platform: "bilibili";
  account: BilibiliAccount | null;
  fetchedAt: string | null;
  folders: BilibiliFolder[];
  items: BilibiliItem[];
}

export interface BilibiliJob {
  id: string;
  accountId: string;
  type: "login" | "sync";
  state: "starting" | "login" | "syncing" | "done" | "failed" | "cancelled";
  message: string;
  /** 采集任务才有：完整读取还是增量，读的是哪几类 */
  full?: boolean;
  lists?: BilibiliListKey[];
  qr?: string | null;
  qrHint?: string;
  interactive?: boolean;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface BilibiliCooldown { until: number; message: string }
export interface BilibiliStatus { account: BilibiliAccount | null; snapshot: BilibiliSnapshot | null; job: BilibiliJob | null; cooldown?: BilibiliCooldown | null }

const activeStates = new Set<BilibiliJob["state"]>(["starting", "login", "syncing"]);
export const bilibiliJobActive = (job: BilibiliJob | null | undefined) => Boolean(job && activeStates.has(job.state));

async function request<T>(connection: ExploreConnection, path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await collectorFetch(connection, `/v1/bilibili${path}`, {
      ...init,
      headers: init.body ? { "Content-Type": "application/json", ...(init.headers ?? {}) } : init.headers,
      signal: init.signal ?? AbortSignal.timeout(30_000),
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new LocalCollectorError("bilibili_unreachable", "采集器暂时没有响应，请检查连接后重试。");
  }
  const body = await response.json().catch(() => null) as { error?: string; message?: string } | null;
  if (!response.ok) {
    throw new LocalCollectorError(body?.error ?? `http_${response.status}`, body?.message ?? "B 站操作失败，请重试。");
  }
  return body as T;
}

const accountQuery = (accountId: string) => `?account=${encodeURIComponent(accountId)}`;

export const getBilibiliStatus = (connection: ExploreConnection, accountId: string, signal?: AbortSignal) =>
  request<BilibiliStatus>(connection, accountQuery(accountId), { signal });

export const startBilibiliLogin = (connection: ExploreConnection, accountId: string, options: { interactive?: boolean; replace?: boolean } = {}) =>
  request<{ job: BilibiliJob }>(connection, "/login", { method: "POST", body: JSON.stringify({ account: accountId, ...options }) });

/** full：完整读取（整份替换）；false 是增量，只读新的 */
export const startBilibiliSync = (connection: ExploreConnection, accountId: string, lists: BilibiliListKey[] = ["favorites", "history"], full = true) =>
  request<{ job: BilibiliJob }>(connection, "/sync", { method: "POST", body: JSON.stringify({ account: accountId, lists, full }) });

export const cancelBilibiliJob = (connection: ExploreConnection, accountId: string, jobId?: string) =>
  request<{ ok: boolean }>(connection, "/cancel", { method: "POST", body: JSON.stringify({ account: accountId, ...(jobId ? { jobId } : {}) }) });

export const logoutBilibili = (connection: ExploreConnection, accountId: string) =>
  request<{ ok: true }>(connection, "/logout", { method: "POST", body: JSON.stringify({ account: accountId }) });

export const getBilibiliFolders = (connection: ExploreConnection, accountId: string, signal?: AbortSignal) =>
  request<{ folders: BilibiliFolder[] }>(connection, `/folders${accountQuery(accountId)}`, { signal });

export const getBilibiliHistory = (connection: ExploreConnection, accountId: string, signal?: AbortSignal) =>
  request<{ items: BilibiliItem[] }>(connection, `/history${accountQuery(accountId)}`, { signal });

export const getBilibiliDetail = (connection: ExploreConnection, accountId: string, bvid: string, signal?: AbortSignal) =>
  request<BilibiliItem & { description?: string; pages?: Array<{ cid: number; part: string; durationSeconds: number | null }> }>(connection, "/detail", {
    method: "POST", body: JSON.stringify({ account: accountId, bvid }), signal,
  });

export interface BilibiliPlaybackSession { accountId: string; key: string; expiresAt: number }

export const startBilibiliPlaybackSession = (connection: ExploreConnection, accountId: string, input: { bvid: string; cid: string | number; quality?: number }, signal?: AbortSignal) =>
  request<BilibiliPlaybackSession>(connection, "/playback-session", {
    method: "POST", body: JSON.stringify({ accountId, ...input }), signal,
  });

export const saveBilibiliItem = (connection: ExploreConnection, accountId: string, item: Partial<BilibiliItem> & { bvid: string }, signal?: AbortSignal) =>
  request<BilibiliItem>(connection, "/save", { method: "POST", body: JSON.stringify({ account: accountId, item }), signal });

type BilibiliId = number | string;
type BilibiliPage = { page?: number; pageSize?: number };
type BilibiliVideoPart = { bvid: string; cid: BilibiliId };
type BilibiliInteraction =
  | { action: "like"; bvid: string; enabled: boolean }
  | { action: "collect"; bvid: string; enabled: boolean }
  | { action: "follow"; mid: BilibiliId; enabled: boolean }
  | { action: "comment"; bvid: string; text: string; root?: BilibiliId; parent?: BilibiliId }
  | { action: "message"; uid: BilibiliId; text: string };

export type BilibiliProtocolInputs = {
  feed: { cursor?: number; pageSize?: number };
  search: { keyword: string; type?: "video" | "bili_user" | "live_room"; page?: number };
  hot: BilibiliPage & { kind?: "search" | "popular" | "ranking"; region?: BilibiliId };
  profile: BilibiliPage & { mid: BilibiliId };
  comments: BilibiliPage & { bvid: string; sort?: "hot" | "time" };
  "comment-replies": BilibiliPage & { bvid: string; root: BilibiliId };
  marks: { bvid: string };
  playback: BilibiliVideoPart & { quality?: number; format?: "progressive" | "dash" };
  subtitles: BilibiliVideoPart & { language?: string };
  "live/playback": { roomId: BilibiliId; quality?: number };
  "live/following": BilibiliPage;
  "history/read": { kind?: "all" | "archive" | "live" | "article"; max?: BilibiliId; viewAt?: BilibiliId; pageSize?: number };
  "likes/recent": Record<string, never>;
  "creator/data": { panel: "overview" | "audience" | "fans" } | (BilibiliPage & { panel: "videos" })
    | { panel: "video"; bvid: string }
    | { panel: "trend"; metric?: "play" | "danmaku" | "comment" | "share" | "coin" | "favorite" | "charge" | "like" };
  "dm/sessions": { before?: BilibiliId };
  "dm/messages": { uid: BilibiliId; before?: BilibiliId; pageSize?: number };
  interact: BilibiliInteraction;
};

export function callBilibiliProtocol<K extends keyof BilibiliProtocolInputs>(connection: ExploreConnection, accountId: string,
  operation: K, input: BilibiliProtocolInputs[K], signal?: AbortSignal) {
  return request<{ accountId: string; data: unknown }>(connection, `/${operation}`, {
    method: "POST", body: JSON.stringify({ ...input, accountId }), signal,
  });
}

/** Filter the local snapshot without losing the source or account metadata. */
export function filterBilibiliItems(items: readonly BilibiliItem[], query = "", source: "all" | BilibiliListKey = "all"): BilibiliItem[] {
  const needle = query.trim().toLocaleLowerCase();
  const matching = items.filter(item => (source === "all" || item.sources.includes(source === "favorites" ? "favorite" : "history"))
    && (!needle || [item.title, item.author, item.bvid].some(value => value?.toLocaleLowerCase().includes(needle))));
  if (source === "all") return matching;
  const field = source === "favorites" ? "favoritedAt" : "watchedAt";
  return matching.sort((a, b) => (b[field] ?? "").localeCompare(a[field] ?? ""));
}

