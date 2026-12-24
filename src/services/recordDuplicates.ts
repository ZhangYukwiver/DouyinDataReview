import type { PersonalVideoRecord } from "../domain/personalRecords";
import { videoIdOf } from "./videoFeed";

/** 筛选值，和 recordFolders 的 ALL_FOLDERS / UNFILED 一样带冒号，不会撞上文件夹 id */
export const REPEATED = ":repeated";

/** 同一作品隔不到这么久的几条算同一次观看：看的途中读取、来回划，抖音会留下好几条 */
const SAME_WATCH_MS = 10 * 60_000;

function watchTimes(records: PersonalVideoRecord[]): number {
  const times = records.map((record) => Date.parse(record.occurredAt ?? "")).filter(Number.isFinite).sort((a, b) => a - b);
  return times.filter((time, index) => index === 0 || time - times[index - 1]! >= SAME_WATCH_MS).length;
}

export const workKey = (record: PersonalVideoRecord): string => videoIdOf(record) ?? record.id;

/**
 * 只认同一个作品编号，不按标题猜：同一作者常用同一句文案发不同的视频，猜会误报。
 * 给了 other（喜欢对收藏）就找两边都有的；没给（观看历史）就找分开看过不止一次的，每个作品留最前面那条，次数多的在前。
 */
export function repeatedWorks(records: PersonalVideoRecord[], other?: PersonalVideoRecord[]): { records: PersonalVideoRecord[]; times: Map<string, number> } {
  const times = new Map<string, number>();
  if (other) {
    const keys = new Set(other.map(workKey));
    return { records: records.filter((record) => keys.has(workKey(record))), times };
  }
  const works = new Map<string, PersonalVideoRecord[]>();
  for (const record of records) {
    const key = workKey(record);
    const rows = works.get(key);
    if (rows) rows.push(record); else works.set(key, [record]);
  }
  for (const [key, rows] of works) if (rows.length > 1) times.set(key, watchTimes(rows));
  const repeated = [...works].filter(([key]) => (times.get(key) ?? 0) > 1).sort(([a], [b]) => times.get(b)! - times.get(a)!);
  return { records: repeated.map(([, rows]) => rows[0]!), times };
}
