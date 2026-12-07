// 合计（ALL）的核对：buildAllTotals（platformTotals 切片 → mergeAll）和直接从原始记录数出来的「真值」比。全部用合成数据。
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => {
  const Component = () => null;
  return {
    Platform: { OS: "web" }, Pressable: Component, ScrollView: Component, StyleSheet: { create: <T,>(value: T) => value, absoluteFill: {} },
    Text: Component, useWindowDimensions: () => ({ width: 1440, height: 900 }), View: Component,
  };
});
vi.mock("lucide-react-native", () => {
  const Component = () => null;
  return Object.fromEntries([
    "Bookmark", "BookOpen", "CalendarDays", "ChevronLeft", "ChevronRight", "CircleCheck", "Clock6", "Clock9",
    "Clock12", "Compass", "Download", "Eye", "Feather", "Heart", "Hourglass", "Image", "Info", "Layers", "Lock",
    "MessageCircle", "Moon", "Mountain", "Pause", "Phone", "Play", "Radio", "RotateCcw", "Send", "Settings2",
    "Signature", "SkipForward", "Star", "Sticker", "Target", "Telescope", "UserRound",
  ].map((name) => [name, Component]));
});
vi.mock("react-native-svg", () => {
  const Component = () => null;
  return { default: Component, ...Object.fromEntries(["Circle", "Defs", "Ellipse", "Line", "LinearGradient", "Path", "RadialGradient", "Rect", "Stop", "Text", "TextPath"].map((name) => [name, Component])) };
});

import { buildReportModel } from "../components/workspace/ReportWorkspace";
import { progressPercentOf } from "../domain/profile";
import { createEmptyPersonalRecords, type PersonalRecordCollection, type PersonalVideoRecord } from "../domain/personalRecords";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { ALL_BOARD_INTRO_KEY, ALL_STORAGE_KEY, binMedian, buildAllTotals, clearAllTotals, mergeAll, scrubAll, stripLinks, writeAllTotals, type AllTotals } from "./allTotals";
import type { BilibiliItem, BilibiliSnapshot } from "./bilibili";
import type { PlatformDirectory } from "./contentWorkspace";
import type { FeedFilterEvent } from "./localCollector";
import { biliToRecords, buildPlatformTotals, PLATFORM_ADAPTERS, type PlatformAdapter } from "./platformTotals";
import { buildStoryData, isoDay, recordKey, termsOf, validTime, type StoryData } from "./storyData";

const zhCompare = new Intl.Collator("zh-Hans", { sensitivity: "base", numeric: true }).compare;
const tagKey = (s: string) => s.normalize("NFKC").replace(/^#+/u, "").replace(/\s+/gu, "").toLowerCase();
const nameKey = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

// 第三个平台：测试里现起的适配器（不在注册表里），只有喜欢和收藏、没有时间、话题在 topics 里（像笔记类平台）
const other: PlatformAdapter = {
  key: "other",
  toRecords: (raw) => raw as PersonalRecordCollection,
  lists: (_raw, records) => ({ watch: records.watch_history.length || null, liked: records.liked_videos.length, favorite: records.favorite_videos.length }),
};
const ADAPTERS = [...PLATFORM_ADAPTERS, other];

// ---- 合成的三平台记录（固定种子）：话题和作者有跨平台同名、有排名不同的同名，B站有分区（不算话题）、进度 ----
function synthetic(seed = 20261129, size = { douyin: 900, other: 260, bili: 520 }) {
  const random = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(list: readonly T[], skew = 1.6): T => list[Math.floor(random() ** skew * list.length)]!;
  const topics = ["城市散步", "咖啡", "徒步", "家常菜", "读书", "摄影", "露营", "健身", "猫", "手作", "旅行", "科普", "数码", "穿搭", "电影", "钢琴", "装修", "植物", "早餐", "编程",
    ...Array.from({ length: 160 }, (_, i) => `长尾话题${i}`)];
  const zones = ["单机游戏", "科普", "日常", "美食", "数码"];
  const authors = ["山野", "厨房日记", "知识区UP", "胶片老周", "城市漫游者", "用户12345678", ...Array.from({ length: 300 }, (_, i) => `作者${String.fromCharCode(0x4e00 + i)}${String.fromCharCode(0x4e10 + (i % 40))}`)];
  const at = (day: number, hour: number) => new Date(2026, 6, 1 + day, hour, Math.floor(random() * 60)).toISOString();
  const douyinVideo = (index: number, extra: Partial<PersonalVideoRecord>): PersonalVideoRecord => {
    const tags = Array.from({ length: Math.floor(random() * 4) }, () => pick(topics));
    return {
      id: `d${index}`, videoId: `v${index % 700}`, title: `视频 ${index} ${tags.slice(0, 1).map((t) => `#${t}`).join("")}`, author: pick(authors), occurredAt: null, url: `https://www.douyin.com/video/v${index % 700}`,
      coverUrl: `https://p3.douyinpic.com/${index}.jpg`,
      mediaType: random() < 0.75 ? "video" : random() < 0.9 ? "image" : "live", durationSeconds: random() < 0.97 ? Math.round(random() ** 2 * 900 * 100) / 100 : null,
      topics: tags, stats: random() < 0.95 ? { diggCount: Math.floor(random() ** 3 * 2_000_000) } : null, ...extra,
    };
  };
  const douyin: PersonalRecordCollection = {
    watch_history: Array.from({ length: size.douyin }, (_, i) => douyinVideo(i, { occurredAt: at(Math.floor(random() * 90), pick([8, 12, 21, 22, 23, 0, 1])), occurredAtSource: "platform_action", watchProgress: random() < 0.8 ? { percent: Math.floor(random() * 101) } : null })),
    liked_videos: Array.from({ length: Math.floor(size.douyin / 5) }, (_, i) => douyinVideo(i * 3, { occurredAtSource: random() < 0.05 ? "platform_action" : "unknown", occurredAt: at(Math.floor(random() * 90), 20) })),
    favorite_videos: Array.from({ length: Math.floor(size.douyin / 14) }, (_, i) => douyinVideo(i * 7, { occurredAtSource: "unknown" })),
  };
  const note = (index: number): PersonalVideoRecord => ({
    id: `o${index}`, videoId: `n${index}`, title: `笔记 ${index}`, author: pick(authors, 2), authorId: `u${index % 90}`, occurredAt: null, occurredAtSource: "unknown",
    url: `https://example.invalid/n${index}`, mediaType: random() < 0.25 ? "video" : "image",
    topics: random() < 0.85 ? Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(topics, 1.2)) : [], stats: random() < 0.9 ? { diggCount: Math.floor(random() * 900) } : null,
  });
  const favorites = Array.from({ length: size.other }, (_, i) => note(i));
  const otherRecords: PersonalRecordCollection = { watch_history: [], favorite_videos: favorites, liked_videos: [...favorites.slice(0, Math.floor(size.other / 4)).map((x) => ({ ...x, id: `l${x.id}` })), ...Array.from({ length: Math.floor(size.other / 2) }, (_, i) => note(5000 + i))] };
  const item = (index: number, extra: Partial<BilibiliItem>): BilibiliItem => ({
    platform: "bilibili", accountId: "default", key: `bilibili:BV${index}`, bvid: `BV${String(index).padStart(10, "0")}`, aid: null, title: `B站视频 ${index}`, author: pick(authors), authorId: null, cover: `https://i0.hdslb.com/${index}.jpg`,
    url: `https://www.bilibili.com/video/BV${index}`, durationSeconds: 30 + Math.floor(random() * 3600), publishedAt: null, watchedAt: null, progress: null, sources: [], folderIds: [],
    stats: { playCount: null, likeCount: Math.floor(random() ** 2 * 80_000), commentCount: null }, savedAt: null, category: random() < 0.9 ? pick(zones, 1.3) : null, ...extra,
  });
  const history = Array.from({ length: size.bili }, (_, i) => item(i, { sources: ["history"], watchedAt: at(Math.floor(random() * 120), pick([20, 21, 22, 23, 9])), progress: Math.floor(random() * 1800), completed: random() < 0.3 }));
  const items = [...history.slice(0, 60).map((x) => ({ ...x, sources: ["history", "favorite"], folderIds: ["2"] })), ...history.slice(60), ...Array.from({ length: 70 }, (_, i) => item(90_000 + i, { sources: ["favorite"], folderIds: ["2"] }))];
  const bilibili: BilibiliSnapshot = { schemaVersion: 1, platform: "bilibili", account: { platform: "bilibili", accountId: "default", mid: "1", uname: "我", avatar: "https://i0.hdslb.com/face.jpg", isLogin: true }, fetchedAt: "2026-11-19T10:00:00.000Z", folders: [{ id: "1", title: "默认收藏夹", mediaCount: 0, isDefault: true }, { id: "2", title: "想看", mediaCount: 130, isDefault: false }], items };
  return { douyin, other: otherRecords, bilibili };
}
type Input = ReturnType<typeof synthetic>;
const account = { id: "default", uid: "1", nickname: "我", avatar: null, note: null, loggedIn: true, lastSyncedAt: "2026-11-20T00:00:00.000Z" };
const directory: PlatformDirectory = { douyin: { activeId: "default", accounts: [account] }, bilibili: { activeId: "default", accounts: [account] }, kuaishou: { activeId: "default", accounts: [account] } };
const v1Of = (records: PersonalRecordCollection): StoryData => buildStoryData(buildReportModel(records, [], null, []), { records, chatMessages: [], chatConversations: [], source: "collector", updatedAt: "2026-11-20T10:00:00+08:00", warnings: [] });
const allOf = (input: Input, only?: "douyin", story = v1Of(input.douyin)) =>
  buildAllTotals({ story, feeds: only ? { douyin: input.douyin } : { douyin: input.douyin, bilibili: input.bilibili, other: input.other }, directory }, ADAPTERS);

// ---- 真值：直接从各平台的原始记录数（不经过切片、底稿） ----
type Rows = Array<{ record: PersonalVideoRecord; type: keyof PersonalRecordCollection }>;
const rowsOf = (r: PersonalRecordCollection): Rows => (["watch_history", "liked_videos", "favorite_videos"] as const).flatMap((type) => r[type].map((record) => ({ record, type })));
function truth(input: Input, only?: "douyin") {
  const platforms: Array<[string, PersonalRecordCollection]> = only ? [["douyin", input.douyin]] : [["douyin", input.douyin], ["bilibili", biliToRecords(input.bilibili)], ["other", input.other]];
  const reliable = (record: PersonalVideoRecord) => validTime(record.occurredAt) !== null && record.occurredAtSource !== "unknown";
  const hours = Array.from({ length: 24 }, () => 0);
  const days = new Map<string, number>();
  const tags = new Map<string, { count: number; best: number; name: string }>();
  const workTags = new Map<string, Set<string>>();
  const progress = { done: 0, mid: 0, shallow: 0 };
  const durations: number[] = [];
  let kept = 0, both = 0, watched = 0;
  for (const [platform, records] of platforms) {
    for (const { record, type } of rowsOf(records)) {
      if (!reliable(record)) continue;
      const time = validTime(record.occurredAt)!;
      if (type === "watch_history") hours[new Date(time).getHours()]! += 1;
      days.set(isoDay(time), (days.get(isoDay(time)) ?? 0) + 1);
    }
    for (const { record } of rowsOf(records)) if (typeof record.durationSeconds === "number" && Number.isFinite(record.durationSeconds) && record.durationSeconds >= 0) durations.push(record.durationSeconds);
    for (const record of records.watch_history) { const p = progressPercentOf(record); if (p === null) continue; if (p >= 90) progress.done += 1; else if (p >= 30) progress.mid += 1; else progress.shallow += 1; }
    const ids = (list: PersonalVideoRecord[]) => new Set(list.map((r) => r.videoId).filter((id): id is string => Boolean(id)));
    const L = ids(records.liked_videos), F = ids(records.favorite_videos), W = ids(records.watch_history);
    const pairBoth = [...L].filter((id) => F.has(id)).length;
    kept += records.liked_videos.length + records.favorite_videos.length - pairBoth;
    if (platform !== "bilibili") both += pairBoth;
    watched += [...W].filter((id) => L.has(id) || F.has(id)).length;
    // 话题按作品：B站不带话题（分区不算），别的平台认 termsOf（话题 + 标题 #话题）
    const own = new Map<string, { count: number; name: string }>();
    for (const { record } of rowsOf(records)) {
      const work = `${platform}:${recordKey(record)}`;
      const terms = platform === "bilibili" ? [] : termsOf(record);
      for (const raw of terms) {
        const name = String(raw).replace(/^#+/u, "").trim(), key = tagKey(name);
        if (!key) continue;
        const set = workTags.get(work) ?? new Set<string>();
        if (set.has(key)) continue;
        set.add(key); workTags.set(work, set);
        const e = own.get(key) ?? { count: 0, name };
        e.count += 1; own.set(key, e);
      }
    }
    for (const [key, e] of own) { const m = tags.get(key) ?? { count: 0, best: 0, name: e.name }; m.count += e.count; if (e.count > m.best) { m.best = e.count; m.name = e.name; } tags.set(key, m); }
  }
  const order = [...tags].sort((a, b) => b[1].count - a[1].count || zhCompare(a[1].name, b[1].name));
  const tagged = workTags.size;
  let halfAt: number | null = null;
  const covered = new Set<string>();
  const worksOf = new Map<string, string[]>();
  for (const [work, keys] of workTags) for (const key of keys) worksOf.set(key, [...(worksOf.get(key) ?? []), work]);
  for (let i = 0; i < order.length; i += 1) { for (const w of worksOf.get(order[i]![0]) ?? []) covered.add(w); if (covered.size * 2 >= tagged) { halfAt = i + 1; break; } }
  const top = Math.max(...hours);
  const dayList = [...days].sort((a, b) => a[0].localeCompare(b[0]));
  const sorted = durations.slice().sort((a, b) => a - b);
  return {
    hours, peakHour: top > 0 ? hours.indexOf(top) : null, days: dayList, tagged, halfAt, topicsCount: tags.size,
    topTopics: order.slice(0, 30).map(([key, e]) => ({ key, count: e.count })), progress, kept, both, watched,
    durationMedian: sorted[Math.floor((sorted.length - 1) / 2)] ?? null, durationKnown: sorted.length,
  };
}

describe("ALL across platforms", () => {
  const input = synthetic();
  const story = v1Of(input.douyin);
  const totals = buildPlatformTotals({ story, feeds: { douyin: input.douyin, bilibili: input.bilibili, other: input.other }, directory }, ADAPTERS);
  const ALL = mergeAll(totals);
  const P = totals.platforms;
  const t = truth(input);

  it("adds counts straight up, with no cross-platform dedupe", () => {
    expect(ALL.events).toBe(P.douyin!.events + P.bilibili!.events + P.other!.events);
    expect(ALL.works).toBe(P.douyin!.unique + P.bilibili!.unique + P.other!.unique);
    expect(ALL.lists).toEqual({ watch: P.douyin!.lists.watch! + P.bilibili!.lists.watch!, liked: P.douyin!.lists.liked! + P.other!.lists.liked!, favorite: P.douyin!.lists.favorite! + P.other!.lists.favorite! + P.bilibili!.lists.favorite!, chat: 0 });
    // 留下：喜欢或收藏（平台里同一作品只算一次）；两样都有的只在喜欢、收藏两份都有的平台里数（B站没有喜欢这一类）
    expect(ALL.kept).toEqual({ any: t.kept, both: t.both, watched: t.watched });
    expect(ALL.empty).toBe(false);
  });

  it("adds the clock and the calendar", () => {
    expect(ALL.hours).toEqual(t.hours);
    expect(ALL.peakHour).toBe(t.peakHour);
    expect(ALL.days).toEqual(t.days);
    expect(ALL.activeDays).toBe(t.days.length);
    expect(sum(ALL.days!.map((d) => d[1]))).toBe(ALL.timed);
    expect(ALL.range).toEqual([t.days[0]![0], t.days[t.days.length - 1]![0]]);
    const busiest = t.days.slice().sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]!;
    expect([ALL.peakDay, ALL.peakDayCount]).toEqual(busiest);
  });

  it("merges topics by name and counts them by works, without the video categories", () => {
    expect(ALL.topics!.tagged).toBe(t.tagged);
    expect(ALL.topics!.count).toBe(t.topicsCount);
    expect(ALL.topics!.top.map((x) => x.name)).not.toContain("单机游戏");
    const sure = ALL.topics!.sure;
    expect(sure).toBeGreaterThanOrEqual(5);
    expect(ALL.topics!.top.slice(0, sure).map((x) => ({ key: tagKey(x.name), count: x.count }))).toEqual(t.topTopics.slice(0, sure));
    // 「几个占一半」：几个来源时可能是估计（被标进 approx），和逐个作品数出来的真值差不远
    expect(t.halfAt).not.toBeNull();
    if (ALL.approx.includes("topics.halfAt")) expect(Math.abs(ALL.topics!.halfAt! - t.halfAt!)).toBeLessThanOrEqual(Math.max(2, Math.ceil(t.halfAt! * 0.15)));
    else expect(ALL.topics!.halfAt).toBe(t.halfAt);
    expect(ALL.approx.filter((x) => x !== "topics.halfAt")).toEqual([]);
  });

  it("merges forms, lengths, progress from counts", () => {
    expect(ALL.media!.known).toBe(sum(Object.values(P).map((s) => (s.merge?.media ? s.merge.media.video + s.merge.media.image + s.merge.media.live : 0))));
    expect(sum(ALL.media!.bands.map((b) => b.share))).toBeCloseTo(1, 9);
    expect(ALL.durations!.known).toBe(t.durationKnown);
    // 几个来源合起来的中位数取中位那一格的正中：差不过半格
    const width = t.durationMedian! < 120 ? 1 : t.durationMedian! < 600 ? 5 : t.durationMedian! < 1800 ? 30 : 60;
    expect(Math.abs(ALL.durations!.median! - t.durationMedian!)).toBeLessThanOrEqual(width / 2 + 1e-9);
    expect(ALL.progress!.counts).toEqual(t.progress);
    expect(ALL.progress!.sampled).toBe(t.progress.done + t.progress.mid + t.progress.shallow);
  });

  it("signs with the same numbers the page shows", () => {
    const b = ALL.sign.basis!;
    expect(ALL.sign.title).toBe(totals.profile.title);
    expect(b.peakHour).toBe(ALL.peakHour);
    expect(b.topicsCount).toBe(ALL.topics!.count);
    expect(b.topTopic).toEqual(ALL.topics!.top[0]);
    expect(b.done).toBeCloseTo(ALL.progress!.done, 12);
    expect(b.media!.map((x) => x.share)).toEqual(ALL.media!.bands.map((x) => x.share));
    expect(b.durations!.map((x) => x.share)).toEqual(ALL.durations!.bands.map((x) => x.share));
    expect([b.liked, b.favorite, b.unique]).toEqual([ALL.lists.liked, ALL.lists.favorite, ALL.works]);
  });

  it("merges creators by name across platforms, keeping default nicknames apart", () => {
    expect(ALL.creators!.count).toBe(P.douyin!.merge!.creators!.people + P.bilibili!.merge!.creators!.people + P.other!.merge!.creators!.people - totals.cross.sameCreators);
    const keys = ALL.creators!.top.map((x) => nameKey(x.name));
    expect(new Set(keys).size).toBe(keys.length);
    // 「山野」三个平台都有：合起来的作品数就是三边各自的作品数相加
    const own = (k: string) => P[k]!.merge!.creators!.top.find((x) => x.name === "山野")?.count ?? P[k]!.merge!.creators!.more.find((x) => x.name === "山野")?.count ?? 0;
    const shan = ALL.creators!.top.find((x) => x.name === "山野");
    if (shan) expect(shan.count).toBe(own("douyin") + own("bilibili") + own("other"));
  });

  it("takes the latest sync of any platform and round-robins the recent cards, kept first", () => {
    expect(ALL.syncedAt).toBe("2026-11-20T00:00:00.000Z");
    expect(ALL.recent.length).toBe(8);
    const kinds = ALL.recent.map((card) => card.kind);
    expect(kinds.indexOf("watch") === -1 || kinds.slice(kinds.indexOf("watch")).every((kind) => kind === "watch")).toBe(true);
  });

  it("counts the feed extension on every site together", () => {
    const events: FeedFilterEvent[] = [
      { t: Date.parse("2026-11-01T08:00:00Z"), id: "1", desc: "", author: "", matched: [], action: "hidden" },
      { t: Date.parse("2026-11-02T08:00:00Z"), id: "2", desc: "", author: "", matched: [], action: "inserted", site: "bilibili" },
      { t: Date.parse("2026-11-03T08:00:00Z"), id: "3", desc: "", author: "", matched: [], action: "observed" },
    ];
    const withFeed = buildAllTotals({ story, feeds: { douyin: input.douyin }, feedEvents: events });
    expect(withFeed.feed).toEqual({ hidden: 1, inserted: 1, range: [isoDay(events[0]!.t), isoDay(events[1]!.t)] });
    expect(ALL.feed).toBeNull();
  });
});

describe("ALL with a single platform", () => {
  const input = synthetic();
  const one = v1Of(input.douyin);
  const solo = allOf(input, "douyin", one);
  const t1 = truth(input, "douyin");

  it("matches the douyin report exactly", () => {
    expect(solo.approx).toEqual([]);
    expect(solo.events).toBe(one.counts.events);
    expect(solo.works).toBe(one.unique);
    expect(solo.lists).toEqual({ watch: one.counts.watch, liked: one.counts.liked, favorite: one.counts.favorite, chat: one.counts.chat });
    const x = one.intersection;
    expect(solo.kept).toEqual({ any: one.counts.liked + one.counts.favorite - x.likedFavorite, both: x.likedFavorite, watched: x.watchLiked + x.watchFavorite - x.allThree });
    expect(solo.hours).toEqual(one.hours);
    expect(solo.days).toEqual(one.days);
    expect(solo.activeDays).toBe(one.activeDays);
    expect(solo.range).toEqual(one.range);
    expect(solo.peakDay).toBe(one.peakDay);
    expect(solo.topics!.halfAt).toBe(t1.halfAt);
    expect(solo.topics!.top.map((x) => ({ key: tagKey(x.name), count: x.count }))).toEqual(t1.topTopics.slice(0, solo.topics!.top.length));
    expect(solo.topics!.sure).toBe(solo.topics!.top.length);
    expect(solo.topics!.count).toBe(one.topicsCount);
    expect(solo.creators!.count).toBe(one.creatorsCount);
    expect(solo.durations!.median).toBe(one.length.medianDuration);
    expect(solo.heat!.median).toBe(one.heat!.median);
    expect(solo.heat!.hottest).toEqual(one.heat!.hottest);
    expect(solo.progress!.done).toBeCloseTo(one.progress!.done, 12);
    expect(solo.peakHour).toBe(one.peakHour);
    expect(solo.latest).toBe(one.latest);
    expect(solo.longestRun).toEqual(one.longestRun);
    expect(solo.year).toBe(one.year);
    expect(solo.sign.title).toBe(one.profile.title);
    expect(solo.sign.name).toBe(one.profile.name);
    expect(solo.recent.map((card) => card.title)).toEqual(one.recent.map((card) => card.title));
  });

  it("is just as exact when only bilibili has content", () => {
    const bili = buildAllTotals({ story: v1Of(createEmptyPersonalRecords()), feeds: { douyin: createEmptyPersonalRecords(), bilibili: input.bilibili } });
    const records = biliToRecords(input.bilibili);
    expect(bili.events).toBe(records.watch_history.length + records.favorite_videos.length);
    expect(bili.lists).toEqual({ watch: records.watch_history.length, liked: null, favorite: records.favorite_videos.length, chat: null });
    expect(bili.kept.both).toBeNull();
    expect(bili.topics).toBeNull();
    expect(bili.chat).toBeNull();
    expect(bili.approx).toEqual([]);
    expect(bili.syncedAt).toBe("2026-11-19T10:00:00.000Z");
    expect(bili.year).toBe(2026);
  });
});

// 只连抖音时，年度回顾、仪表台的落款要和内容年志、海报一字不差。抖音报告的话题口径是「出现次数占所有话题出现次数」、
// 话题数是记录 topics 原样去重；合计的话题榜按作品、规范化。真实视频一条常带好几个话题，两种口径会把落款推到不同的词上
describe("douyin alone signs exactly like the douyin report", () => {
  const video = (i: number, extra: Partial<PersonalVideoRecord>): PersonalVideoRecord => ({
    id: `w${i}`, videoId: `v${i}`, title: `t${i}`, author: `a${i % 7}`, url: null, mediaType: "video", durationSeconds: 120,
    occurredAt: new Date(2026, 5, 1 + (i % 28), 21, i % 60).toISOString(), occurredAtSource: "platform_action", ...extra,
  });
  const cases: Array<[string, PersonalRecordCollection]> = [
    // 一条带十个话题：抖音报告「猫」只占一成（四面八方），按作品是十成（同一题）
    ["many topics on one video", { ...createEmptyPersonalRecords(), watch_history: Array.from({ length: 100 }, (_, i) => video(i, { topics: ["猫", ...Array.from({ length: 9 }, (_, j) => `t${i}-${j}`)] })) }],
    // 只有标题里的 #话题：抖音报告的话题数是 0
    ["hashtags only in titles", { ...createEmptyPersonalRecords(), watch_history: Array.from({ length: 60 }, (_, i) => video(i, { title: `日常 #旅行${i % 40} #Vlog`, topics: [] })) }],
    // 大小写变体：抖音报告当成三个话题，合计并成一个
    ["case variants", { ...createEmptyPersonalRecords(), watch_history: Array.from({ length: 40 }, (_, i) => video(i, { title: `日常 #Vlog #旅行${i % 5}`, topics: i % 2 ? ["vlog"] : ["VLOG", "猫"] })) }],
  ];
  for (const [name, records] of cases) {
    it(name, () => {
      const v1 = v1Of(records);
      const all = buildAllTotals({ story: v1, feeds: { douyin: records } });
      const { basis, ...profile } = all.sign;
      expect(profile).toEqual(v1.profile);
      expect(basis!.topTopic).toEqual(v1.topTopic ? { name: v1.topTopic.name, count: v1.topTopic.count, share: v1.topTopic.share } : null);
      expect(basis!.topicsCount).toBe(v1.topicsCount);
      expect(basis!.peakHour).toBe(v1.peakHour);
      expect(basis!.media).toEqual(v1.media);
      expect(basis!.durations).toEqual(v1.durations);
      expect(basis!.done).toBe(v1.progress?.done ?? null);
      expect([basis!.liked, basis!.favorite, basis!.unique]).toEqual([v1.counts.liked, v1.counts.favorite, v1.unique]);
      // 话题数报抖音报告的数；只有标题里的 #话题、或者大小写并起来以后榜上列得比它多，就不少于列出来的
      if (name === "many topics on one video") expect(all.topics!.count).toBe(v1.topicsCount);
      expect(all.topics!.count).toBeGreaterThanOrEqual(Math.max(v1.topicsCount, all.topics!.top.length));
    });
  }

  it("keeps the douyin topic reading when the other platforms bring no topics", () => {
    const records = cases[0]![1];
    const v1 = v1Of(records);
    const bili = synthetic(11, { douyin: 0, other: 0, bili: 40 }).bilibili;
    // 和抖音一样都是两分钟的片子：只看话题这一格
    bili.items = bili.items.map((item) => ({ ...item, durationSeconds: 120 }));
    const all = buildAllTotals({ story: v1, feeds: { douyin: records, bilibili: bili } });
    expect(all.sign.basis!.topTopic).toEqual({ name: v1.topTopic!.name, count: v1.topTopic!.count, share: v1.topTopic!.share });
    expect(all.sign.basis!.topicsCount).toBe(v1.topicsCount);
    expect(all.topics!.count).toBe(v1.topicsCount);
    // 「看的是什么」这一格还是四面八方：B站只多了看过的条数，没带话题
    expect(all.sign.title.split(" · ")[1]).toBe(v1.profile.title.split(" · ")[1]);
  });
});

describe("lists that were not picked for reading", () => {
  it("are null, not 0, when nothing of that kind is at hand", () => {
    const records = { ...createEmptyPersonalRecords(), watch_history: synthetic(5, { douyin: 30, other: 0, bili: 0 }).douyin.watch_history };
    const v1 = v1Of(records);
    const all = buildAllTotals({ story: v1, feeds: { douyin: records }, unread: { douyin: ["liked", "favorite"] } });
    expect(all.lists).toEqual({ watch: 30, liked: null, favorite: null, chat: v1.counts.chat });
    expect(all.kept).toEqual({ any: null, both: null, watched: null });
    // 设置里没勾、可手上有（以前读过）：照数
    const kept = buildAllTotals({ story: v1, feeds: { douyin: records }, unread: { douyin: ["watch"] } });
    expect(kept.lists.watch).toBe(30);
    expect(kept.lists.liked).toBe(0);
    expect(kept.kept).toEqual({ any: 0, both: 0, watched: 0 });
  });
});

describe("privacy", () => {
  const input = synthetic(9, { douyin: 200, other: 40, bili: 80 });
  const base = allOf(input);
  const all: AllTotals = {
    ...base,
    sign: { ...base.sign, basis: { ...base.sign.basis!, topTopic: { name: `#${base.topics!.top[1]!.name.toUpperCase()}`, count: 3, share: 0.1 } } },
    chat: {
      messages: 40, friend: 30, conversations: 2, callSeconds: 0, forms: [{ code: "share", label: "分享", count: 4, share: 0.1 }],
      top: [{ name: "小满", kind: "friend", avatarUrl: null, messageCount: 20, ownMessageCount: 9 }],
      share: { title: "转来的那条", author: "阿杰", coverUrl: null, url: null },
      words: { total: 30, sampled: 20, distinct: 5, top: [{ name: "晚安", count: 6, share: 0.3 }], coverage: 0.3, halfAt: 1 } as AllTotals["chat"] extends infer C ? C extends { words: infer W } ? W : never : never,
      sharedWords: { total: 4, sampled: 4, distinct: 1, top: [{ name: base.topics!.top[0]!.name, count: 4, share: 1 }], coverage: 1, halfAt: 1 } as never,
      contrast: { both: [base.topics!.top[0]!.name], sharedOnly: ["私房菜"], likedOnly: [] },
    },
  };
  const masked = scrubAll(all);

  it("leaves no creator, title, conversation, chat word or topic behind", () => {
    const secrets = [
      ...all.topics!.top.map((x) => x.name), ...all.creators!.top.map((x) => x.name),
      ...all.recent.flatMap((card) => [card.title, card.author ?? ""]), all.heat!.hottest!.title, "小满", "转来的那条", "阿杰", "晚安", "私房菜",
    ].filter((name) => name.length >= 2);
    const text = JSON.stringify(masked);
    for (const secret of secrets) expect(text).not.toContain(`"${secret}"`);
    // 数字、落款的词不动
    expect(masked.events).toBe(all.events);
    expect(masked.topics!.top.map((x) => x.count)).toEqual(all.topics!.top.map((x) => x.count));
    expect([masked.sign.title, masked.sign.name, masked.sign.reading]).toEqual([all.sign.title, all.sign.name, all.sign.reading]);
    expect(all.topics!.top[0]!.name).not.toMatch(/^话题 /u);
  });

  it("gives the same name the same stand-in everywhere, the way the pages compare topics", () => {
    expect(masked.topics!.top[0]!.name).toBe("话题 1");
    expect(new Set(masked.topics!.top.map((x) => x.name)).size).toBe(masked.topics!.top.length);
    // 落款依据的榜首写成「#大写」也认得出是榜上第二个
    expect(masked.sign.basis!.topTopic!.name).toBe(masked.topics!.top[1]!.name);
    expect(masked.chat!.sharedWords!.top[0]!.name).toBe(masked.topics!.top[0]!.name);
    expect(masked.chat!.contrast!.both[0]).toBe(masked.topics!.top[0]!.name);
    expect(masked.chat!.words!.top[0]!.name).toBe("词 1");
    expect(masked.chat!.top[0]!.name).toBe("会话 1");
    // 同一位作者在作者榜和最近几条里是同一个占位
    const author = all.recent.find((card) => card.author && all.creators!.top.some((x) => x.name === card.author));
    if (author) expect(masked.recent[all.recent.indexOf(author)]!.author).toBe(masked.creators!.top[all.creators!.top.findIndex((x) => x.name === author.author)]!.name);
    // 原合计没被改动
    expect(all.chat!.top[0]!.name).toBe("小满");
  });

  it("is written next to the totals, so the pages switch without working it out themselves", () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) } as unknown as Storage;
    writeAllTotals(all, storage);
    const stored = JSON.parse(map.get(ALL_STORAGE_KEY)!);
    expect(stored.masked).toEqual(scrubAll(stripLinks(all)));
    expect(JSON.stringify(stored.masked)).not.toContain("小满");
  });

  // 两张页面用 story-all-bridge.js：隐私开着时拿快照里的 masked；没有 masked（顶层打开的演示）就用它自己的 scrub，规则和占位号都得和 scrubAll 一样
  function loadBridge(search: string, storage: Storage) {
    const source = readFileSync(path.join(__dirname, "../../prototype/story-all-bridge.js"), "utf8");
    const context: Record<string, unknown> = { URLSearchParams, Map, JSON, console, localStorage: storage, location: { search, origin: "http://app.test" }, addEventListener: () => undefined };
    context.window = context;
    context.parent = context;
    vm.runInNewContext(source, context);
    return context.AllBridge as { scrub: (all: AllTotals) => AllTotals; data: () => AllTotals | null };
  }
  const memory = () => {
    const map = new Map<string, string>();
    return { map, storage: { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) } as unknown as Storage };
  };

  it("the pages' own fallback scrub matches scrubAll name for name", () => {
    const clean = stripLinks(all);
    expect(loadBridge("", memory().storage).scrub(clean)).toEqual(scrubAll(clean));
  });

  it("the pages show the stored masked copy when privacy is on, the totals as they are when off", () => {
    const { map, storage } = memory();
    writeAllTotals(all, storage);
    const stored = JSON.parse(map.get(ALL_STORAGE_KEY)!);
    expect(loadBridge("?privacy=1", storage).data()).toEqual(stored.masked);
    expect(loadBridge("", storage).data()).toEqual(stored.all);
  });

  it("forgetting the totals also forgets that the board already played its opening", () => {
    const { map, storage } = memory();
    writeAllTotals(all, storage);
    map.set(ALL_BOARD_INTRO_KEY, "live|x");
    clearAllTotals(storage);
    expect(map.has(ALL_STORAGE_KEY)).toBe(false);
    expect(map.has(ALL_BOARD_INTRO_KEY)).toBe(false);
  });
});

describe("0 and null", () => {
  const empty = createEmptyPersonalRecords();
  const v1 = v1Of(empty);

  it("is empty with nothing read, and every block that has no sample is null", () => {
    const all = buildAllTotals({ story: v1, feeds: { douyin: empty } });
    expect(all).toMatchObject({ empty: true, events: 0, works: 0, timed: 0, activeDays: 0, peakDayCount: 0, recent: [], approx: [] });
    expect(all.lists).toEqual({ watch: null, liked: null, favorite: null, chat: null });
    expect(all.kept).toEqual({ any: null, both: null, watched: null });
    for (const key of ["range", "hours", "peakHour", "days", "peakDay", "latest", "longestRun", "topics", "creators", "media", "durations", "heat", "progress", "chat", "feed"] as const) expect(all[key]).toBeNull();
  });

  it("keeps a list that was read but is empty at 0, and one that does not exist at null", () => {
    const bili: BilibiliSnapshot = {
      schemaVersion: 1, platform: "bilibili", account: null, fetchedAt: "2026-11-19T10:00:00.000Z", folders: [{ id: "1", title: "默认收藏夹", mediaCount: 0, isDefault: true }],
      items: [{ platform: "bilibili", accountId: "default", key: "k", bvid: "BV1", aid: null, title: "t", author: null, authorId: null, cover: null, url: "u", durationSeconds: null, publishedAt: null, watchedAt: null, progress: null, sources: ["history"], folderIds: [], stats: { playCount: null, likeCount: null, commentCount: null }, savedAt: null }],
    };
    const all = buildAllTotals({ story: v1, feeds: { douyin: empty, bilibili: bili } });
    // 收藏夹同步过、一条没有：0；喜欢这一类没有：null；私信没读过：null
    expect(all.lists).toEqual({ watch: 1, liked: null, favorite: 0, chat: null });
    expect(all.kept).toEqual({ any: 0, both: null, watched: 0 });
    // 没有时长、热度、进度、作者：整块 null，不是 0
    expect([all.durations, all.heat, all.progress, all.creators, all.hours]).toEqual([null, null, null, null, null]);
    expect(all.media).toEqual({ bands: [{ label: "视频", count: 1, share: 1 }, { label: "图文", count: 0, share: 0 }, { label: "直播", count: 0, share: 0 }], known: 1 });
  });
});

describe("a platform nobody has heard of", () => {
  it("adds in without any change to the merge", () => {
    const input = synthetic();
    const story = v1Of(input.douyin);
    const base = buildAllTotals({ story, feeds: { douyin: input.douyin, bilibili: input.bilibili } });
    // 话题、作者都和别的平台不同名
    const fresh: PersonalRecordCollection = {
      ...input.other,
      liked_videos: input.other.liked_videos.map((r) => ({ ...r, author: r.author ? `新${r.author}` : null, authorId: r.authorId ? `new-${r.authorId}` : null, topics: (r.topics ?? []).map((x) => `新${x}`) })),
      favorite_videos: input.other.favorite_videos.map((r) => ({ ...r, author: r.author ? `新${r.author}` : null, authorId: r.authorId ? `new-${r.authorId}` : null, topics: (r.topics ?? []).map((x) => `新${x}`) })),
    };
    const fourth: PlatformAdapter = { ...other, key: "youtube" };
    const source = { story, feeds: { douyin: input.douyin, bilibili: input.bilibili, youtube: fresh } };
    const totals = buildPlatformTotals(source, [...PLATFORM_ADAPTERS, fourth]);
    const all = buildAllTotals(source, [...PLATFORM_ADAPTERS, fourth]);
    const extra = totals.platforms.youtube!;
    expect(all.events).toBe(base.events + extra.events);
    expect(all.lists.liked).toBe(base.lists.liked! + extra.lists.liked!);
    expect(all.kept.any).toBe(base.kept.any! + extra.merge!.kept.any!);
    expect(all.topics!.count).toBe(base.topics!.count + extra.merge!.tags!.keys);
    expect(all.creators!.count).toBe(base.creators!.count + extra.merge!.creators!.people);
    expect(all.media!.known).toBe(base.media!.known + extra.events);
    // 没注册的平台给了数据也不算
    expect(buildAllTotals(source).events).toBe(base.events);
  });
});

describe("bad data", () => {
  it("never throws and never falls over on broken snapshots, directories or feed events", () => {
    const input = synthetic(5, { douyin: 60, other: 10, bili: 40 });
    const story = v1Of(input.douyin);
    let seed = 99;
    const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const junk = () => [null, undefined, 0, -1, NaN, Infinity, "x", [], {}, [null], [[1]], { a: 1 }, true, "2026-99-99"];
    const paths: string[][] = [];
    const walk = (value: unknown, at: string[]) => { if (at.length > 4) return; paths.push(at); if (value && typeof value === "object") for (const [k, v] of Object.entries(value).slice(0, 14)) walk(v, [...at, k]); };
    const base = { bilibili: input.bilibili, directory, events: [{ t: 1, id: "1", desc: "", author: "", matched: [], action: "hidden" }] };
    walk(base, []);
    for (let round = 0; round < 300; round += 1) {
      const copy = JSON.parse(JSON.stringify(base));
      for (let n = 0; n < 4; n += 1) {
        const at = paths[Math.floor(random() * paths.length)]!;
        if (!at.length) continue;
        const parent = at.slice(0, -1).reduce((o: any, k) => (o == null ? o : o[k]), copy);
        if (parent && typeof parent === "object") { const pool = junk(); parent[at[at.length - 1]!] = pool[Math.floor(random() * pool.length)]; }
      }
      let all: AllTotals | undefined;
      expect(() => { all = buildAllTotals({ story, feeds: { douyin: input.douyin, bilibili: copy.bilibili }, directory: copy.directory, feedEvents: copy.events }); }).not.toThrow();
      expect(all!.approx).not.toContain("error");
      expect(JSON.stringify(all)).not.toMatch(/NaN|Infinity/u);
    }
    for (const raw of [null, {}, [], "x", 3, { watch_history: "x" }, { watch_history: [null, 3, "x"] }]) {
      const all = buildAllTotals({ story, feeds: { douyin: raw, bilibili: raw } });
      expect(all.approx).not.toContain("error");
    }
  });

  it("falls back to an empty total instead of throwing when the merge itself breaks", () => {
    const story = v1Of(createEmptyPersonalRecords());
    const broken: PlatformAdapter = { key: "broken", toRecords: () => { throw new Error("boom"); }, lists: () => ({ watch: null, liked: null, favorite: null }) };
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const all = buildAllTotals({ story, feeds: { broken: {} } }, [broken]);
    spy.mockRestore();
    expect(all).toMatchObject({ empty: true, events: 0, approx: ["error"], sign: { title: story.profile.title } });
  });
});

describe("binMedian", () => {
  it("takes the middle of the lower-median bin", () => {
    expect(binMedian([])).toBeNull();
    expect(binMedian([[10, 1, 3]])).toBe(10.5);
    expect(binMedian([[600, 30, 1], [30, 1, 2]])).toBe(30.5);
  });
});

describe("storage", () => {
  const memory = () => {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), map } as unknown as Storage & { map: Map<string, string> };
  };
  const input = synthetic(3, { douyin: 120, other: 20, bili: 60 });
  const all = allOf(input);

  it("writes {version, generatedAt, all} without any link, cover or avatar", () => {
    const storage = memory();
    expect(JSON.stringify(all)).toMatch(/"url"|"coverUrl"/u);
    expect(writeAllTotals(all, storage)).toBe(true);
    const stored = JSON.parse(storage.getItem(ALL_STORAGE_KEY)!);
    expect(stored).toMatchObject({ version: 1, all: { events: all.events } });
    expect(typeof stored.generatedAt).toBe("string");
    const text = JSON.stringify(stored.all);
    expect(text).not.toMatch(/"(url|coverUrl|avatarUrl)"/u);
    expect(text).not.toMatch(/https?:\/\//u);
    expect(stored.all.recent[0]).toEqual({ title: all.recent[0]!.title, author: all.recent[0]!.author, kind: all.recent[0]!.kind });
  });

  it("does not rewrite the same numbers (so the pages do not reload for nothing), and clears", () => {
    const storage = memory();
    writeAllTotals(all, storage);
    const first = storage.getItem(ALL_STORAGE_KEY);
    expect(writeAllTotals({ ...all, generatedAt: "2030-01-01T00:00:00.000Z" }, storage)).toBe(false);
    expect(storage.getItem(ALL_STORAGE_KEY)).toBe(first);
    expect(writeAllTotals({ ...all, events: all.events + 1 }, storage)).toBe(true);
    clearAllTotals(storage);
    expect(storage.getItem(ALL_STORAGE_KEY)).toBeNull();
    // 存储不可用：不抛
    const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } } as unknown as Storage;
    expect(writeAllTotals(all, throwing)).toBe(false);
    expect(() => clearAllTotals(throwing)).not.toThrow();
    expect(stripLinks({ a: [{ url: "x", coverUrl: "y", b: { avatarUrl: "z", c: 1 } }] })).toEqual({ a: [{ b: { c: 1 } }] });
  });
  it("omits chat in AllTotals when chat is marked unread and has zero messages", () => {
    const input = synthetic(11, { douyin: 40, other: 0, bili: 10 });
    const story = v1Of(input.douyin);
    expect(story.counts.chat).toBe(0);
    const all = buildAllTotals({ story, feeds: { douyin: input.douyin, bilibili: input.bilibili }, unread: { douyin: ["chat"] }, directory });
    expect(all.lists.chat).toBeNull();
    expect(all.chat).toBeNull();
  });
});

describe("cost at real scale", () => {
  it("totals a 15k-record, 15k-topic douyin snapshot plus a platform quickly", () => {
    const big = synthetic(7, { douyin: 15_000, other: 10, bili: 400 });
    // 真实量级：一万五千个不同的作品，话题极分散（大多数话题只出现一次）
    big.douyin.watch_history.forEach((record, index) => { record.videoId = `big${index}`; record.url = null; record.topics = [...(record.topics ?? []), `散话题${index}`]; });
    const story = v1Of(big.douyin);
    const started = performance.now();
    const all = buildAllTotals({ story, feeds: { douyin: big.douyin, bilibili: big.bilibili }, directory });
    const took = performance.now() - started;
    expect(all.topics!.count).toBeGreaterThan(15_000);
    expect(Buffer.byteLength(JSON.stringify(stripLinks(all)), "utf8")).toBeLessThan(40_000);
    // 打开「全部」时一次性的；读取中不重算。这里放宽到 400ms，CI 和 nice 下也稳
    expect(took).toBeLessThan(400);
    console.log(`[all totals cost] ${Math.round(took)}ms for ${all.events} records, ${all.topics!.count} topics`);
  });
});
