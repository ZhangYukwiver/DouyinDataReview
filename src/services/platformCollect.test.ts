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

type Job = { id?: string; type?: string; verified?: boolean; state: string; message: string; error?: string; full?: boolean } | null;
/** 按顺序给出每次读到的任务；POST 记下来 */
function fakeCollector(jobs: Job[], started: Job = { state: "starting", message: "正在准备" }, cancelOk = true) {
  const posts: Array<{ path: string; body: unknown }> = [];
  const withId = (job: Job | undefined) => job && { id: "original", ...job };
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    if (init.method === "POST") {
      posts.push({ path, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
      return json(path.endsWith("/cancel") ? { ok: cancelOk } : { job: withId(started) });
    }
    return json({ account: null, snapshot: null, job: withId(jobs.length > 1 ? jobs.shift() : jobs[0]) });
  }));
  return posts;
}

describe("collectPlatform", () => {
  it("B 站在冷却期重开时只读本地状态，未再次启动；任务中途暂停也带回截止时间", async () => {
    const cooldown = { until: Date.now() + 30 * 60_000, message: "B 站采集已暂停" };
    const run = () => collectPlatform(connection, "bilibili", "default", { lists: ["history"], full: false }, () => {}, 0);
    const fetch = vi.fn(async () => json({ cooldown, job: null }));
    vi.stubGlobal("fetch", fetch);
    await expect(run()).rejects.toMatchObject({ code: "bilibili_rate_limited", cooldown });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await readPlatformRecords(connection, "bilibili", "default")).toMatchObject({ cooldown });
    fetch.mockResolvedValueOnce(json({ job: { id: "1", state: "syncing" } }))
      .mockResolvedValueOnce(json({ job: { id: "1", state: "failed", error: "bilibili_rate_limited" }, cooldown }));
    await expect(run()).rejects.toMatchObject({ code: "bilibili_rate_limited", cooldown });
  });

  it("小黑盒核验前等待，核验后跟踪原登录任务，包括已经完成和读取失败", async () => {
    const login = { type: "login", state: "login", message: "正在核对登录" };
    const sync = { ...login, state: "syncing", verified: true, message: "读取中" };
    const done = { ...sync, state: "done", message: "读取结束" };
    const track = (jobId?: string) => collectPlatform(connection, "heybox", "42", { lists: ["favorites"], full: false, jobId }, () => {}, 0);
    fakeCollector([login]);
    await expect(track()).rejects.toThrow("等待登录");
    for (const jobs of [[sync, done], [done]]) {
      const posts = fakeCollector(jobs);
      await expect(track("original")).resolves.toBe("读取结束");
      expect(posts).toHaveLength(0);
    }
    fakeCollector([{ ...sync, state: "failed", message: "收藏读取失败" }]);
    await expect(track("original")).rejects.toThrow("收藏读取失败");
  });

  it.each(["bilibili", "kuaishou", "heybox"] as const)("%s 记住启动前的停止，启动后按原任务 ID 取消", async platform => {
    const control = { stopRequested: false };
    const run = () => collectPlatform(connection, platform, "default", { lists: ["favorites"], full: false, control }, () => { control.stopRequested = true; }, 0);
    const early = fakeCollector([null]);
    const work = run();
    control.stopRequested = true;
    await expect(work).resolves.toContain("未启动");
    expect(early).toHaveLength(0);
    control.stopRequested = false;
    const posts = fakeCollector([null, { state: "cancelled", message: "已停止" }]);
    await expect(run()).resolves.toBe("已停止");
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ path: expect.stringMatching(/\/cancel$/u), body: { jobId: "original" } });
    control.stopRequested = false;
    fakeCollector([null], undefined, false);
    await expect(run()).rejects.toThrow("没有确认停止");
  });

  it("任务丢失、替换、未知状态或启动未返回任务都不能报完成", async () => {
    const run = () => collectPlatform(connection, "kuaishou", "default", { lists: ["likes"], full: false }, () => {}, 0);
    for (const end of [null, { id: "other", state: "done", message: "另一轮" }, { state: "unknown", message: "" }]) {
      fakeCollector([null, end]);
      await expect(run()).rejects.toThrow("无法确认");
    }
    fakeCollector([null], null);
    await expect(run()).rejects.toThrow("无法确认");
  });

  it.each([true, false])("查询或启动期间要求停止，取得原任务编号后取消，后台已有任务 %s", async alreadyRunning => {
    const control = { stopRequested: false };
    const posts: unknown[] = [];
    let cancelled = false;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if (init.method === "POST") posts.push(JSON.parse(String(init.body)));
      if (url.endsWith("/cancel")) {
        cancelled = true;
        return json({ ok: true });
      }
      if (!alreadyRunning && !posts.length) return json({ job: null });
      control.stopRequested = true;
      return json({ job: { id: "pending", state: cancelled ? "cancelled" : "syncing", message: cancelled ? "已停止" : "读取中" } });
    });
    await expect(collectPlatform(connection, "kuaishou", "default", { lists: ["likes"], full: true, control }, () => {}, 0)).resolves.toBe("已停止");
    expect(posts).toHaveLength(alreadyRunning ? 1 : 2);
    expect(posts.at(-1)).toMatchObject({ jobId: "pending" });
  });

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
    fakeCollector([null, { state: "failed", message: "分页不完整", error: "bilibili_pagination_incomplete" }]);
    await expect(collectPlatform(connection, "bilibili", "default", { lists: ["favorites"], full: true }, () => undefined, 0))
      .rejects.toMatchObject({ message: "分页不完整", code: "bilibili_pagination_incomplete" });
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
    expect(shouldAutoCollect({ ...base, platform: "heybox", lastSyncedAt: "2026-11-30T11:50:00Z" })).toBe(true);
    expect(shouldAutoCollect({ ...base, platform: "bilibili", lastSyncedAt: "2026-11-30T11:30:01Z" })).toBe(false);
    expect(shouldAutoCollect({ ...base, platform: "bilibili", lastSyncedAt: "2026-11-30T11:30:00Z" })).toBe(true);
    expect(shouldAutoCollect({ ...base, platform: "bilibili", cooldownUntil: base.now + 1 })).toBe(false);
    expect(shouldAutoCollect({ ...base, platform: "bilibili", cooldownUntil: base.now })).toBe(true);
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
