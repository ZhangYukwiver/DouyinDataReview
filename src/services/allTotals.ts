import { buildPlatformTotals, PLATFORM_ADAPTERS, type PlatformAdapter, type PlatformLists, type PlatformSlice, type PlatformTotals, type PlatformTotalsSource, type SignBasis, type SliceMerge } from "./platformTotals";
import type { StoryCard, StoryChat, StoryData, StoryTermField } from "./storyData";

// 多平台合计（第二段）：把 platformTotals 切好的各平台加成一本 ALL。只讲合起来的数：条数直接相加、不跨平台去重，页面上不分平台。
// 移植自报告引擎的 mergeAll（旧快照兜底那一支在应用里用不上，没搬）。ALL 写进 localStorage 的 content-insights.all，
// 仪表台（story-all-board.html）和年度回顾（story-all-canvas.html）只读这一份，自己不算数。抖音 v1 快照（content-insights.story）不动。

export const ALL_STORAGE_KEY = "content-insights.all";

export interface AllRanked { name: string; count: number; share: number }
export interface AllBand { label: string; count: number; share: number }

/** 字段契约见 .report-work/CONTRACT.md（DESIGN 2.6）。null = 没有任何记录带这一项（页面整块不画）；0 = 读到了、是空的 */
export interface AllTotals {
  year: number;
  generatedAt: string | null;
  /** 最近一次读到数据的时间（不说是哪个平台的） */
  syncedAt: string | null;
  empty: boolean;
  /** 条：看过 + 喜欢 + 收藏，各平台直接相加（不含私信） */
  events: number;
  /** 作品：各平台各自去重后相加，只当占比的分母 */
  works: number;
  lists: PlatformLists;
  kept: SliceMerge["kept"];
  timed: number;
  range: [string, string] | null;
  hours: number[] | null;
  peakHour: number | null;
  days: Array<[string, number]> | null;
  activeDays: number;
  peakDay: string | null;
  peakDayCount: number;
  latest: string | null;
  longestRun: { start: string; minutes: number; count: number } | null;
  topics: { top: AllRanked[]; sure: number; count: number; tagged: number; halfAt: number | null } | null;
  creators: { top: AllRanked[]; sure: number; count: number; authored: number } | null;
  media: { bands: AllBand[]; known: number } | null;
  durations: { bands: AllBand[]; known: number; median: number | null } | null;
  heat: { sampled: number; median: number | null; hottest: { title: string; count: number; url: string | null } | null } | null;
  progress: { done: number; mid: number; shallow: number; counts: { done: number; mid: number; shallow: number }; sampled: number } | null;
  recent: StoryCard[];
  chat: {
    messages: number;
    friend: number | null;
    conversations: number | null;
    callSeconds: number | null;
    forms: StoryChat["forms"];
    top: StoryChat["top"];
    share: StoryChat["share"];
    words: StoryTermField | null;
    sharedWords: StoryTermField | null;
    contrast: StoryData["lexicon"]["contrast"];
  } | null;
  feed: { hidden: number; inserted: number; range: [string, string] | null } | null;
  sign: StoryData["profile"] & { basis: SignBasis | null };
  /** 哪几项是估计（数字前加「大约」）；[] = 都是准数 */
  approx: string[];
}

/**
 * all = 合计原样（剥掉了链接）；masked = 隐私开着时页面该显示的那份（scrubAll 换过名）。
 * 页面隐私开着时用 masked，老快照没有 masked 就自己换名（story-all-bridge.js 的 scrub）
 */
export interface AllTotalsSnapshot { version: 1; generatedAt: string; all: AllTotals; masked?: AllTotals }

const MEDIA_KEYS = [["video", "视频"], ["image", "图文"], ["live", "直播"]] as const;
const DURATION_BANDS = [["< 1 分钟", 0, 60], ["1–10 分钟", 60, 600], ["10 分钟以上", 600, Infinity]] as const;
const PROGRESS_KEYS = ["done", "mid", "shallow"] as const;
const LIST_KEYS = ["watch", "liked", "favorite", "chat"] as const;
const KEPT_KEYS = ["any", "both", "watched"] as const;
// 和数据层同一个比较：不分大小写、数字按大小；同票时排出来的先后和数据层一样
const zhCompare = new Intl.Collator("zh-Hans", { sensitivity: "base", numeric: true }).compare;
const nameKey = (value: string) => String(value).normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
const tagKey = (value: string) => String(value).normalize("NFKC").replace(/^#+/u, "").replace(/\s+/gu, "").toLowerCase();
const nightKey = (iso: string) => { const time = new Date(iso); return Number.isNaN(time.getTime()) ? -1 : (time.getHours() * 60 + time.getMinutes() + 1140) % 1440; };
const total = (list: number[]) => list.reduce((sum, value) => sum + value, 0);
const add = (list: Array<number | null | undefined>) => total(list.map((value) => value ?? 0));
const sumOrNull = (values: Array<number | null | undefined>): number | null => { const got = values.filter((value): value is number => typeof value === "number"); return got.length ? total(got) : null; };
const stamp = (iso: string) => { const value = new Date(iso).getTime(); return Number.isNaN(value) ? -Infinity : value; };

/** 中位数（下中位，和数据层 median 一样取第 ⌊(n−1)/2⌋ 个）落在哪一格，取格子正中：误差不超过半格 */
export function binMedian(bins: ReadonlyArray<readonly [number, number, number]>): number | null {
  const sorted = bins.slice().sort((a, b) => a[0] - b[0]);
  const n = total(sorted.map((bin) => bin[2]));
  if (!n) return null;
  const at = Math.floor((n - 1) / 2);
  let seen = 0;
  for (const [low, width, count] of sorted) { seen += count; if (seen > at) return low + width / 2; }
  return null;
}

type Named = { name: string; count: number; match?: boolean };
type RankedList = { top: Named[]; more: Named[]; size: number };
type RankedEntry = { name: string; count: number; best: number; from: number; own: Map<number, number>; extra: Set<number> };

/**
 * 榜的合并（话题、作者）：同一个键的作品数相加（各平台的底稿除了自己的榜，还补了「别的平台榜上那些键在这儿有几个」，所以候选的数是全的）。
 * sure = 前几名一定排得对：不在任何榜上的键最多也就 Σ（截断了的榜的末名数），比它大的才算稳；只有一个来源时整张榜都稳。
 */
function mergeRanked(lists: RankedList[], keyOf: (item: Named, source: number, index: number) => string | null): { order: RankedEntry[]; sure: number } {
  const byKey = new Map<string, RankedEntry>();
  // 名字的写法取作品最多的那个来源的；一样多取排在前面的来源
  const spell = (entry: RankedEntry, item: Named, source: number) => {
    if (item.count > entry.best || (item.count === entry.best && source < entry.from)) { entry.best = item.count; entry.from = source; entry.name = item.name; }
  };
  lists.forEach((list, source) => {
    list.top.forEach((item, index) => {
      let key = keyOf(item, source, index);
      if (!key) return;
      // 同一个来源里两个条目落到同一个键上（同一平台两位作者显示名一样、编号不同）：平台自己认得出是两个，不并
      const known = byKey.get(key);
      if (known && (known.own.has(source) || known.extra.has(source))) key = `p${source}:${index}`;
      let entry = byKey.get(key);
      if (!entry) { entry = { name: item.name, count: 0, best: -1, from: Infinity, own: new Map(), extra: new Set() }; byKey.set(key, entry); }
      entry.count += item.count;
      entry.own.set(source, index);
      spell(entry, item, source);
    });
  });
  lists.forEach((list, source) => {
    for (const item of list.more) {
      const key = keyOf(item, source, -1);
      const entry = key ? byKey.get(key) : undefined;
      if (!entry || entry.own.has(source) || entry.extra.has(source)) continue;
      entry.count += item.count;
      entry.extra.add(source);
      spell(entry, item, source);
    }
  });
  const order = [...byKey.values()].sort((a, b) => b.count - a.count || zhCompare(a.name, b.name));
  const truncated = lists.filter((list) => list.top.length < list.size);
  const outside = lists.length > 1 ? total(truncated.map((list) => list.top[list.top.length - 1]?.count ?? 0)) : 0;
  let sure = order.length;
  if (lists.length > 1 && truncated.length) { sure = 0; while (sure < order.length && order[sure]!.count > outside) sure += 1; }
  return { order, sure };
}

type Part = { slice: PlatformSlice; merge: SliceMerge };

/** 合计：所有有内容的平台加在一起。对平台一律遍历 Object.keys，多一个平台不用改这里 */
export function mergeAll(input: PlatformTotals): AllTotals {
  const approx = new Set<string>();
  const parts: Part[] = Object.keys(input.platforms).flatMap((key) => {
    const slice = input.platforms[key]!;
    return slice.ready && slice.merge ? [{ slice, merge: slice.merge }] : [];
  });

  // ---- 条数 ----
  const events = add(parts.map((p) => p.slice.events));
  const lists = Object.fromEntries(LIST_KEYS.map((key) => [key, sumOrNull(parts.map((p) => p.slice.lists[key]))])) as unknown as PlatformLists;
  const kept = Object.fromEntries(KEPT_KEYS.map((key) => [key, sumOrNull(parts.map((p) => p.merge.kept[key]))])) as unknown as SliceMerge["kept"];

  // ---- 时间 ----
  const timed = add(parts.map((p) => p.slice.timed));
  const ranges = parts.flatMap((p) => (p.slice.range ? [p.slice.range] : []));
  const range: AllTotals["range"] = ranges.length ? [ranges.map((r) => r[0]).sort()[0]!, ranges.map((r) => r[1]).sort().pop()!] : null;
  const clocked = parts.filter((p) => p.slice.hours && total(p.slice.hours) > 0);
  let hours: number[] | null = null, peakHour: number | null = null;
  if (clocked.length) {
    hours = Array.from({ length: 24 }, (_, hour) => add(clocked.map((p) => p.slice.hours![hour])));
    const top = Math.max(...hours);
    // 只有一个平台有钟点：用它自己的高峰（抖音的 v1 高峰可能出自年度汇总），和落款同一个数
    peakHour = clocked.length === 1 && clocked[0]!.slice.peakHour != null ? clocked[0]!.slice.peakHour : top > 0 ? hours.indexOf(top) : null;
  }
  const perDay = new Map<string, number>();
  for (const p of parts) for (const [day, n] of p.slice.days ?? []) if (n > 0) perDay.set(day, (perDay.get(day) ?? 0) + n);
  const days = perDay.size ? [...perDay].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) : null;
  const busiest = days ? days.slice().sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]! : null;
  const latest = parts.map((p) => p.merge.latest).filter((value): value is string => Boolean(value)).reduce<string | null>((best, time) => (best == null || nightKey(time) > nightKey(best) ? time : best), null);
  const longestRun = parts.map((p) => p.merge.longestRun).filter((run): run is NonNullable<typeof run> => Boolean(run))
    .reduce<SliceMerge["longestRun"]>((best, run) => (best == null || run.minutes > best.minutes || (run.minutes === best.minutes && run.count > best.count) ? run : best), null);

  // ---- 话题（同名并成一个） ----
  let topics: AllTotals["topics"] = null;
  const tagParts = parts.filter((p) => p.merge.tags && p.merge.tags.tagged > 0);
  if (tagParts.length) {
    const tagsOf = (p: Part) => p.merge.tags!;
    const ranked = mergeRanked(tagParts.map((p) => ({ top: tagsOf(p).top, more: tagsOf(p).more, size: tagsOf(p).keys })), (item) => tagKey(item.name) || null);
    const tagged = add(tagParts.map((p) => tagsOf(p).tagged));
    const allKeys = add(tagParts.map((p) => tagsOf(p).keys));
    // 只有一个平台带话题：用它报的话题数（抖音就是抖音报告的 topicsCount，和落款依据同一个数）
    const count = tagParts.length > 1 ? allKeys - input.cross.sameTags : tagsOf(tagParts[0]!).count ?? allKeys;
    // 几个占一半：沿合并后的榜往下走，每个来源各自用到第几个，就按它自己的覆盖曲线数盖住的作品。
    // 只有一个来源时就是它自己的曲线，准；几个来源时，同名话题被别的平台往前挤了、或者走出了某个来源的榜，就只是估计
    let halfAt: number | null = null;
    if (tagParts.every((p) => tagsOf(p).cover.length === tagsOf(p).top.length)) {
      const used = tagParts.map(() => 0), deepest = tagParts.map(() => -1);
      let clean = true;
      for (let step = 0; step < ranked.order.length; step += 1) {
        const entry = ranked.order[step]!;
        for (const [source, index] of entry.own) { used[source]! += 1; deepest[source] = Math.max(deepest[source]!, index); }
        if (entry.extra.size) clean = false;
        const covered = add(tagParts.map((p, source) => (used[source] ? tagsOf(p).cover[Math.min(used[source]!, tagsOf(p).cover.length) - 1] : 0)));
        if (covered * 2 >= tagged) { halfAt = step + 1; break; }
      }
      const drifted = tagParts.some((p, source) => deepest[source] !== used[source]! - 1 || (used[source]! >= tagsOf(p).top.length && tagsOf(p).top.length < tagsOf(p).keys));
      const exact = tagParts.length === 1 || (clean && !drifted && halfAt != null);
      if (halfAt != null && !exact) approx.add("topics.halfAt");
    } else approx.add("topics.halfAt");
    const top = ranked.order.slice(0, 30).map((entry) => ({ name: entry.name, count: entry.count, share: tagged ? entry.count / tagged : 0 }));
    topics = { top, sure: Math.min(ranked.sure, top.length), count: Math.max(count, ranked.order.length), tagged, halfAt };
  }

  // ---- 作者（跨平台名字一样的并成一位；平台默认昵称、太短的名字不并） ----
  let creators: AllTotals["creators"] = null;
  const whoParts = parts.filter((p) => p.merge.creators && p.merge.creators.top.length);
  if (whoParts.length) {
    const whoOf = (p: Part) => p.merge.creators!;
    const ranked = mergeRanked(whoParts.map((p) => ({ top: whoOf(p).top, more: whoOf(p).more, size: whoOf(p).people })),
      (item, source, index) => (item.match ? `n:${nameKey(item.name)}` : index >= 0 ? `p${source}:${index}` : null));
    const authored = add(whoParts.map((p) => whoOf(p).authored));
    let count = add(whoParts.map((p) => whoOf(p).people));
    if (whoParts.length > 1) count -= input.cross.sameCreators;
    const top = ranked.order.slice(0, 12).map((entry) => ({ name: entry.name, count: entry.count, share: authored ? entry.count / authored : 0 }));
    creators = { top, sure: Math.min(ranked.sure, top.length), count: Math.max(count, ranked.order.length), authored };
  }

  // ---- 形态 ----
  let media: AllTotals["media"] = null;
  {
    const counts = MEDIA_KEYS.map(([key]) => add(parts.map((p) => p.merge.media?.[key])));
    const known = total(counts);
    if (known > 0) media = { bands: MEDIA_KEYS.map(([, label], index) => ({ label, count: counts[index]!, share: counts[index]! / known })), known };
  }

  // ---- 时长 ----
  let durations: AllTotals["durations"] = null;
  {
    const counts = DURATION_BANDS.map(() => 0);
    const bins: Array<[number, number, number]> = [];
    const sources: Part[] = [];
    for (const p of parts) {
      if (!p.merge.durations) continue;
      sources.push(p);
      bins.push(...p.merge.durations);
      for (const [low, , n] of p.merge.durations) { const band = DURATION_BANDS.findIndex(([, lo, hi]) => low >= lo && low < hi); if (band >= 0) counts[band]! += n; }
    }
    const known = total(counts);
    if (known > 0) {
      // 只有一个来源：它自己的中位数（准）；几个来源：合起来的直方取中位那一格的正中（误差不超过半格）
      const median = sources.length === 1 ? sources[0]!.slice.medianDuration ?? binMedian(bins) : binMedian(bins);
      durations = { bands: DURATION_BANDS.map(([label], index) => ({ label, count: counts[index]!, share: counts[index]! / known })), known, median };
    }
  }

  // ---- 内容热度（点赞数，内容自己的属性） ----
  let heat: AllTotals["heat"] = null;
  {
    const bins: Array<[number, number, number]> = [];
    const sources: Part[] = [];
    let sampled = 0, hottest: NonNullable<AllTotals["heat"]>["hottest"] = null;
    for (const p of parts) {
      const own = p.slice.heat;
      if (own?.hottest && (!hottest || own.hottest.count > hottest.count)) hottest = own.hottest;
      if (!p.merge.heat) continue;
      sources.push(p);
      bins.push(...p.merge.heat);
      sampled += total(p.merge.heat.map((bin) => bin[2]));
    }
    if (sampled > 0) {
      const median = sources.length === 1 ? sources[0]!.slice.heat?.median ?? binMedian(bins) : binMedian(bins);
      heat = { sampled, median, hottest: hottest ? { ...hottest } : null };
    }
  }

  // ---- 看完程度（看过里带进度的） ----
  let progress: AllTotals["progress"] = null;
  {
    const counts = PROGRESS_KEYS.map((key) => add(parts.map((p) => p.merge.progress?.[key])));
    const sampled = total(counts);
    if (sampled > 0) progress = { done: counts[0]! / sampled, mid: counts[1]! / sampled, shallow: counts[2]! / sampled, counts: { done: counts[0]!, mid: counts[1]!, shallow: counts[2]! }, sampled };
  }

  // ---- 最近留下的几条：各平台按自己的先后轮着排（喜欢、收藏多半没有时间，跨平台比不了先后）；留下的在前，看过的在后 ----
  const recent: StoryCard[] = [];
  {
    const seen = new Set<string>();
    const queue = (keptFirst: boolean) => parts.map((p) => p.slice.recent.filter((card) => (card.kind === "watch") !== keptFirst));
    for (const group of [queue(true), queue(false)]) {
      for (let round = 0; recent.length < 8 && group.some((list) => list.length > round); round += 1) {
        for (const list of group) {
          const card = list[round];
          if (!card || recent.length >= 8) continue;
          const key = card.url || `${card.title}|${card.author}`;
          if (seen.has(key)) continue;
          seen.add(key);
          recent.push({ ...card });
        }
      }
    }
  }

  // ---- 私信：条数各平台相加，细节从带私信细节的那一片取 ----
  let chat: AllTotals["chat"] = null;
  if (lists.chat != null) {
    const own = parts.find((p) => p.slice.chat)?.slice.chat ?? null;
    const detail = own?.detail ?? null;
    chat = {
      messages: lists.chat,
      friend: detail ? detail.friendMessages : null,
      conversations: detail ? detail.conversations : null,
      callSeconds: detail ? detail.callSeconds : null,
      forms: detail ? detail.forms.map((form) => ({ ...form })) : [],
      top: detail ? detail.top.map((item) => ({ ...item })) : [],
      share: detail?.share ? { ...detail.share } : null,
      words: own?.words ?? null,
      sharedWords: own?.sharedWords ?? null,
      contrast: own?.contrast ?? null,
    };
  }

  // ---- 推荐流：挡掉 / 插进来，各网站相加 ----
  const sites = input.feedControl ? Object.values(input.feedControl.sites) : [];
  const feed: AllTotals["feed"] = input.feedControl ? { hidden: add(sites.map((site) => site.hidden)), inserted: add(sites.map((site) => site.inserted)), range: input.feedControl.range } : null;

  // 最近一次读到数据的时间：各平台里最晚的那次同步（不说是哪个平台的），没有就用 v1 快照的
  const synced = parts.map((p) => p.slice.syncedAt).filter((value): value is string => Boolean(value)).reduce<string | null>((best, time) => (best == null || stamp(time) > stamp(best) ? time : best), null);

  return {
    year: input.year,
    generatedAt: input.generatedAt,
    syncedAt: synced ?? input.updatedAt,
    empty: events === 0 && !((lists.chat ?? 0) > 0),
    events,
    works: add(parts.map((p) => p.slice.unique)),
    lists,
    kept,
    timed,
    range,
    hours,
    peakHour,
    days,
    activeDays: days ? days.length : 0,
    peakDay: busiest ? busiest[0] : null,
    peakDayCount: busiest ? busiest[1] : 0,
    latest,
    longestRun: longestRun ? { ...longestRun } : null,
    topics,
    creators,
    media,
    durations,
    heat,
    progress,
    recent,
    chat,
    feed,
    sign: { ...input.profile, basis: input.cross.sign },
    approx: [...approx].sort(),
  };
}

/** 合计算崩了（不该出现）：退成「什么都没读到」的空合计，approx 里记一笔 error，页面显示空状态，不拖垮工作台 */
function emptyTotals(year: number, profile: StoryData["profile"]): AllTotals {
  return {
    year, generatedAt: null, syncedAt: null, empty: true, events: 0, works: 0, lists: { watch: null, liked: null, favorite: null, chat: null },
    kept: { any: null, both: null, watched: null }, timed: 0, range: null, hours: null, peakHour: null, days: null, activeDays: 0, peakDay: null,
    peakDayCount: 0, latest: null, longestRun: null, topics: null, creators: null, media: null, durations: null, heat: null, progress: null,
    recent: [], chat: null, feed: null, sign: { ...profile, basis: null }, approx: ["error"],
  };
}

/** 从抖音 v1 和各平台取到的原始数据直接算到 ALL */
export function buildAllTotals(source: PlatformTotalsSource, adapters: readonly PlatformAdapter[] = PLATFORM_ADAPTERS): AllTotals {
  try {
    return mergeAll(buildPlatformTotals(source, adapters));
  } catch (error) {
    console.error("[all totals] merge failed", error);
    return emptyTotals(source.story?.year ?? new Date().getFullYear(), source.story?.profile ?? { title: "", english: "", name: "", nameEnglish: "", reading: "" });
  }
}

// 页面不读链接：url / 封面 / 头像里带着平台域名，写进快照前一律剥掉
const LINK_KEYS = new Set(["url", "coverUrl", "avatarUrl"]);
export function stripLinks<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripLinks) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !LINK_KEYS.has(key)).map(([key, item]) => [key, stripLinks(item)])) as T;
}

/**
 * 隐私换名：作者、作品标题、会话、聊天里的词、话题都换成占位名（和抖音卡片墙一样，话题也换成「话题 N」）。
 * 同一个名字在各处换成同一个占位：话题榜、落款依据里的榜首、转来卡片上的话题词、对照词按话题的比法（不分大小写、去开头 #）共用一张表，
 * 页面拿占位名照样对得上。数字、落款的三个词和读法不动（那是页面替人写的，不是隐私）
 */
export function scrubAll(all: AllTotals): AllTotals {
  const copy = JSON.parse(JSON.stringify(all)) as AllTotals;
  const namer = (prefix: string, keyOf: (name: string) => string = (name) => name) => {
    const seen = new Map<string, string>();
    return <T extends string | null | undefined>(name: T): T => {
      if (name == null || name === "") return name;
      const key = keyOf(name);
      if (!seen.has(key)) seen.set(key, `${prefix} ${seen.size + 1}`);
      return seen.get(key) as T;
    };
  };
  const person = namer("博主"), title = namer("作品"), friend = namer("会话"), word = namer("词"), topic = namer("话题", tagKey);
  for (const item of copy.topics?.top ?? []) item.name = topic(item.name);
  if (copy.sign.basis?.topTopic) copy.sign.basis.topTopic.name = topic(copy.sign.basis.topTopic.name);
  for (const item of copy.creators?.top ?? []) item.name = person(item.name);
  for (const card of copy.recent) { card.title = title(card.title); card.author = person(card.author); }
  if (copy.heat?.hottest) copy.heat.hottest.title = title(copy.heat.hottest.title);
  const chat = copy.chat;
  if (chat) {
    for (const item of chat.top) item.name = friend(item.name);
    if (chat.share) { chat.share.title = title(chat.share.title); chat.share.author = person(chat.share.author); }
    for (const item of chat.words?.top ?? []) item.name = word(item.name);
    for (const item of chat.sharedWords?.top ?? []) item.name = topic(item.name);
    if (chat.contrast) chat.contrast = { both: chat.contrast.both.map(topic), sharedOnly: chat.contrast.sharedOnly.map(topic), likedOnly: chat.contrast.likedOnly.map(topic) };
  }
  return copy;
}

// generatedAt 每次重算都会变（v1 记的是算的时刻），比较时不看它：数没变就不重写，页面也就不会因为一个 storage 事件白白重载
const comparable = (all: unknown) => JSON.stringify({ ...(all as object), generatedAt: null });

/** 写进 localStorage；和已存的一样就不写。返回写了没有 */
export function writeAllTotals(all: AllTotals, storage: Storage | undefined = globalThis.localStorage): boolean {
  try {
    if (!storage) return false;
    const clean = stripLinks(all);
    const stored = storage.getItem(ALL_STORAGE_KEY);
    if (stored) {
      const previous = JSON.parse(stored) as Partial<AllTotalsSnapshot> | null;
      if (previous?.version === 1 && previous.all && previous.masked && comparable(previous.all) === comparable(clean)) return false;
    }
    const snapshot: AllTotalsSnapshot = { version: 1, generatedAt: new Date().toISOString(), all: clean, masked: scrubAll(clean) };
    storage.setItem(ALL_STORAGE_KEY, JSON.stringify(snapshot));
    return true;
  } catch {
    return false; // 隐私窗口 / 存储满：页面退回空状态
  }
}

// 仪表台记下「这份合计的开场放过了」；换了数据来源一起清掉，下一份照常放开场
export const ALL_BOARD_INTRO_KEY = "content-insights.all.board-intro";

export function clearAllTotals(storage: Storage | undefined = globalThis.localStorage): void {
  try { storage?.removeItem(ALL_STORAGE_KEY); storage?.removeItem(ALL_BOARD_INTRO_KEY); } catch { /* nothing stored */ }
}
