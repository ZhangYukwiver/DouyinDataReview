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
import { createEmptyPersonalRecords, type PersonalRecordCollection, type PersonalVideoRecord } from "../domain/personalRecords";
import type { BilibiliItem, BilibiliSnapshot } from "./bilibili";
import type { PlatformAccount, PlatformDirectory } from "./contentWorkspace";
import type { KuaishouSnapshot, KuaishouSnapshotItem } from "./kuaishou";
import type { FeedFilterEvent } from "./localCollector";
import { biliToRecords, buildFeedControl, buildPlatformTotals, kuaishouToRecords, PLATFORM_ADAPTERS, type PlatformAdapter } from "./platformTotals";
import { buildStoryData, type StoryData } from "./storyData";

const localDay = (iso: string) => { const date = new Date(iso); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const localHour = (iso: string) => new Date(iso).getHours();

// ---- 抖音：一小份能对上 v1 的记录 ----
function rec(id: string, extra: Partial<PersonalVideoRecord>): PersonalVideoRecord {
  return { id, title: `内容 ${id}`, author: "创作者甲", occurredAt: null, url: `https://www.douyin.com/video/${id}`, ...extra };
}
const douyin: PersonalRecordCollection = {
  watch_history: [
    rec("w1", { videoId: "v1", title: "#城市散步 清晨路线", author: "山野", occurredAt: "2026-01-05T09:00:00+08:00", occurredAtSource: "platform_action", topics: ["城市散步"], mediaType: "video", durationSeconds: 30, watchProgress: { percent: 95 }, coverUrl: "https://c/w1.jpg", stats: { diggCount: 1200 } }),
    rec("w2", { videoId: "v2", author: "山野", occurredAt: "2026-02-10T09:30:00+08:00", occurredAtSource: "platform_action", topics: ["City Walk", "手作"], mediaType: "video", durationSeconds: 120, watchProgress: { percent: 50 } }),
    rec("w3", { videoId: "v3", author: "知识区 UP", occurredAt: "2026-02-11T21:00:00+08:00", occurredAtSource: "platform_action", topics: ["科普"], mediaType: "image", durationSeconds: 700, watchProgress: { percent: 10 }, stats: { diggCount: 5 } }),
    rec("w4", { videoId: "v1", author: "山野", occurredAt: "2026-03-01T09:15:00+08:00", occurredAtSource: "platform_action", mediaType: "video", durationSeconds: 30, watchProgress: { percent: 100 } }),
    rec("w5", { videoId: "v4", author: "Ab", occurredAt: "2026-03-01T22:00:00+08:00", occurredAtSource: "archive_action", mediaType: "live" }),
    rec("w6", { url: null, author: "用户12345678" }),
  ],
  liked_videos: [
    rec("l1", { videoId: "v1", author: "山野", occurredAt: "2026-03-02T10:00:00+08:00", occurredAtSource: "platform_action", topics: ["城市散步"] }),
    rec("l2", { videoId: "v2", author: "山野", occurredAtSource: "unknown" }),
  ],
  favorite_videos: [rec("f1", { videoId: "v1", author: "山野", coverUrl: "https://c/f1.jpg", topics: ["手作"], occurredAtSource: "unknown" })],
};
function storyOf(records: PersonalRecordCollection, updatedAt = "2026-11-20T10:00:00+08:00", source: "collector" | "archive" = "collector"): StoryData {
  return buildStoryData(buildReportModel(records, [], null, []), { records, chatMessages: [], chatConversations: [], source, updatedAt, warnings: [] });
}

// ---- B站快照 ----
function item(bvid: string, extra: Partial<BilibiliItem>): BilibiliItem {
  return {
    platform: "bilibili", accountId: "default", key: `bilibili:${bvid}`, bvid, aid: null, title: `视频 ${bvid}`, author: null, authorId: null, cover: null,
    url: `https://www.bilibili.com/video/${bvid}`, durationSeconds: null, publishedAt: null, watchedAt: null, progress: null, sources: [], folderIds: [],
    stats: { playCount: null, likeCount: null, commentCount: null }, savedAt: null, ...extra,
  };
}
const bili: BilibiliSnapshot = {
  schemaVersion: 1, platform: "bilibili",
  account: { platform: "bilibili", accountId: "default", mid: "42", uname: "B站的我", avatar: "https://i0.hdslb.com/face.jpg", isLogin: true },
  fetchedAt: "2026-11-19T10:00:00.000Z",
  folders: [{ id: "1", title: "默认收藏夹", mediaCount: 1, isDefault: true }, { id: "2", title: "学习", mediaCount: 1, isDefault: false }],
  items: [
    item("BV1aaaaaaaaa", { sources: ["history"], watchedAt: "2026-11-10T21:30:00+08:00", progress: 120, durationSeconds: 600, completed: false, category: "单机游戏", author: "山野", stats: { playCount: 1000, likeCount: 50, commentCount: 3 } }),
    item("BV1bbbbbbbbb", { sources: ["history", "favorite"], watchedAt: "2026-11-11T21:10:00+08:00", progress: 1800, durationSeconds: 1800, completed: true, category: "科普", folderIds: ["2"], favoritedAt: "2026-11-11T22:00:00+08:00", author: "知识区UP", stats: { playCount: null, likeCount: 900, commentCount: null } }),
    item("BV1ccccccccc", { sources: ["favorite"], folderIds: ["1"], favoritedAt: "2026-11-15T09:00:00+08:00", author: "知识区UP", durationSeconds: 45 }),
    item("BV1ddddddddd", { sources: ["manual"], savedAt: "2026-11-01T00:00:00.000Z" }),
  ],
};

const account = (extra: Partial<PlatformAccount> = {}): PlatformAccount => ({ id: "default", uid: null, nickname: null, avatar: null, note: null, loggedIn: false, lastSyncedAt: null, ...extra });
const directory: PlatformDirectory = {
  douyin: { activeId: "default", accounts: [account({ uid: "1", loggedIn: true, lastSyncedAt: "2026-11-20T02:00:00.000Z" })] },
  bilibili: { activeId: "default", accounts: [account()] },
  kuaishou: { activeId: "default", accounts: [account()] },
};

const ksItem = (photo_id: string, extra: Partial<KuaishouSnapshotItem> = {}): KuaishouSnapshotItem => ({
  key: `kuaishou:${photo_id}`,
  photo_id,
  title: `快手作品 ${photo_id}`,
  author: "快手博主",
  author_id: "ks-1",
  author_avatar: null,
  author_url: null,
  cover_url: "https://tx2.a.yximgs.com/c.jpg",
  play_url: null,
  qualities: [],
  duration_ms: 90_000,
  like_count: 320,
  like_count_text: "320",
  view_count: 1500,
  view_count_text: "1500",
  comment_count: 12,
  liked: true,
  likedAt: null,
  published_at: "2026-10-01T12:00:00+08:00",
  tags: ["露营"],
  is_atlas: false,
  images: [],
  url: `https://www.kuaishou.com/short-video/${photo_id}`,
  sources: ["likes"],
  savedAt: null,
  ...extra,
});
const kuaishou: KuaishouSnapshot = {
  schemaVersion: 1,
  platform: "kuaishou",
  fetchedAt: "2026-11-18T10:00:00.000Z",
  account: { accountId: "default", uid: "ks-u1", nickname: "快手号", avatar: null },
  warnings: [],
  items: [
    ksItem("ks1", { sources: ["likes", "favorites"], likedAt: "2026-11-12T20:00:00+08:00", author: "山野", tags: ["露营", "徒步"] }),
    ksItem("ks2", { sources: ["favorites"], is_atlas: true, duration_ms: null, like_count: 88, tags: [] }),
    ksItem("ks3", { sources: ["manual"], savedAt: "2026-11-01T00:00:00.000Z" }),
  ],
};

describe("bilibili adapter", () => {
  it("turns a snapshot into timed watch records and untimed favorites, without taking the category for a topic", () => {
    const records = biliToRecords(bili);
    expect(records.liked_videos).toEqual([]);
    expect(records.watch_history.map((record) => record.videoId)).toEqual(["BV1aaaaaaaaa", "BV1bbbbbbbbb"]);
    expect(records.watch_history[0]).toMatchObject({
      occurredAt: "2026-11-10T21:30:00+08:00", occurredAtSource: "platform_action", mediaType: "video", durationSeconds: 600, author: "山野",
      topics: [], watchProgress: { watchedSeconds: 120, percent: 20 }, watchCompleted: false, stats: { diggCount: 50 },
    });
    // 看完的那条：进度是整段时长
    expect(records.watch_history[1]).toMatchObject({ watchProgress: { watchedSeconds: 1800, percent: 100 }, watchCompleted: true });
    // 收藏没有行为时间，按收藏时间新的在前；只手动保存过的不算
    expect(records.favorite_videos.map((record) => record.videoId)).toEqual(["BV1ccccccccc", "BV1bbbbbbbbb"]);
    expect(records.favorite_videos[0]).toMatchObject({ occurredAt: null, occurredAtSource: "unknown", topics: [], durationSeconds: 45 });
  });

  it("treats raw bilibili progress=-1 as completed watch when duration is present", () => {
    const rawCompleted: BilibiliSnapshot = {
      ...bili,
      items: [item("BV1zzzzzzzzz", { sources: ["history"], watchedAt: "2026-11-12T22:00:00+08:00", durationSeconds: 420, progress: -1 })],
    };
    const records = biliToRecords(rawCompleted);
    expect(records.watch_history[0]).toMatchObject({ watchCompleted: true, watchProgress: { watchedSeconds: 420, percent: 100 } });
    const slice = buildPlatformTotals({ story: storyOf(douyin), feeds: { douyin, bilibili: rawCompleted } }).platforms.bilibili!;
    expect(slice.merge!.progress).toEqual({ done: 1, mid: 0, shallow: 0 });
  });

  it("takes broken snapshots as empty", () => {
    for (const raw of [undefined, null, "x", 3, [], { items: "x" }, { items: [null, 1, { bvid: 5 }, { bvid: "BV1", sources: "history" }] }]) expect(biliToRecords(raw)).toEqual(createEmptyPersonalRecords());
  });
});

describe("kuaishou adapter", () => {
  it("converts likes, favorites, history, duration and atlas media while ignoring manual-only saves", () => {
    const records = kuaishouToRecords(kuaishou);
    expect(records.watch_history).toEqual([]);
    expect(records.liked_videos.map((record) => record.videoId)).toEqual(["ks1"]);
    expect(records.liked_videos[0]).toMatchObject({
      occurredAt: "2026-11-12T20:00:00+08:00", occurredAtSource: "platform_action", mediaType: "video", durationSeconds: 90, author: "山野",
      topics: ["露营", "徒步"], stats: { diggCount: 320 },
    });
    expect(records.favorite_videos.map((record) => record.videoId)).toEqual(["ks1", "ks2"]);
    expect(records.favorite_videos[1]).toMatchObject({ occurredAt: null, occurredAtSource: "unknown", mediaType: "image", durationSeconds: null, stats: { diggCount: 88 } });
  });

  it("takes broken snapshots as empty", () => {
    for (const raw of [undefined, null, "x", 3, [], { items: "x" }, { items: [null, 1, { photo_id: 5 }, { photo_id: "p1", sources: "likes" }] }]) expect(kuaishouToRecords(raw)).toEqual(createEmptyPersonalRecords());
  });
});

describe("buildPlatformTotals", () => {
  const story = storyOf(douyin);

  it("only takes platforms that are registered and were handed data", () => {
    const totals = buildPlatformTotals({ story, feeds: { douyin, bilibili: bili, kuaishou, unregistered: { lists: {} } } });
    expect(Object.keys(totals.platforms)).toEqual(["douyin", "bilibili", "kuaishou"]);
    expect(PLATFORM_ADAPTERS.map((adapter) => adapter.key)).toEqual(["douyin", "bilibili", "kuaishou"]);
    expect(totals.platforms.kuaishou).toMatchObject({ ready: true, events: 3, unique: 2, lists: { watch: null, liked: 1, favorite: 2, chat: null } });
    // undefined = 没取到，不参与；null = 取到了、没有内容（在，但不算有内容）
    expect(Object.keys(buildPlatformTotals({ story, feeds: { douyin, bilibili: undefined } }).platforms)).toEqual(["douyin"]);
    const none = buildPlatformTotals({ story, feeds: { douyin, bilibili: null } });
    expect(none.platforms.bilibili).toMatchObject({ ready: false, events: 0, lists: { watch: null, liked: null, favorite: null, chat: null }, merge: null });
  });

  it("cuts douyin straight from the v1 snapshot, chat details included", () => {
    const totals = buildPlatformTotals({ story, feeds: { douyin }, directory });
    const slice = totals.platforms.douyin!;
    expect(slice).toMatchObject({
      ready: true, syncedAt: "2026-11-20T02:00:00.000Z", lists: { watch: 6, liked: 2, favorite: 1, chat: story.counts.chat },
      events: story.counts.events, unique: story.unique, range: story.range, hours: story.hours, peakHour: story.peakHour, medianDuration: story.length.medianDuration,
    });
    const x = story.intersection;
    expect(slice.merge!.kept).toEqual({ any: 2 + 1 - x.likedFavorite, both: x.likedFavorite, watched: x.watchLiked + x.watchFavorite - x.allThree });
    expect([slice.merge!.latest, slice.merge!.longestRun]).toEqual([story.latest, story.longestRun]);
    // 看完程度给的是条数，占比和 v1 一样
    const p = slice.merge!.progress!, n = p.done + p.mid + p.shallow;
    expect({ done: p.done / n, mid: p.mid / n, shallow: p.shallow / n }).toEqual(story.progress);
    expect(slice.merge!.media).toEqual({ video: 3, image: 1, live: 1 });
    expect(slice.merge!.durations).toEqual([[30, 1, 2], [120, 5, 1], [690, 30, 1]]);
    expect(slice.chat).toEqual({ detail: story.chat, words: story.lexicon.chat, sharedWords: story.lexicon.shared, contrast: story.lexicon.contrast });
    // 只有抖音：落款就是 v1 的（话题按作品数也一样）
    expect(totals.profile).toEqual(story.profile);
    expect(totals.year).toBe(story.year);
  });

  it("dates an imported file by the file, not by the account directory", () => {
    const archive = storyOf(douyin, "2026-05-01T00:00:00.000Z", "archive");
    expect(buildPlatformTotals({ story: archive, feeds: { douyin }, directory }).platforms.douyin!.syncedAt).toBe("2026-05-01T00:00:00.000Z");
  });

  it("cuts bilibili: the clock comes from the watch history, no topics at all", () => {
    const slice = buildPlatformTotals({ story, feeds: { douyin, bilibili: bili }, directory }).platforms.bilibili!;
    const hours = Array.from({ length: 24 }, () => 0);
    for (const at of ["2026-11-10T21:30:00+08:00", "2026-11-11T21:10:00+08:00"]) hours[localHour(at)] = (hours[localHour(at)] ?? 0) + 1;
    expect(slice).toMatchObject({
      ready: true, syncedAt: "2026-11-19T10:00:00.000Z", lists: { watch: 2, liked: null, favorite: 2, chat: null }, events: 4, unique: 3, timed: 2,
      range: [localDay("2026-11-10T21:30:00+08:00"), localDay("2026-11-11T21:10:00+08:00")], hours,
      days: [[localDay("2026-11-10T21:30:00+08:00"), 1], [localDay("2026-11-11T21:10:00+08:00"), 1]], medianDuration: 600,
      heat: { sampled: 2, median: 50, hottest: { title: "视频 BV1bbbbbbbbb", count: 900 } }, chat: null,
    });
    expect(slice.recent.map((card) => [card.kind, card.title])).toEqual([["favorite", "视频 BV1ccccccccc"], ["favorite", "视频 BV1bbbbbbbbb"], ["watch", "视频 BV1aaaaaaaaa"]]);
    const merge = slice.merge!;
    expect(merge.kept).toEqual({ any: 2, both: null, watched: 1 });
    // 120/600 秒 = 20%；看完了的记成整段
    expect(merge.progress).toEqual({ done: 1, mid: 0, shallow: 1 });
    expect(merge.durations).toEqual([[45, 1, 1], [600, 30, 1], [1800, 60, 2]]);
    expect(merge.tags).toBeNull();
    expect(merge.latest).toBe(new Date("2026-11-10T21:30:00+08:00").toISOString());
    // 同步过收藏夹、一条没收藏：0，不是没读过
    const empty = buildPlatformTotals({ story, feeds: { douyin, bilibili: { ...bili, items: bili.items.filter((x) => x.sources.includes("history")).map((x) => ({ ...x, sources: ["history"] })) } } }).platforms.bilibili!;
    expect(empty.lists).toEqual({ watch: 2, liked: null, favorite: 0, chat: null });
    // 账号目录里有同步时间就用它
    const synced = { ...directory, bilibili: { activeId: "default", accounts: [account({ lastSyncedAt: "2026-11-21T00:00:00.000Z" })] } };
    expect(buildPlatformTotals({ story, feeds: { douyin, bilibili: bili }, directory: synced }).platforms.bilibili!.syncedAt).toBe("2026-11-21T00:00:00.000Z");
  });

  it("draws the topic coverage curve the way the lexicon counts 'how many make half'", () => {
    const tagged = (id: string, topics: string[]) => rec(id, { videoId: id, topics, author: null });
    const records: PersonalRecordCollection = { ...createEmptyPersonalRecords(), watch_history: [tagged("a1", ["甲", "乙"]), tagged("a2", ["甲"]), tagged("a3", ["乙"]), tagged("a4", ["丙"]), tagged("a5", ["丙"]), tagged("a6", [])] };
    const merge = buildPlatformTotals({ story: storyOf(records), feeds: { douyin: records } }).platforms.douyin!.merge!;
    // 三个话题各 2 个作品，同票按名字（拼音）排：丙盖住 a4、a5，甲再添 a1、a2，乙只剩 a3
    expect(merge.tags!.top).toEqual([{ name: "丙", count: 2 }, { name: "甲", count: 2 }, { name: "乙", count: 2 }]);
    expect(merge.tags!.cover).toEqual([2, 4, 5]);
    expect([merge.tags!.tagged, merge.tags!.keys]).toEqual([5, 3]);
    expect(merge.creators).toBeNull();
    // 榜长：至少 60 个；够到一半的位置再翻一倍；最多 300 个
    const spread = (count: number): PersonalRecordCollection => ({ ...createEmptyPersonalRecords(), watch_history: Array.from({ length: count }, (_, index) => tagged(`s${index}`, [`话题${index}`])) });
    const tagsOf = (count: number) => { const records = spread(count); return buildPlatformTotals({ story: storyOf(records), feeds: { douyin: records } }).platforms.douyin!.merge!.tags!; };
    const two = tagsOf(200);
    expect([two.top.length, two.cover[99], two.keys]).toEqual([200, 100, 200]);
    const wide = tagsOf(1000);
    expect([wide.top.length, wide.cover[299], wide.keys, wide.tagged]).toEqual([300, 300, 1000, 1000]);
    expect(tagsOf(70).top.length).toBe(70);
  });

  it("treats one author id under two nicknames as one person", () => {
    const renamed: PersonalRecordCollection = { ...createEmptyPersonalRecords(), watch_history: [
      rec("r1", { videoId: "x1", author: "旧名字", authorId: "a1" }),
      rec("r2", { videoId: "x2", author: "新名字", authorId: "a1" }),
      rec("r3", { videoId: "x3", author: "别人", authorId: "a2" }),
      // 同一个作品别的行里有编号：借来，不另算一个人
      rec("r4", { videoId: "x1", author: "旧名字" }),
    ] };
    const merge = buildPlatformTotals({ story: storyOf(renamed), feeds: { douyin: renamed } }).platforms.douyin!.merge!;
    expect(merge.creators).toEqual({ top: [{ name: "旧名字", count: 2, match: true }, { name: "别人", count: 1, match: true }], authored: 3, people: 2, more: [] });
  });

  it("counts same-name creators and topics across any registered platforms, never default or tiny names", () => {
    // 一个没见过的平台：只要有适配器，跨平台的重合、补数照样算
    const other: PlatformAdapter = { key: "other", toRecords: (raw) => raw as PersonalRecordCollection, lists: (_raw, records) => ({ watch: records.watch_history.length, liked: null, favorite: null }) };
    const theirs: PersonalRecordCollection = { ...createEmptyPersonalRecords(), watch_history: [
      rec("o1", { videoId: "o1", author: "山野", topics: ["城市散步", "citywalk"] }),
      rec("o2", { videoId: "o2", author: "知识区UP", topics: ["科普"] }),
      rec("o3", { videoId: "o3", author: "AB", topics: [] }),
      rec("o4", { videoId: "o4", author: "用户12345678" }),
    ] };
    const totals = buildPlatformTotals({ story, feeds: { douyin, bilibili: bili, other: theirs } }, [...PLATFORM_ADAPTERS, other]);
    expect(Object.keys(totals.platforms)).toEqual(["douyin", "bilibili", "other"]);
    // 话题：城市散步、citywalk（= City Walk）、科普各多数一次（B站不带话题）
    expect(totals.cross.sameTags).toBe(3);
    // 作者：山野（三个平台，多两次）、知识区UP（三个平台；「知识区 UP」去空格同名，多两次）；Ab/AB 太短、用户12345678 是默认昵称，不并
    expect(totals.cross.sameCreators).toBe(4);
    // 补数：「山野」在别的平台的榜上，自己榜上也有就不补
    expect(totals.platforms.other!.merge!.creators!.more).toEqual([]);
  });

  it("never touches the v1 snapshot", () => {
    const before = JSON.stringify(story);
    buildPlatformTotals({ story, feeds: { douyin, bilibili: bili }, directory });
    expect(JSON.stringify(story)).toBe(before);
  });

  it("marks unread chat permission with zero messages as null rather than 0", () => {
    const totals = buildPlatformTotals({ story, feeds: { douyin }, unread: { douyin: ["chat"] } });
    expect(totals.platforms.douyin!.lists.chat).toBeNull();
  });

  it("dates the volume by the latest timed record on any platform with content", () => {
    const old: PersonalRecordCollection = { ...createEmptyPersonalRecords(), watch_history: [rec("o", { videoId: "o", occurredAt: "2025-06-01T12:00:00+08:00", occurredAtSource: "platform_action" })] };
    const v1 = storyOf(old);
    expect(v1.year).toBe(2025);
    expect(buildPlatformTotals({ story: v1, feeds: { douyin: old, bilibili: bili } }).year).toBe(2026);
    expect(buildPlatformTotals({ story: v1, feeds: { douyin: old } }).year).toBe(2025);
  });
});

describe("feed control", () => {
  const event = (t: number, action: FeedFilterEvent["action"], site?: string): FeedFilterEvent => ({ t, id: String(t), desc: "", author: "", matched: [], action, ...(site ? { site } : {}) } as FeedFilterEvent);
  const at = (iso: string) => new Date(iso).getTime();

  it("counts what the extension hid and inserted on each site, whatever the site", () => {
    const control = buildFeedControl([
      event(at("2026-10-26T08:00:00+08:00"), "observed"),
      event(at("2026-10-27T08:00:00+08:00"), "hidden"),
      event(at("2026-10-28T08:00:00+08:00"), "disliked"),
      event(at("2026-10-29T08:00:00+08:00"), "dislike_failed"),
      event(at("2026-11-01T08:00:00+08:00"), "inserted"),
      event(at("2026-11-12T08:00:00+08:00"), "inserted", "bilibili"),
      event(at("2026-11-13T08:00:00+08:00"), "hidden", "somewhere"),
      event(at("2026-11-14T08:00:00+08:00"), "unreadable"),
    ]);
    expect(control).toEqual({
      sites: { douyin: { hidden: 3, inserted: 1 }, bilibili: { hidden: 0, inserted: 1 }, somewhere: { hidden: 1, inserted: 0 } },
      range: [localDay("2026-10-27T08:00:00+08:00"), localDay("2026-11-13T08:00:00+08:00")],
    });
  });

  it("is null without a single counted event", () => {
    expect(buildFeedControl([event(1, "observed")])).toBeNull();
    expect(buildFeedControl(null)).toBeNull();
    expect(buildFeedControl("x" as never)).toBeNull();
  });
});
