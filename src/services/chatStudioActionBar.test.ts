import { afterEach, describe, expect, it, vi } from "vitest";
import { getStudioActionBarItems } from "./chatStudioActionBar";

const localTime = (hour: number, minute: number, second = 0) => new Date(2026, 11, 2, hour, minute, second).toISOString();
const labels = (items: ReturnType<typeof getStudioActionBarItems>) => items.map(item => item.label);

afterEach(() => vi.useRealTimers());

describe("演绎台的私信快捷条", () => {
  it("08:37 单聊按火花替换比心，保留个性化首槽和截图可见的常用表情", () => {
    const draft = { type: "direct" as const, sparkDays: 0, referenceTime: localTime(8, 37) };
    const plain = getStudioActionBarItems(draft);
    const spark = getStudioActionBarItems({ ...draft, sparkDays: 1 });
    expect(labels(plain)).toEqual(["早上好", "比心", "困", "赞", "捂脸"]);
    expect(labels(spark)).toEqual(["早上好", "续火花", "困", "赞", "捂脸"]);
    expect(spark[0]?.iconUrl).toContain("/im-resource/1683877575806-");
    expect(plain[1]?.iconUrl).toContain("/im-resource/1700709711831-");
    expect(spark[1]?.iconUrl).toContain("/im-resource/1676894377905-");
    expect(spark.map(i => i.id)).toEqual(["场景化打招呼", "续火花", "emoji-1", "client_dynamic_emoji:[赞]", "client_dynamic_emoji:[捂脸]"]);
  });

  it("08:39 群聊使用专用比心图、内置 @ 与早间基础槽顺序", () => {
    const draft = { type: "group" as const, sparkDays: 0, referenceTime: localTime(8, 39) };
    const items = getStudioActionBarItems(draft);
    expect(labels(items)).toEqual(["早上好", "比心", "群聊AI", "困", "咖啡", "太阳", "强壮", "奋斗", "晕"]);
    expect(items[2]).toEqual({ id: "群聊AI", kind: "group-ai", label: "群聊AI", iconUrl: null });
    expect(items[3]?.iconUrl).toContain("/23cdce75a6d64bd8bb7ff87037db1be0?");
    expect(getStudioActionBarItems({ ...draft, sparkDays: 3 })).toEqual(items);
  });

  it.each([
    [0, 0, 0, "早点睡", "哈欠"], [1, 29, 59, "早点睡", "哈欠"], [1, 30, 0, "打招呼", "赞"],
    [5, 29, 59, "打招呼", "赞"], [5, 30, 0, "早上好", "困"],
    [11, 59, 59, "早上好", "困"], [12, 0, 0, "打招呼", "赞"],
    [17, 59, 59, "打招呼", "赞"], [18, 0, 0, "晚上好", "赞"],
    [21, 29, 59, "晚上好", "赞"], [21, 30, 0, "早点睡", "哈欠"], [23, 59, 59, "早点睡", "哈欠"],
  ] as const)("%i:%i:%i 的问候与首个表情为 %s、%s", (hour, minute, second, greeting, firstEmoji) => {
    const items = getStudioActionBarItems({ type: "group", sparkDays: 0, referenceTime: localTime(hour, minute, second) });
    expect([items[0]?.label, items[3]?.label]).toEqual([greeting, firstEmoji]);
  });

  it("夜间整列跨过午夜，下午的感谢按配置显示为双手合十", () => {
    const group = (hour: number, minute: number) => getStudioActionBarItems({ type: "group", sparkDays: 0, referenceTime: localTime(hour, minute) });
    const night = group(23, 15);
    expect(night).toEqual(group(0, 55));
    expect(labels(night)).toEqual(["早点睡", "比心", "群聊AI", "哈欠", "躺平", "打脸", "困", "月亮"]);
    expect(labels(group(12, 15))).toEqual(["打招呼", "比心", "群聊AI", "赞", "捂脸", "玫瑰", "鼓掌", "呲牙", "流泪", "双手合十", "抱抱你"]);
  });

  it("未设置基准时按当前本地时间重算，重复的常用表情只显示一次", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(localTime(21, 29, 59)));
    const draft = { type: "direct" as const, sparkDays: 2 };
    expect(labels(getStudioActionBarItems(draft))).toEqual(["晚上好", "续火花", "赞", "捂脸"]);
    vi.advanceTimersByTime(1000);
    expect(labels(getStudioActionBarItems({ ...draft, referenceTime: "" }))).toEqual(["早点睡", "续火花", "哈欠", "赞", "捂脸"]);
  });

  it("外部清单仅更新对应常规表情，不能覆盖同名动作图，缺项使用包内地址", () => {
    const draft = { type: "group" as const, sparkDays: 0, referenceTime: localTime(8, 39) };
    const before = getStudioActionBarItems(draft);
    const refreshed = "https://p3-pc-sign.douyinpic.com/obj/tos-cn-i-tsj2vxp0zn/23cdce75a6d64bd8bb7ff87037db1be0?lk3s=343af0a2&x-expires=2111536800&x-signature=TK09RxX4SFs64rRt0da65MGW3oU%3D&from=876277922";
    const updated = getStudioActionBarItems(draft, { "[比心]": "wrong-art", "[困]": refreshed });
    expect(updated[1]).toEqual(before[1]);
    expect(updated[3]?.iconUrl).toBe(refreshed);
    expect(updated[4]).toEqual(before[4]);
  });
});
