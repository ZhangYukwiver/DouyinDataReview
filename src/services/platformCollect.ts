import type { PersonalRecordType } from "../domain/personalRecords";
import type { BilibiliCooldown, BilibiliListKey } from "./bilibili";
import type { LoginPlatform } from "./contentWorkspace";
import type { ExploreConnection } from "./explorer";
import type { KuaishouRecordList } from "./kuaishou";
import { workspacePacks } from "../platforms/workspacePacks";
import { loadAutoSync } from "./appStyle";
import type { FeedbackEntry } from "./feedback";

// 抖音的采集（增量、完整、聊天、自动补读）由 App 自己管；这里是另外三个平台：能采哪几类、增量和完整怎么发起和停下、
// 自动补读的开关、本机已有哪些记录。

export type CollectPlatform = Exclude<LoginPlatform, "douyin">;
/** id 是平台接口认的名字，record 是它对应抖音那三类里的哪一类（记录图表共用一套） */
export interface CollectList { id: string; label: string; record: PersonalRecordType }
// 快手网页版没有观看历史
export const COLLECT_LISTS: Record<CollectPlatform, readonly CollectList[]> = {
  bilibili: [{ id: "history", label: "观看历史", record: "watch_history" }, { id: "favorites", label: "收藏夹", record: "favorite_videos" }],
  kuaishou: [{ id: "likes", label: "喜欢", record: "liked_videos" }, { id: "favorites", label: "收藏", record: "favorite_videos" }],
  heybox: [{ id: "history", label: "浏览历史", record: "watch_history" }, { id: "favorites", label: "收藏", record: "favorite_videos" }],
};
export const COLLECT_PLATFORMS = Object.keys(COLLECT_LISTS) as CollectPlatform[];

export interface CollectState {
  busy: boolean;
  /** 在跑的这一轮是不是完整读取：哪个按钮发起的就由哪个变成停止键 */
  full: boolean;
  stopping?: boolean;
  note: string | null;
  failed?: boolean;
  feedback?: FeedbackEntry;
  cooldown?: BilibiliCooldown;
}
/** 一个账号一份采集状态：换号以后不会把上一个号的进度算到它头上。小黑盒同时只有一个号 */
export const collectKey = (platform: CollectPlatform, accountId: string | null | undefined) =>
  platform === "heybox" ? platform : `${platform}:${accountId ?? "default"}`;

// ---------- 读哪几类、自动补读：各平台各记各的 ----------

export interface CollectPrefs { lists: string[]; auto: boolean }
const PREFS_KEY = "content-insights.platform-collect";

export function loadCollectPrefs(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): Record<CollectPlatform, CollectPrefs> {
  let saved: Partial<Record<string, { lists?: unknown; auto?: unknown }>> = {};
  try { saved = JSON.parse(storage?.getItem(PREFS_KEY) ?? "{}") ?? {}; } catch { /* 读不了就按默认 */ }
  return Object.fromEntries(COLLECT_PLATFORMS.map((platform) => {
    const all = COLLECT_LISTS[platform].map((list) => list.id);
    const own = saved[platform];
    const lists = Array.isArray(own?.lists) ? all.filter((id) => (own.lists as unknown[]).includes(id)) : [];
    // 没单独设过就跟着抖音那个开关走
    return [platform, { lists: lists.length ? lists : all, auto: typeof own?.auto === "boolean" ? own.auto : loadAutoSync(storage as Storage) }];
  })) as Record<CollectPlatform, CollectPrefs>;
}

export function saveCollectPrefs(prefs: Record<CollectPlatform, CollectPrefs>, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* 存不了就只在这次打开时有效 */ }
}

/** 自动补读的最短间隔。B 站另有采集器按账号保存的冷却时间。 */
export const AUTO_COLLECT_GAP_MS: Record<CollectPlatform, number> = { bilibili: 30 * 60_000, heybox: 5 * 60_000, kuaishou: 30 * 60_000 };

/** 这会儿要不要自动补读：开着、登录着、没在采、离上一次（采完或试过）够久 */
export function shouldAutoCollect({ platform, auto, loggedIn, busy, lastSyncedAt, lastTriedAt, cooldownUntil, now = Date.now() }: {
  platform: CollectPlatform; auto: boolean; loggedIn: boolean; busy: boolean; lastSyncedAt: string | null; lastTriedAt: number | null; cooldownUntil?: number; now?: number;
}): boolean {
  if (!auto || !loggedIn || busy || (cooldownUntil && now < cooldownUntil)) return false;
  const last = Math.max(lastTriedAt ?? 0, lastSyncedAt ? Date.parse(lastSyncedAt) || 0 : 0);
  return now - last >= AUTO_COLLECT_GAP_MS[platform];
}

// ---------- 采集 ----------

type Job = { id: string; type?: "login" | "sync"; state: string; error?: string | null; message: string; full?: boolean; verified?: boolean } | null;
export class CollectCooldownError extends Error {
  readonly code = "bilibili_rate_limited";
  constructor(readonly cooldown: BilibiliCooldown) { super(cooldown.message); }
}
const running = (job: Job) => job != null && ["starting", "login", "syncing"].includes(job.state);
const finished = (job: Job) => job != null && ["done", "failed", "cancelled"].includes(job.state);
export interface CollectControl { stopRequested: boolean; onStopFailed?: (message: string) => void }
const pause = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); });

/** 采集一次，做完返回一句话；已经有一轮在跑就跟着它，不另起一轮。失败抛错。 */
export async function collectPlatform(connection: ExploreConnection, platform: CollectPlatform, accountId: string,
  { lists, full, jobId, control }: { lists: readonly string[]; full: boolean; jobId?: string; control?: CollectControl },
  onProgress: (message: string, full: boolean) => void, intervalMs = 1_200): Promise<string> {
  let read: () => Promise<{ job: Job }>;
  let start: () => Promise<{ job?: Job }>;
  if (platform === "bilibili") {
    const { api } = await workspacePacks.bilibili();
    read = async () => {
      const status = await api.getBilibiliStatus(connection, accountId);
      if (status.cooldown && !running(status.job)) throw new CollectCooldownError(status.cooldown);
      return status;
    };
    start = () => api.startBilibiliSync(connection, accountId, lists as BilibiliListKey[], full);
  } else if (platform === "kuaishou") {
    const { api } = await workspacePacks.kuaishou();
    read = () => api.getKuaishouSyncJob(connection, accountId);
    start = () => api.startKuaishouSync(connection, accountId, lists as KuaishouRecordList[], full);
  } else {
    const { api } = await workspacePacks.heybox();
    read = () => api.getHeyboxJob(connection);
    start = () => api.postHeybox(connection, "sync", { lists, full });
  }
  const unknown = () => new Error("无法确认本轮采集状态，任务可能已被替换，请刷新后检查。");
  if (!jobId && control?.stopRequested) return "已停止，未启动采集。";
  let { job } = await read();
  if (!jobId && (job === null || finished(job))) {
    if (control?.stopRequested) return "已停止，未启动采集。";
    job = (await start()).job ?? null;
  }
  const expected = jobId ?? job?.id;
  let stopping = false;
  while (true) {
    if (!job || !expected || job.id !== expected) throw unknown();
    if (finished(job)) {
      if (job.state === "failed") throw Object.assign(new Error(job.message || "采集失败，请重试。"), { code: job.error });
      return job.message || (job.state === "cancelled" ? "已停止采集。" : "采集完成。");
    }
    if (!running(job)) throw unknown();
    if (job.type === "login" && !(platform === "heybox" && job.state === "syncing" && job.verified)) throw new Error("请等待登录完成后再采集。");
    onProgress(job.message, job.full ?? full);
    if (control?.stopRequested && !stopping) {
      try {
        await stopCollect(connection, platform, accountId, expected);
        stopping = true;
      } catch (error) {
        if (!control.onStopFailed) throw error;
        control.stopRequested = false;
        control.onStopFailed(error instanceof Error ? error.message : "停止请求失败，请重试。");
      }
    }
    await pause(intervalMs);
    job = (await read()).job;
  }
}

export async function stopCollect(connection: ExploreConnection, platform: CollectPlatform, accountId: string, jobId: string): Promise<void> {
  let result: { ok?: boolean };
  if (platform === "bilibili") {
    const { api } = await workspacePacks.bilibili();
    result = await api.cancelBilibiliJob(connection, accountId, jobId);
  } else if (platform === "kuaishou") {
    const { api } = await workspacePacks.kuaishou();
    result = await api.cancelKuaishouSync(connection, accountId, jobId);
  } else {
    const { api } = await workspacePacks.heybox();
    result = await api.postHeybox(connection, "cancel", { jobId });
  }
  if (result.ok !== true) throw new Error("采集器没有确认停止本轮任务，请检查采集进度。");
}

export type PlatformRecord = { id: string; title: string; author: string | null; occurredAt: string | null };
export type PlatformRecords = Record<PersonalRecordType, PlatformRecord[]>;

/** 本机已存的这个账号的记录，只取画图和计数要用的几项 */
export async function readPlatformRecords(connection: ExploreConnection, platform: CollectPlatform, accountId: string, signal?: AbortSignal): Promise<{ records: PlatformRecords; updatedAt: string | null; cooldown?: BilibiliCooldown | null }> {
  const records: PlatformRecords = { watch_history: [], liked_videos: [], favorite_videos: [] };
  let updatedAt: string | null = null;
  if (platform === "bilibili") {
    const { api } = await workspacePacks.bilibili();
    const { snapshot, cooldown } = await api.getBilibiliStatus(connection, accountId, signal);
    updatedAt = snapshot?.fetchedAt ?? null;
    for (const item of snapshot?.items ?? []) {
      const base = { id: item.bvid, title: item.title, author: item.author ?? null };
      if (item.sources.includes("history")) records.watch_history.push({ ...base, occurredAt: item.watchedAt ?? null });
      if (item.sources.includes("favorite")) records.favorite_videos.push({ ...base, occurredAt: item.favoritedAt ?? null });
    }
    return { records, updatedAt, cooldown };
  } else if (platform === "kuaishou") {
    const { api } = await workspacePacks.kuaishou();
    const { snapshot } = await api.getKuaishouStatus(connection, accountId, signal);
    updatedAt = snapshot?.fetchedAt ?? null;
    for (const item of snapshot?.items ?? []) for (const list of COLLECT_LISTS.kuaishou) {
      // 快手只给点赞时间，看和收藏的时间接口里没有
      if (item.sources.includes(list.id as KuaishouRecordList)) records[list.record].push({ id: item.photo_id, title: item.title, author: item.author ?? null, occurredAt: list.id === "likes" ? item.likedAt ?? null : null });
    }
  } else {
    const { api } = await workspacePacks.heybox();
    const { snapshot } = await api.getHeyboxStatus(connection, signal);
    updatedAt = snapshot?.fetchedAt ?? null;
    for (const list of COLLECT_LISTS.heybox) for (const item of snapshot?.[list.id as "history" | "favorites"] ?? []) {
      records[list.record].push({ id: item.contentId, title: item.title, author: item.author, occurredAt: item.occurredAt ?? null });
    }
  }
  return { records, updatedAt };
}
