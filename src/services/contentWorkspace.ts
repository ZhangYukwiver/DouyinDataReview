import type { PersonalVideoStats } from "../domain/personalRecords";
import type { ExploreConnection } from "./explorer";
import { collectorFetch } from "./localCollector";

export const platformLabels = { douyin: "抖音", bilibili: "B 站", kuaishou: "快手", heybox: "小黑盒" } as const;
/** 「登录抖音」「登录 B 站」：平台名是西文开头的前面空一格 */
export const withPlatform = (verb: string, platform: LoginPlatform, rest = "") => `${verb}${/^[A-Z]/u.test(platformLabels[platform]) ? " " : ""}${platformLabels[platform]}${rest}`;
export const workspacePlatforms = ["douyin", "bilibili", "kuaishou"] as const;
export type WorkspacePlatform = typeof workspacePlatforms[number];
export type PlatformAccount = {
  id: string; uid: string | null; nickname: string | null; avatar: string | null;
  note: string | null; loggedIn: boolean; lastSyncedAt: string | null; createdAt?: string | null;
};
export type AccountGroup = { activeId: string | null; accounts: PlatformAccount[] };
// 小黑盒一次只登录一个号：登录和采集跟别的平台在同一页，但不能添加、切换
export type PlatformDirectory = Record<WorkspacePlatform, AccountGroup> & { heybox?: AccountGroup };
export const accountLabel = (a: PlatformAccount) => a.note || a.nickname || (a.uid ? `用户 ${a.uid}` : a.id === "default" ? "默认账号" : `账号 ${a.id.slice(-4)}`);
export function accountChoiceLabel(account: PlatformAccount, group: PlatformAccount[]) {
  const name = accountLabel(account);
  return group.some(other => other.id !== account.id && accountLabel(other) === name)
    ? `${name} · ${account.uid || account.id}` : name;
}

export const signalLabels = { watched: "看过", liked: "喜欢", favorited: "收藏", saved: "手动保存" } as const;
export type LibrarySignal = keyof typeof signalLabels;
export type LibraryItem = {
  key: string; platform: string; contentId: string; title: string; author: string | null; url: string | null;
  body?: string | null; coverUrl?: string | null; contentType?: string; mediaType?: string; snippet?: string | null;
  durationSeconds?: number | null; lastSeenAt?: string | null; publishedAt?: string | null; watchedAt?: string | null;
  stats?: PersonalVideoStats | null;
  media?: { videoUrls: string[]; images: string[] };
  materials?: { kind: string; title: string | null; text: string }[];
  sourceAccounts: { accountId: string; accountName?: string | null; signals: string[]; watchPercent?: number | null; watchedAt?: string | null; likedAt?: string | null }[];
};
export type LibraryTopic = { id: string; name: string; items: string[] };
export type LibraryAnswer = { answer: string; sources: { entryKey: string; platform: string; title: string; url: string | null; quote: string; citation: string }[] };

export type ManualContent = Pick<LibraryItem, "contentId" | "title" | "author" | "url" | "stats"> & {
  platform: LoginPlatform; accountId: string; body?: string | null; coverUrl?: string | null; mediaType?: string | null;
};

export async function workspaceRequest<T>(connection: ExploreConnection, path: string, options: {
  method?: string; body?: unknown; signal?: AbortSignal;
} = {}): Promise<T> {
  const response = await collectorFetch(connection, path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    ...(options.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body) }),
    signal: options.signal,
  });
  const value = await response.json().catch(() => null);
  if (!response.ok) throw new Error(value?.message || (response.status === 401 ? "请重新连接本机采集器。" : "工作台读取失败，请重试。"));
  return value as T;
}

// 内容库能按平台筛、「账号与采集」里能登录的，比能存多个账号的平台多一个小黑盒
export const libraryPlatforms = [...workspacePlatforms, "heybox"] as const;
export type LoginPlatform = typeof libraryPlatforms[number];
export const isLibraryPlatform = (value: string): value is LoginPlatform => libraryPlatforms.some(platform => platform === value);
export const libraryPlatformLabel = (value: string): string => isLibraryPlatform(value) ? platformLabels[value] : "历史资料";
export type LibraryFilter = { platform: LoginPlatform | ""; accountId: string };
const FILTER_KEY = "content-workspace.library-filter.v1";
export function loadLibraryFilter(): LibraryFilter {
  try {
    const value = JSON.parse(localStorage.getItem(FILTER_KEY) ?? "null");
    if (value && isLibraryPlatform(value.platform) && typeof value.accountId === "string") return value;
  } catch { /* 浏览器未开放本地存储时仍能浏览。 */ }
  return { platform: "", accountId: "" };
}
export function saveLibraryFilter(value: LibraryFilter) {
  try { localStorage.setItem(FILTER_KEY, JSON.stringify(value)); } catch { /* 仅当前会话保留筛选。 */ }
}
