/** 与上一条相隔超过这么久，就在消息前出一条时间分割线。 */
export const TIME_DIVIDER_GAP_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** 第一条消息，或与上一条（按演绎顺序，不按时间排序）相隔超过阈值。 */
export function showsTimeDivider(previous: string | undefined, current: string): boolean {
  return previous === undefined || Math.abs(Date.parse(current) - Date.parse(previous)) > TIME_DIVIDER_GAP_MS;
}

/**
 * 抖音 App 的时间分割线（24 小时制）：今天「08:37」、昨天「昨天 22:13」、本周内「周一 09:40」（周日算一周的第一天）、
 * 今年更早「11/28 18:21」、往年「2024/3/5 14:32」。
 */
export function formatChatTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY_MS);
  if (days === 0) return time;
  if (days === 1) return `昨天 ${time}`;
  // 截图里「周一09:40」中间只有很窄的空，这里不加空格，由样式留一点字距。
  if (days > 1 && days <= now.getDay()) return `${WEEKDAYS[d.getDay()]}${time}`;
  const date = `${d.getMonth() + 1}/${d.getDate()} ${time}`;
  return d.getFullYear() === now.getFullYear() ? date : `${d.getFullYear()}/${date}`;
}

type Foldable = { senderId: string; type: string; timestamp: string; quote?: unknown };
/** 同一人连着发的纯文字、中间没有时间分割线：后一条不再显示头像和昵称，间距收紧。带引用的不折叠。 */
export function foldsWithPrevious(previous: Foldable | undefined, current: Foldable): boolean {
  return previous !== undefined && previous.senderId === current.senderId && previous.type === "text" && current.type === "text"
    && !previous.quote && !current.quote && !showsTimeDivider(previous.timestamp, current.timestamp);
}

/** ISO → datetime-local 的值（本地时间，到秒）。 */
export function isoToLocalInput(iso: string): string {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

/** datetime-local 的值按本地时间解析成 ISO。 */
export const localInputToIso = (value: string): string => new Date(value).toISOString();

const pad = (n: number) => String(n).padStart(2, "0");
/** 本地日期键 YYYY-MM-DD。 */
export const dayKey = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export interface DayGroup { key: string; label: string; first: number; count: number }

/** 时间轴：按本地日期把消息分组（按演绎顺序，相同日期挨着的才并成一组）。label 用「2026年11月30日 周一」。 */
export function groupByDay(messages: readonly { timestamp: string }[]): DayGroup[] {
  const groups: DayGroup[] = [];
  messages.forEach((message, index) => {
    const key = dayKey(message.timestamp);
    const last = groups.at(-1);
    if (last?.key === key) { last.count++; return; }
    const d = new Date(message.timestamp);
    groups.push({ key, label: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`, first: index, count: 1 });
  });
  return groups;
}

/** 跳到某个时刻：第一条不早于它的消息；都比它早就是最后一条。没有消息返回 -1。 */
export function indexAtOrAfter(messages: readonly { timestamp: string }[], time: number): number {
  if (!messages.length) return -1;
  const found = messages.findIndex(m => Date.parse(m.timestamp) >= time);
  return found < 0 ? messages.length - 1 : found;
}
