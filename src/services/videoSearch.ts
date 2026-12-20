import type { ChatConversationSummary, ChatMessage } from "../domain/chatRecords";
import type { PersonalRecordCollection, PersonalVideoRecord } from "../domain/personalRecords";
import { douyinWorkId } from "./chatStudio";
import type { VideoPassageHit } from "./knowledge";
import { searchTerms } from "./recordSearch";

export const VIDEO_SOURCES = {
  watch_history: "看过", liked_videos: "喜欢", favorite_videos: "收藏", shared: "聊天分享",
  transcript: "逐字稿", subtitle: "字幕", notes: "笔记", script: "分镜",
} as const;
export type VideoSource = keyof typeof VIDEO_SOURCES;

interface LibraryItem {
  record: PersonalVideoRecord;
  sources: VideoSource[];
  watchedAt: string | null;
  watches: Map<string, string>;
  extra: Map<string, string> | null;
  text: string;
}

export interface VideoMatch {
  key: string;
  record: PersonalVideoRecord;
  sources: VideoSource[];
  watchedAt: string | null;
  details: Array<[string, string]>;
  passages: VideoPassageHit[];
  related?: string[];
  semantic?: boolean;
}

const workNumber = /^\d{8,24}$/u;

// 只解析抖音自己的作品地址。保留短链大小写，未解析的短链不作为普通关键词。
export function videoQuery(input: string): { terms: string[]; shortLink?: string } {
  const number = /^(?:(?:作品(?:编号|ID)|视频ID|aweme_id)\s*[:：=]?\s*)?(\d{8,24})$/iu.exec(input.trim())?.[1];
  if (number) return { terms: [number] };
  const link = input.match(/https?:\/\/[^\s，。！？「」<>）]+/iu)?.[0]?.replace(/[),.]+$/u, "");
  if (link) {
    try {
      const url = new URL(link);
      if (!url.username && !url.password && /^(?:www\.|m\.|v\.)?(?:ies)?douyin\.com$/u.test(url.host)) {
        const id = /^\/(?:share\/)?(?:video|note|item)\/(\d{8,24})(?:\/|$)/u.exec(url.pathname)?.[1]
          ?? url.searchParams.get("modal_id") ?? url.searchParams.get("item_id");
        if (id && workNumber.test(id)) return { terms: [id] };
        if (url.host === "v.douyin.com" && /^\/[\w-]+\/?$/u.test(url.pathname)) {
          const shortLink = `https://v.douyin.com${url.pathname.replace(/\/$/u, "")}/`;
          return { terms: [shortLink], shortLink };
        }
      }
    } catch { /* 正在输入的地址可能尚不完整。 */ }
  }
  return { terms: searchTerms(input) };
}

function watchMonth(time: string) {
  const date = new Date(time);
  return Number.isFinite(date.getTime()) ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}` : "";
}

function videoRecord(videoId: string, title: string): PersonalVideoRecord {
  return { id: `video:${videoId}`, videoId, title: title || `抖音作品 ${videoId}`, author: null, occurredAt: null,
    url: `https://www.douyin.com/video/${videoId}` };
}

// 只在本机快照改变时合并。观看时间只取观看历史，多次观看保留最近一次。
export function buildVideoLibrary(records: PersonalRecordCollection, messages: ChatMessage[], conversations: ChatConversationSummary[] = []) {
  const library = new Map<string, LibraryItem>();
  const names = new Map(conversations.map(row => [row.id, row]));
  function add(record: PersonalVideoRecord, source: VideoSource, message?: ChatMessage) {
    if (record.mediaType === "live") return;
    const videoId = douyinWorkId(record.url) || record.videoId || workIdFromLink(record.url);
    const key = videoId || `record:${record.url || record.id}`;
    let item = library.get(key);
    if (!item) {
      item = { record, watchedAt: null, watches: new Map(), sources: [], extra: null, text: "" };
      library.set(key, item);
    }
    if (!item.sources.includes(source)) item.sources.push(source);
    if (source === "watch_history" && record.occurredAt && record.occurredAtSource !== "unknown") {
      const at = record.occurredAt, month = watchMonth(at);
      if (month) {
        const last = item.watches.get(month);
        if (!last || Date.parse(at) > Date.parse(last)) item.watches.set(month, at);
        if (!item.watchedAt || Date.parse(at) > Date.parse(item.watchedAt)) item.watchedAt = at;
      }
    }
    const first = item.record;
    const mediaType = !first.mediaType || first.mediaType === "unknown" ? record.mediaType ?? first.mediaType : first.mediaType;
    if (first !== record && ((!first.coverUrl && record.coverUrl) || (!first.url && record.url) || (!first.author && record.author) || first.mediaType !== mediaType)) {
      item.record = { ...first, mediaType, url: first.url || record.url, coverUrl: first.coverUrl || record.coverUrl, author: first.author || record.author };
    }
    const extra = (label: string, text?: string | null) => {
      if (text && text !== item.record.title && text !== item.record.author) (item.extra ??= new Map()).set(text, label);
    };
    extra("标题", record.title);
    extra("作者", record.author);
    extra("音乐", record.music?.title);
    extra("音乐人", record.music?.author);
    for (const topic of record.topics ?? []) extra("话题", topic);
    if (message) {
      const contact = message.conversationId && names.get(message.conversationId)?.name;
      const people = item.extra ??= new Map();
      for (const name of [message.conversationName, contact]) if (name && people.get(name) !== "分享人") people.set(name, "聊天对象");
      if (message.senderName) people.set(message.senderName, "分享人");
    }
  }
  for (const source of ["watch_history", "liked_videos", "favorite_videos"] as const) {
    for (const record of records[source]) add(record, source);
  }
  for (const message of messages) {
    const share = message.share;
    if (!share || message.conversationType === "group" || (message.conversationId && names.get(message.conversationId)?.kind === "group")
      || share.kind === "profile" || share.kind === "unavailable") continue;
    const id = douyinWorkId(share.url) ?? workIdFromLink(share.url);
    if (!id) continue;
    add({ ...videoRecord(id, share.title || ""), author: share.author, coverUrl: share.coverUrl, url: share.url,
      mediaType: share.kind === "photo" || share.url?.includes("/note/") ? "image" : "video" }, "shared", message);
  }
  for (const [key, item] of library) {
    const { record } = item;
    if (!record.url && /^\d{1,24}$/u.test(key)) item.record = { ...record, url: `https://www.douyin.com/${record.mediaType === "image" ? "note" : "video"}/${key}` };
    item.text = [record.title, record.author, ...(item.extra?.keys() ?? [])].join("\n").toLowerCase();
  }
  return library;
}

function workIdFromLink(url: string | null) {
  if (!url?.startsWith("https://")) return null;
  const [id] = videoQuery(url).terms;
  return id && workNumber.test(id) ? id : null;
}

// 每次只拆一个中文词，保留用户用空格指定的其他条件。短词枚举两段，长句再按词典分词。
function alternativeTerms(terms: string[]) {
  const options: string[][] = [];
  for (const [index, term] of terms.entries()) {
    if (!/^\p{Script=Han}{4,16}$/u.test(term)) continue;
    const replace = (parts: string[]) => [...terms.slice(0, index), ...parts, ...terms.slice(index + 1)];
    for (let i = 2; i <= term.length - 2; ++i) options.push(replace([term.slice(0, i), term.slice(i)]));
    if (term.length >= 6 && typeof Intl.Segmenter === "function") {
      const parts = [...new Intl.Segmenter("zh-CN", { granularity: "word" }).segment(term)].map(s => s.segment);
      if (parts.length >= 3 && parts.every(s => s.length >= 2)) options.push(replace(parts));
    }
    if (options.length >= 24) break;
  }
  return options;
}

// 只有完整拆词仍找不到时才允许少一个字或省去连接词，线索必须出现在同一段正文里。
function nearbyTerms(word: string) {
  const options: string[][] = [];
  if (/^\p{Script=Han}{5,8}$/u.test(word)) {
    for (let i = 2; i < word.length - 2; i++) options.push([word.slice(0, i), word.slice(i + 1)]);
  }
  if (/^\p{Script=Han}{6,16}$/u.test(word) && typeof Intl.Segmenter === "function") {
    const words = [...new Intl.Segmenter("zh-CN", { granularity: "word" }).segment(word)].map(s => s.segment).filter(s => s.length >= 2);
    if (words.length >= 3 && words.join("").length >= word.length - 3) options.push(words);
  }
  return options;
}

function nearby(text: string, words: string[]) {
  if (!words.every(word => text.includes(word))) return false;
  return text.split("\n").some(line => {
    const body = line.split("#", 1)[0]!;
    const positions = words.map(word => body.indexOf(word));
    return Math.min(...positions) >= 0 && Math.max(...positions) - Math.min(...positions) <= 16;
  });
}

// 采集器返回各词的原文片段，最终仍按整条作品验证拆分是否成立。
export function passageTerms(terms: string[]) {
  const options = alternativeTerms(terms);
  if (terms.length === 1) options.push(...nearbyTerms(terms[0]!));
  if (!options.length) return [];
  return [...new Set([...terms, ...options.flat()])].slice(0, 32);
}

// 完整作品信息和原文排在纯配乐命中前。同档保留前五，再为喜欢、收藏各留最多两个位置。
function rank(rows: VideoMatch[], terms: string[]) {
  const sender: VideoMatch[] = [], direct: VideoMatch[] = [], primary: VideoMatch[] = [], other: VideoMatch[] = [], music: VideoMatch[] = [];
  for (const row of rows) {
    const { title, author, topics } = row.record;
    const words = row.related ?? terms;
    const body = `${title.replace(/#[^\s#]+/gu, "")}\n${author ?? ""}`.toLowerCase();
    if (terms.length === 1 && row.details.some(([text, label]) => label === "分享人" && text.toLowerCase() === terms[0])) sender.push(row);
    else if (terms.length === 1 && (author?.toLowerCase() === terms[0] || title.toLowerCase() === terms[0]
      || row.details.some(([text, label]) => label === "聊天对象" && text.toLowerCase() === terms[0]))) direct.push(row);
    else if (row.passages.length || words.some(term => body.includes(term) || topics?.[0]?.toLowerCase() === term)
      || row.details.some(([, label]) => !["音乐", "音乐人", "话题"].includes(label))) primary.push(row);
    else if (words.some(term => title.toLowerCase().includes(term)) || row.details.some(([, label]) => label === "话题")) other.push(row);
    else music.push(row);
  }
  return [...sender, ...direct, ...promoteSaved(primary), ...promoteSaved(other), ...music];
}

function promoteSaved(rows: VideoMatch[]) {
  if (rows.length <= 20) return rows;
  const tail = rows.slice(5);
  const promoted = new Set<VideoMatch>();
  for (const source of ["favorite_videos", "liked_videos"] as const) {
    let taken = 0;
    for (const row of tail) if (row.sources.includes(source)) {
      promoted.add(row);
      if (++taken === 2) break;
    }
  }
  return [...rows.slice(0, 5), ...promoted, ...tail.filter(row => !promoted.has(row))];
}

export function findVideos(library: Map<string, LibraryItem>, terms: string[], hits: VideoPassageHit[]): VideoMatch[] {
  if (!terms.length) return [];
  const id = terms.length === 1 && workNumber.test(terms[0]!) ? terms[0] : null;
  const shortLink = terms.length === 1 && terms[0]?.startsWith("https://v.douyin.com/") ? terms[0] : null;
  const byVideo = new Map<string, VideoPassageHit[]>();
  for (const hit of hits) {
    const current = byVideo.get(hit.videoId);
    if (current) current.push(hit);
    else byVideo.set(hit.videoId, [hit]);
  }
  const rows: VideoMatch[] = [];
  function collect(key: string, item: LibraryItem | undefined, hits: VideoPassageHit[], related?: string[]) {
    const matched = (field: string) => (related ?? terms).some(term => field.toLowerCase().includes(term));
    const record = item?.record ?? videoRecord(key, hits.find(hit => hit.title)?.title ?? "");
    const details = new Map(item?.extra ? [...item.extra].filter(([text]) => matched(text)) : []);
    const sources = [...(item?.sources ?? [])];
    const passages: VideoPassageHit[] = [];
    for (const hit of hits) {
      const matches = hit.matches.filter(match => matched(match.quote));
      if (hit.title !== record.title && matched(hit.title) && !hit.matches.some(match => match.quote === hit.title)) details.set(hit.title, "解析标题");
      if (matches.length || id || (matched(hit.title) && (!item || hit.title !== record.title))) sources.push(hit.kind);
      if (matches.length) passages.push(related || matches.length !== hit.matches.length ? { ...hit, count: matches.length, matches } : hit);
    }
    passages.sort((a, b) => Number(b.kind === "transcript") - Number(a.kind === "transcript"));
    rows.push({ key, record, sources, details: [...details], watchedAt: item?.watchedAt ?? null, passages, related });
  }
  if (id) {
    if (library.has(id) || byVideo.has(id)) collect(id, library.get(id), byVideo.get(id) ?? []);
    return rows;
  }
  if (shortLink) {
    for (const [key, item] of library) if (item.record.url?.startsWith("https://v.douyin.com/") && videoQuery(item.record.url).shortLink === shortLink) collect(key, item, []);
    return rows;
  }
  const combined = new Map<string, string>();
  for (const [key, passages] of byVideo) combined.set(key, [library.get(key)?.text, ...passages.flatMap(hit => [hit.title, ...hit.matches.map(match => match.quote)])].join("\n").toLowerCase());
  function scan(match: (text: string) => string[] | undefined) {
    for (const [key, item] of library) {
      const found = match(combined.get(key) ?? item.text);
      if (found) collect(key, item, byVideo.get(key) ?? [], found === terms ? undefined : found);
    }
    for (const [key, text] of combined) {
      if (library.has(key)) continue;
      const found = match(text);
      if (found) collect(key, undefined, byVideo.get(key)!, found === terms ? undefined : found);
    }
  }
  scan(text => terms.every(term => text.includes(term)) ? terms : undefined);
  if (!rows.length) {
    const options = alternativeTerms(terms);
    if (options.length) scan(text => options.find(words => words.every(word => text.includes(word))));
  }
  if (!rows.length && terms.length === 1) {
    const options = nearbyTerms(terms[0]!);
    if (options.length) scan(text => options.find(words => nearby(text, words)));
  }
  // 三字线索只允许同一字段内漏一个汉字，避免单字在全文里任意搭配。
  if (!rows.length && terms.length === 1 && /^\p{Script=Han}{3}$/u.test(terms[0]!)) {
    const word = terms[0]!;
    const gaps = [1, 2].map(i => ({ words: [word.slice(0, i), word.slice(i)], pattern: new RegExp(`${word.slice(0, i)}\\p{Script=Han}${word.slice(i)}`, "u") }));
    scan(text => gaps.find(gap => gap.pattern.test(text))?.words);
  }
  return rank(rows, terms);
}

export type VideoType = "all" | "video" | "image";
export function filterVideos(library: Map<string, LibraryItem>, rows: VideoMatch[], month: string, type: VideoType) {
  const counts = Object.fromEntries(Object.keys(VIDEO_SOURCES).map(source => [source, 0])) as Record<VideoSource, number>;
  const videos: VideoMatch[] = [];
  for (const row of rows) {
    if (type !== "all" && row.record.mediaType !== type) continue;
    const at = month && library.get(row.key)?.watches.get(month);
    if (month && !at) continue;
    videos.push(at ? { ...row, watchedAt: at } : row);
    for (const source of row.sources) counts[source]++;
  }
  return { videos, counts };
}
