import { describe, expect, it } from "vitest";
import { foldsWithPrevious, formatChatTime, groupByDay, indexAtOrAfter, isoToLocalInput, localInputToIso, showsTimeDivider } from "./chatStudioTime";

// 用本地时间构造，测试不依赖机器时区。
const at = (y: number, mo: number, d: number, h = 14, mi = 32, s = 0) => new Date(y, mo - 1, d, h, mi, s).toISOString();
const now = new Date(2026, 11, 2, 8, 37); // 2026-12-02 周三，截图拍摄时刻

describe("信息演绎台的时间分割线", () => {
  it("第一条和间隔超过 5 分钟的消息前才出分割线", () => {
    const times = [at(2026, 12, 1, 14, 0), at(2026, 12, 1, 14, 5), at(2026, 12, 1, 14, 10, 1), at(2026, 12, 1, 14, 0)];
    expect(times.map((t, i) => showsTimeDivider(times[i - 1], t))).toEqual([true, false, true, true]);
  });

  it("今天、昨天、周日起算的同一周、今年、往年", () => {
    expect(formatChatTime(at(2026, 12, 2, 8, 5), now)).toBe("08:05");
    expect(formatChatTime(at(2026, 12, 1, 22, 13), now)).toBe("昨天 22:13");
    expect(formatChatTime(at(2026, 11, 30, 9, 40), now)).toBe("周一09:40");
    expect(formatChatTime(at(2026, 11, 29, 22, 11), now)).toBe("周日22:11");
    expect(formatChatTime(at(2026, 11, 28, 18, 21), now)).toBe("11/28 18:21");
    expect(formatChatTime(at(2024, 3, 5), now)).toBe("2024/3/5 14:32");
  });

  it("同一人连发的纯文字才折叠", () => {
    const text = (senderId: string, minute: number, extra = {}) => ({ senderId, type: "text", timestamp: at(2026, 12, 1, 14, minute), ...extra });
    const first = text("a", 0);
    expect(foldsWithPrevious(undefined, first)).toBe(false);
    expect(foldsWithPrevious(first, text("a", 1))).toBe(true);
    expect(foldsWithPrevious(first, text("b", 1))).toBe(false);
    expect(foldsWithPrevious(first, text("a", 6))).toBe(false); // 中间有时间分割线
    expect(foldsWithPrevious({ ...first, type: "image" }, text("a", 1))).toBe(false);
    expect(foldsWithPrevious(first, { ...text("a", 1), type: "video" })).toBe(false);
    expect(foldsWithPrevious(first, text("a", 1, { quote: { text: "引用" } }))).toBe(false);
  });

  it("datetime-local 与 ISO 按本地时间互转", () => {
    const iso = at(2026, 3, 5, 8, 7, 9);
    expect(isoToLocalInput(iso)).toBe("2026-03-05T08:07:09");
    expect(localInputToIso(isoToLocalInput(iso))).toBe(iso);
  });
});

describe("时间轴", () => {
  it("按本地日期分组，跨天重新开一组", () => {
    const list = [at(2026, 11, 30, 9), at(2026, 11, 30, 23, 59), at(2026, 12, 1, 0, 1), at(2026, 12, 1, 8)].map(timestamp => ({ timestamp }));
    expect(groupByDay(list)).toEqual([
      { key: "2026-11-30", label: "2026年11月30日 周一", first: 0, count: 2 },
      { key: "2026-12-01", label: "2026年12月1日 周二", first: 2, count: 2 },
    ]);
  });

  it("跳到某个时刻落在第一条不早于它的消息上", () => {
    const list = [at(2026, 11, 30, 9), at(2026, 12, 1, 8), at(2026, 12, 2, 8)].map(timestamp => ({ timestamp }));
    expect(indexAtOrAfter(list, Date.parse(at(2026, 12, 1, 0, 0)))).toBe(1);
    expect(indexAtOrAfter(list, Date.parse(at(2025, 1, 1)))).toBe(0);
    expect(indexAtOrAfter(list, Date.parse(at(2027, 1, 1)))).toBe(2);
    expect(indexAtOrAfter([], 0)).toBe(-1);
  });
});
