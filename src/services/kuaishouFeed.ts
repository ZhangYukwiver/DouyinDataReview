import type { PersonalVideoStats } from "../domain/personalRecords";
import { collectorFetch, type ImageAlbum, type PlaybackMedia } from "./localCollector";
import type { ExploreComment, ExploreConnection, ExploreOutcome, ExplorePage } from "./explorer";
import type { FeedComments, PlatformFeed, PlatformFeedRecord } from "./platformFeed";

/** Runtime-only values retained on a normalized item for the next player action. */
export type KuaishouFeedRecord = PlatformFeedRecord & {
  expTag?: string;
  /** Signed media returned with the public recommendation page; a detail request may be unavailable to guests. */
  playUrl?: string | null;
};

type KuaishouVideo = {
  photo_id: string;
  title: string;
  author: string | null;
  author_id?: string | null;
  cover_url: string | null;
  play_url: string | null;
  qualities?: Array<{ url?: string | null; backupUrls?: string[] }>;
  duration_ms: number | null;
  like_count: number | null;
  view_count: number | null;
  comment_count: number | null;
  liked: boolean | null;
  collected?: boolean | null;
  exp_tag?: string | null;
  published_at: string | null;
  is_atlas: boolean;
  images: string[];
  url: string;
};

type KuaishouFeedResponse = {
  pcursor?: string | null;
  has_more?: boolean;
  videos?: KuaishouVideo[];
};

type KuaishouComment = {
  comment_id: string;
  content: string;
  author: string | null;
  author_id: string | null;
  author_avatar: string | null;
  liked_count: number;
  create_time: string | null;
  reply_count: number;
  has_sub_comments: boolean;
  reply_to: string | null;
  reply_to_name: string | null;
};

type KuaishouCommentsResponse = {
  photo_id: string;
  root_comment_id?: string;
  total_count?: number | null;
  pcursor?: string | null;
  has_more?: boolean;
  comments?: KuaishouComment[];
};

const prefix = "/v1/kuaishou/player";

async function request<T>(
  connection: ExploreConnection,
  accountId: string,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await collectorFetch(connection, prefix + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accountId, ...body }),
    signal,
  });
  const value = await response.json().catch(() => null) as { message?: string } | null;
  if (!response.ok) throw new Error(value?.message || "快手请求失败，请重试。");
  return value as T;
}

function stats(video: KuaishouVideo): PersonalVideoStats {
  return {
    playCount: video.view_count,
    diggCount: video.like_count,
    commentCount: video.comment_count,
  };
}

function toRecord(video: KuaishouVideo): KuaishouFeedRecord {
  const id = String(video.photo_id);
  return {
    id: "kuaishou:" + id,
    nativeId: id,
    platform: "kuaishou",
    title: video.title || id,
    author: video.author,
    authorId: video.author_id ?? null,
    occurredAt: video.published_at,
    publishedAt: video.published_at,
    url: video.url || "https://www.kuaishou.com/short-video/" + id,
    coverUrl: video.cover_url,
    mediaType: video.is_atlas ? "image" : "video",
    durationSeconds: video.duration_ms && video.duration_ms > 0 ? video.duration_ms / 1000 : null,
    stats: stats(video),
    liked: video.liked,
    collected: video.collected ?? null,
    expTag: video.exp_tag ?? "",
    playUrl: video.play_url,
  };
}

function commentOf(comment: KuaishouComment): ExploreComment {
  return {
    id: comment.comment_id,
    text: comment.content,
    name: comment.author || "快手用户",
    author: comment.author_id
      ? {
        id: comment.author_id,
        name: comment.author || "快手用户",
        handle: comment.author_id,
        bio: "",
        avatar: comment.author_avatar,
        url: "https://www.kuaishou.com/profile/" + comment.author_id,
        followers: null,
        following: null,
        likes: null,
        posts: null,
        followed: null,
      }
      : null,
    likes: comment.liked_count,
    replies: comment.reply_count,
    publishedAt: comment.create_time,
    images: [],
    ...(comment.reply_to_name ? { replyToName: comment.reply_to_name } : {}),
  };
}

function outcomeOf(value: unknown): ExploreOutcome {
  if (value && typeof value === "object") {
    const result = value as Partial<ExploreOutcome>;
    if (result.outcome === "confirmed" || result.outcome === "unknown" || result.outcome === "rejected") {
      return {
        outcome: result.outcome,
        message: typeof result.message === "string" && result.message ? result.message : "快手操作结果待核验。",
        ...(typeof result.value === "boolean" ? { value: result.value } : {}),
        ...(result.comment ? { comment: result.comment } : {}),
      };
    }
  }
  throw new Error("快手操作返回格式无效，请在原作品核验。");
}

function actionIds(record: PlatformFeedRecord): { photoId: string; authorId: string; expTag: string } | null {
  const photoId = record.nativeId.trim();
  const authorId = typeof record.authorId === "string" ? record.authorId.trim() : "";
  if (!photoId || !authorId) return null;
  const expTag = typeof (record as KuaishouFeedRecord).expTag === "string"
    ? (record as KuaishouFeedRecord).expTag!.slice(0, 4096)
    : "";
  return { photoId, authorId, expTag };
}

function unknownOutcome(error: unknown): ExploreOutcome {
  return {
    outcome: "unknown",
    message: error instanceof Error && error.message ? error.message : "快手未返回确认，请在原作品核实后再操作。",
  };
}

function commentsFor(
  connection: ExploreConnection,
  accountId: string,
  record: PlatformFeedRecord,
): FeedComments {
  let commentsCursor: string | null = null;
  const repliesCursors = new Map<string, string | null>();
  const comments = new Map<string, ExploreComment>();
  const replies = new Map<string, Map<string, ExploreComment>>();
  const replyAuthors = new Map<string, string>();
  let sessionId = "kuaishou:" + record.nativeId;
  let closed = false;
  const read = async (rootCommentId?: string): Promise<ExplorePage> => {
    if (closed) throw new Error("快手评论已关闭。");
    const cursor = rootCommentId ? (repliesCursors.get(rootCommentId) ?? null) : commentsCursor;
    const result = await request<KuaishouCommentsResponse>(connection, accountId, "/comments", {
      photoId: record.nativeId,
      ...(cursor ? { pcursor: cursor } : {}),
      ...(rootCommentId ? { rootCommentId } : {}),
    });
    const nextCursor = result.pcursor && result.pcursor !== "no_more" ? result.pcursor : null;
    if (rootCommentId) repliesCursors.set(rootCommentId, nextCursor);
    else commentsCursor = nextCursor;
    const items = (result.comments ?? []).map(commentOf);
    if (rootCommentId) {
      const group = replies.get(rootCommentId) ?? new Map<string, ExploreComment>();
      for (const item of items) {
        group.set(item.id, item);
        const authorId = (result.comments ?? []).find(comment => comment.comment_id === item.id)?.author_id;
        if (authorId) replyAuthors.set(item.id, authorId);
      }
      replies.set(rootCommentId, group);
    } else {
      for (const item of items) {
        comments.set(item.id, item);
        const authorId = (result.comments ?? []).find(comment => comment.comment_id === item.id)?.author_id;
        if (authorId) replyAuthors.set(item.id, authorId);
      }
    }
    return {
      sessionId,
      kind: rootCommentId ? "replies" : "comments",
      items: rootCommentId ? [...(replies.get(rootCommentId)?.values() ?? [])] : [...comments.values()],
      profile: null,
      video: null,
      hasMore: Boolean(result.has_more && nextCursor),
      limited: false,
      ...(rootCommentId ? { commentId: rootCommentId } : {}),
    };
  };
  return {
    read: () => read(),
    readReplies: (commentId: string) => {
      if (!repliesCursors.has(commentId)) repliesCursors.set(commentId, null);
      return read(commentId);
    },
    comment: async (text: string, replyTo?: string): Promise<ExploreOutcome> => {
      if (closed) throw new Error("快手评论已关闭。");
      const ids = actionIds(record);
      if (!ids) return { outcome: "rejected", message: "快手作品缺少作者编号，无法发表评论。" };
      const target = replyTo?.trim() || "";
      if (target && !replyAuthors.has(target)) {
        return { outcome: "rejected", message: "没有拿到回复对象的作者编号，请先重新加载评论。" };
      }
      try {
        const value = await request<ExploreOutcome>(connection, accountId, "/interact", {
          photoId: ids.photoId,
          authorId: ids.authorId,
          expTag: ids.expTag,
          action: "comment",
          text,
          ...(target ? { replyTo: target, replyAuthorId: replyAuthors.get(target) } : {}),
        });
        const outcome = outcomeOf(value);
        if (outcome.comment?.author?.id) replyAuthors.set(outcome.comment.id, outcome.comment.author.id);
        return outcome;
      } catch (error) {
        return unknownOutcome(error);
      }
    },
    close: () => {
      closed = true;
      commentsCursor = null;
      repliesCursors.clear();
      comments.clear();
      replies.clear();
      replyAuthors.clear();
      sessionId = "";
    },
  };
}

function imageAlbum(images: string[]): ImageAlbum {
  return { images: images.map(url => ({ url, live: null })), music: null };
}

export function createKuaishouFeed(connection: ExploreConnection, accountId: string): PlatformFeed {
  const confirmed = new Map<string, { like?: boolean; collect?: boolean }>();
  return {
    platform: "kuaishou",
    accountId,
    async read(cursor, signal) {
      const result = await request<KuaishouFeedResponse>(connection, accountId, "/feed", {
        hotChannelId: "00",
        pcursor: cursor ?? "",
      }, signal);
      const items = (result.videos ?? []).map(toRecord);
      const next = result.has_more && result.pcursor && result.pcursor !== "no_more" ? result.pcursor : null;
      return { items, next };
    },
    async media(record, signal): Promise<PlaybackMedia> {
      const fallback = (record as KuaishouFeedRecord).playUrl;
      try {
        const result = await request<KuaishouVideo>(connection, accountId, "/detail", {
          photoId: record.nativeId,
          url: record.url,
        }, signal);
        if (result.is_atlas) return imageAlbum(result.images ?? []);
        const sources = [
          result.play_url,
          ...(result.qualities ?? []).flatMap(quality => [quality.url, ...(quality.backupUrls ?? [])]),
        ].filter((url): url is string => typeof url === "string" && /^https?:\/\//u.test(url));
        if (sources.length) return sources[0]!;
        if (fallback && /^https?:\/\//u.test(fallback)) return fallback;
        throw new Error("快手视频没有可播放地址。");
      } catch (error) {
        if (signal.aborted) throw error;
        if (fallback && /^https?:\/\//u.test(fallback)) return fallback;
        throw error;
      }
    },
    marks(record) {
      const remembered = confirmed.get(record.nativeId);
      return Promise.resolve({ like: remembered?.like ?? record.liked ?? null, collect: remembered?.collect ?? record.collected ?? null });
    },
    async react(record, action, desired, signal): Promise<ExploreOutcome> {
      const ids = actionIds(record);
      if (!ids) return { outcome: "rejected", message: "快手作品缺少作者编号，无法更新状态。" };
      try {
        const value = await request<ExploreOutcome>(connection, accountId, "/interact", {
          photoId: ids.photoId,
          authorId: ids.authorId,
          expTag: ids.expTag,
          action,
          desired,
        }, signal);
        const outcome = outcomeOf(value);
        if (outcome.outcome === "confirmed" && typeof outcome.value === "boolean")
          confirmed.set(record.nativeId, { ...confirmed.get(record.nativeId), [action]: outcome.value });
        return outcome;
      } catch (error) {
        if (signal?.aborted) throw error;
        return unknownOutcome(error);
      }
    },
    comments: record => commentsFor(connection, accountId, record),
  };
}

