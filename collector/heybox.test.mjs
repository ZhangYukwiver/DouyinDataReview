import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ContentLibraryStore } from "./contentLibrary.mjs";
import { createHeybox, favoriteItem, historyItem, mergeHistory, signHeybox } from "./heybox.mjs";

let directory;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), "heybox-")); });
afterEach(() => rm(directory, { recursive: true, force: true }));

const visit = (id, timestamp) => ({ type: "link", id, userid: 1, timestamp, content: { linkid: id, title: `帖子${id}`, image: "//img/a.png", has_video: 0, ...(id === 1 ? { extra_tag: "Steam" } : {}) } });
const favorite = id => ({ link: { linkid: id, title: `收藏${id}`, description: "简介", create_at: 1700000000, up: 3, comment_num: 2, imgs: ["http://img/b.png"], user: { username: "作者", userid: 9 }, topics: [{ name: "话题" }] }, is_deleted: 0 });

// 假小黑盒：history / favorites 按 offset、limit 分页，fail 能让某次请求返回别的状态
function fakeServer(state) {
  const calls = [];
  const server = async (input, init) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, offset: Number(url.searchParams.get("offset")), cookie: init.headers.Cookie ?? "" });
    const expected = signHeybox(url.pathname, Number(url.searchParams.get("_time")), url.searchParams.get("nonce"));
    const reply = body => new Response(JSON.stringify(body), { status: 200 });
    if (url.searchParams.get("hkey") !== expected) return reply({ status: "failed", msg: "非法请求" });
    const failure = await state.fail?.(url, calls);
    if (failure) return reply(failure);
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    if (url.pathname === "/account/get_qrcode_url/") return reply({ status: "ok", result: { qr_url: "https://api.xiaoheihe.cn/account/qr_login/?qr=abc&app=web", expire: 120 } });
    if (url.pathname === "/account/qr_state/") {
      const step = state.qr.shift() ?? "wait";
      return reply({ status: "ok", result: step === "ok" ? { error: "ok", heyboxid: state.id, pkey: "key", nickname: "昵称" } : { error: step } });
    }
    if (url.pathname === "/account/restore_login") return reply({ status: "ok", result: { account_detail: { userid: state.id, username: "昵称" }, pkey: "key2" } });
    if (url.pathname === "/bbs/app/link/author_info") {
      const id = Number(url.searchParams.get("link_id"));
      const author = state.authors ? state.authors(id) : null;
      return reply(author === undefined ? { status: "failed", msg: "帖子不存在" } : { status: "ok", result: { author_info: author ? { username: author, userid: 700 + id, avatar: "", bbs_info: {} } : {} } });
    }
    if (url.pathname.endsWith("/history/visit")) return reply({ status: "ok", result: { history_visit: state.history.slice(offset, offset + limit) } });
    if (url.pathname.endsWith("/v2/links")) return reply({ status: "ok", result: { links: state.favorites.slice(offset, offset + limit), has_next: offset + limit < state.favorites.length ? 1 : 0 } });
    throw new Error(`意外的请求 ${url.pathname}`);
  };
  return { server, calls };
}
const create = state => {
  const { server, calls } = fakeServer(state);
  return { heybox: createHeybox({ dataDirectory: directory, fetch: server, pageDelayMs: 0, pollDelayMs: 0, authorDelayMs: 0 }), calls };
};
const run = async (heybox, type) => { heybox.start(type); await heybox.idle(); return heybox.status(); };

describe("小黑盒", () => {
  it("登录核验通过前不覆盖旧账号，失败时保留原会话", async () => {
    const state = { id: "42", qr: ["ok"], history: [], favorites: [] };
    const { heybox } = create(state);
    const previous = await run(heybox, "login");
    const restoring = Promise.withResolvers(), reply = Promise.withResolvers();
    Object.assign(state, { id: "77", qr: ["ok"], fail: url => {
      if (url.pathname === "/account/restore_login") { restoring.resolve(); return reply.promise; }
    } });
    heybox.start("login");
    await restoring.promise;
    expect(await heybox.status()).toMatchObject({ account: previous.account, job: { state: "login", verified: false, qr: null } });
    reply.resolve({ status: "relogin" });
    await heybox.idle();
    expect(await heybox.status()).toMatchObject({ account: previous.account, job: { state: "failed", verified: false } });
  });

  it("登录任务完成核验后可以按原 ID 停止读取，过时的扫码取消不会误停", async () => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const { heybox } = create({ id: "42", qr: ["ok"], history: [], favorites: [], fail: url => {
      if (url.pathname.endsWith("/history/visit")) { entered.resolve(); return release.promise; }
    } });
    const { id } = heybox.start("login");
    await entered.promise;
    expect(await heybox.status()).toMatchObject({ account: { id: "42" }, job: { id, type: "login", verified: true, state: "syncing" } });
    const cancel = body => heybox.handle({ method: "POST", pathname: "/v1/heybox/cancel", loopback: true, body });
    expect((await cancel({ jobId: "old" })).body.ok).toBe(false);
    expect((await cancel({ jobId: id, loginOnly: true })).body.ok).toBe(false);
    const cancelling = cancel({ jobId: id });
    release.resolve(null);
    expect((await cancelling).body.ok).toBe(true);
    expect((await heybox.status()).job).toMatchObject({ id, state: "cancelled" });
  });

  it.each([{ links: [], has_next: 1 }, { links: [{}], has_next: 0 }])("收藏有空白中间页或整页无法识别时，保留全部 31 条及上次成功时间 %j", async page => {
    const state = { id: "42", qr: ["ok"], history: [], favorites: Array.from({ length: 31 }, (_, i) => favorite(i + 1)) };
    const { heybox } = create(state);
    const original = await run(heybox, "login");
    state.fail = url => url.pathname.endsWith("/v2/links") && url.searchParams.get("offset") === "30" ? { status: "ok", result: page } : null;
    heybox.start("sync", { lists: ["favorites"], full: true });
    await heybox.idle();
    const result = await heybox.status();
    expect(result.job).toMatchObject({ state: "failed", error: "heybox_pagination_incomplete" });
    expect(result.snapshot).toEqual(original.snapshot);
  });
  it("签名对得上真实网页抓到的值", () => {
    expect(signHeybox("/bbs/app/feeds", 1775022418, "0EA78E147DF3177C810D8AA032566199")).toBe("XTII792");
    expect(signHeybox("/bbs/app/feeds/", 1775022418, "0EA78E147DF3177C810D8AA032566199")).toBe("XTII792");
  });

  it("收藏不拿帖子发布时间当收藏时间，认不出的条目跳过", () => {
    const item = favoriteItem(favorite(5));
    expect(item).toMatchObject({ contentId: "5", coverUrl: "https://img/b.png", publishedAt: "2023-11-14T22:13:20.000Z", url: "https://www.xiaoheihe.cn/app/bbs/link/5" });
    expect(item.occurredAt).toBeUndefined();
    expect(historyItem({ type: "link", timestamp: 1700000000, content: { linkid: 7, title: "帖子", extra_tag: "Steam" } })).toMatchObject({ author: null, topics: ["Steam"] });
    expect(item.topics).toEqual(["话题"]);
    expect(historyItem({ type: "game", timestamp: 1, content: {} })).toBeNull();
    expect(favoriteItem({ link: { linkid: "../x" } })).toBeNull();
  });

  it("历史合并留最近一次浏览，也留住服务器不再返回的", () => {
    const merged = mergeHistory([historyItem(visit(1, 100)), historyItem(visit(2, 90))], [historyItem(visit(2, 200))]);
    expect(merged.map(item => [item.contentId, Date.parse(item.occurredAt) / 1000])).toEqual([["2", 200], ["1", 100]]);
  });

  it("扫码登录后读完全部历史和收藏，登录资料只有本人可读", async () => {
    const state = { id: "42", qr: ["wait", "ready", "ok"], history: Array.from({ length: 65 }, (_, i) => visit(i + 1, 1000 - i)), favorites: Array.from({ length: 31 }, (_, i) => favorite(i + 1)) };
    const { heybox, calls } = create(state);
    const result = await run(heybox, "login");
    expect(result.job).toMatchObject({ state: "done", qr: null });
    expect(result.account).toMatchObject({ id: "42", name: "昵称" });
    expect([result.snapshot.history.length, result.snapshot.favorites.length]).toEqual([65, 31]);
    expect(JSON.stringify(result)).not.toContain("key");
    if (process.platform !== "win32") expect((await stat(path.join(directory, "heybox", "session.json"))).mode & 0o777).toBe(0o600);
    expect(calls.some(call => call.path.includes("/link/tree"))).toBe(false);

    // 账号目录里和别的平台一个形状
    expect(await heybox.accounts()).toMatchObject({ platform: "heybox", activeId: "42", accounts: [{ id: "42", nickname: "昵称", loggedIn: true, lastSyncedAt: result.snapshot.fetchedAt }] });

    // 再读一次：第一页没变就停
    calls.length = 0;
    await run(heybox, "sync");
    expect(calls.filter(call => call.path.endsWith("/history/visit"))).toHaveLength(1);
  });

  it("浏览历史补上作者：收藏里有的直接用，其余逐条问；问不到的记下不再问，再读一遍不丢", async () => {
    const state = { id: "42", qr: ["ok"], history: [visit(1, 900), visit(2, 800), visit(3, 700), visit(4, 600)], favorites: [favorite(2)], authors: id => ({ 1: "甲", 3: undefined, 4: null })[id] };
    const { heybox, calls } = create(state);
    const authorCalls = () => calls.filter(call => call.path === "/bbs/app/link/author_info").length;
    const named = snapshot => Object.fromEntries(snapshot.history.map(item => [item.contentId, item.author]));
    const first = await run(heybox, "login");
    expect(first.job.state).toBe("done");
    expect(named(first.snapshot)).toEqual({ 1: "甲", 2: "作者", 3: null, 4: null });
    expect(first.snapshot.history[0].authorId).toBe("701");
    expect(authorCalls()).toBe(3);
    // 又看了一遍 1：接口照样不给作者，补过的还在；没问到的不再问
    state.history[0] = visit(1, 1000);
    const second = await run(heybox, "sync");
    expect(named(second.snapshot)).toEqual({ 1: "甲", 2: "作者", 3: null, 4: null });
    expect(authorCalls()).toBe(3);
    // 要人机验证：停下不补，这次读取照样算成功；下次接着补
    state.history.unshift(visit(5, 1100), visit(6, 1050));
    state.fail = url => url.pathname === "/bbs/app/link/author_info" ? { status: "show_captcha" } : null;
    expect(await run(heybox, "sync")).toMatchObject({ job: { state: "done" } });
    state.fail = null;
    state.authors = id => `作者${id}`;
    const healed = await run(heybox, "sync");
    expect(named(healed.snapshot)).toMatchObject({ 5: "作者5", 6: "作者6", 3: null });
    // 连着三条被拒当成被限制：不记成没有作者，下次照样问
    state.history.unshift(visit(7, 1300), visit(8, 1250), visit(9, 1200));
    state.authors = () => undefined;
    await run(heybox, "sync");
    state.authors = id => `作者${id}`;
    expect(named((await run(heybox, "sync")).snapshot)).toMatchObject({ 7: "作者7", 8: "作者8", 9: "作者9" });
    // 完整读取把没问到的也再问一遍
    await heybox.handle({ method: "POST", pathname: "/v1/heybox/sync", loopback: true, body: { full: true } });
    await heybox.idle();
    expect(named((await heybox.status()).snapshot)).toMatchObject({ 3: "作者3", 4: "作者4" });
  });

  it("只读勾选的那类；完整读取把历史从头翻到底", async () => {
    const state = { id: "42", qr: ["ok"], history: Array.from({ length: 65 }, (_, i) => visit(i + 1, 1000 - i)), favorites: [favorite(1)] };
    const { heybox, calls } = create(state);
    await run(heybox, "login");
    const sync = async (body) => {
      calls.length = 0;
      const reply = await heybox.handle({ method: "POST", pathname: "/v1/heybox/sync", loopback: true, body });
      await heybox.idle();
      return { reply, job: (await heybox.status()).job };
    };
    state.favorites = [favorite(1), favorite(2)];
    const favorites = await sync({ lists: ["favorites"], full: false });
    expect(favorites.job).toMatchObject({ state: "done", full: false, message: "增量读完：收藏新增 1 条" });
    expect(calls.some(call => call.path.endsWith("/history/visit"))).toBe(false);
    const full = await sync({ lists: ["history"], full: true });
    expect(full.job).toMatchObject({ full: true, message: "读完了：浏览历史 65 条" });
    expect(calls.filter(call => call.path.endsWith("/history/visit")).length).toBeGreaterThan(1);
    expect((await heybox.status()).snapshot.favorites).toHaveLength(2);
    expect((await sync({ lists: [] })).reply).toMatchObject({ status: 400 });
    state.favorites = [favorite(3)];
    await sync({ lists: ["favorites"], full: false });
    expect((await heybox.status()).snapshot.favorites.map(item => item.contentId)).toEqual(["3", "1", "2"]);
    await sync({ lists: ["favorites"], full: true });
    expect((await heybox.status()).snapshot.favorites.map(item => item.contentId)).toEqual(["3"]);
  });

  it("历史读到一半断了，下次从头读到底，不留缺口", async () => {
    const state = { id: "42", qr: ["ok"], history: Array.from({ length: 40 }, (_, i) => visit(i + 1, 1000 - i)), favorites: [favorite(1)] };
    const { heybox, calls } = create(state);
    await run(heybox, "login");
    state.history = [...Array.from({ length: 70 }, (_, i) => visit(100 + i, 5000 - i)), ...state.history];
    state.fail = url => url.pathname.endsWith("/history/visit") && Number(url.searchParams.get("offset")) >= 30 ? { status: "show_captcha" } : null;
    const broken = await run(heybox, "sync");
    expect(broken.job).toMatchObject({ state: "failed", error: "heybox_captcha" });
    expect(broken.snapshot.history).toHaveLength(70);
    expect(broken.account).not.toBeNull();
    state.fail = null;
    calls.length = 0;
    expect((await run(heybox, "sync")).snapshot.history).toHaveLength(110);
  });

  it("收藏没读全就不动旧的；读全了取消收藏的会消失", async () => {
    const state = { id: "42", qr: ["ok"], history: [], favorites: Array.from({ length: 40 }, (_, i) => favorite(i + 1)) };
    const { heybox } = create(state);
    await run(heybox, "login");
    state.favorites = state.favorites.slice(5);
    state.fail = url => url.pathname.endsWith("/v2/links") && Number(url.searchParams.get("offset")) > 0 ? { status: "failed", msg: "忙" } : null;
    expect((await run(heybox, "sync")).snapshot.favorites).toHaveLength(40);
    state.fail = null;
    expect((await run(heybox, "sync")).snapshot.favorites).toHaveLength(35);
  });

  it("登录失效清掉登录资料，已读到的记录还在；换号不混", async () => {
    const state = { id: "42", qr: ["ok"], history: [visit(1, 100)], favorites: [] };
    const { heybox } = create(state);
    await run(heybox, "login");
    state.fail = url => url.pathname === "/account/restore_login" ? { status: "relogin" } : null;
    const expired = await run(heybox, "sync");
    expect(expired).toMatchObject({ account: null, job: { state: "failed", error: "heybox_login_required" } });
    expect(expired.snapshot.history).toHaveLength(1);
    Object.assign(state, { fail: null, id: "77", qr: ["ok"], history: [visit(9, 100)] });
    expect((await run(heybox, "login")).snapshot.history.map(item => item.contentId)).toEqual(["9"]);
    expect((await heybox.snapshots()).map(item => item.account.id)).toEqual(["42", "77"]);
  });

  it("等扫码时能取消，取消后能马上重来", async () => {
    const state = { id: "42", qr: [], history: [], favorites: [] };
    const { heybox } = create(state);
    heybox.start("login");
    expect(() => heybox.start("sync")).toThrow("正在登录或读取");
    await heybox.cancel();
    expect((await heybox.status()).job.state).toBe("cancelled");
    state.qr = ["ok"];
    expect((await run(heybox, "login")).job.state).toBe("done");
  });

  it("接口只给本机用", async () => {
    const { heybox } = create({ id: "42", qr: [], history: [], favorites: [] });
    expect((await heybox.handle({ method: "GET", pathname: "/v1/heybox", loopback: false })).status).toBe(403);
    expect(await heybox.handle({ method: "GET", pathname: "/v1/heyboxes", loopback: true })).toBeNull();
    expect((await heybox.handle({ method: "POST", pathname: "/v1/heybox/nope", loopback: true })).status).toBe(404);
  });

  it("快照并进跨平台内容库", async () => {
    const { heybox } = create({ id: "42", qr: ["ok"], history: [visit(1, 1700000100), visit(2, 1700000000)], favorites: [favorite(2)] });
    await run(heybox, "login");
    const library = new ContentLibraryStore(directory);
    const [snapshot] = await heybox.snapshots();
    await library.rebuildFromSnapshots([{ platform: "heybox", accountId: "42", accountName: "昵称", updatedAt: snapshot.fetchedAt, records: { lists: { history: snapshot.history, favorites: snapshot.favorites } } }]);
    const { entries } = JSON.parse(await readFile(library.filePath, "utf8"));
    expect(Object.keys(entries).sort()).toEqual(["heybox:1", "heybox:2"]);
    expect(entries["heybox:2"].sourceAccounts[0].signals.sort()).toEqual(["favorited", "watched"]);
    expect(entries["heybox:2"].mediaType).toBe("image");
    expect(entries["heybox:2"]).toMatchObject({ author: "作者", topics: ["话题"] });
    expect(entries["heybox:1"]).toMatchObject({ author: null, topics: ["Steam"] });
  });
});
