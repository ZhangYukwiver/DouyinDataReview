import type { PersonalRecordType } from "../domain/personalRecords";
import type { BilibiliListKey } from "./bilibili";
import type { LoginPlatform } from "./contentWorkspace";
import type { ExploreConnection } from "./explorer";
import type { KuaishouRecordList } from "./kuaishou";
import { workspacePacks } from "../platforms/workspacePacks";

// 抖音的采集（增量、完整、聊天、自动补读）由 App 自己管；这里是另外三个平台：能采哪几类、怎么发起和停下、本机已有哪些记录。

export type CollectPlatform = Exclude<LoginPlatform, "douyin">;
/** id 是平台接口认的名字，record 是它对应抖音那三类里的哪一类（记录图表共用一套） */
export interface CollectList { id: string; label: string; record: PersonalRecordType }
export const COLLECT_LISTS: Record<CollectPlatform, readonly CollectList[]> = {
  bilibili: [{ id: "history", label: "观看历史", record: "watch_history" }, { id: "favorites", label: "收藏夹", record: "favorite_videos" }],
  kuaishou: [{ id: "history", label: "观看历史", record: "watch_history" }, { id: "likes", label: "喜欢", record: "liked_videos" }, { id: "favorites", label: "收藏", record: "favorite_videos" }],
  heybox: [{ id: "history", label: "浏览历史", record: "watch_history" }, { id: "favorites", label: "收藏", record: "favorite_videos" }],
};
/** 小黑盒一次把两类都读完；快手是一次请求读到底，中途停不下来 */
export const canPickLists = (platform: CollectPlatform) => platform !== "heybox";
export const canStopCollect = (platform: CollectPlatform) => platform !== "kuaishou";

export interface CollectState { busy: boolean; note: string | null; failed?: boolean }
/** 一个账号一份采集状态：换号以后不会把上一个号的进度算到它头上。小黑盒同时只有一个号 */
export const collectKey = (platform: CollectPlatform, accountId: string | null | undefined) =>
  platform === "heybox" ? platform : `${platform}:${accountId ?? "default"}`;

type Job = { state: string; message: string } | null;
const running = (job: Job) => job !== null && ["starting", "login", "syncing"].includes(job.state);
const pause = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); });

/** 采集一次，做完返回一句话；已经有一轮在跑就跟着它，不另起一轮。失败抛错。 */
export async function collectPlatform(connection: ExploreConnection, platform: CollectPlatform, accountId: string, lists: readonly string[],
  onProgress: (message: string) => void, intervalMs = 1_200): Promise<string> {
  if (platform === "kuaishou") {
    const { api } = await workspacePacks.kuaishou();
    const result = await api.syncKuaishou(connection, accountId, { lists: lists as KuaishouRecordList[] });
    const counts = COLLECT_LISTS.kuaishou.flatMap((list) => (result.lists[list.id] ? [`${list.label} ${result.lists[list.id]!.count}`] : []));
    return [`已采集 ${counts.join(" · ") || "0 条"}`, ...result.warnings].join("。");
  }
  let read: () => Promise<{ job: Job }>;
  let start: () => Promise<{ job?: Job }>;
  if (platform === "bilibili") {
    const { api } = await workspacePacks.bilibili();
    read = () => api.getBilibiliStatus(connection, accountId);
    start = () => api.startBilibiliSync(connection, accountId, lists as BilibiliListKey[]);
  } else {
    const { api } = await workspacePacks.heybox();
    read = () => api.getHeyboxJob(connection);
    start = () => api.postHeybox(connection, "sync");
  }
  let { job } = await read();
  if (!running(job)) job = (await start()).job ?? null;
  while (running(job)) {
    onProgress(job!.message);
    await pause(intervalMs);
    job = (await read()).job;
  }
  if (job?.state === "failed") throw new Error(job.message || "采集失败，请重试。");
  return job?.state === "cancelled" ? "已停止采集。" : job?.message || "采集完成。";
}

export async function stopCollect(connection: ExploreConnection, platform: CollectPlatform, accountId: string): Promise<void> {
  if (platform === "bilibili") {
    const { api } = await workspacePacks.bilibili();
    await api.cancelBilibiliJob(connection, accountId);
  } else if (platform === "heybox") {
    const { api } = await workspacePacks.heybox();
    await api.postHeybox(connection, "cancel");
  }
}

export type PlatformRecord = { id: string; title: string; author: string | null; occurredAt: string | null };
export type PlatformRecords = Record<PersonalRecordType, PlatformRecord[]>;

/** 本机已存的这个账号的记录，只取画图和计数要用的几项 */
export async function readPlatformRecords(connection: ExploreConnection, platform: CollectPlatform, accountId: string, signal?: AbortSignal): Promise<{ records: PlatformRecords; updatedAt: string | null }> {
  const records: PlatformRecords = { watch_history: [], liked_videos: [], favorite_videos: [] };
  let updatedAt: string | null = null;
  if (platform === "bilibili") {
    const { api } = await workspacePacks.bilibili();
    const { snapshot } = await api.getBilibiliStatus(connection, accountId, signal);
    updatedAt = snapshot?.fetchedAt ?? null;
    for (const item of snapshot?.items ?? []) {
      const base = { id: item.bvid, title: item.title, author: item.author ?? null };
      if (item.sources.includes("history")) records.watch_history.push({ ...base, occurredAt: item.watchedAt ?? null });
      if (item.sources.includes("favorite")) records.favorite_videos.push({ ...base, occurredAt: item.favoritedAt ?? null });
    }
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
