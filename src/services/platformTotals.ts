import { createEmptyPersonalRecords, type PersonalRecordCollection, type PersonalVideoRecord } from "../domain/personalRecords";
import { progressPercentOf } from "../domain/profile";
import type { BilibiliSnapshot } from "./bilibili";
import type { PlatformDirectory } from "./contentWorkspace";
import type { KuaishouSnapshot } from "./kuaishou";
import type { FeedFilterEvent } from "./localCollector";
import { isoDay, median, recordKey, storySignature, termsOf, validTime, type StoryCard, type StoryChat, type StoryData, type StoryTermField } from "./storyData";

// 多平台合计的数据层（第一段）：每个平台先整理成和抖音同一种记录，再切一片 PlatformSlice，片上带一块能直接相加的「合并底稿」merge；
// 跨平台才数得出的两个重合数（同名话题、同名作者多算了几次）和落款依据放在 cross 里。allTotals.ts 再把各片加成合计 ALL。
// 平台不写死：适配器一张表（PLATFORM_ADAPTERS），跨平台的计算一律遍历 Object.keys(platforms)；多接一个平台只加一个适配器。
// 这里只产出合计用的原料，不碰抖音 v1 快照（content-insights.story），也不改它的 year / profile。

export type PlatformKey = string;

export interface PlatformLists { watch: number | null; liked: number | null; favorite: number | null; chat: number | null }

/**
 * 一个平台怎么变成记录。raw 是接口原样返回的东西（可能是坏的），适配器自己兜住。
 * - lists：各类读到了几条；null = 这一类这个平台没有、或者没读过（不是 0）
 * - topics：哪些算话题（默认 termsOf：话题 + 标题里的 #话题）
 * - syncedAt：账号目录里没有同步时间时的退路
 * - v1：这个平台的数据就是抖音 v1 快照算出来的那份：共有的字段照抄 v1（App 走年度汇总时去重数、活跃天数出自汇总，自己再算会对不上）
 */
export interface PlatformAdapter {
  key: PlatformKey;
  toRecords(raw: unknown): PersonalRecordCollection;
  lists(raw: unknown, records: PersonalRecordCollection): Omit<PlatformLists, "chat">;
  topics?(record: PersonalVideoRecord): readonly string[];
  syncedAt?(raw: unknown, records: PersonalRecordCollection): string | null;
  v1?: boolean;
}

/** 直方的一格：[下沿, 宽, 个数]。格子自己带宽，不同平台的格子按区间合并 */
export type HistBin = [number, number, number];

/**
 * 一个平台合并用的底稿。都是能跨平台直接相加的东西：条数、直方、按作品数排的长一点的榜（带覆盖曲线）。
 * 单位：「条」= 记录行（看过 / 喜欢 / 收藏各算一行，看几遍算几行）；「作品」= 同一平台里同一个作品只算一个。
 */
export interface SliceMerge {
  /** any：喜欢或收藏过的作品；both：又喜欢又收藏的；watched：看过、又喜欢或收藏了的。null = 这个平台没有对应的清单（或没读过） */
  kept: { any: number | null; both: number | null; watched: number | null };
  /** 认得出形态的条数 */
  media: { video: number; image: number; live: number } | null;
  /** 时长直方（条）：2 分钟以内 1 秒一格、10 分钟以内 5 秒、30 分钟以内 30 秒、2 小时以内 1 分钟、再往上 10 分钟；1 分钟、10 分钟正好是格边 */
  durations: HistBin[] | null;
  /** 内容点赞数直方（作品）：100 以下 1 一格，往上按两位有效数字分格 */
  heat: HistBin[] | null;
  /** 看过里带进度的条数：≥90% / 30–90% / <30%（和 v1 的看完程度同一个算法） */
  progress: { done: number; mid: number; shallow: number } | null;
  /**
   * 话题：按作品数排的前 K 个（K 至少 60、够到盖住一半带话题作品的两倍、最多 300）；cover[j] = 前 j+1 个话题一共盖住了几个作品；
   * tagged = 带话题的作品数；keys = 一共多少个不同的话题（规范化后的键，跨平台扣重合用）；
   * count = 只有这一个平台带话题时报给页面的话题数：抖音照抄 v1 的 topicsCount（和内容年志、海报、落款同一个数），别的平台就是 keys；
   * more = 别的平台榜上的话题、这个平台也有可没上自己的榜的，在这儿各有几个作品
   */
  tags: { top: Array<{ name: string; count: number }>; cover: number[]; tagged: number; keys: number; count: number; more: Array<{ name: string; count: number }> } | null;
  /** 作者：按作品数排的前 40；match = 这个名字能跨平台并（不是平台默认昵称、不太短）；authored = 带作者的作品数；people = 一共几位 */
  creators: { top: Array<{ name: string; count: number; match: boolean }>; authored: number; people: number; more: Array<{ name: string; count: number; match: boolean }> } | null;
  /** 最晚的一次（05:00 换日），ISO */
  latest: string | null;
  /** 连着刷最久的一段（只算看过，间隔不超过 10 分钟） */
  longestRun: { start: string; minutes: number; count: number } | null;
}

/** 私信细节：只有读私信的平台有（现在是抖音 v1） */
export interface SliceChat {
  detail: StoryChat | null;
  words: StoryTermField | null;
  sharedWords: StoryTermField | null;
  contrast: StoryData["lexicon"]["contrast"];
}

export interface PlatformSlice {
  platform: PlatformKey;
  /** 有内容：读到了条目或私信 */
  ready: boolean;
  /** 最近一次读到数据的时间；不知道是 null */
  syncedAt: string | null;
  lists: PlatformLists;
  /** watch + liked + favorite 之和（不含私信） */
  events: number;
  /** 按作品去重 */
  unique: number;
  /** 带可靠行为时间的条数 */
  timed: number;
  range: [string, string] | null;
  /** 24 格，只数「看过」；没有行为时间是 null */
  hours: number[] | null;
  /** 升序；没有行为时间是 null */
  days: Array<[string, number]> | null;
  peakHour: number | null;
  /** 秒 */
  medianDuration: number | null;
  /** 内容自己的热度（点赞数快照），不是用户的行为 */
  heat: { sampled: number; median: number; hottest: { title: string; count: number; url: string | null } | null } | null;
  /** ≤4，先收藏/喜欢后看过 */
  recent: StoryCard[];
  chat: SliceChat | null;
  /** 没内容时是 null */
  merge: SliceMerge | null;
}

/** 落款三个词依据的数（storySignature 读的那几样） */
export interface SignBasis {
  peakHour: number | null;
  media: Array<{ label: string; share: number }> | null;
  durations: Array<{ label: string; share: number }> | null;
  topTopic: { name: string; count: number; share: number } | null;
  topicsCount: number;
  /** 看完（≥90%）的占比；null = 没有进度 */
  done: number | null;
  liked: number;
  favorite: number;
  unique: number;
  /** 私信里转给朋友的条数 */
  shared: number;
}

export interface CrossTotals {
  /** 同一个话题在几个有内容的平台上都有，就多数了几次：Σ(平台数 − 1)。合计的话题数 = Σ merge.tags.keys − sameTags */
  sameTags: number;
  /** 同上，作者按显示名（规范化后相等、能并的名字） */
  sameCreators: number;
  sign: SignBasis;
}

/** 推荐流扩展的处置记录（采集器最多留 500 条），按网站一份 */
export interface FeedControl {
  sites: Record<string, { hidden: number; inserted: number }>;
  range: [string, string] | null;
}

/** 合计用的原料：各平台一片 + 跨平台的重合 + 推荐流 + 按合起来的数重算的落款和年份 */
export interface PlatformTotals {
  year: number;
  generatedAt: string | null;
  /** v1 快照的数据时间（没有平台报同步时间时的退路） */
  updatedAt: string | null;
  profile: StoryData["profile"];
  platforms: Record<PlatformKey, PlatformSlice>;
  cross: CrossTotals;
  feedControl: FeedControl | null;
}

export interface PlatformTotalsSource {
  /** 抖音 v1 快照：私信、词场、落款的底子都从它来 */
  story: StoryData;
  /** 各平台接口原样返回的东西，键是适配器的 key（抖音给记录）。没给 / undefined = 没取到，不参与；null = 取到了、没有内容 */
  feeds: Partial<Record<PlatformKey, unknown>>;
  feedEvents?: readonly FeedFilterEvent[] | null;
  /** 各平台这次没选着读的几类（设置里没勾，或凭据未授权读私信）：手上也一条没有就记 null（没读过），不记 0（读过、是空的） */
  unread?: Partial<Record<PlatformKey, ReadonlyArray<"watch" | "liked" | "favorite" | "chat">>> | null;
  /** GET /v1/platform-accounts 的 platforms：只拿当前账号的同步时间（接口回的东西，按坏数据防着读） */
  directory?: PlatformDirectory | null;
}

const MEDIA = [["视频", "video"], ["图文", "image"], ["直播", "live"]] as const;
const DURATIONS = [
  ["< 1 分钟", (value: number) => value < 60],
  ["1–10 分钟", (value: number) => value >= 60 && value < 600],
  ["10 分钟以上", (value: number) => value >= 600],
] as const;
const UNTITLED = "未命名内容";

type RowType = keyof PersonalRecordCollection;
type Row = { record: PersonalVideoRecord; type: RowType };
type Tally = { name: string; count: number };
/** 一个平台的计数底稿：切片、跨平台重合、合并落款都从这里取，记录只过一遍 */
interface Tallies {
  /** 每个作者有几个作品：按作者编号认人，改过名的不拆成两个 */
  creators: Map<string, Tally>;
  /** 带作者的作品数（作者占比的分母） */
  authored: number;
  /** 话题各在几个作品上 */
  tags: Map<string, Tally>;
  /** 带话题的作品数 */
  tagged: number;
  /** 每个带话题的作品带了哪几个话题（规范化后），算「前几个话题盖住了几个作品」用 */
  tagWorks: Map<string, Set<string>>;
}

const ROW_TYPES: readonly RowType[] = ["watch_history", "liked_videos", "favorite_videos"];
// 和年度汇总排作者、话题用的同一个比较（不分大小写、数字按大小），同票时排出来的先后和 v1 一样
const zhCompare = new Intl.Collator("zh-Hans", { sensitivity: "base", numeric: true }).compare;
const listOf = (value: unknown): PersonalVideoRecord[] => (Array.isArray(value) ? value.filter((record): record is PersonalVideoRecord => Boolean(record) && typeof record === "object") : []);
const rowsOf = (records: PersonalRecordCollection): Row[] => ROW_TYPES.flatMap((type) => records[type].map((record) => ({ record, type })));
const finiteCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const objectOf = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);

/** 同名比较：NFKC、小写、去掉所有空白 */
const nameKey = (name: string) => name.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
/** 话题比较：去开头的 #、去空白、不分大小写 */
const tagKey = (tag: string) => tag.normalize("NFKC").replace(/^#+/u, "").replace(/\s+/gu, "").toLowerCase();
/** 同一个昵称、同一个话题会出现成百上千次，规范化每个只做一次（一次计数里有效，不跨调用留着） */
function cached(keyOf: (value: string) => string): (value: string) => string {
  const memo = new Map<string, string>();
  return (value) => {
    let key = memo.get(value);
    if (key === undefined) { key = keyOf(value); memo.set(value, key); }
    return key;
  };
}

// ---- 适配器 ----

/** 抖音：App 手里本来就是记录；坏的当空 */
function douyinRecords(raw: unknown): PersonalRecordCollection {
  const value = objectOf(raw);
  const records = createEmptyPersonalRecords();
  if (!value) return records;
  for (const type of ROW_TYPES) records[type] = listOf(value[type]);
  return records;
}

/**
 * B站快照 → 记录：观看历史 → 看过（带最后一次观看时间），收藏夹 → 收藏（不当行为时间用，按收藏时间排在前面）。
 * 分区（category）不当话题：每个视频恰好一个分区，合起来会把话题榜挤满
 */
export function biliToRecords(raw: unknown): PersonalRecordCollection {
  const records = createEmptyPersonalRecords();
  const snapshot = objectOf(raw) as Partial<BilibiliSnapshot> | null;
  const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
  const favorites: Array<{ record: PersonalVideoRecord; at: number | null; index: number }> = [];
  for (const item of items) {
    if (!item || typeof item.bvid !== "string" || !item.bvid) continue;
    const sources = Array.isArray(item.sources) ? item.sources : [];
    const duration = finiteCount(item.durationSeconds) && item.durationSeconds > 0 ? item.durationSeconds : null;
    const like = item.stats?.likeCount;
    const base: Omit<PersonalVideoRecord, "id" | "occurredAt"> = {
      title: (typeof item.title === "string" && item.title.trim()) || UNTITLED,
      author: (typeof item.author === "string" && item.author.trim()) || null,
      authorId: typeof item.authorId === "string" ? item.authorId : null,
      url: typeof item.url === "string" ? item.url : null,
      videoId: item.bvid,
      coverUrl: null,
      mediaType: "video",
      durationSeconds: duration,
      publishedAt: typeof item.publishedAt === "string" ? item.publishedAt : null,
      topics: [],
      stats: { diggCount: finiteCount(like) ? like : null },
    };
    if (sources.includes("history")) {
      const completed = item.completed === true || item.progress === -1;
      const progress = finiteCount(item.progress) ? item.progress : null;
      const watchProgress = completed
        ? { watchedSeconds: duration ?? progress, percent: 100 }
        : progress === null ? null : { watchedSeconds: progress, percent: duration ? Math.min(100, progress / duration * 100) : null };
      const watchedAt = typeof item.watchedAt === "string" ? item.watchedAt : null;
      records.watch_history.push({
        ...base,
        id: `bilibili:history:${item.bvid}`,
        occurredAt: watchedAt,
        occurredAtSource: validTime(watchedAt) === null ? "unknown" : "platform_action",
        watchProgress,
        ...(completed ? { watchCompleted: true } : typeof item.completed === "boolean" ? { watchCompleted: item.completed } : {}),
      });
    }
    if (sources.includes("favorite")) favorites.push({ record: { ...base, id: `bilibili:favorite:${item.bvid}`, occurredAt: null, occurredAtSource: "unknown" }, at: validTime(typeof item.favoritedAt === "string" ? item.favoritedAt : null), index: favorites.length });
  }
  records.favorite_videos = favorites.sort((a, b) => (b.at ?? -1) - (a.at ?? -1) || a.index - b.index).map((item) => item.record);
  return records;
}

/**
 * B站同步过收藏夹没有：folders 只在同步收藏夹时写入，至少有默认收藏夹。所以 folders 不空、收藏一条没有也是「读过、0 条」。
 * 观看历史分不清「同步过但是空的」和「没同步过」，零条当没读过
 */
function biliLists(raw: unknown, records: PersonalRecordCollection): Omit<PlatformLists, "chat"> {
  const folders = (objectOf(raw) as Partial<BilibiliSnapshot> | null)?.folders;
  return {
    watch: records.watch_history.length || null,
    liked: null,
    favorite: records.favorite_videos.length || (Array.isArray(folders) && folders.length ? 0 : null),
  };
}

/**
 * 快手快照 → 记录：点赞 → 喜欢（带 likedAt 时算平台行为时间），收藏 → 收藏，观看历史 → 看过（无行为时间）。
 * 快手支持图文（is_atlas）和标签（tags），时长单位是毫秒，统一折算成秒。只手动保存的不算。
 */
export function kuaishouToRecords(raw: unknown): PersonalRecordCollection {
  const records = createEmptyPersonalRecords();
  const snapshot = objectOf(raw) as Partial<KuaishouSnapshot> | null;
  const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
  for (const item of items) {
    if (!item || typeof item.photo_id !== "string" || !item.photo_id) continue;
    const sources = Array.isArray(item.sources) ? item.sources : [];
    const duration = finiteCount(item.duration_ms) && item.duration_ms > 0 ? item.duration_ms / 1000 : null;
    const like = item.like_count;
    const topics = Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0) : [];
    const base: Omit<PersonalVideoRecord, "id" | "occurredAt"> = {
      title: (typeof item.title === "string" && item.title.trim()) || UNTITLED,
      author: (typeof item.author === "string" && item.author.trim()) || null,
      authorId: typeof item.author_id === "string" ? item.author_id : null,
      url: typeof item.url === "string" ? item.url : null,
      videoId: item.photo_id,
      coverUrl: null,
      mediaType: item.is_atlas === true ? "image" : "video",
      durationSeconds: duration,
      publishedAt: typeof item.published_at === "string" ? item.published_at : null,
      topics,
      stats: { diggCount: finiteCount(like) ? like : null },
    };
    if (sources.includes("history")) {
      records.watch_history.push({ ...base, id: `kuaishou:history:${item.photo_id}`, occurredAt: null, occurredAtSource: "unknown" });
    }
    if (sources.includes("likes")) {
      const likedAt = typeof item.likedAt === "string" ? item.likedAt : null;
      records.liked_videos.push({ ...base, id: `kuaishou:likes:${item.photo_id}`, occurredAt: likedAt, occurredAtSource: validTime(likedAt) === null ? "unknown" : "platform_action" });
    }
    if (sources.includes("favorites")) {
      records.favorite_videos.push({ ...base, id: `kuaishou:favorites:${item.photo_id}`, occurredAt: null, occurredAtSource: "unknown" });
    }
  }
  return records;
}

function kuaishouLists(_raw: unknown, records: PersonalRecordCollection): Omit<PlatformLists, "chat"> {
  return {
    watch: records.watch_history.length || null,
    liked: records.liked_videos.length || null,
    favorite: records.favorite_videos.length || null,
  };
}

/** 平台适配器：抖音、B站、快手。小红书已下线采集，不纳入跨平台合计 */
export const PLATFORM_ADAPTERS: readonly PlatformAdapter[] = [
  {
    key: "douyin",
    v1: true,
    toRecords: douyinRecords,
    lists: (_raw, records) => ({ watch: records.watch_history.length, liked: records.liked_videos.length, favorite: records.favorite_videos.length }),
  },
  {
    key: "bilibili",
    toRecords: biliToRecords,
    lists: biliLists,
    topics: () => [],
    // 登录、手动保存也会写 fetchedAt：没有同步来的条目就不算同步过
    syncedAt: (raw, records) => {
      const fetched = (objectOf(raw) as Partial<BilibiliSnapshot> | null)?.fetchedAt;
      return typeof fetched === "string" && (records.watch_history.length || records.favorite_videos.length) ? fetched : null;
    },
  },
  {
    key: "kuaishou",
    toRecords: kuaishouToRecords,
    lists: kuaishouLists,
    syncedAt: (raw, records) => {
      const fetched = (objectOf(raw) as Partial<KuaishouSnapshot> | null)?.fetchedAt;
      return typeof fetched === "string" && (records.watch_history.length || records.liked_videos.length || records.favorite_videos.length) ? fetched : null;
    },
  },
];

// ---- 计数底稿 ----

/**
 * 按作品数：一个作品看了几遍、又赞又藏，同一个标签都只算一次（和年度汇总数作者的口径一样）。
 * carried = 带着这一项的作品数（占比的分母）
 */
function tally(rows: Row[], pick: (record: PersonalVideoRecord) => readonly string[], keyOf: (value: string) => string): { map: Map<string, Tally>; carried: number; works: Map<string, Set<string>> } {
  const map = new Map<string, Tally>();
  const counted = new Map<string, Set<string>>();
  for (const { record } of rows) {
    const content = recordKey(record);
    for (const raw of pick(record)) {
      const name = String(raw).replace(/^#+/u, "").trim();
      const key = keyOf(name);
      if (!key) continue;
      const seen = counted.get(content) ?? new Set<string>();
      if (seen.has(key)) continue;
      seen.add(key);
      counted.set(content, seen);
      const entry = map.get(key) ?? { name, count: 0 };
      entry.count += 1;
      map.set(key, entry);
    }
  }
  return { map, carried: counted.size, works: counted };
}

/**
 * 作者按编号认人（和年度汇总一样）：改过名的作者几个昵称并成一个，显示名取排在最前的那个；没有编号的，同一个作品别的几行里有编号就借来，再没有才按昵称
 */
function creatorTally(rows: Row[]): { groups: Map<string, Tally>; authored: number } {
  const idsOf = new Map<string, Set<string>>();
  for (const { record } of rows) {
    const id = typeof record.authorId === "string" ? record.authorId.trim() : "";
    if (!id) continue;
    const content = recordKey(record);
    idsOf.set(content, (idsOf.get(content) ?? new Set<string>()).add(id));
  }
  const people = new Map<string, { name: string; contents: Set<string> }>();
  const authored = new Set<string>();
  const aliasOf = cached(nameKey);
  for (const { record } of rows) {
    const name = typeof record.author === "string" ? record.author.trim() : "";
    const alias = name ? aliasOf(name) : "";
    if (!name || !alias) continue;
    const content = recordKey(record);
    const known = idsOf.get(content);
    const id = (typeof record.authorId === "string" && record.authorId.trim()) || (known?.size === 1 ? [...known][0] : null);
    const key = id ? `id:${id}` : `name:${alias}`;
    const person = people.get(key) ?? { name, contents: new Set<string>() };
    if (zhCompare(name, person.name) < 0) person.name = name;
    person.contents.add(content);
    people.set(key, person);
    authored.add(content);
  }
  const groups = new Map<string, Tally>();
  for (const [key, person] of people) groups.set(key, { name: person.name, count: person.contents.size });
  return { groups, authored: authored.size };
}

function talliesOf(adapter: PlatformAdapter, records: PersonalRecordCollection): Tallies {
  const rows = rowsOf(records);
  const creators = creatorTally(rows);
  const tags = tally(rows, adapter.topics ?? termsOf, cached(tagKey));
  return { creators: creators.groups, authored: creators.authored, tags: tags.map, tagged: tags.carried, tagWorks: tags.works };
}

/** 前 limit 名（带键）：先只按数排，再只给踩线的那一截按名字排（真实数据有两万个话题，大多只出现一次，整张表按名字排要几十毫秒） */
function topEntries(map: Map<string, Tally>, limit: number): Array<[string, Tally]> {
  const byCount = [...map].sort((a, b) => b[1].count - a[1].count);
  const floor = byCount[Math.min(limit, byCount.length) - 1]?.[1].count ?? 0;
  return byCount.filter(([, item]) => item.count >= floor).sort((a, b) => b[1].count - a[1].count || zhCompare(a[1].name, b[1].name)).slice(0, limit);
}
const topOf = (map: Map<string, Tally>, limit: number): Tally[] => topEntries(map, limit).map(([, item]) => item);

// ---- 切片 ----

type Body = Omit<PlatformSlice, "platform" | "ready" | "syncedAt" | "chat" | "merge">;

/** 和 buildReportModel / buildStoryData 同一套规则：只有平台给的行为时间可靠，钟点只数「看过」 */
function timeOf(rows: Row[]): Pick<Body, "timed" | "range" | "hours" | "days" | "peakHour"> {
  const hours = Array.from({ length: 24 }, () => 0);
  const perDay = new Map<string, number>();
  let first = Infinity, last = -Infinity, timed = 0;
  for (const { record, type } of rows) {
    const time = validTime(record.occurredAt);
    if (time === null || record.occurredAtSource === "unknown") continue;
    timed += 1;
    if (type === "watch_history") { const hour = new Date(time).getHours(); hours[hour] = (hours[hour] ?? 0) + 1; }
    const day = isoDay(time);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
    first = Math.min(first, time);
    last = Math.max(last, time);
  }
  if (!timed) return { timed: 0, range: null, hours: null, days: null, peakHour: null };
  const top = Math.max(...hours);
  return { timed, range: [isoDay(first), isoDay(last)], hours, days: [...perDay].sort((a, b) => a[0].localeCompare(b[0])), peakHour: top > 0 ? hours.indexOf(top) : null };
}

/** 一个作品只取一次点赞数：这是内容的热度，不是这个人做了什么 */
function heatOf(rows: Row[]): Map<string, { title: string; count: number; url: string | null }> {
  const heats = new Map<string, { title: string; count: number; url: string | null }>();
  for (const { record } of rows) {
    const count = record.stats?.diggCount;
    if (!finiteCount(count) || heats.has(recordKey(record))) continue;
    heats.set(recordKey(record), { title: record.title?.trim() || UNTITLED, count, url: record.url ?? null });
  }
  return heats;
}

function shapeOf(rows: Row[]): Pick<Body, "medianDuration" | "heat"> {
  const lengths = rows.flatMap(({ record }) => (finiteCount(record.durationSeconds) ? [record.durationSeconds] : []));
  const sorted = [...heatOf(rows).values()].sort((a, b) => a.count - b.count);
  return {
    medianDuration: lengths.length ? median(lengths) : null,
    heat: sorted.length ? { sampled: sorted.length, median: median(sorted.map((item) => item.count)), hottest: sorted[sorted.length - 1]! } : null,
  };
}

type Tagged = { record: PersonalVideoRecord; kind: StoryCard["kind"] };
/** 最近的四条，一个作品一张：先收藏/喜欢后看过，各自按时间从新到旧 */
function recentOf(records: PersonalRecordCollection): StoryCard[] {
  const byTime = (list: Tagged[]) => list.slice().sort((a, b) => (validTime(b.record.occurredAt) ?? 0) - (validTime(a.record.occurredAt) ?? 0));
  const kept = byTime([...records.liked_videos.map((record): Tagged => ({ record, kind: "liked" })), ...records.favorite_videos.map((record): Tagged => ({ record, kind: "favorite" }))]);
  const seen = new Set<string>();
  const cards: StoryCard[] = [];
  for (const { record, kind } of [...kept, ...byTime(records.watch_history.map((record): Tagged => ({ record, kind: "watch" })))]) {
    if (cards.length >= 4) break;
    const key = recordKey(record);
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push({ title: record.title?.trim() || UNTITLED, author: record.author?.trim() || null, coverUrl: record.coverUrl ?? null, url: record.url ?? null, kind });
  }
  return cards;
}

// ---- 合并用的底稿 ----

// 时长分格：[到这儿为止, 格宽]。1 分钟、10 分钟落在格边上，三档能从格子精确数出来
const DURATION_STEPS: ReadonlyArray<readonly [number, number]> = [[120, 1], [600, 5], [1800, 30], [7200, 60], [Infinity, 600]];
function durationBin(seconds: number): [number, number] {
  const width = DURATION_STEPS.find(([below]) => seconds < below)![1];
  return [Math.floor(seconds / width) * width, width];
}
// 点赞数分格：100 以下一个数一格，往上两位有效数字（12,000–12,999 一格），中位数的误差在一成以内
function heatBin(count: number): [number, number] {
  const whole = Math.floor(count);
  if (whole < 100) return [whole, 1];
  const width = 10 ** (String(whole).length - 2);
  return [Math.floor(whole / width) * width, width];
}
function histogram(values: number[], bin: (value: number) => [number, number]): HistBin[] | null {
  if (!values.length) return null;
  const bins = new Map<number, HistBin>();
  for (const value of values) {
    const [low, width] = bin(value);
    const entry = bins.get(low) ?? [low, width, 0];
    entry[2] += 1;
    bins.set(low, entry);
  }
  return [...bins.values()].sort((a, b) => a[0] - b[0]);
}

function mediaCounts(rows: Row[]): SliceMerge["media"] {
  const counts = { video: 0, image: 0, live: 0 };
  let known = 0;
  for (const { record } of rows) if (record.mediaType === "video" || record.mediaType === "image" || record.mediaType === "live") { counts[record.mediaType] += 1; known += 1; }
  return known ? counts : null;
}

/** 看完程度：和 v1（buildStoryData 的 progress）同一个算法，只是给条数不给占比 */
function progressCounts(watch: PersonalVideoRecord[]): SliceMerge["progress"] {
  const values = watch.map(progressPercentOf).filter((value): value is number => value !== null);
  if (!values.length) return null;
  return { done: values.filter((value) => value >= 90).length, mid: values.filter((value) => value >= 30 && value < 90).length, shallow: values.filter((value) => value < 30).length };
}

/** 留下：喜欢、收藏两份清单合起来（同一个作品又喜欢又收藏只算一次）；交集按作品编号认。null = 这个平台没有（或没读过）那几份清单 */
function keptOf(records: PersonalRecordCollection, lists: PlatformLists): SliceMerge["kept"] {
  const ids = (list: PersonalVideoRecord[]) => new Set(list.map((record) => record.videoId).filter((id): id is string => Boolean(id)));
  const liked = lists.liked !== null ? ids(records.liked_videos) : null;
  const favorite = lists.favorite !== null ? ids(records.favorite_videos) : null;
  const both = liked && favorite ? [...liked].filter((id) => favorite.has(id)).length : null;
  const any = liked || favorite ? (lists.liked ?? 0) + (lists.favorite ?? 0) - (both ?? 0) : null;
  const kept = new Set([...(liked ?? []), ...(favorite ?? [])]);
  const watched = lists.watch !== null && (liked || favorite) ? [...ids(records.watch_history)].filter((id) => kept.has(id)).length : null;
  return { any, both, watched };
}

// 和 buildStoryData 的 latest / longestRun 同一条规则：05:00 换日，看过的两条间隔超过 10 分钟就断
const RUN_GAP_MS = 10 * 60_000;
const nightKey = (time: number) => { const date = new Date(time); return (date.getHours() * 60 + date.getMinutes() + 1140) % 1440; };
function timelineOf(rows: Row[]): Pick<SliceMerge, "latest" | "longestRun"> {
  const reliable = rows.flatMap(({ record, type }) => { const time = validTime(record.occurredAt); return time === null || record.occurredAtSource === "unknown" ? [] : [{ time, type }]; });
  if (!reliable.length) return { latest: null, longestRun: null };
  const latest = new Date(reliable.map(({ time }) => time).reduce((best, time) => (nightKey(time) > nightKey(best) ? time : best))).toISOString();
  const times = reliable.filter(({ type }) => type === "watch_history").map(({ time }) => time).sort((a, b) => a - b);
  const at = (index: number) => times[index] ?? 0;
  let run = { from: 0, to: 0 };
  for (let index = 1, from = 0; index < times.length; index += 1) {
    if (at(index) - at(index - 1) > RUN_GAP_MS) from = index;
    if (at(index) - at(from) > at(run.to) - at(run.from)) run = { from, to: index };
  }
  const longestRun = run.to > run.from ? { start: new Date(at(run.from)).toISOString(), minutes: Math.round((at(run.to) - at(run.from)) / 60_000), count: run.to - run.from + 1 } : null;
  return { latest, longestRun };
}

const TAG_FLOOR = 60;
const TAG_CAP = 300;
/**
 * 话题榜和覆盖曲线：每个作品记下它带的话题里排得最靠前的那个，cover[j] 就是「最靠前的话题排在 j 以内」的作品数。
 * 榜长：至少 60 个，够到盖住一半的那个位置再翻一倍（合并时别的平台可能把它往后挤），最多 300 个
 */
function tagMerge(tallies: Tallies, story?: StoryData | null): SliceMerge["tags"] {
  if (!tallies.tagged) return null;
  const top = topEntries(tallies.tags, TAG_CAP);
  const rank = new Map(top.map(([key], index) => [key, index]));
  const first = top.map(() => 0);
  for (const keys of tallies.tagWorks.values()) {
    let best = Infinity;
    for (const key of keys) { const at = rank.get(key); if (at !== undefined && at < best) best = at; }
    if (best !== Infinity) first[best] = (first[best] ?? 0) + 1;
  }
  let covered = 0;
  const cover = first.map((hits) => (covered += hits));
  const half = cover.findIndex((value) => value * 2 >= tallies.tagged);
  const size = Math.min(top.length, Math.max(TAG_FLOOR, half >= 0 ? (half + 1) * 2 : TAG_CAP));
  return {
    top: top.slice(0, size).map(([, item]) => ({ name: item.name, count: item.count })),
    cover: cover.slice(0, size),
    tagged: tallies.tagged,
    keys: tallies.tags.size,
    count: story ? story.topicsCount : tallies.tags.size,
    more: [],
  };
}

// 平台给新号起的默认昵称，名字一样也说明不了什么
const DEFAULT_NAMES = [/^用户[\da-z_-]{4,}$/u, /^小红薯[\da-z]{4,}$/u, /^bili_[\da-z_]+$/u, /^手机用户[\da-z]+$/u];
const PLACEHOLDER_NAMES = new Set(["未命名创作者", "匿名用户", "已注销", "账号已注销", "用户已注销"]);
// 太短的名字撞上也不稀奇：中文名至少两个字，纯英文数字至少三个字符
const worthMatching = (key: string) => {
  const length = [...key].length;
  return /\p{L}/u.test(key) && (length >= 3 || (length === 2 && /[^\x00-\x7f]/u.test(key))) && !PLACEHOLDER_NAMES.has(key) && !DEFAULT_NAMES.some((pattern) => pattern.test(key));
};

const CREATOR_TOP = 40;
function creatorMerge(tallies: Tallies): SliceMerge["creators"] {
  if (!tallies.creators.size) return null;
  return {
    top: topOf(tallies.creators, CREATOR_TOP).map((item) => ({ name: item.name, count: item.count, match: worthMatching(nameKey(item.name)) })),
    authored: tallies.authored,
    people: tallies.creators.size,
    more: [],
  };
}

/** v1 的交集照抄（年度汇总给的交集比记录现算的全）；没读过的清单（null）不凑数，和 keptOf 同一个规则 */
function v1Kept(story: StoryData, lists: PlatformLists): SliceMerge["kept"] {
  const x = story.intersection;
  const liked = lists.liked !== null, favorite = lists.favorite !== null;
  return {
    any: liked || favorite ? (lists.liked ?? 0) + (lists.favorite ?? 0) - (liked && favorite ? x.likedFavorite : 0) : null,
    both: liked && favorite ? x.likedFavorite : null,
    watched: lists.watch !== null && (liked || favorite) ? (liked ? x.watchLiked : 0) + (favorite ? x.watchFavorite : 0) - (liked && favorite ? x.allThree : 0) : null,
  };
}

/** 一片的底稿；给了 v1 时留下、最晚一次、最长一段照抄 v1，不再现算 */
function mergeOf(records: PersonalRecordCollection, tallies: Tallies, lists: PlatformLists, story?: StoryData | null): SliceMerge {
  const rows = rowsOf(records);
  const x = story?.intersection;
  return {
    kept: story && x ? v1Kept(story, lists) : keptOf(records, lists),
    media: mediaCounts(rows),
    durations: histogram(rows.flatMap(({ record }) => (finiteCount(record.durationSeconds) ? [record.durationSeconds] : [])), durationBin),
    heat: histogram([...heatOf(rows).values()].map((item) => item.count), heatBin),
    progress: progressCounts(records.watch_history),
    tags: tagMerge(tallies, story),
    creators: creatorMerge(tallies),
    ...(story ? { latest: story.latest, longestRun: story.longestRun ? { ...story.longestRun } : null } : timelineOf(rows)),
  };
}

/** 按记录算一片：和 buildReportModel + buildStoryData 的口径一样 */
function bodyOf(records: PersonalRecordCollection, lists: PlatformLists): Body {
  const rows = rowsOf(records);
  return {
    lists,
    events: rows.length,
    unique: new Set(rows.map(({ record, type }) => record.videoId ?? record.url ?? `${type}:${record.id}`)).size,
    ...timeOf(rows),
    ...shapeOf(rows),
    recent: recentOf(records),
  };
}

/** 和 v1 是同一份数据：v1 里有的直接照抄（App 走年度汇总时，去重数、活跃天数都出自汇总，自己再算会对不上） */
function v1Body(story: StoryData): Body {
  const timed = story.timeSources.platform_action + story.timeSources.archive_action;
  return {
    lists: { watch: story.counts.watch, liked: story.counts.liked, favorite: story.counts.favorite, chat: story.counts.chat },
    events: story.counts.events,
    unique: story.unique,
    timed,
    range: story.range,
    hours: timed ? story.hours.slice() : null,
    days: timed ? story.days.map(([day, count]) => [day, count] as [string, number]) : null,
    peakHour: story.peakHour,
    medianDuration: story.length.medianDuration,
    heat: story.heat ? { sampled: story.heat.sampled, median: story.heat.median, hottest: { ...story.heat.hottest } } : null,
    recent: story.recent.map((card) => ({ ...card })),
  };
}

function directorySyncedAt(directory: PlatformTotalsSource["directory"], key: PlatformKey): string | null {
  const group = objectOf(objectOf(directory)?.[key]);
  const activeId = group?.activeId;
  const accounts = Array.isArray(group?.accounts) ? group.accounts : [];
  const account = typeof activeId === "string" ? objectOf(accounts.find((item) => objectOf(item)?.id === activeId)) : null;
  return typeof account?.lastSyncedAt === "string" && account.lastSyncedAt ? account.lastSyncedAt : null;
}

function sliceOf(adapter: PlatformAdapter, raw: unknown, records: PersonalRecordCollection, tallies: Tallies, source: PlatformTotalsSource): PlatformSlice {
  const story = adapter.v1 ? source.story : null;
  const body = story ? v1Body(story) : bodyOf(records, { ...adapter.lists(raw, records), chat: null });
  // 设置里没勾、手上也没有的那几类（含未授权读私信）：没读过，记 null
  const unread = source.unread?.[adapter.key];
  if (Array.isArray(unread)) for (const list of ["watch", "liked", "favorite", "chat"] as const) if (unread.includes(list) && body.lists[list] === 0) body.lists = { ...body.lists, [list]: null };
  const ready = body.events + Math.max(0, body.lists.chat ?? 0) > 0;
  // 导入的文件不一定是当前账号的：只留文件里的时间
  const synced = story?.source.kind === "archive" ? story.source.updatedAt
    : directorySyncedAt(source.directory, adapter.key) ?? (story ? story.source.updatedAt : adapter.syncedAt?.(raw, records) ?? null);
  return {
    platform: adapter.key,
    ready,
    syncedAt: synced ?? null,
    ...body,
    chat: story ? { detail: story.chat ? { ...story.chat } : null, words: story.lexicon.chat, sharedWords: story.lexicon.shared, contrast: story.lexicon.contrast } : null,
    merge: ready ? mergeOf(records, tallies, body.lists, story) : null,
  };
}

// ---- 跨平台 ----

/**
 * 补数：别的有内容的平台榜上的话题、作者（能并的名字），这个平台也有、可没上自己的榜的，补上它在这儿的作品数。
 * 这样合计时，凡是上了哪个平台榜的名字，各平台的数都是全的
 */
function fillMore(platforms: Record<PlatformKey, PlatformSlice>, tallies: Record<PlatformKey, Tallies>): void {
  const ready = Object.keys(platforms).filter((key) => platforms[key]!.ready && platforms[key]!.merge);
  const byCount = <T extends { name: string; count: number }>(list: T[]) => list.sort((a, b) => b.count - a.count || zhCompare(a.name, b.name));
  for (const key of ready) {
    const merge = platforms[key]!.merge!;
    const others = ready.filter((other) => other !== key).map((other) => platforms[other]!.merge!);
    const own = tallies[key]!;
    if (merge.tags) {
      const mine = new Set(merge.tags.top.map((item) => tagKey(item.name)));
      const wanted = new Set(others.flatMap((other) => other.tags?.top.map((item) => tagKey(item.name)) ?? []));
      merge.tags.more = byCount([...wanted].flatMap((tag) => {
        const entry = mine.has(tag) ? undefined : own.tags.get(tag);
        return entry ? [{ name: entry.name, count: entry.count }] : [];
      }));
    }
    if (merge.creators) {
      // 同一个平台里显示名一样的几位（编号不同）合计时只并一位（作品最多的那位，和 sameCreators 一个名字每个平台只算一次对得上）
      const listed = new Set(topOf(own.creators, CREATOR_TOP));
      const taken = new Set(merge.creators.top.map((item) => nameKey(item.name)));
      const wanted = new Set(others.flatMap((other) => other.creators?.top.filter((item) => item.match).map((item) => nameKey(item.name)) ?? []));
      const best = new Map<string, Tally>();
      for (const person of own.creators.values()) {
        const name = nameKey(person.name);
        if (listed.has(person) || taken.has(name) || !wanted.has(name)) continue;
        if (!best.has(name) || person.count > best.get(name)!.count) best.set(name, person);
      }
      merge.creators.more = byCount([...best.values()].map((person) => ({ name: person.name, count: person.count, match: true })));
    }
  }
}

/** 一个键在几个有内容的平台上出现，就多数了（平台数 − 1）次 */
function overcount(ready: PlatformKey[], tallies: Record<PlatformKey, Tallies>, keysOf: (item: Tallies) => Iterable<string>): number {
  const seen = new Map<string, number>();
  for (const platform of ready) for (const key of new Set(keysOf(tallies[platform]!))) seen.set(key, (seen.get(key) ?? 0) + 1);
  return sum([...seen.values()].map((count) => count - 1));
}

// ---- 推荐流处置 ----

// 「不感兴趣」模式下那条视频也从推荐流里拿掉了，和挡掉算一类；只观察不动手的、读不出来的不算
const HIDDEN_ACTIONS = new Set<string>(["hidden", "disliked", "dislike_failed"]);

/** 按网站（没写网站的是抖音网页）和动作（挡掉 / 插入）数推荐流扩展的处置记录；一条都没有是 null */
export function buildFeedControl(events: readonly FeedFilterEvent[] | null | undefined): FeedControl | null {
  const counted = (Array.isArray(events) ? events : []).filter((event) => event && (HIDDEN_ACTIONS.has(event.action) || event.action === "inserted"));
  if (!counted.length) return null;
  const control: FeedControl = { sites: {}, range: null };
  for (const event of counted) {
    const site = typeof event.site === "string" && event.site ? event.site : "douyin";
    const side = control.sites[site] ??= { hidden: 0, inserted: 0 };
    if (event.action === "inserted") side.inserted += 1;
    else side.hidden += 1;
  }
  const times = counted.map((event) => event.t).filter((time) => Number.isFinite(time) && time > 0);
  if (times.length) control.range = [isoDay(Math.min(...times)), isoDay(Math.max(...times))];
  return control;
}

// ---- 落款 ----

const sharesOf = <L extends string>(parts: Array<[L, number]>): Array<{ label: L; share: number }> | null => {
  const total = sum(parts.map(([, count]) => count));
  return total ? parts.map(([label, count]) => ({ label, share: count / total })) : null;
};
const sharedCount = (story: StoryData) => story.chat?.forms.find((form) => form.code === "share")?.count ?? 0;

/** 抖音报告自己的落款依据：storySignature 读的就是这几样 */
function v1Basis(story: StoryData): SignBasis {
  const bands = (list: StoryData["media"]) => list?.map(({ label, share }) => ({ label, share })) ?? null;
  return {
    peakHour: story.peakHour,
    media: bands(story.media),
    durations: bands(story.durations),
    topTopic: story.topTopic ? { name: story.topTopic.name, count: story.topTopic.count, share: story.topTopic.share } : null,
    topicsCount: story.topicsCount,
    done: story.progress ? story.progress.done : null,
    liked: story.counts.liked,
    favorite: story.counts.favorite,
    unique: story.unique,
    shared: sharedCount(story),
  };
}

/**
 * 落款按合起来的数算，三个词的规则和读法表不变：
 * - 有内容的只有抖音（v1 那一片）：直接用抖音报告自己的落款和依据，和内容年志、海报一字不差。
 * - 几个平台都有内容：钟点直接相加（只有一个平台有钟点就用它自己的高峰），形态、时长、看完程度按条数相加，条数和去重数相加，私信只有 v1 有。
 *   话题只有抖音带（B站分区不算话题）时照抄抖音报告的榜首和话题数（按出现次数占比，和抖音报告同一个口径），
 *   几个平台都带话题时按作品数合并。
 */
function signOf(story: StoryData, platforms: Record<PlatformKey, PlatformSlice>, tallies: Record<PlatformKey, Tallies>, v1Keys: ReadonlySet<PlatformKey>): { profile: StoryData["profile"]; basis: SignBasis } {
  const ready = Object.keys(platforms).filter((key) => platforms[key]!.ready);
  if (!ready.length || ready.every((key) => v1Keys.has(key))) return { profile: story.profile, basis: v1Basis(story) };
  const slices = ready.map((key) => platforms[key]!);
  const merges = slices.flatMap((slice) => (slice.merge ? [slice.merge] : []));
  const clocked = slices.filter((slice) => slice.hours && sum(slice.hours) > 0);
  let peakHour: number | null = null;
  if (clocked.length === 1) peakHour = clocked[0]!.peakHour;
  else if (clocked.length) {
    const hours = Array.from({ length: 24 }, (_, hour) => sum(clocked.map((slice) => slice.hours![hour] ?? 0)));
    const top = Math.max(...hours);
    peakHour = top > 0 ? hours.indexOf(top) : null;
  }
  const media = sharesOf(MEDIA.map(([label, type]) => [label, sum(merges.map((merge) => merge.media?.[type] ?? 0))]));
  const bins = merges.flatMap((merge) => merge.durations ?? []);
  const durations = sharesOf(DURATIONS.map(([label, test]) => [label, sum(bins.filter(([low]) => test(low)).map(([, , count]) => count))]));
  const progress = sharesOf((["done", "mid", "shallow"] as const).map((band) => [band, sum(merges.map((merge) => merge.progress?.[band] ?? 0))]));
  const tagging = ready.filter((key) => tallies[key]!.tagged > 0);
  let topTopic: SignBasis["topTopic"] = null, topicsCount = 0;
  if (tagging.length === 1 && v1Keys.has(tagging[0]!)) {
    topTopic = story.topTopic ? { name: story.topTopic.name, count: story.topTopic.count, share: story.topTopic.share } : null;
    topicsCount = story.topicsCount;
  } else if (tagging.length) {
    // 只有一个平台带话题：它底稿里的榜首和话题数就是合起来的（不用把两万个话题再并一遍、排一遍）
    let best: Tally | undefined;
    if (tagging.length === 1) {
      best = platforms[tagging[0]!]!.merge?.tags?.top[0];
      topicsCount = tallies[tagging[0]!]!.tags.size;
    } else {
      const tags = new Map<string, Tally & { best: number }>();
      for (const key of tagging) for (const [tag, entry] of tallies[key]!.tags) {
        const merged = tags.get(tag) ?? { name: entry.name, count: 0, best: 0 };
        merged.count += entry.count;
        if (entry.count > merged.best) { merged.best = entry.count; merged.name = entry.name; }
        tags.set(tag, merged);
      }
      best = topOf(tags, 1)[0];
      topicsCount = tags.size;
    }
    const tagged = sum(ready.map((key) => tallies[key]!.tagged));
    topTopic = best ? { name: best.name, count: best.count, share: tagged ? best.count / tagged : 0 } : null;
  }
  const total = (pick: (slice: PlatformSlice) => number | null) => sum(slices.map((slice) => pick(slice) ?? 0));
  const counts = { watch: total((slice) => slice.lists.watch), liked: total((slice) => slice.lists.liked), favorite: total((slice) => slice.lists.favorite), chat: story.counts.chat, events: total((slice) => slice.events) };
  const unique = total((slice) => slice.unique);
  const done = progress ? progress[0]!.share : null;
  // 落款表只吃 StoryData 的形状：拿 v1 当底、换上合起来的几样，只用来算三个词，不写回、不存
  const profile = storySignature({ ...story, peakHour, media, durations, progress: progress ? { done: progress[0]!.share, mid: progress[1]!.share, shallow: progress[2]!.share } : null, topTopic, topicsCount, counts, unique });
  return { profile, basis: { peakHour, media, durations, topTopic, topicsCount, done, liked: counts.liked, favorite: counts.favorite, unique, shared: sharedCount(story) } };
}

/**
 * 合计的原料：各平台一片（只收注册过、并且给了数据的平台）、跨平台重合、推荐流处置，以及按合起来的数重算的落款和年份。
 * 年份照 v1 的规则（按最后一条可靠记录定）在有内容的平台里取最晚的那条；都没有带时间的记录就照用 v1 的年份。
 */
export function buildPlatformTotals(source: PlatformTotalsSource, adapters: readonly PlatformAdapter[] = PLATFORM_ADAPTERS): PlatformTotals {
  const { story } = source;
  const platforms: Record<PlatformKey, PlatformSlice> = {};
  const tallies: Record<PlatformKey, Tallies> = {};
  for (const adapter of adapters) {
    const raw = source.feeds[adapter.key];
    if (raw === undefined || platforms[adapter.key]) continue;
    const records = adapter.toRecords(raw);
    tallies[adapter.key] = talliesOf(adapter, records);
    platforms[adapter.key] = sliceOf(adapter, raw, records, tallies[adapter.key]!, source);
  }
  fillMore(platforms, tallies);
  const ready = Object.keys(platforms).filter((key) => platforms[key]!.ready);
  const sign = signOf(story, platforms, tallies, new Set(adapters.filter((adapter) => adapter.v1).map((adapter) => adapter.key)));
  const ends = ready.flatMap((key) => platforms[key]!.range?.[1] ?? []).sort();
  return {
    year: ends.length ? Number(ends[ends.length - 1]!.slice(0, 4)) : story.year,
    generatedAt: story.generatedAt ?? null,
    updatedAt: story.source.updatedAt,
    profile: sign.profile,
    platforms,
    cross: {
      sameTags: overcount(ready, tallies, (item) => item.tags.keys()),
      // 和合计并作者榜同一个认法：按每位作者的显示名，平台默认昵称、太短的名字不并
      sameCreators: overcount(ready, tallies, (item) => [...item.creators.values()].map((person) => nameKey(person.name)).filter(worthMatching)),
      sign: sign.basis,
    },
    feedControl: buildFeedControl(source.feedEvents),
  };
}
