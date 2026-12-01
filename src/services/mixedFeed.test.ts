import { describe, expect, it, vi } from "vitest";
import { createMixedFeed } from "./mixedFeed";
import type { FeedPlatform, PlatformFeed, PlatformFeedRecord } from "./platformFeed";

const signal = new AbortController().signal;
function source(platform: FeedPlatform, pages: string[][]): PlatformFeed {
  return { platform, accountId: "test", media: async item => item.url!,
    read: async cursor => {
      const index = Number(cursor);
      const items = (pages[index] || []).map(nativeId => ({ platform, nativeId, id: platform + ":" + nativeId, url: "/" + nativeId } as PlatformFeedRecord));
      return { items, next: index + 1 < pages.length ? String(index + 1) : null };
    } };
}

describe("三平台混刷", () => {
  it("轮流取出作品，保留较长分页并在各平台自己的游标上去重", async () => {
    const feed = createMixedFeed([source("douyin", [["1"], ["1", "2"]]), source("bilibili", [["1", "2", "3"]]),
      source("kuaishou", [["1"], [], ["2"]])], vi.fn());
    const ids = [];
    let next: string | null = "";
    while (next !== null) {
      const page = await feed.read(next, signal);
      ids.push(...page.items.map(item => item.id)); next = page.next;
    }
    expect(ids).toEqual(["douyin:1", "bilibili:1", "kuaishou:1", "douyin:2", "bilibili:2", "bilibili:3", "kuaishou:2"]);
  });
  it("一个平台登录失败时先播其他平台，重试从失败的游标恢复", async () => {
    const broken = source("bilibili", [["1"]]);
    const read = broken.read;
    broken.read = vi.fn().mockRejectedValueOnce(new Error("请登录")).mockImplementation(read);
    const feed = createMixedFeed([broken, source("kuaishou", [["1"]])], vi.fn());
    const first = await feed.read("", signal);
    expect(first.items.map(x => x.id)).toEqual(["kuaishou:1"]);
    feed.retry();
    expect((await feed.read(first.next!, signal)).items.map(x => x.id)).toEqual(["bilibili:1"]);
  });
});

describe("慢平台", () => {
  it("抖音首页要 3 秒、B 站立刻返回时，前十条仍然交替而不是先连发 B 站", async () => {
    vi.useFakeTimers();
    try {
      const fast = source("bilibili", [Array.from({ length: 20 }, (_, i) => String(i))]);
      const slow = source("douyin", [Array.from({ length: 10 }, (_, i) => String(i))]);
      const read = slow.read;
      slow.read = (cursor, s) => new Promise(resolve => setTimeout(() => resolve(read(cursor, s)), 3000));
      const feed = createMixedFeed([slow, fast], vi.fn());
      const ids: string[] = [];
      let next: string | null = "";
      // 播放器：手里不足 8 条就立刻要下一页
      while (next !== null && ids.length < 10) {
        let got: Awaited<ReturnType<typeof feed.read>> | undefined;
        void feed.read(next, signal).then(page => { got = page; });
        while (!got) await vi.advanceTimersByTimeAsync(100);
        ids.push(...got.items.map(item => item.id)); next = got.next;
      }
      expect(ids.slice(0, 10).filter(id => id.startsWith("douyin")).length).toBeGreaterThanOrEqual(4);
    } finally { vi.useRealTimers(); }
  });
});
