import { afterEach, describe, expect, it, vi } from "vitest";
import { createKuaishouFeed, type KuaishouFeedRecord } from "./kuaishouFeed";

const connection = { baseUrl: "http://127.0.0.1:4765", token: "local-test-token" };

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function feedVideo(overrides: Record<string, unknown> = {}) {
  return {
    photo_id: "photo-1",
    title: "快手测试视频",
    author: "作者",
    author_id: "author-1",
    cover_url: "https://static.kwaicdn.com/cover.jpg",
    play_url: "https://static.kwaicdn.com/video.mp4",
    duration_ms: 12_000,
    like_count: 12,
    view_count: 345,
    comment_count: 2,
    liked: false,
    collected: true,
    exp_tag: "exp-from-feed",
    published_at: "2026-11-29T00:00:00.000Z",
    is_atlas: false,
    images: [],
    url: "https://www.kuaishou.com/short-video/photo-1",
    ...overrides,
  };
}

function record(overrides: Partial<KuaishouFeedRecord> = {}): KuaishouFeedRecord {
  return {
    id: "kuaishou:photo-1",
    nativeId: "photo-1",
    platform: "kuaishou",
    title: "快手测试视频",
    author: "作者",
    authorId: "author-1",
    occurredAt: null,
    publishedAt: null,
    url: "https://www.kuaishou.com/short-video/photo-1",
    coverUrl: "https://static.kwaicdn.com/cover.jpg",
    mediaType: "video",
    durationSeconds: 12,
    stats: null,
    expTag: "exp-from-record",
    liked: false,
    collected: true,
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("快手刷视频服务", () => {
  it("保留作者、expTag 和官方返回的收藏状态", async () => {
    const fetch = vi.fn().mockResolvedValue(response({ pcursor: "next", has_more: true, videos: [feedVideo()] }));
    vi.stubGlobal("fetch", fetch);

    const feed = createKuaishouFeed(connection, "ks-a");
    const page = await feed.read(null, new AbortController().signal);
    expect(page.next).toBe("next");
    expect(page.items[0]).toMatchObject({
      id: "kuaishou:photo-1",
      nativeId: "photo-1",
      authorId: "author-1",
      liked: false,
      collected: true,
      expTag: "exp-from-feed",
    });
    await expect(feed.marks?.(page.items[0]!, new AbortController().signal)).resolves.toEqual({ like: false, collect: true });
  });

  it("把播放器的点赞和取消收藏接到快手互动路由", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return response({ outcome: "confirmed", value: calls.length === 1, message: "已更新" });
    });
    vi.stubGlobal("fetch", fetch);
    const feed = createKuaishouFeed(connection, "ks-a");
    const item = record();

    await expect(feed.react?.(item, "like", true, new AbortController().signal)).resolves.toMatchObject({ outcome: "confirmed", value: true });
    await expect(feed.react?.(item, "collect", false, new AbortController().signal)).resolves.toMatchObject({ outcome: "confirmed", value: false });
    expect(calls.map(call => call.body)).toEqual([
      { accountId: "ks-a", photoId: "photo-1", authorId: "author-1", expTag: "exp-from-record", action: "like", desired: true },
      { accountId: "ks-a", photoId: "photo-1", authorId: "author-1", expTag: "exp-from-record", action: "collect", desired: false },
    ]);
  });

  it("详情对游客不可用时回退到推荐流已返回的真实播放地址", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ pcursor: "no_more", has_more: false, videos: [feedVideo()] }))
      .mockResolvedValueOnce(response({ result: 2, message: "guest detail unavailable" }, 502));
    vi.stubGlobal("fetch", fetch);
    const feed = createKuaishouFeed(connection, "ks-a");
    const page = await feed.read(null, new AbortController().signal);
    await expect(feed.media(page.items[0]!, new AbortController().signal)).resolves.toBe("https://static.kwaicdn.com/video.mp4");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("累加主评论和回复分页，并把回复作者 ID 一起送给评论接口", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const queue = [
      { photo_id: "photo-1", pcursor: "comments-2", has_more: true, comments: [{ comment_id: "c1", content: "第一条", author: "甲", author_id: "user-1", author_avatar: null, liked_count: 1, create_time: null, reply_count: 0, has_sub_comments: false, reply_to: null, reply_to_name: null }] },
      { photo_id: "photo-1", pcursor: "no_more", has_more: false, comments: [{ comment_id: "c2", content: "第二条", author: "乙", author_id: "user-2", author_avatar: null, liked_count: 0, create_time: null, reply_count: 1, has_sub_comments: true, reply_to: null, reply_to_name: null }] },
      { photo_id: "photo-1", root_comment_id: "c2", pcursor: "replies-2", has_more: true, comments: [{ comment_id: "r1", content: "回复一", author: "丙", author_id: "user-3", author_avatar: null, liked_count: 0, create_time: null, reply_count: 0, has_sub_comments: false, reply_to: "user-2", reply_to_name: "乙" }] },
      { photo_id: "photo-1", root_comment_id: "c2", pcursor: "no_more", has_more: false, comments: [{ comment_id: "r2", content: "回复二", author: "丁", author_id: "user-4", author_avatar: null, liked_count: 0, create_time: null, reply_count: 0, has_sub_comments: false, reply_to: "user-3", reply_to_name: "丙" }] },
      { outcome: "confirmed", message: "已发送", comment: { id: "new-comment", text: "继续回复", name: "我", likes: 0, replies: 0, author: null, images: [], publishedAt: null } },
    ];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return response(queue.shift() ?? { outcome: "unknown", message: "没有更多 stub" });
    });
    vi.stubGlobal("fetch", fetch);
    const session = createKuaishouFeed(connection, "ks-a").comments!(record());

    const first = await session.read();
    expect(first.items.map(item => item.id)).toEqual(["c1"]);
    expect(first.hasMore).toBe(true);
    const second = await session.read();
    expect(second.items.map(item => item.id)).toEqual(["c1", "c2"]);
    expect(second.hasMore).toBe(false);

    const repliesFirst = await session.readReplies!("c2");
    expect(repliesFirst.items.map(item => item.id)).toEqual(["r1"]);
    expect(repliesFirst.hasMore).toBe(true);
    const repliesSecond = await session.readReplies!("c2");
    expect(repliesSecond.items.map(item => item.id)).toEqual(["r1", "r2"]);
    expect(repliesSecond.hasMore).toBe(false);

    await expect(session.comment!("继续回复", "r2")).resolves.toMatchObject({ outcome: "confirmed" });
    expect(calls.slice(0, 4)).toEqual([
      { accountId: "ks-a", photoId: "photo-1" },
      { accountId: "ks-a", photoId: "photo-1", pcursor: "comments-2" },
      { accountId: "ks-a", photoId: "photo-1", rootCommentId: "c2" },
      { accountId: "ks-a", photoId: "photo-1", pcursor: "replies-2", rootCommentId: "c2" },
    ]);
    expect(calls[4]).toMatchObject({
      accountId: "ks-a", photoId: "photo-1", authorId: "author-1", expTag: "exp-from-record",
      action: "comment", text: "继续回复", replyTo: "r2", replyAuthorId: "user-4",
    });
  });

  it("保留被拒绝和未确认的失败状态，不把 HTTP 失败伪装成成功", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ outcome: "rejected", message: "账号未接受" }))
      .mockResolvedValueOnce(response({ message: "本地采集器未连接" }, 502));
    vi.stubGlobal("fetch", fetch);
    const feed = createKuaishouFeed(connection, "ks-a");
    const item = record();

    await expect(feed.react?.(item, "like", true, new AbortController().signal)).resolves.toEqual({ outcome: "rejected", message: "账号未接受" });
    await expect(feed.react?.(item, "like", false, new AbortController().signal)).resolves.toEqual({ outcome: "unknown", message: "本地采集器未连接" });
  });
});
