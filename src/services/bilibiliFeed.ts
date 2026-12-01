import type { PersonalVideoStats } from "../domain/personalRecords";
import type { ExploreComment, ExploreConnection, ExploreOutcome, ExplorePage } from "./explorer";
import { callBilibiliProtocol, getBilibiliDetail, startBilibiliPlaybackSession, type BilibiliProtocolInputs } from "./bilibili";
import { normalizeCollectorBaseUrl, type PlaybackMedia } from "./localCollector";
import type { FeedComments, PlatformFeed, PlatformFeedRecord } from "./platformFeed";

type JsonRecord = Record<string, unknown>;

/** Runtime-only values retained on a normalized item for the next media call. */
export type BilibiliFeedRecord = PlatformFeedRecord & {
  biliCid?: string;
};

const objectOf = (value: unknown): JsonRecord =>
  value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
const arrayOf = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const textOf = (value: unknown, fallback = "") =>
  typeof value === "string" ? value : value == null ? fallback : String(value);
const numberOf = (value: unknown): number | null => {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
};
const idOf = (value: unknown): string | null => {
  const text = textOf(value).trim();
  return text || null;
};
const boolOf = (value: unknown): boolean | null => {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1") return true;
  if (value === 0 || value === "0") return false;
  return null;
};

function bvidOf(value: JsonRecord): string | null {
  const bvid = textOf(value.bvid ?? value.video_id ?? value.id).trim();
  return /^BV[0-9A-Za-z]{10}$/u.test(bvid) ? bvid : null;
}

function coverOf(value: JsonRecord): string | null {
  const cover = textOf(value.cover ?? value.pic ?? value.picture ?? value.image);
  if (!cover) return null;
  if (cover.startsWith("//")) return `https:${cover}`;
  return /^https?:\/\//u.test(cover) ? cover : null;
}

function avatarOf(value: JsonRecord): string | null {
  const avatar = textOf(value.face ?? value.avatar ?? value.avatar_url);
  if (!avatar) return null;
  if (avatar.startsWith("//")) return `https:${avatar}`;
  return /^https?:\/\//u.test(avatar) ? avatar : null;
}

function dateOf(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const milliseconds = value > 10_000_000_000 ? value : value * 1000;
    return new Date(milliseconds).toISOString();
  }
  const text = textOf(value).trim();
  return text || null;
}

function durationOf(value: unknown): number | null {
  const number = numberOf(value);
  if (number != null) return number;
  const match = /^\s*(?:(\d+):)?(\d{1,2}):([0-9]{1,2})\s*$/u.exec(textOf(value));
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function sourceUrl(bvid: string, raw: JsonRecord): string {
  const url = textOf(raw.url ?? raw.uri).trim();
  return /^https?:\/\/(?:www\.)?bilibili\.com\//u.test(url) ? url : `https://www.bilibili.com/video/${bvid}`;
}

function statsOf(raw: JsonRecord, previous?: PersonalVideoStats | null): PersonalVideoStats {
  const stats = objectOf(raw.stat ?? raw.stats);
  const count = (value: unknown, fallback?: number | null) => {
    const parsed = numberOf(value);
    return parsed != null && parsed >= 0 ? parsed : fallback ?? null;
  };
  return {
    ...previous,
    playCount: count(stats.view ?? raw.view, previous?.playCount),
    diggCount: count(stats.like ?? raw.like, previous?.diggCount),
    commentCount: count(stats.reply ?? stats.comment ?? raw.reply ?? raw.comment, previous?.commentCount),
    shareCount: count(stats.share ?? raw.share, previous?.shareCount),
    collectCount: count(stats.favorite ?? stats.fav ?? raw.favorite ?? raw.fav, previous?.collectCount),
  };
}

function markOf(raw: JsonRecord, names: readonly string[]): boolean | null {
  for (const name of names) {
    if (name in raw) {
      const value = boolOf(raw[name]);
      if (value != null) return value;
    }
  }
  return null;
}

function feedRows(value: unknown): JsonRecord[] {
  if (Array.isArray(value)) return value.map(objectOf).filter(row => Boolean(bvidOf(row)));
  const body = objectOf(value);
  const rows = body.item ?? body.items ?? body.list ?? body.vlist ?? body.data;
  return arrayOf(rows).map(objectOf).filter(row => Boolean(bvidOf(row)));
}

function ownerOf(raw: JsonRecord): JsonRecord {
  return objectOf(raw.owner ?? raw.author ?? raw.upper);
}

/** Convert one recommendation response row without assigning the Douyin videoId field. */
export function bilibiliFeedRecordOf(rawValue: unknown): BilibiliFeedRecord | null {
  const raw = objectOf(rawValue);
  const bvid = bvidOf(raw);
  if (!bvid) return null;
  const owner = ownerOf(raw);
  const authorId = idOf(owner.mid ?? owner.uid ?? raw.authorId ?? raw.author_id);
  const author = textOf(owner.name ?? owner.uname ?? raw.author_name ?? raw.author, "B 站用户");
  const cid = idOf(raw.cid ?? raw.first_cid);
  const publishedAt = dateOf(raw.pubdate ?? raw.publishedAt ?? raw.published_at ?? raw.ctime);
  const watchedAt = dateOf(raw.view_at ?? raw.watchedAt);
  const liked = markOf(raw, ["is_liked", "isLike", "liked"]);
  const collected = markOf(raw, ["is_collected", "is_fav", "is_favorite", "collected"]);
  return {
    id: `bilibili:${bvid}`,
    nativeId: bvid,
    platform: "bilibili",
    title: textOf(raw.title, bvid),
    author: author || null,
    authorId,
    authorAvatarUrl: avatarOf(owner),
    occurredAt: watchedAt ?? publishedAt,
    occurredAtSource: watchedAt ? "platform_action" : "unknown",
    publishedAt,
    url: sourceUrl(bvid, raw),
    coverUrl: coverOf(raw),
    mediaType: "video",
    durationSeconds: durationOf(raw.durationSeconds ?? raw.duration ?? raw.length),
    stats: statsOf(raw),
    watchProgress: numberOf(raw.progress) == null ? null : { watchedSeconds: numberOf(raw.progress) },
    liked,
    collected,
    ...(cid ? { biliCid: cid } : {}),
  };
}

function safeCdnUrl(value: unknown): string | null {
  const candidate = textOf(value).trim();
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:") return null;
    if (![".bilivideo.com", ".bilivideo.cn", ".hdslb.com"].some(suffix => url.hostname.endsWith(suffix))) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Kept as a pure fallback/test helper for the protocol response; the live player uses the local referer-preserving stream session. */
export function bilibiliPlaybackUrl(value: unknown): string | null {
  const body = objectOf(value);
  const segments = arrayOf(body.durl).map(objectOf);
  if (segments.length !== 1) return null;
  const segment = segments[0] ?? {};
  return [segment.url, ...arrayOf(segment.backup_url)].map(safeCdnUrl).find(Boolean) ?? null;
}

function pageNumber(cursor: string | null): number {
  const page = Number(cursor);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

function outcome(message: string, value?: boolean, comment?: ExploreComment): ExploreOutcome {
  return { outcome: "confirmed", value, message, ...(comment ? { comment } : {}) };
}

function commentOf(value: unknown, replyRoot?: string): ExploreComment | null {
  const raw = objectOf(value);
  const member = objectOf(raw.member ?? raw.author);
  const content = objectOf(raw.content);
  const nativeId = idOf(raw.rpid ?? raw.id);
  if (!nativeId) return null;
  // Replies use a compound UI id so a later reply can carry both the root
  // comment and its parent back to the B 站 endpoint.
  const id = replyRoot ? `bilibili:${replyRoot}:${nativeId}` : nativeId;
  const authorId = idOf(member.mid ?? member.uid ?? raw.mid ?? raw.author_id);
  const name = textOf(member.uname ?? member.name ?? raw.author, "B 站用户");
  const timestamp = numberOf(raw.ctime ?? raw.create_time ?? raw.publishedAt);
  return {
    id,
    text: textOf(content.message ?? raw.message ?? raw.text),
    name,
    author: authorId ? {
      id: authorId,
      name,
      handle: authorId,
      bio: "",
      avatar: avatarOf(member),
      url: `https://space.bilibili.com/${authorId}`,
      followers: null,
      following: null,
      likes: null,
      posts: null,
      followed: null,
    } : null,
    likes: numberOf(raw.like),
    replies: numberOf(raw.rcount ?? raw.replyCount) ?? 0,
    publishedAt: timestamp == null ? dateOf(raw.publishedAt ?? raw.create_time) : dateOf(timestamp),
    ...(Array.isArray(raw.pictures) ? {
      images: raw.pictures.map(value => {
        const picture = objectOf(value);
        return textOf(picture.img_src ?? picture.url ?? value);
      }).filter(Boolean),
    } : {}),
    parentId: replyRoot ?? idOf(raw.parent ?? raw.parent_id),
    replyToName: textOf(raw.replyToName ?? raw.reply_to_name) || null,
  };
}

function commentsPage(value: unknown, sessionId: string, kind: "comments" | "replies", commentId?: string): ExplorePage {
  const body = objectOf(value);
  const replies = arrayOf(body.replies).map(item => commentOf(item, commentId)).filter((comment): comment is ExploreComment => Boolean(comment));
  const pageInfo = objectOf(body.page);
  const page = numberOf(pageInfo.num ?? pageInfo.page ?? body.page) ?? 1;
  const total = numberOf(pageInfo.count ?? body.total ?? body.count);
  return {
    sessionId,
    kind,
    items: replies,
    profile: null,
    video: null,
    hasMore: body.has_more === false ? false : total == null ? replies.length >= 10 : page * 10 < total,
    limited: false,
    ...(commentId ? { commentId } : {}),
  };
}

function commentsFor(connection: ExploreConnection, accountId: string, record: PlatformFeedRecord): FeedComments {
  let page = 0;
  let closed = false;
  const sessionId = `bilibili:${record.nativeId}`;
  const read = async (root?: string): Promise<ExplorePage> => {
    if (closed) throw new Error("B 站评论已关闭。");
    page += 1;
    const response = root
      ? await callBilibiliProtocol(connection, accountId, "comment-replies", { bvid: record.nativeId, root, page, pageSize: 10 })
      : await callBilibiliProtocol(connection, accountId, "comments", { bvid: record.nativeId, page, pageSize: 10, sort: "hot" });
    return commentsPage(response.data, sessionId, root ? "replies" : "comments", root);
  };
  return {
    read: () => read(),
    readReplies: (commentId: string) => {
      page = 0;
      return read(commentId);
    },
    comment: async (text: string, replyTo?: string) => {
      if (closed) throw new Error("B 站评论已关闭。");
      const target = replyTo?.match(/^bilibili:([^:]+):([^:]+)$/u);
      const root = target?.[1] ?? replyTo;
      const parent = target?.[2] ?? replyTo;
      const response = await callBilibiliProtocol(connection, accountId, "interact", {
        action: "comment", bvid: record.nativeId, text, ...(root ? { root, parent } : {}),
      });
      const data = objectOf(response.data);
      const comment = commentOf(data.reply ?? data);
      return outcome("已发送评论。", undefined, comment ?? undefined);
    },
    close: () => { closed = true; page = 0; },
  };
}

export function createBilibiliFeed(connection: ExploreConnection, accountId: string): PlatformFeed {
  return {
    platform: "bilibili",
    accountId,
    async read(cursor, signal) {
      const result = await callBilibiliProtocol(connection, accountId, "feed", {
        cursor: pageNumber(cursor), pageSize: 20,
      }, signal);
      const body = objectOf(result.data);
      const items = feedRows(result.data).map(bilibiliFeedRecordOf).filter((item): item is BilibiliFeedRecord => Boolean(item));
      const rawMore = body.has_more ?? body.hasMore ?? (body.no_more == null ? null : !Boolean(body.no_more));
      const hasMore = boolOf(rawMore);
      return { items, next: hasMore === false || !items.length ? null : String(pageNumber(cursor) + 1) };
    },
    async media(record, signal): Promise<PlaybackMedia> {
      const candidate = record as BilibiliFeedRecord;
      let cid: string | null = candidate.biliCid ?? null;
      if (!cid) {
        const detail = await getBilibiliDetail(connection, accountId, record.nativeId, signal);
        cid = detail.pages?.[0]?.cid == null ? null : String(detail.pages[0].cid);
      }
      if (!cid) throw new Error("B 站没有找到可播放的分 P。");
      const session = await startBilibiliPlaybackSession(connection, accountId, { bvid: record.nativeId, cid, quality: 80 }, signal);
      if (!session.key) throw new Error("B 站播放会话没有返回有效密钥。");
      return `${normalizeCollectorBaseUrl(connection.baseUrl)}/v1/bilibili/stream?account=${encodeURIComponent(accountId)}&key=${encodeURIComponent(session.key)}`;
    },
    async marks(record, signal) {
      const result = await callBilibiliProtocol(connection, accountId, "marks", { bvid: record.nativeId }, signal);
      const data = objectOf(result.data);
      return {
        like: boolOf(data.like), collect: boolOf(data.collect),
        ...(data.stat ? { stats: statsOf({ stat: data.stat }, record.stats) } : {}),
      };
    },
    async react(record, action, desired, signal) {
      const input: BilibiliProtocolInputs["interact"] = action === "like"
        ? { action: "like", bvid: record.nativeId, enabled: desired }
        : { action: "collect", bvid: record.nativeId, enabled: desired };
      await callBilibiliProtocol(connection, accountId, "interact", input, signal);
      return outcome(action === "like" ? (desired ? "已点赞。" : "已取消点赞。") : (desired ? "已收藏。" : "已取消收藏。"), desired);
    },
    comments: record => commentsFor(connection, accountId, record),
  };
}
