import { afterEach, describe, expect, it, vi } from "vitest";
import { collectKey, collectPlatform, readPlatformRecords } from "./platformCollect";

vi.mock("../platforms/workspacePacks", () => ({ workspacePacks: {
  bilibili: async () => ({ api: await import("./bilibili") }),
  kuaishou: async () => ({ api: await import("./kuaishou") }),
  heybox: async () => ({ api: await import("./heybox") }),
} }));

const connection = { baseUrl: "http://127.0.0.1:4765", token: "local-test-token" };
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

/** 按顺序给出每次读到的任务；POST 记下来 */
function fakeCollector(jobs: Array<{ state: string; message: string } | null>, started = { state: "starting", message: "正在准备" }) {
  const posts: Array<{ path: string; body: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    if (init.method === "POST") {
      posts.push({ path, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
      return json(path.endsWith("/kuaishou/sync") ? { file: null, snapshot: null, lists: { likes: { count: 3, videos: [] }, favorites: { count: 2, videos: [] } }, warnings: ["快手没开放观看历史"] } : { job: started });
    }
    return json({ account: null, snapshot: null, job: jobs.length > 1 ? jobs.shift() : jobs[0] });
  }));
  return posts;
}

describe("collectPlatform", () => {
  it("B 站按勾选的类别发起，跟着任务到结束", async () => {
    const posts = fakeCollector([null, { state: "syncing", message: "读到第 2 页" }, { state: "done", message: "B 站同步完成。" }]);
    const progress: string[] = [];
    expect(await collectPlatform(connection, "bilibili", "default", ["history"], (message) => progress.push(message), 0)).toBe("B 站同步完成。");
    expect(posts).toEqual([{ path: "/v1/bilibili/sync", body: { account: "default", lists: ["history"] } }]);
    expect(progress).toEqual(["正在准备", "读到第 2 页"]);
  });

  it("小黑盒扫完码自己在读：跟着那一轮，不另起", async () => {
    const posts = fakeCollector([{ state: "syncing", message: "浏览历史第 1 页" }, { state: "done", message: "读完了" }]);
    expect(await collectPlatform(connection, "heybox", "42", [], () => undefined, 0)).toBe("读完了");
    expect(posts).toEqual([]);
  });

  it("任务失败抛出原因，停下不算失败", async () => {
    fakeCollector([null, { state: "failed", message: "登录失效了" }]);
    await expect(collectPlatform(connection, "bilibili", "default", ["history"], () => undefined, 0)).rejects.toThrow("登录失效了");
    fakeCollector([null, { state: "cancelled", message: "已取消" }]);
    expect(await collectPlatform(connection, "heybox", "42", [], () => undefined, 0)).toContain("已停止");
  });

  it("快手一次请求读完，把条数和提醒一起说", async () => {
    const posts = fakeCollector([null]);
    expect(await collectPlatform(connection, "kuaishou", "default", ["likes", "favorites"], () => undefined, 0)).toBe("已采集 喜欢 3 · 收藏 2。快手没开放观看历史");
    expect(posts[0]).toMatchObject({ path: "/v1/kuaishou/sync", body: { accountId: "default", lists: ["likes", "favorites"] } });
  });
});

describe("readPlatformRecords", () => {
  it("按来源分到三类，一条可以同时在两类里", async () => {
    const item = (bvid: string, sources: string[]) => ({ bvid, title: bvid, author: "甲", sources, watchedAt: "2026-11-01T00:00:00.000Z", favoritedAt: "2026-11-02T00:00:00.000Z" });
    vi.stubGlobal("fetch", vi.fn(async () => json({ account: null, job: null, snapshot: { fetchedAt: "2026-11-30T00:00:00.000Z", folders: [], items: [item("a", ["history", "favorite"]), item("b", ["manual"])] } })));
    const { records, updatedAt } = await readPlatformRecords(connection, "bilibili", "default");
    expect(records.watch_history).toEqual([{ id: "a", title: "a", author: "甲", occurredAt: "2026-11-01T00:00:00.000Z" }]);
    expect(records.favorite_videos[0]!.occurredAt).toBe("2026-11-02T00:00:00.000Z");
    expect(records.liked_videos).toEqual([]);
    expect(updatedAt).toBe("2026-11-30T00:00:00.000Z");
  });
});

it("采集状态按账号分开，小黑盒只有一份", () => {
  expect(collectKey("bilibili", "a")).not.toBe(collectKey("bilibili", "b"));
  expect(collectKey("heybox", null)).toBe(collectKey("heybox", "42"));
});
