import type { ExploreConnection } from "./explorer";
import { workspaceRequest } from "./contentWorkspace";

export type KuaishouQualityOption = "auto" | "highest" | "1080p" | "720p" | "smallest";
export type KuaishouRecordList = "likes" | "favorites" | "history";
export type KuaishouSnapshotSource = KuaishouRecordList | "manual";

export const KUAISHOU_QUALITIES: ReadonlyArray<{ value: KuaishouQualityOption; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "highest", label: "最高清" },
  { value: "1080p", label: "1080P" },
  { value: "720p", label: "720P" },
  { value: "smallest", label: "省流量" },
];

export const KUAISHOU_HOT_CHANNELS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "00", label: "热推" },
  { id: "21", label: "游戏" },
  { id: "22", label: "美食" },
  { id: "23", label: "搞笑" },
  { id: "24", label: "音乐" },
  { id: "25", label: "旅行" },
  { id: "26", label: "科技" },
];

export interface KuaishouMediaQuality {
  key: string;
  label: string;
  height: number;
  width: number;
  bitrate: number;
  codecs: string | null;
  url: string;
  backupUrls: string[];
}

export interface KuaishouVideo {
  photo_id: string;
  title: string;
  author: string | null;
  author_id: string | null;
  author_avatar: string | null;
  author_url: string | null;
  cover_url: string | null;
  play_url: string | null;
  qualities: KuaishouMediaQuality[];
  duration_ms: number | null;
  like_count: number | null;
  like_count_text: string | null;
  view_count: number | null;
  view_count_text: string | null;
  comment_count: number | null;
  liked: boolean | null;
  likedAt?: string | null;
  published_at: string | null;
  tags: string[];
  is_atlas: boolean;
  images: string[];
  url: string;
}

export interface KuaishouSnapshotItem extends KuaishouVideo {
  key: string;
  sources: KuaishouSnapshotSource[];
  savedAt: string | null;
}

export interface KuaishouSnapshot {
  schemaVersion: number;
  platform: "kuaishou";
  fetchedAt: string | null;
  account: { accountId: string; uid: string | null; nickname: string | null; avatar: string | null } | null;
  warnings: string[];
  items: KuaishouSnapshotItem[];
}

export interface KuaishouAccountStatus {
  accountId: string;
  loggedIn: boolean;
  uid: string | null;
  nickname: string | null;
  avatar: string | null;
  hasCreatorSession: boolean;
  savedAt: string | null;
}

export interface KuaishouLoginJob {
  id: string;
  accountId: string;
  type: "login";
  state: "starting" | "login" | "done" | "failed" | "cancelled";
  qr?: string | null;
  qrHint?: string;
  interactive?: boolean;
  message: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const activeKuaishouJobStates = new Set<KuaishouLoginJob["state"]>(["starting", "login"]);
export const kuaishouJobActive = (job: KuaishouLoginJob | null | undefined) =>
  Boolean(job && activeKuaishouJobStates.has(job.state));

export interface KuaishouStatusResponse extends KuaishouAccountStatus {
  account: KuaishouAccountStatus;
  snapshot: KuaishouSnapshot | null;
  job?: KuaishouLoginJob | null;
  busy: boolean;
  downloads: KuaishouDownloadJob[];
}

export interface KuaishouComment {
  comment_id: string;
  content: string;
  author: string | null;
  author_id: string | null;
  author_avatar: string | null;
  liked_count: number;
  create_time: string | null;
  reply_count: number;
  has_sub_comments: boolean;
  reply_to: string | null;
  reply_to_name: string | null;
  sub_comments: KuaishouComment[];
}

export interface KuaishouProfile {
  user_id: string;
  nickname: string;
  avatar: string | null;
  background: string | null;
  bio: string;
  gender: string | null;
  followers: number | null;
  followers_text: string | null;
  following: number | null;
  works: number | null;
  is_following: boolean | null;
  url: string;
}

export interface KuaishouDownloadJob {
  id: string;
  url: string;
  photo_id: string | null;
  title: string | null;
  author: string | null;
  quality: KuaishouQualityOption;
  selected_quality: string | null;
  status: "queued" | "running" | "complete" | "failed";
  progress: number;
  received_bytes: number;
  total_bytes: number | null;
  file_name: string | null;
  saved_path: string | null;
  is_atlas: boolean;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface KuaishouLiveQuality {
  key: string;
  name: string;
  url: string;
}

export interface KuaishouLiveMessage {
  seq: number;
  user: string;
  text: string;
  kind: "chat" | "gift";
}

export interface KuaishouLiveRoomState {
  id: string;
  room: {
    roomKey: string;
    liveStreamId: string;
    live: boolean;
    title: string;
    anchor: { name: string; avatar: string | null; principalId: string };
    cover: string | null;
    online: number | null;
    likes: number | null;
    qualities: KuaishouLiveQuality[];
    defaultQuality: string | null;
  };
  online: number | null;
  likes: number | null;
  ended: boolean;
  cursor: number;
  messages: KuaishouLiveMessage[];
}

export interface KuaishouCreatorQuery {
  key: "user_info" | "overview" | "work_list" | "work_stats" | "fans_overview" | "fans_portrait" | "comment_list";
  params?: Record<string, string | number>;
}

export interface KuaishouCreatorResult {
  ok: boolean;
  status?: number;
  reason?: string;
  data: Record<string, unknown> | null;
}

const prefix = "/v1/kuaishou";
const withAccount = (path: string, accountId?: string | null, extra: Record<string, string | number | undefined> = {}) => {
  const params = new URLSearchParams();
  if (accountId) params.set("account", accountId);
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== "") params.set(k, String(v));
  }
  const qs = params.toString();
  return `${prefix}${path}${qs ? `?${qs}` : ""}`;
};

export function getKuaishouStatus(connection: ExploreConnection, accountId?: string | null, signal?: AbortSignal) {
  return workspaceRequest<KuaishouStatusResponse>(connection, withAccount("", accountId), { signal });
}

export function startKuaishouLogin(
  connection: ExploreConnection,
  accountId?: string | null,
  options: { interactive?: boolean; fresh?: boolean; replace?: boolean } = {},
  signal?: AbortSignal,
) {
  return workspaceRequest<{ job: KuaishouLoginJob }>(connection, `${prefix}/login`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), ...options },
    signal,
  });
}

export function cancelKuaishouLogin(connection: ExploreConnection, accountId?: string | null, jobId?: string | null) {
  return workspaceRequest<{ ok: boolean }>(connection, `${prefix}/cancel`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), ...(jobId ? { jobId } : {}) },
  });
}

export function importKuaishouSession(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  cookie: string,
  verify = true,
  signal?: AbortSignal,
) {
  return workspaceRequest<KuaishouAccountStatus>(connection, `${prefix}/session`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), cookie, verify },
    signal,
  });
}

export function logoutKuaishou(connection: ExploreConnection, accountId?: string | null) {
  return workspaceRequest<{ loggedIn: boolean; accountId: string }>(connection, `${prefix}/logout`, {
    method: "POST",
    body: accountId ? { accountId } : {},
  });
}

export function syncKuaishou(
  connection: ExploreConnection,
  accountId?: string | null,
  options: { lists?: KuaishouRecordList[]; maxPages?: number; exportFile?: boolean } = {},
  signal?: AbortSignal,
) {
  return workspaceRequest<{
    file: string | null;
    exported_at: string;
    snapshot: KuaishouSnapshot | null;
    lists: Record<string, { count: number; videos: KuaishouVideo[] }>;
    warnings: string[];
  }>(connection, `${prefix}/sync`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), ...options },
    signal,
  });
}

export interface KuaishouSyncJob { id: string; state: "syncing" | "done" | "failed" | "cancelled"; full: boolean; message: string; error: string | null }
/** 后台采集：发起后用 getKuaishouSyncJob 看进度。full 为 false 是增量，只读新的 */
export const startKuaishouSync = (connection: ExploreConnection, accountId: string, lists: KuaishouRecordList[], full: boolean) =>
  workspaceRequest<{ job: KuaishouSyncJob }>(connection, `${prefix}/sync`, { method: "POST", body: { accountId, lists, full, async: true } });
export const getKuaishouSyncJob = (connection: ExploreConnection, accountId: string) =>
  workspaceRequest<{ job: KuaishouSyncJob | null }>(connection, `${prefix}/sync?account=${encodeURIComponent(accountId)}`);
export const cancelKuaishouSync = (connection: ExploreConnection, accountId: string, jobId?: string) =>
  workspaceRequest<{ ok: boolean }>(connection, `${prefix}/sync/cancel`, { method: "POST", body: { accountId, jobId } });

export function exportKuaishou(
  connection: ExploreConnection,
  accountId?: string | null,
  options: { lists?: KuaishouRecordList[]; maxPages?: number } = {},
  signal?: AbortSignal,
) {
  return workspaceRequest<{
    file: string;
    exported_at: string;
    snapshot: KuaishouSnapshot | null;
    lists: Record<string, { count: number; videos: KuaishouVideo[] }>;
    warnings: string[];
  }>(connection, `${prefix}/export`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), ...options },
    signal,
  });
}

export function saveKuaishouItem(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  payload: { url?: string; photoId?: string; item?: Partial<KuaishouVideo> },
  signal?: AbortSignal,
) {
  return workspaceRequest<{ item: KuaishouSnapshotItem; snapshot: KuaishouSnapshot }>(connection, `${prefix}/save`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), ...payload },
    signal,
  });
}

export function readKuaishouFeed(
  connection: ExploreConnection,
  accountId?: string | null,
  options: { hotChannelId?: string; pcursor?: string } = {},
  signal?: AbortSignal,
) {
  return workspaceRequest<{ hot_channel_id: string; pcursor: string; has_more: boolean; videos: KuaishouVideo[] }>(
    connection,
    `${prefix}/feed`,
    { method: "POST", body: { ...(accountId ? { accountId } : {}), ...options }, signal },
  );
}

export function searchKuaishouVideos(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  options: { keyword: string; pcursor?: string; searchSessionId?: string },
  signal?: AbortSignal,
) {
  return workspaceRequest<{
    keyword: string;
    pcursor: string;
    search_session_id: string;
    has_more: boolean;
    videos: KuaishouVideo[];
  }>(connection, `${prefix}/search`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), ...options },
    signal,
  });
}

export function readKuaishouDetail(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  urlOrId: string,
  signal?: AbortSignal,
) {
  return workspaceRequest<KuaishouVideo & { can_add_comment?: boolean | null; danmaku_switch?: boolean | null }>(
    connection,
    `${prefix}/detail`,
    { method: "POST", body: { ...(accountId ? { accountId } : {}), url: urlOrId }, signal },
  );
}

export function readKuaishouComments(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  options: { url?: string; photoId?: string; pcursor?: string; rootCommentId?: string },
  signal?: AbortSignal,
) {
  return workspaceRequest<{
    photo_id: string;
    root_comment_id?: string;
    total_count?: number | null;
    pcursor: string;
    has_more: boolean;
    comments: KuaishouComment[];
  }>(connection, `${prefix}/comments`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), ...options },
    signal,
  });
}

export function readKuaishouProfile(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  options: { url?: string; userId?: string; pcursor?: string } = {},
  signal?: AbortSignal,
) {
  return workspaceRequest<{
    profile: KuaishouProfile | null;
    pcursor: string;
    has_more: boolean;
    videos: KuaishouVideo[];
  }>(connection, `${prefix}/profile`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), ...options },
    signal,
  });
}

export function listKuaishouDownloads(connection: ExploreConnection, accountId?: string | null, signal?: AbortSignal) {
  return workspaceRequest<{ jobs: KuaishouDownloadJob[] }>(connection, withAccount("/downloads", accountId), { signal });
}

export function startKuaishouDownload(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  urlOrId: string,
  quality: KuaishouQualityOption = "auto",
) {
  return workspaceRequest<{ job: KuaishouDownloadJob }>(connection, `${prefix}/downloads`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), url: urlOrId, quality },
  });
}

export function getKuaishouDownload(connection: ExploreConnection, accountId: string | null | undefined, id: string, signal?: AbortSignal) {
  return workspaceRequest<{ job: KuaishouDownloadJob }>(connection, withAccount(`/downloads/${encodeURIComponent(id)}`, accountId), { signal });
}

export async function fetchKuaishouDownloadFile(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  id: string,
  fallbackName = "kuaishou-video.mp4",
): Promise<{ blob: Blob; fileName: string }> {
  const url = `${connection.baseUrl.replace(/\/+$/u, "")}${withAccount(`/downloads/${encodeURIComponent(id)}/file`, accountId)}`;
  const response = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${connection.token}` },
  });
  if (!response.ok) {
    let message = `下载文件失败（HTTP ${response.status}）`;
    try {
      const payload = await response.json() as { message?: string };
      if (payload?.message) message = payload.message;
    } catch { /* ignore */ }
    throw new Error(message);
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/iu.exec(disposition);
  const fileName = match?.[1] ? decodeURIComponent(match[1]) : fallbackName;
  return { blob: await response.blob(), fileName };
}

export function openKuaishouLiveRoom(connection: ExploreConnection, accountId: string | null | undefined, room: string) {
  return workspaceRequest<KuaishouLiveRoomState>(connection, `${prefix}/live/rooms`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), room },
  });
}

export function readKuaishouLiveRoom(connection: ExploreConnection, accountId: string | null | undefined, id: string, after = -1, signal?: AbortSignal) {
  return workspaceRequest<KuaishouLiveRoomState>(connection, withAccount(`/live/rooms/${encodeURIComponent(id)}`, accountId, { after }), { signal });
}

export function closeKuaishouLiveRoom(connection: ExploreConnection, accountId: string | null | undefined, id: string) {
  return workspaceRequest<{ closed: boolean }>(connection, withAccount(`/live/rooms/${encodeURIComponent(id)}`, accountId), { method: "DELETE" });
}

export function readKuaishouCreator(
  connection: ExploreConnection,
  accountId: string | null | undefined,
  requests: KuaishouCreatorQuery[],
  signal?: AbortSignal,
) {
  return workspaceRequest<{ results: KuaishouCreatorResult[] }>(connection, `${prefix}/creator/read`, {
    method: "POST",
    body: { ...(accountId ? { accountId } : {}), requests },
    signal,
  });
}

export function formatKuaishouCount(value: number | null | undefined, fallbackText?: string | null): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`;
    if (value >= 10_000) return `${(value / 10_000).toFixed(1)}万`;
    return value.toLocaleString("zh-CN");
  }
  return fallbackText?.trim() || "—";
}

export function formatKuaishouDuration(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return "";
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function triggerFileBlobDownload(blob: Blob, fileName: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
  }, 0);
}
