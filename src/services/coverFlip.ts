import type { PersonalVideoRecord } from "../domain/personalRecords";

export type FlipSection = { key: string; label: string; index: number };

const SEGMENT_SIZES = [50, 100, 200, 500, 1_000, 2_000, 5_000];

export const flipColumns = (width: number) => Math.max(4, Math.min(14, Math.round(width / 110)));

/**
 * 快翻右侧的跳转点。观看历史按年月；喜欢和收藏的时间是上次播放时间，不是点赞收藏的时间，
 * 不能标成某月，按列表位置分段。
 */
export function flipSections(records: PersonalVideoRecord[], byMonth: boolean): FlipSection[] {
  if (byMonth) {
    const seen = new Set<string>();
    const sections: FlipSection[] = [];
    records.forEach((record, index) => {
      if (!record.occurredAt) return;
      const date = new Date(record.occurredAt);
      if (!Number.isFinite(date.getTime())) return;
      const year = date.getFullYear(), month = date.getMonth() + 1;
      const key = `${year}-${month}`;
      if (seen.has(key)) return;
      seen.add(key);
      sections.push({ key, label: `${year}.${String(month).padStart(2, "0")}`, index });
    });
    return sections;
  }
  const size = SEGMENT_SIZES.find((value) => records.length / value <= 12) ?? Math.ceil(records.length / 12);
  return Array.from({ length: Math.ceil(records.length / size) }, (_, part) => ({
    key: String(part * size), label: `第 ${(part * size + 1).toLocaleString("zh-CN")} 条`, index: part * size,
  }));
}

/**
 * 滚到这个高度时首行第一条是第几条。量到的行高是整数，真实行高带小数，浏览器会把落点挪开几像素，
 * 所以留四分之一行的余量，免得刚跳过去就算成上一行
 */
export const flipTopIndex = (offset: number, row: { start: number; length: number }, columns: number) =>
  Math.max(0, Math.floor((offset - row.start) / row.length + 0.25)) * columns;

/** 顶上这条记录落在哪一段：最后一个起点不超过它的 */
export function activeSection(sections: FlipSection[], index: number): FlipSection | null {
  let active: FlipSection | null = null;
  for (const section of sections) if (section.index <= index && (!active || section.index >= active.index)) active = section;
  return active;
}
