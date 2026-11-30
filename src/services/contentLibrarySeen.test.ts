import { describe, expect, it, vi } from "vitest";
import type { PlatformFeedRecord } from "./platformFeed";
import { recordPlatformFeedSeen, withLocalFeedSeen } from "./contentLibrarySeen";

const record: PlatformFeedRecord = {
  id: "bilibili:BV1LOCALWATCH",
  nativeId: "BV1LOCALWATCH",
  platform: "bilibili",
  title: "本地观看",
  author: "UP 主",
  authorId: "7",
  occurredAt: null,
  publishedAt: null,
  url: "https://www.bilibili.com/video/BV1LOCALWATCH",
  coverUrl: "https://i0.hdslb.com/cover.jpg",
  mediaType: "video",
  durationSeconds: 60,
  stats: null,
};

describe("本地跨平台观看记录", () => {
  it("sends only local content-library metadata, never a platform mutation", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ item: {} }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await recordPlatformFeedSeen({ baseUrl: "http://127.0.0.1:4765", token: "local" }, { platform: "bilibili", accountId: "bili-a" }, record, 18, 60);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("http://127.0.0.1:4765/v1/library/seen");
    const init = fetch.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({ platform: "bilibili", accountId: "bili-a", contentId: "BV1LOCALWATCH", positionSeconds: 18, durationSeconds: 60 });
  });

  it("decorates only Bilibili and Kuaishou sources, leaving Douyin unchanged", () => {
    const base = { platform: "bilibili" as const, accountId: "bili-a", read: vi.fn(), media: vi.fn() };
    expect(withLocalFeedSeen({ baseUrl: "http://127.0.0.1:4765", token: "local" }, base).seen).toBeTypeOf("function");
    const douyin = { ...base, platform: "douyin" as const };
    expect(withLocalFeedSeen({ baseUrl: "http://127.0.0.1:4765", token: "local" }, douyin).seen).toBeUndefined();
  });
});

