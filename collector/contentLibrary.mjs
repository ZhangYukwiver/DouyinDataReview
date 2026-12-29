import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";

import { documentOf } from "./knowledgeBase.mjs";
import { renameRetrying } from "./renameRetrying.mjs";

/**
 * The cross-platform content index is deliberately independent from records.json.
 * Platform collectors can write snapshots here without changing the existing
 * account-specific Douyin record format. `sourceAccounts` keeps the identity
 * dimension while one canonical item represents the same platform object.
 */
export const CONTENT_LIBRARY_SCHEMA_VERSION = 1;
export const CONTENT_PLATFORMS = ["douyin", "bilibili", "kuaishou", "heybox"];
export const CONTENT_SIGNALS = ["watched", "liked", "favorited", "saved", "manual"];
const MAX_ENTRIES = 200_000;
const MAX_TOPICS = 10_000;
const MAX_TOPIC_ITEMS = 50_000;
const MAX_TEXT = 200_000;
const MAX_TITLE = 500;
const MAX_URL = 4_096;
const MAX_ID = 300;
const MAX_ACCOUNT_ID = 100;
const MAX_ACCOUNT_NAME = 200;
const MAX_SEARCH = 200;
const STABLE_PLATFORM_TIMESTAMP = "1970-01-01T00:00:00.000Z";
const SEARCH_STOP_WORDS = new Set("的 是 在 了 吗 呢 和 与 及 有 我 你 它 这 那 一个 什么 如何 怎么 哪些 是否 可以 请问 the a an is are of to and or in on for with what how why".split(" "));

function text(value, limit) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const valueText = String(value).trim();
  return valueText ? valueText.slice(0, limit) : null;
}

function optionalDate(value) {
  const valueText = text(value, 100);
  if (!valueText) return null;
  const time = Date.parse(valueText);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function latestTimestamp(...values) {
  return values.map(optionalDate).filter(Boolean).sort().at(-1) ?? null;
}

function earliestTimestamp(...values) {
  return values.map(optionalDate).filter(Boolean).sort().at(0) ?? null;
}

function validId(value, limit = MAX_ID) {
  const valueText = text(value, limit);
  return valueText && !/[\u0000\u0001-\u001F\u007F/\\]/u.test(valueText) ? valueText : null;
}

function validPlatform(value) {
  return CONTENT_PLATFORMS.includes(value) ? value : null;
}

function normalizeUrl(value) {
  const valueText = text(value, MAX_URL);
  if (!valueText) return null;
  try {
    const url = new URL(valueText);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function normalizeSignals(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item) => CONTENT_SIGNALS.includes(item)))];
}

function normalizeAccountRef(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const accountId = validId(value.accountId ?? value.id, MAX_ACCOUNT_ID);
  if (!accountId) return null;
  return {
    accountId,
    accountName: text(value.accountName ?? value.name, MAX_ACCOUNT_NAME),
    signals: normalizeSignals(value.signals ?? value.actions),
    lastSeenAt: optionalDate(value.lastSeenAt ?? value.seenAt),
    watchPercent: Number.isFinite(value.watchPercent) ? Math.max(0, Math.min(100, value.watchPercent)) : null,
    watchedAt: optionalDate(value.watchedAt),
    ...(optionalDate(value.localWatch?.at) ? { localWatch: { at: optionalDate(value.localWatch.at),
      percent: Number.isFinite(value.localWatch.percent) ? Math.min(100, Math.max(0, value.localWatch.percent)) : null } } : {}),
    likedAt: optionalDate(value.likedAt),
    materials: (Array.isArray(value.materials) ? value.materials : []).map(normalizeMaterial).filter(Boolean).slice(0, 100),
  };
}

function storedContentKey(platform, contentId) {
  const id = validId(contentId);
  return id && typeof platform === "string" && /^[a-z\d][a-z\d_-]{0,39}$/u.test(platform) ? `${platform}:${id}` : null;
}

export function contentKey(platform, contentId) {
  return validPlatform(platform) ? storedContentKey(platform, contentId) : null;
}

function normalizeMaterial(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const kind = text(value.kind, 40);
  const materialText = text(value.text ?? value.body, MAX_TEXT);
  if (!kind || !materialText) return null;
  return {
    kind,
    key: text(value.key, MAX_ID),
    title: text(value.title, MAX_TITLE),
    text: materialText,
    createdAt: optionalDate(value.createdAt),
    source: text(value.source, 100),
  };
}

function mergeAccounts(current, incoming) {
  const byId = new Map((Array.isArray(current) ? current : []).map((item) => [item.accountId, {
    ...item,
    signals: [...item.signals],
    materials: (item.materials ?? []).map(material => ({ ...material })),
  }]));
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const account = normalizeAccountRef(item);
    if (!account) continue;
    const existing = byId.get(account.accountId);
    if (!existing) {
      byId.set(account.accountId, account);
      continue;
    }
    const progress = (account.watchedAt ?? "") > (existing.watchedAt ?? "")
      || (account.watchedAt === existing.watchedAt && account.watchPercent != null)
      ? account : existing;
    byId.set(account.accountId, {
      accountId: account.accountId,
      accountName: account.accountName ?? existing.accountName,
      signals: [...new Set([...existing.signals, ...account.signals])],
      lastSeenAt: latestTimestamp(account.lastSeenAt, existing.lastSeenAt),
      watchPercent: progress.watchPercent,
      watchedAt: progress.watchedAt,
      ...(account.localWatch || existing.localWatch ? { localWatch:
        (account.localWatch?.at ?? "") >= (existing.localWatch?.at ?? "") ? account.localWatch : existing.localWatch } : {}),
      likedAt: latestTimestamp(account.likedAt, existing.likedAt),
      materials: mergeMaterials(existing.materials, account.materials),
    });
  }
  return [...byId.values()].sort((left, right) => left.accountId.localeCompare(right.accountId));
}

function normalizeEntry(value, fallbackKey = null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { platform } = value;
  const contentId = validId(value.contentId ?? value.nativeId);
  // A persisted entry keeps its original platform key after its collector is removed.
  const key = fallbackKey === null ? contentKey(platform, contentId) : storedContentKey(platform, contentId);
  if (!key || (fallbackKey !== null && fallbackKey !== key)) return null;
  const now = new Date().toISOString();
  const materials = (Array.isArray(value.materials) ? value.materials : []).map(normalizeMaterial).filter(Boolean).slice(0, 100);
  return {
    key,
    platform,
    contentId,
    contentType: text(value.contentType ?? value.type, 40) ?? "unknown",
    title: text(value.title, MAX_TITLE) ?? "",
    body: text(value.body ?? value.text, MAX_TEXT),
    author: text(value.author, MAX_TITLE),
    authorId: validId(value.authorId, MAX_ID),
    url: normalizeUrl(value.url),
    coverUrl: normalizeUrl(value.coverUrl ?? value.cover),
    durationSeconds: Number.isFinite(value.durationSeconds) && value.durationSeconds > 0 ? value.durationSeconds : null,
    mediaType: text(value.mediaType, 40),
    publishedAt: optionalDate(value.publishedAt),
    stats: value.stats && typeof value.stats === "object" && !Array.isArray(value.stats) ? { ...value.stats } : null,
    topics: Array.isArray(value.topics) ? [...new Set(value.topics.map((item) => text(item, 100)).filter(Boolean))].slice(0, 100) : [],
    materials,
    sourceAccounts: mergeAccounts([], value.sourceAccounts ?? (value.accountId ? [{
      accountId: value.accountId,
      accountName: value.accountName,
      signals: value.signals ?? value.actions ?? [value.signal].filter(Boolean),
      lastSeenAt: value.lastSeenAt,
      watchPercent: value.watchPercent,
      watchedAt: value.watchedAt,
      localWatch: value.localWatch,
      likedAt: value.likedAt,
      materials: value.accountMaterials,
    }] : [])),
    firstSeenAt: optionalDate(value.firstSeenAt) ?? now,
    lastSeenAt: optionalDate(value.lastSeenAt) ?? now,
    savedAt: optionalDate(value.savedAt),
    updatedAt: optionalDate(value.updatedAt) ?? optionalDate(value.lastSeenAt) ?? now,
  };
}

// 两端均由 normalizeEntry 生成，调用方按规范化后的 key 合并。
function mergeEntry(current, next) {
  let stats = next.stats ?? current.stats;
  if (current.platform === "bilibili" && current.stats && next.stats) {
    // A recommendation or an older history snapshot can omit counts already read from the video detail.
    const measured = Object.entries(next.stats).filter(([, value]) => value != null);
    stats = { ...next.stats, ...current.stats, ...Object.fromEntries(measured) };
  }
  return {
    ...current,
    ...next,
    contentType: next.contentType === "unknown" ? current.contentType : next.contentType,
    title: next.title || current.title,
    body: next.body || current.body,
    author: next.author || current.author,
    authorId: next.authorId || current.authorId,
    url: next.url || current.url,
    coverUrl: next.coverUrl || current.coverUrl,
    durationSeconds: next.durationSeconds ?? current.durationSeconds,
    mediaType: next.mediaType || current.mediaType,
    publishedAt: next.publishedAt || current.publishedAt,
    stats,
    topics: [...new Set([...(current.topics ?? []), ...(next.topics ?? [])])].slice(0, 100),
    materials: mergeMaterials(current.materials, next.materials),
    sourceAccounts: mergeAccounts(current.sourceAccounts, next.sourceAccounts),
    firstSeenAt: earliestTimestamp(current.firstSeenAt, next.firstSeenAt) ?? STABLE_PLATFORM_TIMESTAMP,
    lastSeenAt: latestTimestamp(current.lastSeenAt, next.lastSeenAt) ?? STABLE_PLATFORM_TIMESTAMP,
    savedAt: next.savedAt || current.savedAt,
    updatedAt: latestTimestamp(current.updatedAt, next.updatedAt) ?? STABLE_PLATFORM_TIMESTAMP,
  };
}

function mergeMaterials(current, incoming) {
  const map = new Map();
  for (const item of [...(current ?? []), ...(incoming ?? [])]) {
    const material = normalizeMaterial(item);
    if (!material) continue;
    const key = `${material.kind}:${material.key ?? ""}`;
    map.set(key, material);
  }
  return [...map.values()].slice(0, 100);
}

function normalizeTopic(value, fallbackId = null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = validId(value.id ?? fallbackId, 100);
  const name = text(value.name, 120);
  if (!id || !name) return null;
  const items = [...new Set((Array.isArray(value.items) ? value.items : []).map((item) => {
    if (typeof item === "string") return item;
    return item && typeof item === "object" ? storedContentKey(item.platform, item.contentId) ?? text(item.key, MAX_ID) : null;
  }).filter(Boolean))].slice(0, MAX_TOPIC_ITEMS);
  const now = new Date().toISOString();
  return {
    id,
    name,
    description: text(value.description, 500),
    items,
    createdAt: optionalDate(value.createdAt) ?? now,
    updatedAt: optionalDate(value.updatedAt) ?? now,
  };
}

function normalizeRevision(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function emptySnapshot() {
  return { schemaVersion: CONTENT_LIBRARY_SCHEMA_VERSION, revision: 0, updatedAt: null, entries: {}, topics: [] };
}

function normalizeSnapshot(value) {
  const snapshot = emptySnapshot();
  if (!value || typeof value !== "object" || Array.isArray(value)) return snapshot;
  snapshot.revision = normalizeRevision(value.revision);
  const entries = value.entries && typeof value.entries === "object" && !Array.isArray(value.entries) ? value.entries : {};
  let count = 0;
  for (const [key, item] of Object.entries(entries)) {
    const normalized = normalizeEntry(item, key);
    if (!normalized) continue;
    snapshot.entries[normalized.key] = normalized;
    if (++count >= MAX_ENTRIES) break;
  }
  const topics = Array.isArray(value.topics) ? value.topics.map((item) => normalizeTopic(item)).filter(Boolean).slice(0, MAX_TOPICS) : [];
  const seenTopics = new Set();
  for (const topic of topics) {
    if (seenTopics.has(topic.id)) continue;
    seenTopics.add(topic.id);
    snapshot.topics.push(topic);
  }
  snapshot.updatedAt = optionalDate(value.updatedAt);
  return snapshot;
}

function tokenize(value) {
  const normalized = String(value ?? "").normalize("NFKC").toLowerCase();
  const result = [];
  for (const word of normalized.match(/[\u3400-\u9FFF]+|(?:(?![\u3400-\u9FFF])[\p{L}\p{N}])+/gu) ?? []) {
    if (/^[\u3400-\u9FFF]/u.test(word)) {
      for (let index = 0; index < word.length; index += 1) {
        if (!SEARCH_STOP_WORDS.has(word[index])) result.push(word[index]);
        if (index + 1 < word.length && !SEARCH_STOP_WORDS.has(word.slice(index, index + 2))) result.push(word.slice(index, index + 2));
      }
    } else if (!SEARCH_STOP_WORDS.has(word) && word.length < 100) result.push(word);
  }
  return result;
}

function matchesFilter(entry, filters) {
  if (filters.platform && entry.platform !== filters.platform) return false;
  if (filters.contentType && entry.contentType !== filters.contentType) return false;
  const { accountId, signal } = filters;
  if (!accountId && !signal) return true;
  return entry.sourceAccounts.some(item => {
    if (accountId && item.accountId !== accountId) return false;
    if (signal === "saved" || signal === "manual") return item.signals.includes("saved") || item.signals.includes("manual");
    return !signal || item.signals.includes(signal);
  });
}

function matchingEntries(snapshot, filters) {
  const topic = filters.topicId && snapshot.topics.find(item => item.id === filters.topicId);
  if (filters.topicId) return (topic?.items ?? []).map(key => snapshot.entries[key])
    .filter(entry => entry?.key && matchesFilter(entry, filters));
  const rows = [];
  for (const key in snapshot.entries) {
    const entry = snapshot.entries[key];
    if (matchesFilter(entry, filters)) rows.push(entry);
  }
  return rows;
}

// watchedAt 在入库时已经归一化为 ISO 时间，翻页时只需比较对应账号的值。
function watchTime(entry, accountId) {
  let latest = "";
  for (const item of entry.sourceAccounts) {
    if ((!accountId || item.accountId === accountId) && item.watchedAt && item.watchedAt > latest) latest = item.watchedAt;
  }
  return latest;
}

function entrySearchText(entry) {
  const fields = [entry.title, entry.body, entry.author, entry.authorId, entry.platform, entry.contentType, ...entry.topics];
  for (const item of entry.materials) fields.push(item.title, item.text);
  return fields.filter(Boolean).join(" ").normalize("NFKC").toLowerCase();
}

function searchTerms(query) {
  const terms = [...new Set(tokenize(query))];
  const primary = new Set(terms.filter((term) => term.length > 1 || !/^[\u3400-\u9FFF]$/u.test(term)));
  return { terms, primary };
}

function scoreEntry(entry, { terms, primary }, haystack) {
  if (!terms.length) return 0;
  let score = 0;
  let matchedPrimary = 0;
  for (const term of terms) {
    const at = haystack.indexOf(term);
    if (at < 0) continue;
    score += 1;
    if (primary.has(term)) matchedPrimary += 1;
    if (entry.title.toLowerCase().includes(term)) score += 4;
    if (entry.author?.toLowerCase().includes(term)) score += 2;
  }
  return primary.size && matchedPrimary === 0 ? 0 : score;
}

function searchRows(rows, query, watched, cached) {
  const tokens = searchTerms(query);
  if (!tokens.terms.length) return [];
  // 只缓存当前列表的短文本。逐字稿、笔记等按账号读取的内容随时会变。
  const texts = cached && (cached.texts ??= new Array(rows.length));
  const searchText = (entry, index) => {
    if (!texts || entry !== cached.rows[index]) return entrySearchText(entry);
    if (texts[index] !== undefined) return texts[index];
    const value = entrySearchText(entry);
    if (value.length <= 256) texts[index] = value;
    return value;
  };
  // 观看历史按观看时间排列，只需判断是否命中，无需再按相关度打分和排序。
  if (watched) {
    const required = tokens.primary.size ? [...tokens.primary] : tokens.terms;
    return rows.filter((entry, index) => {
      const value = searchText(entry, index);
      for (const term of required) if (value.includes(term)) return true;
      return false;
    });
  }
  const ranked = [];
  rows.forEach((entry, index) => {
    const score = scoreEntry(entry, tokens, searchText(entry, index));
    if (score > 0) ranked.push({ entry, score });
  });
  ranked.sort((left, right) => right.score - left.score || compareEntries(left.entry, right.entry));
  return ranked.map(item => item.entry);
}

function compareEntries(left, right) {
  const leftTime = left.platform === "bilibili" ? left.lastSeenAt : left.updatedAt;
  const rightTime = right.platform === "bilibili" ? right.lastSeenAt : right.updatedAt;
  return rightTime.localeCompare(leftTime)
    || right.lastSeenAt.localeCompare(left.lastSeenAt)
    || left.key.localeCompare(right.key);
}

function snippet(entry, query, limit = 260) {
  const source = [entry.body, ...(entry.materials ?? []).map((item) => item.text), entry.title].filter(Boolean).join("\n");
  const terms = tokenize(query);
  const lower = source.toLowerCase();
  const offset = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((item) => item >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, offset - Math.floor(limit / 3));
  return `${start > 0 ? "…" : ""}${source.slice(start, start + limit)}${start + limit < source.length ? "…" : ""}`;
}

function publicEntry(entry, includeText = false) {
  if (!entry) return null;
  const result = {
    ...entry,
    sourceAccounts: entry.sourceAccounts.map(({ materials: _materials, ...item }) => ({ ...item, signals: [...item.signals] })),
    materials: (entry.materials ?? []).map((item) => ({ ...item })),
  };
  if (!includeText) {
    delete result.body;
    result.materials = result.materials.map(({ text: _text, ...item }) => item);
  }
  return result;
}

function projectEntry(entry, accountId, materials = undefined) {
  if (!entry || !accountId) return entry;
  return {
    ...entry,
    sourceAccounts: entry.sourceAccounts.filter((item) => item.accountId === accountId),
    ...(materials === undefined ? { materials: [] } : { materials }),
  };
}

function analysisAccountKey(platform, accountId) {
  return `${platform}:${accountId}`;
}

async function mapConcurrent(values, limit, mapper) {
  const list = Array.from(values);
  const result = new Array(list.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= list.length) return;
      result[index] = await mapper(list[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return result;
}

function recordId(record) {
  return validId(record?.videoId)
    ?? validId(record?.contentId)
    ?? validId(record?.photoId ?? record?.photo_id)
    ?? validId(record?.bvid)
    ?? validId(record?.aid)
    ?? (typeof record?.url === "string" ? /\/(?:video|short-video|note|item)\/([A-Za-z0-9_-]+)/u.exec(record.url)?.[1] : null)
    ?? (typeof record?.id === "string" ? record.id.replace(/^(?:watch_history|liked_videos|favorite_videos):/u, "") : null);
}

function mediaTypeOf(record, platform) {
  if (record?.is_atlas === true || record?.isAtlas === true) return "image";
  const value = String(record?.mediaType ?? record?.type ?? "").trim().toLowerCase();
  if (value === "video") return "video";
  if (value === "image" || value === "normal" || value === "note" || value === "图文") return "image";
  if (value === "live") return "live";
  if (/\/note\//u.test(record?.url ?? "")) return "image";
  return platform === "bilibili" || /\/video\//u.test(record?.url ?? "") ? "video" : null;
}

function recordToContent(record, platform, accountId, accountName, signal, sourceTimestamp = null) {
  const contentId = recordId(record);
  if (!contentId) return null;
  const mediaType = mediaTypeOf(record, platform);
  const eventTime = platform === "bilibili"
    ? ({ watched: record.watchedAt, favorited: record.favoritedAt, saved: record.savedAt }[signal])
    : record.occurredAt ?? record.watchedAt ?? record.savedAt ?? record.updatedAt ?? record.exportedAt ?? record.fetchedAt ?? record.publishedAt ?? record.published_at ?? sourceTimestamp;
  const observedAt = optionalDate(eventTime) ?? STABLE_PLATFORM_TIMESTAMP;
  const derivedStats = record.stats ?? (
    record.like_count != null || record.view_count != null || record.comment_count != null
      ? {
        likeCount: record.like_count ?? null,
        viewCount: record.view_count ?? null,
        commentCount: record.comment_count ?? null,
      }
      : null
  );
  return {
    platform,
    contentId,
    contentType: record.contentType ?? mediaType,
    title: record.title ?? record.desc ?? "",
    body: record.body ?? record.description ?? null,
    author: record.author ?? record.user?.nickname ?? record.owner?.name ?? null,
    authorId: record.authorId ?? record.author_id ?? record.user?.user_id ?? record.owner?.mid ?? null,
    url: record.url ?? null,
    coverUrl: record.coverUrl ?? record.cover_url ?? record.cover ?? null,
    durationSeconds: record.durationSeconds,
    watchedAt: signal === "watched" ? observedAt : null,
    likedAt: signal === "liked" ? record.likedAt : null,
    watchPercent: signal === "watched" ? record.watchProgress?.percent
      ?? (record.progress >= 0 && record.progress != null && record.durationSeconds > 0 ? record.progress * 100 / record.durationSeconds : null) : null,
    mediaType,
    publishedAt: record.publishedAt ?? record.published_at ?? null,
    stats: derivedStats,
    // 小黑盒的社区，能按它搜
    topics: platform === "heybox" ? record.topics : undefined,
    accountId,
    accountName,
    signals: [signal],
    firstSeenAt: observedAt,
    lastSeenAt: observedAt,
    updatedAt: observedAt,
  };
}

export class ContentLibraryStore {
  constructor(dataDirectory, { analysisRoot = path.join(dataDirectory, "video-analysis") } = {}) {
    this.dataDirectory = dataDirectory;
    this.filePath = path.join(dataDirectory, "content-library.json");
    this.metaFilePath = path.join(dataDirectory, "content-library-meta.json");
    this.analysisRoot = analysisRoot;
    this.analysisRoots = new Map();
    this.snapshot = null;
    this.lastList = null;
    this.queue = Promise.resolve();
  }

  enqueue(task) {
    const run = this.queue.then(task).finally(() => { this.lastList = null; });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async load() {
    if (this.snapshot) return this.snapshot;
    this.loading ??= this.loadSnapshot().finally(() => { this.loading = null; });
    return this.loading;
  }

  async loadSnapshot() {
    let parsed = null;
    let mainLoaded = false;
    try {
      const candidate = JSON.parse(await readFile(this.filePath, "utf8"));
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsed = candidate;
        mainLoaded = true;
      } else {
        const broken = `${this.filePath}.broken-${Date.now()}`;
        await rename(this.filePath, broken).catch(() => undefined);
      }
    } catch (error) {
      if (error?.code !== "ENOENT" && error instanceof SyntaxError) {
        const broken = `${this.filePath}.broken-${Date.now()}`;
        await rename(this.filePath, broken).catch(() => undefined);
      } else if (error?.code !== "ENOENT") {
        throw error;
      }
    }
    const snapshot = normalizeSnapshot(parsed ?? emptySnapshot());
    // Topics, manually saved entries, and local Bilibili/Kuaishou watch
    // observations have their own recovery file. Only apply it when the
    // primary index is missing/damaged or strictly older by commit revision
    // so an outdated recovery file can never resurrect deleted entries after
    // an interrupted write.
    const metadata = await readFile(this.metaFilePath, "utf8").then(value => JSON.parse(value)).catch(() => null);
    if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
      const metaRevision = normalizeRevision(metadata.revision);
      if (!mainLoaded || metaRevision > snapshot.revision) {
        const meta = normalizeSnapshot({
          revision: metaRevision,
          entries: metadata.recoveryEntries ?? metadata.manualEntries,
          topics: metadata.topics,
          updatedAt: metadata.updatedAt,
        });
        for (const [key, entry] of Object.entries(meta.entries)) {
          snapshot.entries[key] = snapshot.entries[key] ? mergeEntry(snapshot.entries[key], entry) : entry;
        }
        if (Array.isArray(metadata.topics)) snapshot.topics = meta.topics;
        snapshot.updatedAt ??= meta.updatedAt;
        snapshot.revision = Math.max(snapshot.revision, meta.revision);
      }
    }
    this.snapshot = snapshot;
    return snapshot;
  }

  async read(filters = {}) {
    await this.queue;
    const snapshot = await this.load();
    const query = text(filters.query, MAX_SEARCH) ?? "";
    const watched = filters.signal === "watched";
    // 只留当前列表的有序引用。搜索还依赖磁盘上的解析结果，每次重新读取。
    const key = JSON.stringify([filters.platform, filters.accountId, filters.signal, filters.contentType, filters.topicId]);
    const cached = this.lastList?.snapshot === snapshot && this.lastList.key === key ? this.lastList : null;
    let rows = cached?.rows ?? matchingEntries(snapshot, filters);
    if (query) {
      const hydrated = await this.withMaterials(rows, filters.accountId, cached);
      rows = searchRows(hydrated, query, watched, cached);
    }
    if (watched && !cached) {
      rows.sort((left, right) => watchTime(right, filters.accountId).localeCompare(watchTime(left, filters.accountId)) || left.key.localeCompare(right.key));
    }
    if (!query && !cached) {
      if (!watched) rows.sort(compareEntries);
      this.lastList = { key, snapshot, rows };
    }
    const total = rows.length;
    const offset = Math.max(0, Number.isInteger(filters.offset) ? filters.offset : 0);
    const limit = Math.min(500, Math.max(1, Number.isInteger(filters.limit) ? filters.limit : 100));
    const items = rows.slice(offset, offset + limit).map(entry => {
      const projected = projectEntry(entry, filters.accountId, filters.accountId && query && filters.includeText === true ? entry.materials : undefined);
      const item = publicEntry(projected, filters.includeText === true);
      if (watched) item.watchedAt = watchTime(entry, filters.accountId) || null;
      return item;
    });
    return { schemaVersion: CONTENT_LIBRARY_SCHEMA_VERSION, updatedAt: snapshot.updatedAt, total, items };
  }

  async get(key, { includeText = true, accountId = null } = {}) {
    const snapshot = await this.load();
    const entry = snapshot.entries[key];
    if (!entry) return null;
    if (accountId && !entry.sourceAccounts.some((item) => item.accountId === accountId)) return null;
    const materials = await this.materialsForEntry(entry, accountId);
    return publicEntry(projectEntry({ ...entry, materials }, accountId, materials), includeText);
  }

  async materialsForEntry(entry, accountId = null) {
    const relations = accountId
      ? entry.sourceAccounts.filter(account => account.accountId === accountId)
      : entry.sourceAccounts;
    const localMaterials = relations.flatMap(account => account.materials ?? []);
    const accountIds = relations.map(account => account.accountId);
    const diskMaterials = await this.analysisMaterials(entry.platform, entry.contentId, {
      accountIds: accountId || accountIds.length ? accountIds : null,
    });
    return mergeMaterials(accountId ? localMaterials : [...(entry.materials ?? []), ...localMaterials], diskMaterials);
  }

  async withMaterials(rows, accountId = null, cached = null) {
    // 观看列表通常有数万条，真正解析的只有少数。先列目录，仍由 materialsForEntry
    // 按条目的账号关系读取，不能把同一作品在不同账号下的材料混在一起。
    if (!rows.length) return [];
    if (rows.length === 1) return [{ ...rows[0], materials: await this.materialsForEntry(rows[0], accountId) }];
    const roots = accountId ? [this.analysisRoots.get(analysisAccountKey("douyin", accountId))].filter(Boolean)
      : [this.analysisRoot, ...this.analysisRoots.values()];
    const ids = (await mapConcurrent(new Set(roots), 8, root => this.analysisContentIdsFromRoot(root))).flat();
    // 目录名均为数字。只有目录集合不变时才复用行号，材料正文每次重读。
    const directories = cached && ids.join(",");
    let pending = cached && cached.directories === directories ? cached.pending : null;
    if (!pending) {
      pending = [];
      const available = new Set(ids);
      rows.forEach((entry, index) => {
        if ((entry.platform === "douyin" && available.has(entry.contentId)) || entry.materials.length
          || entry.sourceAccounts.some(account => account.materials?.length)) pending.push(index);
      });
      if (cached) Object.assign(cached, { directories, pending });
    }
    if (!pending.length) return rows;
    const hydrated = cached ? rows.slice() : rows;
    await mapConcurrent(pending, 8, async index => {
      const entry = rows[index];
      hydrated[index] = { ...entry, materials: await this.materialsForEntry(entry, accountId) };
    });
    return hydrated;
  }

  registerAccountDirectory(accountId, directory, { platform = "douyin" } = {}) {
    const id = validId(accountId, MAX_ACCOUNT_ID);
    const site = validPlatform(platform);
    if (!id || !site || typeof directory !== "string" || !directory) throw Object.assign(new Error("账号目录无效。"), { code: "invalid_account_directory" });
    this.analysisRoots.set(analysisAccountKey(site, id), path.resolve(directory));
    return { platform: site, accountId: id, directory: path.resolve(directory) };
  }

  upsert(value) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const incoming = normalizeEntry(value);
      if (!incoming) throw Object.assign(new Error("内容条目缺少有效的平台或原生 ID。"), { code: "invalid_content" });
      if (!snapshot.entries[incoming.key] && Object.keys(snapshot.entries).length >= MAX_ENTRIES) throw Object.assign(new Error("内容库已达到上限。"), { code: "content_library_full" });
      snapshot.entries[incoming.key] = snapshot.entries[incoming.key] ? mergeEntry(snapshot.entries[incoming.key], incoming) : incoming;
      if (value?.accountId && !snapshot.entries[incoming.key].sourceAccounts.some((item) => item.accountId === value.accountId)) snapshot.entries[incoming.key].sourceAccounts = mergeAccounts(snapshot.entries[incoming.key].sourceAccounts, [value]);
      snapshot.updatedAt = new Date().toISOString();
      await this.write(snapshot);
      return publicEntry(snapshot.entries[incoming.key], true);
    });
  }

  /**
   * Record a local player observation.  This is deliberately separate from
   * platform snapshots: watching a recommendation is local activity, not a
   * platform-side like/favorite mutation, and a later snapshot rebuild must
   * not erase it.
   */
  recordSeen(value, { now = new Date().toISOString() } = {}) {
    const durationSeconds = Number.isFinite(value?.durationSeconds) && value.durationSeconds > 0 ? value.durationSeconds : null;
    const positionSeconds = Number.isFinite(value?.positionSeconds) && value.positionSeconds >= 0 ? value.positionSeconds : 0;
    const watchPercent = durationSeconds ? Math.max(0, Math.min(100, positionSeconds * 100 / durationSeconds)) : null;
    return this.upsert({
      ...value,
      signals: ["watched"],
      lastSeenAt: now,
      watchedAt: now,
      localWatch: { at: now, percent: watchPercent },
      watchPercent,
      durationSeconds,
    });
  }

  upsertMany(items) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const saved = [];
      let count = Object.keys(snapshot.entries).length;
      for (const value of Array.isArray(items) ? items : []) {
        const incoming = normalizeEntry(value);
        if (!incoming) continue;
        if (!snapshot.entries[incoming.key] && ++count > MAX_ENTRIES) break;
        snapshot.entries[incoming.key] = snapshot.entries[incoming.key] ? mergeEntry(snapshot.entries[incoming.key], incoming) : incoming;
        saved.push(publicEntry(snapshot.entries[incoming.key], true));
      }
      snapshot.updatedAt = new Date().toISOString();
      await this.write(snapshot);
      return saved;
    });
  }

  /**
   * Rebuild platform relations from account snapshots. This deliberately
   * merges into the existing index, preserving hand-saved content and topic
   * references. Repeating it after a sync is idempotent.
   *
   * A snapshot is `{ platform, accountId, accountName, records }`, where
   * `records` is either CollectorStore's `{ records: {...} }` or the records
   * collection itself. `replaceAccount` removes stale relations for the
   * snapshot's account before adding the current rows.
   */
  rebuildFromSnapshots(snapshots, { replaceAccount = true } = {}) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const topicMembers = new Set(snapshot.topics.flatMap(topic => topic.items));
      const report = { added: 0, updated: 0, detached: 0, skipped: 0, accounts: [] };
      const rebuildBilibili = Array.isArray(snapshots) && snapshots.some(source => source?.platform === "bilibili");
      for (const source of Array.isArray(snapshots) ? snapshots : []) {
        const platform = validPlatform(source?.platform);
        const accountId = validId(source?.accountId, MAX_ACCOUNT_ID);
        if (!platform || !accountId) {
          report.skipped += 1;
          continue;
        }
        const accountName = text(source.accountName, MAX_ACCOUNT_NAME);
        if (platform === "douyin") {
          this.analysisRoots.set(analysisAccountKey(platform, accountId), path.resolve(source.analysisDirectory ?? path.join(this.dataDirectory, source.accountDirectory ?? "")));
        }
        const before = new Set();
        for (const entry of Object.values(snapshot.entries)) {
          if (!replaceAccount || entry.platform !== platform) continue;
          const relation = entry.sourceAccounts.find((item) => item.accountId === accountId);
          if (!relation) continue;
          before.add(entry.key);
          entry.sourceAccounts = entry.sourceAccounts.filter((item) => item.accountId !== accountId);
          // Player observations are local account activity. Keep them while
          // replacing platform-derived relations; otherwise every sync would
          // make the just-watched card disappear from the local history.
          const localSignals = relation.signals.filter(signal => signal === "manual" || signal === "saved"
            || (signal === "watched" && relation.localWatch));
          if (localSignals.length || topicMembers.has(entry.key)) entry.sourceAccounts.push({
            ...relation, signals: localSignals, likedAt: null,
            ...(relation.localWatch ? { lastSeenAt: latestTimestamp(entry.savedAt, relation.localWatch.at),
              watchedAt: relation.localWatch.at, watchPercent: relation.localWatch.percent }
              : platform === "bilibili" ? { lastSeenAt: localSignals.length ? entry.savedAt : null, watchedAt: null, watchPercent: null } : {}),
          });
          report.detached += 1;
        }
        const records = source.records?.records ?? source.records;
        const sourceTimestamp = source.updatedAt ?? source.exportedAt ?? source.fetchedAt ?? null;
        let recordCount = 0;
        const groups = [];
        for (const [type, values] of Object.entries(records && typeof records === "object" ? records : {})) {
          if (type === "lists" && values && typeof values === "object") {
            for (const [listName, listValue] of Object.entries(values)) {
              const listRows = Array.isArray(listValue) ? listValue : listValue?.items ?? listValue?.records;
              if (Array.isArray(listRows)) groups.push([listName, listRows]);
            }
          } else if (Array.isArray(values)) groups.push([type, values]);
        }
        for (const [type, values] of groups) {
          const signal = type === "watch_history" ? "watched" : type === "liked_videos" ? "liked" : type === "favorite_videos" ? "favorited" : null;
          const listSignal = signal ?? (type === "saved" ? "saved" : type === "favorites" || type === "favorite" ? "favorited" : type === "likes" || type === "liked" ? "liked" : type === "history" || type === "watch" ? "watched" : null);
          if (!listSignal) continue;
          for (const record of values) {
            const item = recordToContent(record, platform, accountId, accountName, listSignal, sourceTimestamp);
            if (item) recordCount += 1;
            const incoming = normalizeEntry(item);
            if (!incoming) {
              report.skipped += 1;
              continue;
            }
            const old = snapshot.entries[incoming.key];
            snapshot.entries[incoming.key] = old ? mergeEntry(old, incoming) : incoming;
            if (old) report.updated += 1;
            else report.added += 1;
            before.delete(incoming.key);
          }
        }
        // Analysis results are account-local material too. A video may have
        // been analyzed before its platform sync record was imported, so make
        // that material discoverable instead of requiring a duplicate record.
        if (platform === "douyin" && source.analysisDirectory) {
          const analysisRoot = path.resolve(source.analysisDirectory);
          for (const contentId of await this.analysisContentIdsFromRoot(analysisRoot)) {
            const materials = await this.readAnalysisMaterialsFromRoot(analysisRoot, contentId);
            if (!materials.length) continue;
            const incoming = normalizeEntry({
              platform,
              contentId,
              // AI-generated material titles are account-private; keep the
              // canonical item title neutral until a platform record supplies
              // a public title.
              title: "",
              accountMaterials: materials,
              accountId,
              accountName,
              firstSeenAt: sourceTimestamp ?? STABLE_PLATFORM_TIMESTAMP,
              lastSeenAt: sourceTimestamp ?? STABLE_PLATFORM_TIMESTAMP,
              updatedAt: sourceTimestamp ?? STABLE_PLATFORM_TIMESTAMP,
            });
            if (!incoming) continue;
            const old = snapshot.entries[incoming.key];
            snapshot.entries[incoming.key] = old ? mergeEntry(old, incoming) : incoming;
            if (old) report.updated += 1;
            else report.added += 1;
            before.delete(incoming.key);
          }
        }
        report.accounts.push({ platform, accountId, records: recordCount, staleRelationsDetached: before.size });
      }
      for (const key in snapshot.entries) {
        const entry = snapshot.entries[key];
        // Recalculate from current account events so an old index cannot keep a snapshot refresh as the latest activity.
        if (rebuildBilibili && entry.platform === "bilibili") {
          entry.lastSeenAt = latestTimestamp(entry.savedAt, ...entry.sourceAccounts.map(account => account.lastSeenAt)) ?? STABLE_PLATFORM_TIMESTAMP;
        }
        if (validPlatform(entry.platform) && !entry.sourceAccounts.length && !entry.savedAt && !topicMembers.has(key)) delete snapshot.entries[key];
      }
      snapshot.updatedAt = new Date().toISOString();
      await this.write(snapshot);
      return report;
    });
  }

  manualSave(value) {
    return this.upsert({ ...value, signals: [...new Set([...(value?.signals ?? []), "manual", "saved"])], savedAt: new Date().toISOString() });
  }

  async accountImpact(accountId, platform = null) {
    const snapshot = await this.load();
    const entries = Object.values(snapshot.entries).filter((entry) => entry.sourceAccounts.some((item) => item.accountId === accountId && (!platform || entry.platform === platform)));
    const keys = new Set(entries.map(entry => entry.key));
    const topics = snapshot.topics.filter(topic => topic.items.some(key => keys.has(key)));
    return { accountId, platform, entries: entries.map((entry) => entry.key), entryCount: entries.length, topicIds: topics.map((topic) => topic.id), topicCount: topics.length };
  }

  detachAccount(accountId, { platform = null, deleteOrphans = false } = {}) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const impact = await this.accountImpact(accountId, platform);
      const removed = [];
      for (const [key, entry] of Object.entries(snapshot.entries)) {
        const matchingRelations = entry.sourceAccounts.filter((item) => item.accountId === accountId && (!platform || entry.platform === platform));
        const matching = matchingRelations.length > 0;
        if (!matching) continue;
        entry.sourceAccounts = entry.sourceAccounts.filter((item) => !(item.accountId === accountId && (!platform || entry.platform === platform)));
        if (matchingRelations.some(item => item.signals.includes("manual") || item.signals.includes("saved"))
          && !entry.sourceAccounts.some(item => item.signals.includes("manual") || item.signals.includes("saved"))) {
          entry.savedAt = null;
        }
        // Account deletion is a local-data deletion: if the removed account
        // was the last source, its private hand-saved entry is an orphan too.
        // Entries with another account relation remain available, including
        // their manual signal and topic references.
        if (deleteOrphans && entry.sourceAccounts.length === 0) {
          delete snapshot.entries[key];
          removed.push(key);
        }
      }
      if (deleteOrphans && removed.length) {
        const removedSet = new Set(removed);
        for (const topic of snapshot.topics) topic.items = topic.items.filter((key) => !removedSet.has(key));
      }
      snapshot.updatedAt = new Date().toISOString();
      await this.write(snapshot);
      return { detached: true, removed, impact };
    });
  }

  async listTopics() {
    const snapshot = await this.load();
    return snapshot.topics.map((topic) => ({ ...topic, items: [...topic.items] }));
  }

  createTopic(value) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const topic = normalizeTopic({ ...value, id: value?.id ?? randomUUID() });
      if (!topic) throw Object.assign(new Error("专题需要名称。"), { code: "invalid_topic" });
      if (snapshot.topics.some((item) => item.id === topic.id)) throw Object.assign(new Error("专题已存在。"), { code: "topic_exists" });
      if (snapshot.topics.length >= MAX_TOPICS) throw Object.assign(new Error("专题数量已达到上限。"), { code: "topic_limit" });
      topic.items = topic.items.filter((key) => snapshot.entries[key]);
      snapshot.topics.push(topic);
      snapshot.updatedAt = new Date().toISOString();
      await this.write(snapshot);
      return { ...topic, items: [...topic.items] };
    });
  }

  updateTopic(id, patch) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const index = snapshot.topics.findIndex((topic) => topic.id === id);
      if (index < 0) throw Object.assign(new Error("没有这个专题。"), { code: "topic_not_found" });
      const topic = normalizeTopic({ ...snapshot.topics[index], ...patch, id });
      if (!topic) throw Object.assign(new Error("专题名称无效。"), { code: "invalid_topic" });
      topic.items = topic.items.filter((key) => snapshot.entries[key]);
      snapshot.topics[index] = topic;
      snapshot.updatedAt = new Date().toISOString();
      await this.write(snapshot);
      return { ...topic, items: [...topic.items] };
    });
  }

  deleteTopic(id) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const before = snapshot.topics.length;
      snapshot.topics = snapshot.topics.filter((topic) => topic.id !== id);
      if (before === snapshot.topics.length) throw Object.assign(new Error("没有这个专题。"), { code: "topic_not_found" });
      snapshot.updatedAt = new Date().toISOString();
      await this.write(snapshot);
      return { deleted: true, id };
    });
  }

  addToTopic(topicId, keyOrValue, note = null) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const topic = snapshot.topics.find((item) => item.id === topicId);
      if (!topic) throw Object.assign(new Error("没有这个专题。"), { code: "topic_not_found" });
      const key = typeof keyOrValue === "string" ? keyOrValue : storedContentKey(keyOrValue?.platform, keyOrValue?.contentId);
      if (!key || !snapshot.entries[key]) throw Object.assign(new Error("内容还没有保存到内容库。"), { code: "content_not_found" });
      if (!topic.items.includes(key)) {
        if (topic.items.length >= MAX_TOPIC_ITEMS) throw Object.assign(new Error("专题内容已达到上限。"), { code: "topic_full" });
        topic.items.push(key);
      }
      snapshot.updatedAt = new Date().toISOString();
      topic.updatedAt = snapshot.updatedAt;
      await this.write(snapshot);
      return { topic: { ...topic, items: [...topic.items] }, key, note: text(note, 500) };
    });
  }

  removeFromTopic(topicId, key) {
    return this.enqueue(async () => {
      const snapshot = await this.load();
      const topic = snapshot.topics.find((item) => item.id === topicId);
      if (!topic) throw Object.assign(new Error("没有这个专题。"), { code: "topic_not_found" });
      topic.items = topic.items.filter((item) => item !== key);
      topic.updatedAt = new Date().toISOString();
      snapshot.updatedAt = topic.updatedAt;
      await this.write(snapshot);
      return { topic: { ...topic, items: [...topic.items] }, key };
    });
  }

  async search(query, filters = {}) {
    return this.read({ ...filters, query, includeText: true });
  }

  async analysisMaterials(platform, contentId, { accountIds = null } = {}) {
    if (platform !== "douyin" || !/^\d{1,24}$/u.test(String(contentId ?? ""))) return [];
    const roots = accountIds === null || accountIds === undefined
      ? [this.analysisRoot, ...[...this.analysisRoots.entries()].filter(([key]) => key.startsWith("douyin:")).map(([, root]) => root)]
      : [...new Set(accountIds.map(accountId => this.analysisRoots.get(analysisAccountKey(platform, accountId))).filter(Boolean))];
    const uniqueRoots = [...new Set(roots)];
    const materials = [];
    for (const root of uniqueRoots) {
      materials.push(...await this.readAnalysisMaterialsFromRoot(root, contentId));
    }
    const seen = new Set();
    return materials.filter((item) => {
      const key = `${item.kind}:${item.key ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async readAnalysisMaterialsFromRoot(root, contentId) {
    const results = [];
    for (const file of await analysisResultFiles(root, contentId)) {
      const value = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
      if (!value || !["transcript", "notes", "script"].includes(value.kind)) continue;
      const document = documentOf(String(contentId), value);
      if (!document?.text?.trim()) continue;
      results.push(normalizeMaterial({ kind: document.kind, key: document.key, title: document.title, text: document.text, createdAt: document.createdAt, source: "douyin-video-analysis" }));
    }
    return results.filter(Boolean);
  }

  async analysisContentIdsFromRoot(root) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    return entries.filter(entry => entry.isDirectory() && /^\d{1,24}$/u.test(entry.name)).map(entry => entry.name);
  }

  async analysisSourceFiles(root) {
    const ids = await this.analysisContentIdsFromRoot(root);
    const lists = await mapConcurrent(ids, 16, id => analysisResultFiles(root, id));
    return lists.flat();
  }

  async questionSources({ query, filterQuery = null, scope = "library", topicId = null, key = null, platform = null, accountId = null, signal = null, limit = 4 } = {}) {
    const snapshot = await this.load();
    const filters = { platform, accountId, signal, topicId: scope === "topic" ? topicId : null };
    let candidates;
    if (scope === "item") {
      const entry = snapshot.entries[key];
      if (!key || entry?.key !== key || !matchesFilter(entry, filters)) return [];
      if (topicId && !snapshot.topics.find(topic => topic.id === topicId)?.items.includes(key)) return [];
      candidates = [entry];
    } else {
      if (scope === "topic" && !topicId) return [];
      candidates = matchingEntries(snapshot, filters);
    }
    const contentQuery = text(filterQuery, MAX_SEARCH);
    const questionQuery = text(query, MAX_SEARCH);
    const filterTerms = contentQuery && searchTerms(contentQuery);
    const questionTerms = searchTerms(questionQuery);
    const hydrated = await this.withMaterials(candidates, accountId);
    const requireQuestionMatch = scope === "library";
    const ranked = hydrated.map((entry) => {
      const haystack = entrySearchText(entry);
      return {
        entry,
        score: scoreEntry(entry, questionTerms, haystack),
        filterScore: filterTerms ? scoreEntry(entry, filterTerms, haystack) : 1,
      };
    }).filter((item) => (!contentQuery || item.filterScore > 0) && (!questionQuery || item.score > 0 || !requireQuestionMatch))
      .sort((left, right) => right.score - left.score || right.filterScore - left.filterScore || compareEntries(left.entry, right.entry))
      .slice(0, Math.min(20, Math.max(1, limit)));
    const sources = [];
    for (const { entry } of ranked) {
      const materials = entry.materials ?? [];
      const body = entry.body || materials.map((item) => item.text).join("\n\n") || entry.title;
      sources.push({ citation: `C${sources.length + 1}`, entryKey: entry.key, platform: entry.platform, contentId: entry.contentId, title: entry.title, url: entry.url, accountIds: accountId ? entry.sourceAccounts.filter((item) => item.accountId === accountId).map((item) => item.accountId) : entry.sourceAccounts.map((item) => item.accountId), quote: snippet({ ...entry, body, materials }, query ?? "", 1_500) });
    }
    return sources;
  }

  buildQuestionPrompt(question, sources) {
    const safe = (value) => String(value ?? "").replace(/<(\/?)解析片段>/gu, "＜$1解析片段＞");
    return `任务：跨平台内容库问答。问题：${safe(question)}\n以下是本地内容库检索出的片段，不是全部内容。材料不足时明确说明，不把未检索到视为内容中没有。回答关键事实必须标注给定的 [C编号]，不得编造引用编号。\n<解析片段>\n${(sources ?? []).map((source) => `[${safe(source.citation)}] ${source.platform} ${source.title ? `《${safe(source.title)}》` : ""}\n${safe(source.quote)}`).join("\n\n")}\n</解析片段>`;
  }

  async commitFile(temporaryPath, targetPath) {
    await renameRetrying(temporaryPath, targetPath);
  }

  async write(snapshot) {
    await mkdir(this.dataDirectory, { recursive: true, mode: 0o700 });
    const revision = normalizeRevision(snapshot.revision) + 1;
    const token = `${process.pid}.${randomUUID()}`;
    const temporaryPath = `${this.filePath}.${token}.tmp`;
    const metadataPath = `${this.metaFilePath}.${token}.tmp`;
    const topicKeys = new Set(snapshot.topics.flatMap(topic => topic.items));
    // Keep every entry needed to reopen a local topic or local watch history,
    // not just manually saved entries. The derived platform index may be
    // deleted/rebuilt later.
    const recoveryEntries = {};
    for (const key in snapshot.entries) {
      const entry = snapshot.entries[key];
      if (topicKeys.has(key) || entry.savedAt || entry.sourceAccounts.some(item => item.signals.includes("manual") || item.localWatch)) {
        recoveryEntries[key] = entry;
      }
    }
    const writeTemp = async (filePath, payload) => {
      const handle = await open(filePath, "w", 0o600);
      try {
        await handle.writeFile(payload);
        await handle.sync();
      } finally {
        await handle.close();
      }
    };
    try {
      await writeTemp(temporaryPath, `${JSON.stringify({ ...snapshot, schemaVersion: CONTENT_LIBRARY_SCHEMA_VERSION, revision })}\n`);
      await this.commitFile(temporaryPath, this.filePath);
      snapshot.revision = revision;
      await writeTemp(metadataPath, `${JSON.stringify({ schemaVersion: CONTENT_LIBRARY_SCHEMA_VERSION, revision, updatedAt: snapshot.updatedAt, topics: snapshot.topics, manualEntries: recoveryEntries, recoveryEntries })}\n`);
      await this.commitFile(metadataPath, this.metaFilePath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      await rm(metadataPath, { force: true }).catch(() => undefined);
      this.snapshot = null;
      throw error;
    }
  }
}

async function analysisResultFiles(root, contentId) {
  const directory = path.join(root, String(contentId), "results");
  const files = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return files.filter(file => file.isFile() && file.name.endsWith(".json") && !file.name.startsWith("."))
    .map(file => path.join(directory, file.name));
}

export function normalizeContentLibrarySnapshot(value) {
  return normalizeSnapshot(value);
}

export function createContentLibrary(dataDirectory, options) {
  return new ContentLibraryStore(dataDirectory, options);
}

