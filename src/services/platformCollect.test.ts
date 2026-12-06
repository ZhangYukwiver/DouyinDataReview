import { afterEach, describe, expect, it, vi } from "vitest";
import { AUTO_COLLECT_GAP_MS, collectKey, collectPlatform, loadCollectPrefs, readPlatformRecords, shouldAutoCollect } from "./platformCollect";

vi.mock("../platforms/workspacePacks", () => ({ workspacePacks: {
  bilibili: async () => ({ api: await import("./bilibili") }),
  kuaishou: async () => ({ api: await import("./kuaishou") }),
  heybox: async () => ({ api: await import("./heybox") }),
} }));

const connection = { baseUrl: "http://127.0.0.1:4765", token: "local-test-token" };
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

type Job = { state: string; message: string; full?: boolean } | null;
/** 按顺序给出每次读到的任务；POST 记下来 */
function fakeCollector(jobs: Job[], started: Job = { state: "starting", message: "正在准备" }) {
  const posts: Array<{ path: string; body: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    if (init.method === "POST") {
      posts.push({ path, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
      return json({ job: started });
    }
    return json({ account: null, snapshot: null, job: jobs.length > 1 ? jobs.shift() : jobs[0] });
  }));
  return posts;
}

describe("collectPlatform", () => {
  it("三个平台都按勾选的类别发起，带上增量还是完整", async () => {
    const done: Job[] = [null, { state: "done", message: "读完了" }];
    let posts = fakeCollector([...done]);
    await collectPlatform(connection, "bilibili", "default", { lists: ["history"], full: false }, () => undefined, 0);
    expect(posts).toEqual([{ path: "/v1/bilibili/sync", body: { account: "default", lists: ["history"], full: false } }]);
    posts = fakeCollector([...done]);
    await collectPlatform(connection, "kuaishou", "default", { lists: ["likes", "favorites"], full: true }, () => undefined, 0);
    expect(posts).toEqual([{ path: "/v1/kuaishou/sync", body: { accountId: "default", lists: ["likes", "favorites"], full: true, async: true } }]);
    posts = fakeCollector([...done]);
    await collectPlatform(connection, "heybox", "42", { lists: ["favorites"], full: true }, () => undefined, 0);
    expect(posts).toEqual([{ path: "/v1/heybox/sync", body: { lists: ["favorites"], full: true } }]);
  });

  it("跟着任务报进度到结束；已经在跑的不另起，按它自己是不是完整读取来报", async () => {
    const posts = fakeCollector([{ state: "syncing", message: "已读 30 条", full: true }, { state: "syncing", message: "已读 60 条", full: true }, { state: "done", message: "读完了" }]);
    const progress: unknown[] = [];
    expect(await collectPlatform(connection, "kuaishou", "a", { lists: ["likes"], full: false }, (...args) => progress.push(args), 0)).toBe("读完了");
    expect(posts).toEqual([]);
    expect(progress).toEqual([["已读 30 条", true], ["已读 60 条", true]]);
  });

  it("任务失败抛出原因，停下不算失败", async () => {
    fakeCollector([null, { state: "failed", message: "快手登录已失效，请重新登录后再采集。" }]);
    await expect(collectPlatform(connection, "kuaishou", "default", { lists: ["likes"], full: false }, () => undefined, 0)).rejects.toThrow("登录已失效");
    fakeCollector([null, { state: "cancelled", message: "已停止，读到的已存好。" }]);
    expect(await collectPlatform(connection, "bilibili", "default", { lists: ["history"], full: true }, () => undefined, 0)).toBe("已停止，读到的已存好。");
  });
});

describe("自动补读", () => {
  const base = { platform: "kuaishou" as const, auto: true, loggedIn: true, busy: false, lastSyncedAt: null, lastTriedAt: null, now: Date.parse("2026-11-30T12:00:00Z") };
  it("从没采过就采；隔得不够久、刚试过、关着、没登录、在采都不采", () => {
    expect(shouldAutoCollect(base)).toBe(true);
    expect(shouldAutoCollect({ ...base, lastSyncedAt: "2026-11-30T11:50:00Z" })).toBe(false);
    expect(shouldAutoCollect({ ...base, lastSyncedAt: "2026-11-30T11:00:00Z" })).toBe(true);
    expect(shouldAutoCollect({ ...base, lastSyncedAt: "2026-11-01T00:00:00Z", lastTriedAt: base.now - AUTO_COLLECT_GAP_MS.kuaishou + 1 })).toBe(false);
    // 直接请求接口的平台隔得短
    expect(shouldAutoCollect({ ...base, platform: "bilibili", lastSyncedAt: "2026-11-30T11:50:00Z" })).toBe(true);
    for (const change of [{ auto: false }, { loggedIn: false }, { busy: true }]) expect(shouldAutoCollect({ ...base, ...change })).toBe(false);
  });

  it("没单独设过跟着抖音的开关；认不出的类别丢掉，一类都没剩就全选", () => {
    const storage = (values: Record<string, string>) => ({ getItem: (key: string) => values[key] ?? null });
    expect(loadCollectPrefs(storage({})).bilibili).toEqual({ lists: ["history", "favorites"], auto: true });
    const saved = loadCollectPrefs(storage({ "content-insights.auto-sync": "off", "content-insights.platform-collect": JSON.stringify({ kuaishou: { lists: ["history"], auto: true }, heybox: { lists: ["favorites"] } }) }));
    expect(saved.kuaishou).toEqual({ lists: ["likes", "favorites"], auto: true });
    expect(saved.heybox).toEqual({ lists: ["favorites"], auto: false });
    expect(loadCollectPrefs(storage({ "content-insights.platform-collect": "{坏的" })).heybox.auto).toBe(true);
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
