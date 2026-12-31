import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { bvidFromUrl, mergeItems, normalizeAccount, normalizeFolder, normalizeItem, normalizeBvid } from "./bilibili.mjs";
import { createBilibili } from "./bilibili.mjs";
import { biliToRecords, buildPlatformTotals } from "../src/services/platformTotals";

describe("bilibili normalization", () => {
  it("accepts canonical BVIDs and derives them from Bilibili links", () => {
    expect(normalizeBvid("BV1abCDefGHi")).toBe("BV1abCDefGHi");
    expect(bvidFromUrl("https://www.bilibili.com/video/BV1abCDefGHi/?spm_id_from=333")).toBe("BV1abCDefGHi");
    expect(bvidFromUrl("https://example.com/video/BV1abCDefGHi")).toBeNull();
    expect(normalizeBvid("av123")).toBeNull();
  });

  it("normalizes account and folder metadata", () => {
    expect(normalizeAccount({ code: 0, data: { isLogin: true, mid: 42, uname: "小明", face: "http://img" } }, "abc")).toMatchObject({
      accountId: "abc", mid: "42", uname: "小明", avatar: "http://img", isLogin: true,
    });
    expect(normalizeFolder({ id: 123, title: "教程", media_count: 4 })).toEqual({ id: "123", title: "教程", mediaCount: 4, isDefault: false });
  });

  // /x/v3/fav/folder/created/list-all 不带 rid 的一项：fav_state 恒为 0、没有 type，默认收藏夹只能从 attr 认
  it("tells the default folder by attr, the way list-all reports it", () => {
    const folder = (attr, extra = {}) => normalizeFolder({ id: 1052622027, fid: 10526220, mid: 27, attr, title: "收藏", fav_state: 0, media_count: 5, ...extra });
    // 公开、私密的默认收藏夹
    expect([0, 1].map((attr) => folder(attr).isDefault)).toEqual([true, true]);
    expect([2, 3, 22, 23].map((attr) => folder(attr).isDefault)).toEqual([false, false, false, false]);
    // 有 attr 就只认 attr：带上 rid 时的 fav_state、偶尔出现的 type 都不算
    expect(folder(22, { fav_state: 1, type: 0 }).isDefault).toBe(false);
    // 整理过的再整理一遍，标记不丢
    expect(normalizeFolder(folder(0)).isDefault).toBe(true);
  });

  // 观看历史 /x/v2/history 的一行：owner、stat、pubdate、tname，progress 为 -1 表示看完了
  const historyRow = {
    aid: 113400000000001, videos: 1, tid: 17, tname: "单机游戏", copyright: 1, pic: "http://i0.hdslb.com/bfs/archive/a1.jpg", title: "某个游戏的实况",
    pubdate: 1730000000, ctime: 1730000000, desc: "", state: 0, duration: 1234,
    owner: { mid: 12345, name: "某UP主", face: "http://i0.hdslb.com/bfs/face/f1.jpg" },
    stat: { aid: 113400000000001, view: 98765, danmaku: 321, reply: 45, favorite: 600, coin: 200, share: 30, now_rank: 0, his_rank: 0, like: 4321, dislike: 0 },
    dynamic: "", cid: 2222, bvid: "BV1xx411c7mD", progress: -1, view_at: 1731230000, kid: 113400000000001, business: "archive", redirect_link: "",
  };
  // 收藏夹 /x/v3/fav/resource/list 的一条 medias：upper、cnt_info、pubtime、fav_time，没有分区也没有点赞数
  const favoriteRow = {
    id: 113400000000002, type: 2, title: "收藏的教程", cover: "http://i1.hdslb.com/bfs/archive/b2.jpg", intro: "", page: 1, duration: 600,
    upper: { mid: 67890, name: "另一个UP", face: "http://i1.hdslb.com/bfs/face/f2.jpg" }, attr: 0,
    cnt_info: { collect: 1000, play: 50000, danmaku: 300, vt: 0, play_switch: 0, reply: 0, view_text_1: "5万" },
    link: "bilibili://video/113400000000002", ctime: 1720000000, pubtime: 1720000000, fav_time: 1731300000, bv_id: "BV1yy411c7mE", bvid: "BV1yy411c7mE", season: null,
  };

  it("reads a watch-history row with its uploader, stats, category and a finished mark", () => {
    expect(normalizeItem(historyRow, { accountId: "default", source: "history" })).toEqual({
      platform: "bilibili", accountId: "default", key: "bilibili:BV1xx411c7mD", bvid: "BV1xx411c7mD", aid: "113400000000001", title: "某个游戏的实况",
      author: "某UP主", authorId: "12345", cover: "https://i0.hdslb.com/bfs/archive/a1.jpg", url: "https://www.bilibili.com/video/BV1xx411c7mD",
      durationSeconds: 1234, publishedAt: new Date(1730000000 * 1000).toISOString(), watchedAt: new Date(1731230000 * 1000).toISOString(),
      // -1 = 看完了：记成看完，进度是整段时长
      progress: 1234, completed: true, favoritedAt: null, category: "单机游戏",
      sources: ["history"], folderIds: [], stats: { playCount: 98765, likeCount: 4321, commentCount: 45 }, savedAt: null,
    });
    const halfway = normalizeItem({ ...historyRow, progress: 300 }, { source: "history" });
    expect([halfway.progress, halfway.completed]).toEqual([300, false]);
    // 没有进度的（比如手动保存）既不算看完也不算没看完
    expect(normalizeItem({ ...historyRow, progress: undefined }, { source: "manual" })).toMatchObject({ progress: null, completed: null });
  });

  it("reads a favorite row with its uploader, play count, publish and favorite times", () => {
    expect(normalizeItem(favoriteRow, { accountId: "default", source: "favorite", folderId: "10" })).toEqual({
      platform: "bilibili", accountId: "default", key: "bilibili:BV1yy411c7mE", bvid: "BV1yy411c7mE", aid: "113400000000002", title: "收藏的教程",
      author: "另一个UP", authorId: "67890", cover: "https://i1.hdslb.com/bfs/archive/b2.jpg", url: "https://www.bilibili.com/video/BV1yy411c7mE",
      durationSeconds: 600, publishedAt: new Date(1720000000 * 1000).toISOString(), watchedAt: null, progress: null, completed: null,
      favoritedAt: new Date(1731300000 * 1000).toISOString(), category: null,
      sources: ["favorite"], folderIds: ["10"], stats: { playCount: 50000, likeCount: null, commentCount: null }, savedAt: null,
    });
    // 收藏夹的计数里要是带了点赞数也认
    expect(normalizeItem({ ...favoriteRow, cnt_info: { ...favoriteRow.cnt_info, thumb_up: 120 } }, { source: "favorite" }).stats.likeCount).toBe(120);
  });

  it("keeps the new fields when the same video is merged from both lists and normalized again", () => {
    const history = normalizeItem({ ...historyRow, bvid: "BV1zz411c7mF" }, { accountId: "default", source: "history" });
    const favorite = normalizeItem({ ...favoriteRow, bvid: "BV1zz411c7mF", bv_id: "BV1zz411c7mF", duration: 1234 }, { accountId: "default", source: "favorite", folderId: "10" });
    const [merged] = mergeItems([history, favorite]);
    expect(merged).toMatchObject({
      sources: ["history", "favorite"], folderIds: ["10"], author: "另一个UP", category: "单机游戏", completed: true, progress: 1234,
      watchedAt: history.watchedAt, favoritedAt: favorite.favoritedAt, publishedAt: favorite.publishedAt,
      // 收藏夹那份没有点赞数：留观看历史带来的，不盖成空
      stats: { playCount: 50000, likeCount: 4321, commentCount: 45 },
    });
    // 快照存盘、下次同步时整份再过一遍 mergeItems：一个字段都不能少
    expect(mergeItems([merged])).toEqual([merged]);
    expect(mergeItems(JSON.parse(JSON.stringify([merged])))).toEqual([merged]);
  });

  it("keeps one item per BVID while retaining all folders and sources", () => {
    const first = normalizeItem({ bvid: "BV1ABCDEFGHI", title: "标题", pic: "//cover", author: { name: "作者", mid: 7 }, fav_time: 1_690_000_000 }, { accountId: "default", source: "favorite", folderId: "10" });
    const second = normalizeItem({ bvid: "BV1ABCDEFGHI", title: "更新标题", view_at: 1_700_000_000 }, { accountId: "default", source: "history", folderId: "11" });
    expect(mergeItems([first, second])).toEqual([expect.objectContaining({
      key: "bilibili:BV1ABCDEFGHI", bvid: "BV1ABCDEFGHI", title: "更新标题", sources: ["favorite", "history"], folderIds: ["10", "11"],
      favoritedAt: new Date(1_690_000_000_000).toISOString(), watchedAt: new Date(1_700_000_000_000).toISOString(), savedAt: null,
    })]);
  });

  it("prefers platform counts and duration to normalized fallbacks, including zero", () => {
    const raw = { bvid: historyRow.bvid, duration: 100, durationSeconds: 9, progress: -1,
      stat: { view: 0, reply: 7 }, cnt_info: { play: 4, thumb_up: 0 }, like_count: 8,
      stats: { playCount: 10, likeCount: 11, commentCount: 12 } };
    expect(normalizeItem(raw)).toMatchObject({ durationSeconds: 100, progress: 100, completed: true,
      stats: { playCount: 0, likeCount: 0, commentCount: 7 } });
    expect(normalizeItem({ bvid: raw.bvid, stat: { view: null, like: "" } }).stats).toEqual({
      playCount: null, likeCount: null, commentCount: null,
    });
  });
});

const cursorPage = (list, max = 0) => ({ list, cursor: { max, view_at: max ? 1_760_000_000 - Number(max) : 0 } });

function fakeContext({ fail = false, mid = 123, loggedIn = true, favoritePageOne = 40, favoritePageTwo = 6, historyRows = 20 } = {}) {
  const ok = body => ({ status: 200, body });
  const page = {
    async goto() {},
    async evaluate(_callback, target) {
      if (fail && target.includes("/fav/")) throw new Error("temporary upstream failure");
      if (target.includes("/x/web-interface/nav")) return ok({ code: 0, data: { isLogin: loggedIn, mid, uname: "测试账号" } });
      if (target.includes("/fav/folder/created/list-all")) return ok({ code: 0, data: { list: [{ id: 10, title: "教程", media_count: favoritePageOne + favoritePageTwo }] } });
      if (target.includes("/fav/resource/list")) {
        const pageNumber = new URL(target).searchParams.get("pn");
        return ok({ code: 0, data: pageNumber === "1"
          ? { has_more: favoritePageTwo > 0, medias: Array.from({ length: favoritePageOne }, (_, index) => ({ bvid: `BV1${String(index).padStart(9, "0")}`, title: `教程 ${index}` })) }
          : { has_more: false, medias: Array.from({ length: favoritePageTwo }, (_, index) => ({ bvid: `BV1${String(index + favoritePageOne).padStart(9, "0")}`, title: `教程 ${index + favoritePageOne}` })) } });
      }
      if (target.includes("/x/web-interface/history/cursor")) {
        return ok({ code: 0, data: cursorPage(Array.from({ length: historyRows }, (_, index) => ({ history: { bvid: `BV2${String(index).padStart(9, "0")}` }, title: `历史 ${index}`,
          cover: "https://i0.hdslb.com/cover.jpg", author_name: "记录作者", duration: 167, stat: { view: 200 }, view_at: 1_700_000_000 }))) });
      }
      throw new Error(`unexpected ${target}`);
    },
  };
  return { pages: () => [page], newPage: async () => page, close: async () => {} };
}

/** 把按网址回 { status, body } 的假页面当接口会话用 */
const apiOf = context => ({
  request: { fetch: async url => {
    const { status, body } = await context.pages()[0].evaluate(null, url);
    return { status: () => status, text: async () => JSON.stringify(body), dispose: async () => {} };
  } },
  cookies: async () => [],
  close: async () => {},
});

async function withSyncClock(upstream, run) {
  const directory = await mkdtemp(path.join(tmpdir(), "bilibili-cooldown-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  const advance = minutes => vi.setSystemTime(Date.now() + minutes * 60_000);
  const create = () => createBilibili({
    dataDirectory: directory, requestDelayMs: 0, retryBaseDelayMs: 0,
    openApi: async () => apiOf({ pages: () => [{ evaluate: (_, target) => upstream(new URL(target)) }] }),
  });
  let service = create();
  const sync = async (lists = ["history"], full = false) => {
    const job = service.startSync("default", { lists, full });
    await service.jobs.get(job.id).promise;
    return service.status();
  };
  const restart = async () => { await service.close(); service = create(); return service.status(); };
  try { await run({ advance, restart, sync }); }
  finally { vi.useRealTimers(); await service.close(); await rm(directory, { recursive: true, force: true }); }
}

async function waitForJob(service, accountId, id) {
  for (let index = 0; index < 100; index += 1) {
    const status = await service.status(accountId);
    if (status.job?.id === id && !["starting", "login", "syncing"].includes(status.job.state)) return status;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Bilibili job did not finish in time");
}

describe("bilibili sync safety", () => {
  const ok = data => ({ status: 200, body: { code: 0, data } });
  const account = ok({ isLogin: true, mid: 123, uname: "测试账号" });
  const blocked = { status: 412, body: null };
  const video = n => ({ bvid: `BV1${String(n).padStart(9, "0")}`, view_at: 1_760_000_000 - n });

  it("拦截后立即停止，重启不重试也不延长冷却；连续拦截递增，成功后重置", async () => {
    let failure = blocked;
    let calls = 0;
    await withSyncClock(url => {
      calls++;
      return failure ?? (url.pathname.endsWith("/nav") ? account : ok(cursorPage([])));
    }, async ({ sync, advance, restart }) => {
      for (const [minutes, response, reason] of [
        [30, blocked, "HTTP 412"], [120, { status: 200, body: { code: -412 } }, "业务码 -412"],
        [360, { status: 429, body: null }, "HTTP 429"], [360, ok({ v_voucher: "private" }), "需要安全验证"],
      ]) {
        failure = response;
        const before = calls;
        const stopped = await sync();
        expect(stopped.job).toMatchObject({ state: "failed", error: "bilibili_rate_limited" });
        expect(stopped.job.message).toContain(reason);
        expect(stopped.job.message).toContain("登录状态");
        expect(stopped.cooldown.until).toBe(Date.now() + minutes * 60_000);
        advance(minutes - 1);
        expect((await restart()).cooldown).toEqual(stopped.cooldown);
        expect((await sync(["favorites"], true)).cooldown).toEqual(stopped.cooldown);
        expect(calls).toBe(before + 1);
        advance(1);
      }
      failure = null;
      expect(await sync()).toMatchObject({ cooldown: null, job: { state: "done" } });
      failure = blocked;
      expect((await sync()).cooldown.until).toBe(Date.now() + 30 * 60_000);
    });
  });

  it("历史断点只合并已读页，重启核对首页后续读，完整成功后才删除旧记录", async () => {
    let mode = "initial";
    const requests = [];
    await withSyncClock(({ pathname, searchParams }) => {
      if (pathname.endsWith("/nav")) return account;
      if (mode === "initial") return ok(cursorPage([video(9)]));
      const max = Number(searchParams.get("max"));
      requests.push([max, searchParams.get("view_at"), searchParams.get("ps"), searchParams.get("type")]);
      if (!max) return ok(cursorPage([{ history: { business: "archive", oid: 42, bvid: video(1).bvid }, view_at: video(1).view_at }], 12));
      if (max === 12) return ok(cursorPage([video(2)], 18));
      return mode === "blocked" ? blocked : ok(cursorPage([video(3)]));
    }, async ({ sync, advance, restart }) => {
      const first = await sync();
      advance(1);
      mode = "blocked";
      const stopped = await sync(["history"], true);
      expect(stopped.job.message).toContain("观看历史");
      expect(stopped.snapshot).toMatchObject({ fetchedAt: first.snapshot.fetchedAt, complete: { history: false }, account: { isLogin: true } });
      expect(stopped.snapshot.items.map(item => item.bvid)).toEqual([9, 1, 2].map(n => video(n).bvid));
      expect(stopped.snapshot.items[1].aid).toBe("42");
      expect(stopped.snapshot).not.toHaveProperty("syncState");
      expect(requests.map(row => row[0])).toEqual([0, 12, 18]);
      await restart();
      advance(30);
      mode = "resume";
      requests.length = 0;
      const done = await sync(["history"], true);
      expect(requests).toEqual([[0, null, "30", "archive"], [18, "1759999982", "30", "archive"]]);
      expect(done.snapshot.items.map(item => item.bvid)).toEqual([1, 2, 3].map(n => video(n).bvid));
      expect(done).toMatchObject({ cooldown: null, job: { state: "done" }, snapshot: { complete: { history: true } } });
    });
  });

  it("冷却期间首页有新增时沿新游标继续，重复游标不能覆盖本地快照", async () => {
    let mode = "blocked";
    await withSyncClock(({ pathname, searchParams }) => {
      if (pathname.endsWith("/nav")) return account;
      const max = Number(searchParams.get("max"));
      if (!max) return ok(mode === "blocked" ? cursorPage([video(2)], 12) : cursorPage([video(1)], 10));
      if (max === 10) return ok(cursorPage([video(2)], mode === "loop" ? 10 : 12));
      return mode === "blocked" ? blocked : ok(cursorPage([video(3)]));
    }, async ({ sync, advance }) => {
      const stopped = await sync();
      advance(30);
      mode = "loop";
      const refused = await sync();
      expect(refused.job.error).toBe("bilibili_pagination_incomplete");
      expect(refused.snapshot).toEqual(stopped.snapshot);
      mode = "resume";
      const done = await sync();
      expect(done.snapshot.items.map(item => item.bvid).sort()).toEqual([1, 2, 3].map(n => video(n).bvid));
    });
  });

  it("收藏夹冷却后按已读页续采，保留同一视频的多个收藏夹归属", async () => {
    const pages = [];
    let fail = true;
    await withSyncClock(({ pathname, searchParams }) => {
      if (pathname.endsWith("/nav")) return account;
      if (pathname.endsWith("/list-all")) return ok({ list: [{ id: 1, media_count: 1 }, { id: 2, media_count: 3 }] });
      if (searchParams.get("media_id") === "1") return ok({ medias: [video(1)], has_more: false });
      const page = Number(searchParams.get("pn"));
      pages.push(page);
      return fail && page === 3 ? blocked : ok({ medias: [video(page)], has_more: page < 3 });
    }, async ({ sync, advance, restart }) => {
      const stopped = await sync(["favorites"], true);
      expect(stopped.job.message).toContain("收藏夹");
      expect(stopped.snapshot.complete.favorites).toBe(false);
      expect(pages).toEqual([1, 2, 3]);
      await restart();
      advance(30);
      fail = false;
      pages.length = 0;
      const done = await sync(["favorites"], true);
      expect(pages).toEqual([1, 3]);
      expect(done.snapshot.items).toHaveLength(3);
      expect(done.snapshot.items[0].folderIds).toEqual(["1", "2"]);
    });
  });

  it("全量读取拒绝缺少列表、分页或资源的成功响应，允许确认过的空列表", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-invalid-"));
    let context = fakeContext({ favoritePageOne: 1, favoritePageTwo: 0, historyRows: 1 });
    const service = createBilibili({ dataDirectory: directory, requestDelayMs: 0, openApi: async () => apiOf(context) });
    const sync = lists => waitForJob(service, "default", service.startSync("default", { lists }).id);
    try {
      const original = (await sync()).snapshot;
      expect(original.items).toHaveLength(2);
      const responses = {
        "/x/web-interface/nav": { isLogin: true, mid: 123, uname: "测试" },
        "/x/v3/fav/folder/created/list-all": { list: [{ id: 10, media_count: 0 }] },
        "/x/v3/fav/resource/list": { medias: null, has_more: false },
        "/x/web-interface/history/cursor": cursorPage([]),
      };
      context = { pages: () => [{ evaluate: async (_, url) => ({ status: 200, body: { code: 0, data: responses[new URL(url).pathname] } }) }] };
      for (const [endpoint, malformed] of [
        ["/x/web-interface/history/cursor", {}], ["/x/web-interface/history/cursor", cursorPage([{}])],
        ["/x/web-interface/history/cursor", { list: [{ bvid: "BV1000000001" }] }], ["/x/v3/fav/folder/created/list-all", {}],
        ["/x/v3/fav/resource/list", { has_more: false }], ["/x/v3/fav/resource/list", { medias: [] }],
        ["/x/v3/fav/resource/list", { medias: [{}], has_more: false }],
      ]) {
        const saved = responses[endpoint];
        responses[endpoint] = malformed;
        const result = await sync([endpoint.includes("history") ? "history" : "favorites"]);
        expect(result.job).toMatchObject({ state: "failed", error: "bilibili_pagination_incomplete" });
        expect(result.snapshot).toEqual(original);
        responses[endpoint] = saved;
      }
      expect(await sync()).toMatchObject({ job: { state: "done" }, snapshot: { items: [] } });
    } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("空页且没有下一页算读完：报出没返回详情的条数，旧记录留着，其他收藏夹照常更新", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-hidden-"));
    const video = n => ({ bvid: `BV1${String(n).padStart(9, "0")}`, fav_time: 1_760_000_000 + n });
    const many = Array.from({ length: 40 }, (_, i) => video(i + 100));
    let folders = [], pages = {};
    const context = { pages: () => [{ evaluate: async (_, target) => {
      const { pathname, searchParams } = new URL(target);
      const data = pathname.endsWith("/nav") ? { isLogin: true, mid: 123, uname: "测试账号" }
        : pathname.endsWith("/list-all") ? { list: folders }
        : pathname.endsWith("/cursor") ? cursorPage([]) : pages[searchParams.get("media_id")][Number(searchParams.get("pn")) - 1];
      return { status: 200, body: { code: 0, data } };
    } }] };
    const service = createBilibili({ dataDirectory: directory, requestDelayMs: 0, openApi: async () => apiOf(context) });
    const sync = async (full = true) => waitForJob(service, "default", service.startSync("default", { full }).id);
    const inFolder = (snapshot, id) => snapshot.items.filter(item => item.sources.includes("favorite") && item.folderIds.includes(id)).map(item => item.bvid).sort();
    const end = medias => ({ medias, has_more: false });
    try {
      folders = [{ id: 10, media_count: 2 }, { id: 20, media_count: 1 }, { id: 30, media_count: 41 }];
      pages = { 10: [end([video(1), video(2)])], 20: [end([video(3)])], 30: [{ medias: many, has_more: true }, end([video(200)])] };
      const first = await sync();
      expect(first.job).toMatchObject({ state: "done", message: "读完了：观看历史 0 条、收藏夹 44 条" });

      // 夹 10 整夹没有详情、夹 30 末页是空的：旧记录都在；夹 20 换了内容，旧的照常删掉
      for (const empty of [[], null]) {
        pages = { 10: [end(empty)], 20: [end([video(4)])], 30: [{ medias: many, has_more: true }, end(empty)] };
        const next = await sync();
        expect(next.job).toMatchObject({ state: "done", message: "读完了：观看历史 0 条、收藏夹 44 条，收藏夹另有 3 条 B 站没有返回详情" });
        expect(inFolder(next.snapshot, "10")).toEqual([video(1).bvid, video(2).bvid]);
        expect(inFolder(next.snapshot, "20")).toEqual([video(4).bvid]);
        expect(inFolder(next.snapshot, "30")).toEqual([...many.map(row => row.bvid), video(200).bvid]);
        expect(next.snapshot.items.find(item => item.bvid === video(1).bvid).favoritedAt).toBeTruthy();
      }
      // 增量碰到读过的整页就停，没翻到底不报条数
      pages[10] = [end([video(1), video(2)])];
      expect((await sync(false)).job.message).toBe("增量读完：观看历史新增 0 条、收藏夹新增 0 条");

      // 空页却说还有下一页，仍然当没读完，不动本地
      const before = (await service.status()).snapshot;
      pages[10] = [{ medias: [], has_more: true }];
      const refused = await sync();
      expect(refused.job).toMatchObject({ state: "failed", error: "bilibili_pagination_incomplete" });
      expect(refused.snapshot).toEqual(before);

      // 收藏夹真的空了：照常清掉
      folders[0].media_count = 0;
      pages[10] = [end(null)];
      expect(inFolder((await sync()).snapshot, "10")).toEqual([]);
    } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("跨过 100 个收藏夹、100 页和一万条后，完整读取到末页，增量仍能保存新记录", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-large-"));
    const video = n => ({ bvid: `BV1${String(n).padStart(9, "0")}` });
    const folders = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, media_count: i ? 1 : 10_001 }));
    const favorites = Array.from({ length: 10_001 }, (_, i) => video(i));
    const history = Array.from({ length: 10_001 }, (_, i) => video(i + 10_100));
    let favoritePage, historyPage;
    const context = { pages: () => [{ evaluate: async (_, target) => {
      const { pathname, searchParams } = new URL(target);
      const page = Number(searchParams.get("pn"));
      const ok = data => ({ status: 200, body: { code: 0, data } });
      if (pathname.endsWith("/nav")) return ok({ isLogin: true, mid: 123, uname: "测试账号" });
      if (pathname.endsWith("/list-all")) return ok({ count: folders.length, list: folders });
      if (pathname.endsWith("/resource/list")) {
        const folder = Number(searchParams.get("media_id"));
        if (folder !== 1) return ok({ medias: [video(9999 + folder)], has_more: false });
        favoritePage = page;
        const size = Number(searchParams.get("ps"));
        return ok({ medias: favorites.slice((page - 1) * size, page * size), has_more: page * size < favorites.length });
      }
      if (pathname.endsWith("/cursor")) {
        const start = Number(searchParams.get("max"));
        const size = Number(searchParams.get("ps"));
        historyPage = start / size + 1;
        return ok(cursorPage(history.slice(start, start + size), start + size < history.length ? start + size : 0));
      }
      throw new Error(`unexpected ${target}`);
    } }] };
    const service = createBilibili({ dataDirectory: directory, requestDelayMs: 0, openApi: async () => apiOf(context) });
    const sync = async full => {
      const job = service.startSync("default", { full });
      await service.jobs.get(job.id).promise;
      const result = await service.status();
      expect(result.job.state).toBe("done");
      return result.snapshot;
    };
    try {
      const snapshot = await sync(true);
      expect([favoritePage, historyPage]).toEqual([251, 334]);
      expect(snapshot.folders).toHaveLength(101);
      expect(snapshot.complete).toEqual({ favorites: true, history: true });
      expect(snapshot.items).toHaveLength(20_101);
      expect(snapshot.items.find(item => item.bvid === video(10_100).bvid)).toMatchObject({ folderIds: ["101"], sources: ["favorite", "history"] });
      expect(snapshot.items.at(-1)).toMatchObject(video(20_100));
      history.unshift(video(20_101));
      const updated = await sync(false);
      expect([favoritePage, historyPage]).toEqual([1, 2]);
      expect(updated.items).toHaveLength(20_102);
      expect(updated.items.at(-1)).toMatchObject(video(20_101));
      expect(await service.save("default", video(20_102))).toMatchObject({ sources: ["manual"] });
      expect((await service.readSnapshot("default")).items).toHaveLength(20_103);
    } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
  });
  it("counts completed history with unknown duration after a favorites-only sync", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-watch-progress-"));
    const history = [
      { bvid: "BV1000000001", progress: -1, duration: 120, stat: { like: 17 } },
      { bvid: "BV1000000002", progress: -1, tname: "音乐", tag_name: "备用分类", stat: { like: 0 } },
      { bvid: "BV1000000003", progress: 0, duration: 100, stat: { view: 80 } },
      { bvid: "BV1000000004", progress: 40, duration: 100 },
    ];
    const responses = {
      "/x/web-interface/nav": { isLogin: true, mid: 123, uname: "测试账号" },
      "/x/web-interface/history/cursor": cursorPage(history),
      "/x/v3/fav/folder/created/list-all": { list: [{ id: 10, title: "默认夹", media_count: 2 }] },
      "/x/v3/fav/resource/list": { has_more: false, medias: history.slice(0, 2).map(({ bvid }) => ({ bvid })) },
    };
    const page = { evaluate: async (_callback, target) => {
      const data = responses[new URL(target).pathname];
      if (!data) throw new Error(`Unexpected fixture request ${target}`);
      return { status: 200, body: { code: 0, data } };
    } };
    const service = createBilibili({ dataDirectory: directory, requestDelayMs: 0, openApi: async () => apiOf({ pages: () => [page] }) });
    try {
      for (const list of ["history", "favorites"]) {
        const job = service.startSync("default", { lists: [list] });
        expect((await waitForJob(service, "default", job.id)).job.state).toBe("done");
      }
      const snapshot = await service.readSnapshot("default");
      expect(snapshot.items).toMatchObject([
        { progress: 120, completed: true, durationSeconds: 120, stats: { likeCount: 17 }, sources: ["history", "favorite"] },
        { progress: null, completed: true, durationSeconds: null, category: "音乐", stats: { likeCount: 0 }, sources: ["history", "favorite"] },
        { progress: 0, completed: false, stats: { likeCount: null } },
        { progress: 40, completed: false, stats: { likeCount: null } },
      ]);
      expect(biliToRecords(snapshot).watch_history).toMatchObject([
        { watchCompleted: true, watchProgress: { watchedSeconds: 120, percent: 100 }, stats: { diggCount: 17 } },
        { watchCompleted: true, durationSeconds: null, watchProgress: { watchedSeconds: null, percent: 100 }, stats: { diggCount: 0 } },
        { watchCompleted: false, watchProgress: { watchedSeconds: 0, percent: 0 }, stats: { diggCount: null } },
        { watchCompleted: false, watchProgress: { watchedSeconds: 40, percent: 40 } },
      ]);
      const story = { counts: { chat: 0 }, source: { updatedAt: null } };
      const totals = buildPlatformTotals({ story, feeds: { bilibili: snapshot } });
      expect(totals.platforms.bilibili).toMatchObject({
        lists: { liked: null }, heat: { sampled: 2, median: 0, hottest: { count: 17 } },
        merge: { progress: { done: 2, mid: 1, shallow: 1 }, tags: null },
      });
    } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("keeps outer history metadata and clears obsolete favorite times only on full replacement", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-dashboard-"));
    const removed = "BV1000000001";
    const kept = "BV1000000002";
    const before = 1_700_000_100;
    const updated = 1_700_000_000;
    const iso = seconds => new Date(seconds * 1_000).toISOString();
    let favorites = [{ bvid: removed, fav_time: before }, { bvid: kept, fav_time: before, pubtime: updated }];
    const history = [{ title: "外层标题", history: { bvid: removed, title: "内层标题" },
      tname: "音乐", tag_name: "备用分类", duration: 126, progress: -1, view_at: before, pubdate: updated, pubtime: before }];
    const page = { evaluate: async (_callback, target) => {
      const responses = {
        "/x/web-interface/nav": { isLogin: true, mid: 123, uname: "测试账号" },
        "/x/v3/fav/folder/created/list-all": { list: [{ id: 10, attr: 5, title: "默认夹", media_count: favorites.length }] },
        "/x/v3/fav/resource/list": { has_more: false, medias: favorites },
        "/x/web-interface/history/cursor": cursorPage(history),
      };
      const data = responses[new URL(target).pathname];
      if (!data) throw new Error(`unexpected ${target}`);
      return { status: 200, body: { code: 0, data } };
    } };
    const service = createBilibili({ dataDirectory: directory, requestDelayMs: 0, openApi: async () => apiOf({ pages: () => [page] }) });
    const sync = async options => {
      const job = service.startSync("default", options);
      const status = await waitForJob(service, "default", job.id);
      expect(status.job.state).toBe("done");
      return status.snapshot;
    };
    try {
      const first = await sync({ full: true });
      expect(first.folders[0].isDefault).toBe(true);
      expect(first.items.find(item => item.bvid === removed)).toMatchObject({
        title: "内层标题", category: "音乐", watchedAt: iso(before), publishedAt: iso(updated),
        completed: true, progress: 126, favoritedAt: iso(before), sources: ["favorite", "history"],
      });
      favorites = [{ bvid: kept, fav_time: updated, pubtime: updated }];
      const incremental = await sync({ lists: ["favorites"], full: false });
      expect(incremental.items.find(item => item.bvid === removed).favoritedAt).toBe(iso(before));
      const full = await sync({ lists: ["favorites"], full: true });
      expect(full.items.find(item => item.bvid === removed)).toMatchObject({
        favoritedAt: null, folderIds: [], sources: ["history"], watchedAt: iso(before), completed: true,
      });
      expect(full.items.find(item => item.bvid === kept)).toMatchObject({
        favoritedAt: iso(updated), folderIds: ["10"], sources: ["favorite"], publishedAt: iso(updated),
      });
    } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("reads all paginated folders and history, rejects identity changes, and preserves cache on retryable errors", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-sync-"));
    let context = fakeContext();
    try {
      const service = createBilibili({ dataDirectory: directory, openApi: async () => apiOf(context), requestDelayMs: 0, retryBaseDelayMs: 0 });
      const first = service.startSync("default", { expectedMid: "123" });
      const done = await waitForJob(service, "default", first.id);
      expect(done.job.state).toBe("done");
      expect(done.snapshot.items).toHaveLength(66);
      expect(done.snapshot.folders).toHaveLength(1);
      expect(done.snapshot.items.find(item => item.sources.includes("history"))).toMatchObject({
        title: "历史 0", cover: "https://i0.hdslb.com/cover.jpg", author: "记录作者", durationSeconds: 167, stats: { playCount: 200 },
      });

      const cachedKeys = done.snapshot.items.map(item => item.key);
      context = fakeContext({ fail: true });
      const failed = service.startSync("default", { expectedMid: "123" });
      const failedStatus = await waitForJob(service, "default", failed.id);
      expect(failedStatus.job.error).toBe("bilibili_upstream_failed");
      expect((await service.status("default")).snapshot.items.map(item => item.key)).toEqual(cachedKeys);

      context = fakeContext({ mid: 456 });
      const mismatch = service.startSync("default", { expectedMid: "123" });
      const mismatchStatus = await waitForJob(service, "default", mismatch.id);
      expect(mismatchStatus.job.error).toBe("bilibili_account_mismatch");
      expect((await service.status("default")).snapshot.items.map(item => item.key)).toEqual(cachedKeys);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("marks an expired slot logged out without changing its cached records or sync time", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-auth-state-"));
    let context = fakeContext();
    const identities = [];
    try {
      const service = createBilibili({ dataDirectory: directory, openApi: async () => apiOf(context), requestDelayMs: 0, retryBaseDelayMs: 0, onAccountIdentity: value => identities.push(value) });
      const initial = service.startSync("default", { expectedMid: "123" });
      const seeded = await waitForJob(service, "default", initial.id);
      const before = seeded.snapshot;
      context = fakeContext({ mid: 456 });
      await expect(service.getDetail("default", before.items[0].bvid, { expectedMid: "123" })).rejects.toMatchObject({ code: "bilibili_account_mismatch" });
      const mismatched = (await service.status("default")).snapshot;
      expect(mismatched.account).toMatchObject({ mid: "123", isLogin: false });
      expect(mismatched.fetchedAt).toBe(before.fetchedAt);
      context = fakeContext({ loggedIn: false });
      const expired = service.startSync("default", { expectedMid: "123" });
      const failed = await waitForJob(service, "default", expired.id);
      const after = (await service.status("default")).snapshot;
      expect(failed.job.error).toBe("bilibili_login_required");
      expect(after.account).toMatchObject({ mid: "123", isLogin: false });
      expect(after.fetchedAt).toBe(before.fetchedAt);
      expect(after.items.map(item => item.key)).toEqual(before.items.map(item => item.key));
      expect(identities.at(-1)).toMatchObject({ accountId: "default", loggedIn: false });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("does not delete a profile during a running sync and can retry after it finishes", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-retry-"));
    let release;
    let startedResolve;
    const started = new Promise(resolve => { startedResolve = resolve; });
    let evaluations = 0;
    const context = { pages: () => [{ goto: async () => {}, evaluate: async () => {
      evaluations += 1;
      if (evaluations === 1) { startedResolve(); return await new Promise(resolve => { release = resolve; }); }
      return { status: 200, body: { code: 0, data: cursorPage([]) } };
    } }], close: async () => {} };
    try {
      const service = createBilibili({ dataDirectory: directory, openApi: async () => apiOf(context), requestDelayMs: 0, retryBaseDelayMs: 0 });
      const job = service.startSync("default", { lists: ["history"] });
      await started;
      await expect(service.logout("default")).rejects.toMatchObject({ code: "bilibili_busy" });
      release({ status: 200, body: { code: 0, data: { isLogin: true, mid: 123, uname: "测试账号" } } });
      await waitForJob(service, "default", job.id);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("closes by aborting and awaiting active jobs", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-close-"));
    let release;
    let startedResolve;
    const started = new Promise(resolve => { startedResolve = resolve; });
    const context = { pages: () => [{ goto: async () => {}, evaluate: async (_callback, target) => {
      if (target.includes("/x/web-interface/nav")) {
        startedResolve();
        return await new Promise(resolve => { release = resolve; });
      }
      return { status: 200, body: { code: 0, data: cursorPage([]) } };
    } }], close: async () => {} };
    try {
      const service = createBilibili({ dataDirectory: directory, openApi: async () => apiOf(context), requestDelayMs: 0, retryBaseDelayMs: 0 });
      const job = service.startSync("default", { lists: ["history"] });
      await started;
      const closing = service.close();
      release({ status: 200, body: { code: 0, data: { isLogin: true, mid: 123, uname: "测试账号" } } });
      await closing;
      expect((await service.status("default")).job).toMatchObject({ id: job.id, state: "cancelled" });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("replaces only requested sources and keeps the previous cache on a repeated page", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-replace-"));
    let context = fakeContext();
    try {
      const service = createBilibili({ dataDirectory: directory, openApi: async () => apiOf(context), requestDelayMs: 0, retryBaseDelayMs: 0 });
      const initial = service.startSync("default");
      const first = await waitForJob(service, "default", initial.id);
      expect(first.job.state).toBe("done");
      expect(first.snapshot.items).toHaveLength(66);

      context = fakeContext({ favoritePageOne: 1, favoritePageTwo: 0 });
      const favoritesOnly = service.startSync("default", { lists: ["favorites"] });
      const replaced = await waitForJob(service, "default", favoritesOnly.id);
      expect(replaced.job.state).toBe("done");
      expect(replaced.snapshot.items.filter(item => item.sources.includes("history"))).toHaveLength(20);
      expect(replaced.snapshot.items.filter(item => item.sources.includes("favorite"))).toHaveLength(1);
      expect(replaced.snapshot.items.some(item => item.bvid === "BV1000000001")).toBe(false);

      const cachedKeys = replaced.snapshot.items.map(item => item.key);
      context = {
        pages: () => [{ goto: async () => {}, evaluate: async (_callback, target) => {
          if (target.includes("/x/web-interface/nav")) return { status: 200, body: { code: 0, data: { isLogin: true, mid: 123, uname: "测试账号" } } };
          if (target.includes("/fav/folder/created/list-all")) return { status: 200, body: { code: 0, data: { list: [{ id: 10, title: "教程", media_count: 2 }] } } };
          if (target.includes("/fav/resource/list")) return { status: 200, body: { code: 0, data: { has_more: true, medias: [{ bvid: "BV1999999999", title: "重复页" }] } } };
          throw new Error(`unexpected ${target}`);
        } }], close: async () => {},
      };
      const repeated = service.startSync("default", { lists: ["favorites"] });
      const failed = await waitForJob(service, "default", repeated.id);
      // 页面重试照着失败那次的范围和方式来
      expect(failed.job).toMatchObject({ error: "bilibili_pagination_incomplete", lists: ["favorites"], full: true });
      expect((await service.status("default")).snapshot.items.map(item => item.key)).toEqual(cachedKeys);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("增量碰到没变的整页就停、只并不删；停下时读到的先存，下次从头翻到底", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-incremental-"));
    const row = (n, viewAt) => ({ bvid: `BV1${String(n).padStart(9, "0")}`, title: `视频${n}`, view_at: viewAt });
    const all = Array.from({ length: 60 }, (_, index) => row(index + 1, 1_760_000_000 - index));
    let rows = all;
    let onHistoryPage = async () => {};
    let requested = [];
    const context = { pages: () => [{ goto: async () => {}, evaluate: async (_callback, target) => {
      if (target.includes("/x/web-interface/nav")) return { status: 200, body: { code: 0, data: { isLogin: true, mid: 123, uname: "测试账号" } } };
      const page = Number(new URL(target).searchParams.get("max") || 1);
      requested.push(page);
      await onHistoryPage(page);
      return { status: 200, body: { code: 0, data: cursorPage(rows.slice((page - 1) * 30, page * 30), page * 30 < rows.length ? page + 1 : 0) } };
    } }], close: async () => {} };
    const ids = (snapshot) => snapshot.items.filter(item => item.sources.includes("history")).map(item => item.bvid);
    try {
      const service = createBilibili({ dataDirectory: directory, openApi: async () => apiOf(context), requestDelayMs: 0, retryBaseDelayMs: 0 });
      const sync = async (full) => {
        requested = [];
        const job = service.startSync("default", { lists: ["history"], full });
        expect(job.full).toBe(full);
        return waitForJob(service, "default", job.id);
      };
      // 还没读过：增量也翻到底
      expect((await sync(false)).job).toMatchObject({ state: "done", message: "增量读完：观看历史新增 60 条" });
      // 新看了一条、服务器那边删了最后 20 条：增量只翻到没变的那页，删的不动
      rows = [row(99, 1_760_000_100), ...all.slice(0, 40)];
      const next = await sync(false);
      expect(next.job.message).toBe("增量读完：观看历史新增 1 条");
      expect(requested).toEqual([1, 2]);
      expect(ids(next.snapshot)).toHaveLength(61);
      // 完整读取整份替换
      expect(ids((await sync(true)).snapshot)).toHaveLength(41);
      // 读了一页就停下：那一页并进去，旧的都在；缺口要靠下次翻到底补上
      rows = [...Array.from({ length: 25 }, (_, index) => row(200 + index, 1_760_000_500 - index)), ...all];
      onHistoryPage = async (page) => { if (page === 2) service.cancel(null, "default"); };
      const stopped = await sync(false);
      expect(stopped.job).toMatchObject({ state: "cancelled", message: "已停止，读到的已存好。" });
      expect(ids(stopped.snapshot).length).toBeGreaterThan(41);
      expect(stopped.snapshot.complete.history).toBe(false);
      onHistoryPage = async () => {};
      const healed = await sync(false);
      expect(requested).toEqual([1, 2, 3]);
      expect(healed.snapshot.complete.history).toBe(true);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("streams in-app login QR codes headlessly by default and completes when logged in", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-qr-login-"));
    let loggedIn = false;
    let interactiveSeen = null;
    const qrDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
    const page = {
      isClosed: () => false,
      goto: async () => {},
      evaluate: async (_callback, target) => {
        if (typeof target === "string" && target.includes("/x/web-interface/nav")) {
          return { code: 0, data: loggedIn ? { isLogin: true, mid: 777, uname: "扫码B站用户" } : { isLogin: false } };
        }
        return { qr: qrDataUrl, hint: "打开哔哩哔哩 App，点扫一扫并在手机上确认。", expired: false, scanned: false };
      },
    };
    const context = { pages: () => [page], newPage: async () => page, cookies: async () => [{ name: "SESSDATA", value: "test", domain: ".bilibili.com" }], close: async () => {} };
    try {
      const service = createBilibili({
        dataDirectory: directory,
        openContext: async (_profile, opts) => { interactiveSeen = opts?.interactive; return context; },
      });
      const started = service.startLogin("default", { pollIntervalMs: 25 });
      expect(started.interactive).toBe(false);
      let seenQr = null;
      for (let i = 0; i < 40; i += 1) {
        const current = await service.status("default");
        if (current.job?.qr) { seenQr = current.job.qr; break; }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      expect(interactiveSeen).toBe(false);
      expect(seenQr).toBe(qrDataUrl);
      loggedIn = true;
      const done = await waitForJob(service, "default", started.id);
      expect(done.job.state).toBe("done");
      expect(done.job.qr).toBeNull();
      expect(done.account).toMatchObject({ mid: "777", uname: "扫码B站用户", isLogin: true });
      expect(done.snapshot.fetchedAt).toBeNull();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("survives Execution context destroyed errors during Bilibili login navigation redirects", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-qr-nav-"));
    let attempts = 0;
    const page = {
      isClosed: () => false,
      goto: async () => {},
      evaluate: async (_callback, target) => {
        if (typeof target === "string" && target.includes("/x/web-interface/nav")) {
          attempts += 1;
          if (attempts <= 2) {
            throw new Error("page.evaluate: Execution context was destroyed, most likely because of a navigation");
          }
          return { code: 0, data: { isLogin: true, mid: 888, uname: "跳转后用户" } };
        }
        return null;
      },
    };
    const context = { pages: () => [page], newPage: async () => page, cookies: async () => [{ name: "SESSDATA", value: "test", domain: ".bilibili.com" }], close: async () => {} };
    try {
      const service = createBilibili({ dataDirectory: directory, openContext: async () => context });
      const started = service.startLogin("default", { pollIntervalMs: 15 });
      const done = await waitForJob(service, "default", started.id);
      expect(done.job.state).toBe("done");
      expect(done.account).toMatchObject({ mid: "888", uname: "跳转后用户", isLogin: true });
      expect(attempts).toBeGreaterThanOrEqual(3);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("reads multiple folders sequentially and retries transient HTTP 503 responses", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-throttle-"));
    let inFlight = 0;
    let maxInFlight = 0;
    let folderTwoAttempts = 0;
    const context = {
      pages: () => [{
        goto: async () => {},
        evaluate: async (_callback, target) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await new Promise(resolve => setTimeout(resolve, 10));
            if (target.includes("/x/web-interface/nav")) {
              return { status: 200, body: { code: 0, data: { isLogin: true, mid: 123, uname: "测试账号" } } };
            }
            if (target.includes("/fav/folder/created/list-all")) {
              return { status: 200, body: { code: 0, data: { list: [{ id: 10, title: "A", media_count: 1 }, { id: 20, title: "B", media_count: 1 }] } } };
            }
            if (target.includes("media_id=10")) {
              return { status: 200, body: { code: 0, data: { has_more: false, medias: [{ bvid: "BV1000000001", title: "收藏A" }] } } };
            }
            if (target.includes("media_id=20")) {
              folderTwoAttempts += 1;
              if (folderTwoAttempts === 1) return { status: 503, body: null };
              return { status: 200, body: { code: 0, data: { has_more: false, medias: [{ bvid: "BV1000000002", title: "收藏B" }] } } };
            }
            throw new Error(`unexpected ${target}`);
          } finally {
            inFlight -= 1;
          }
        },
      }],
      close: async () => {},
    };
    try {
      const service = createBilibili({
        dataDirectory: directory,
        openApi: async () => apiOf(context),
        requestDelayMs: 5,
        retryBaseDelayMs: 5,
      });
      const started = service.startSync("default", { lists: ["favorites"], expectedMid: "123" });
      const done = await waitForJob(service, "default", started.id);
      expect(done.job.state).toBe("done");
      expect(maxInFlight).toBe(1);
      expect(folderTwoAttempts).toBe(2);
      expect(done.snapshot.items.map(item => item.bvid)).toEqual(["BV1000000001", "BV1000000002"]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("surfaces HTTP 412 rate limiting and diagnostic upstream status instead of hiding them", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bilibili-errors-"));
    let mode = "rate_limit";
    const context = {
      pages: () => [{
        goto: async () => {},
        evaluate: async (_callback, target) => {
          if (target.includes("/x/web-interface/nav")) {
            return { status: 200, body: { code: 0, data: { isLogin: true, mid: 123, uname: "测试账号" } } };
          }
          if (mode === "rate_limit") return { status: 412, body: { code: -412, message: "请求被拦截" } };
          return { status: 503, body: null };
        },
      }],
      close: async () => {},
    };
    try {
      const service = createBilibili({
        dataDirectory: directory,
        openApi: async () => apiOf(context),
        requestDelayMs: 0,
        retryBaseDelayMs: 5,
        maxRetries: 1,
      });
      const limited = service.startSync("default", { lists: ["history"], expectedMid: "123" });
      const limitedDone = await waitForJob(service, "default", limited.id);
      expect(limitedDone.job.state).toBe("failed");
      expect(limitedDone.job.error).toBe("bilibili_rate_limited");
      expect(limitedDone.job.message).toContain("HTTP 412");

      mode = "upstream";
      const broken = service.startSync("other", { lists: ["history"], expectedMid: "123" });
      const brokenDone = await waitForJob(service, "other", broken.id);
      expect(brokenDone.job.state).toBe("failed");
      expect(brokenDone.job.error).toBe("bilibili_upstream_failed");
      expect(brokenDone.job.message).toContain("/x/web-interface/history/cursor");
      expect(brokenDone.job.message).toContain("HTTP 503");
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});

