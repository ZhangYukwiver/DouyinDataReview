import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ContentLibraryStore } from "./contentLibrary.mjs";
import { createHeybox, favoriteItem, historyItem, mergeHistory, signHeybox } from "./heybox.mjs";

let directory;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), "heybox-")); });
afterEach(() => rm(directory, { recursive: true, force: true }));

const visit = (id, timestamp) => ({ type: "link", id, userid: 1, timestamp, content: { linkid: id, title: `帖子${id}`, image: "//img/a.png", has_video: 0 } });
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
    const failure = state.fail?.(url, calls);
    if (failure) return reply(failure);
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    if (url.pathname === "/account/get_qrcode_url/") return reply({ status: "ok", result: { qr_url: "https://api.xiaoheihe.cn/account/qr_login/?qr=abc&app=web", expire: 120 } });
    if (url.pathname === "/account/qr_state/") {
      const step = state.qr.shift() ?? "wait";
      return reply({ status: "ok", result: step === "ok" ? { error: "ok", heyboxid: state.id, pkey: "key", nickname: "昵称" } : { error: step } });
    }
    if (url.pathname === "/account/restore_login") return reply({ status: "ok", result: { account_detail: { userid: state.id, username: "昵称" }, pkey: "key2" } });
    if (url.pathname.endsWith("/history/visit")) return reply({ status: "ok", result: { history_visit: state.history.slice(offset, offset + limit) } });
    if (url.pathname.endsWith("/v2/links")) return reply({ status: "ok", result: { links: state.favorites.slice(offset, offset + limit), has_next: offset + limit < state.favorites.length ? 1 : 0 } });
    throw new Error(`意外的请求 ${url.pathname}`);
  };
  return { server, calls };
}
const create = state => {
  const { server, calls } = fakeServer(state);
  return { heybox: createHeybox({ dataDirectory: directory, fetch: server, pageDelayMs: 0, pollDelayMs: 0 }), calls };
};
const run = async (heybox, type) => { heybox.start(type); await heybox.idle(); return heybox.status(); };

describe("小黑盒", () => {
  it("签名对得上真实网页抓到的值", () => {
    expect(signHeybox("/bbs/app/feeds", 1775022418, "0EA78E147DF3177C810D8AA032566199")).toBe("XTII792");
    expect(signHeybox("/bbs/app/feeds/", 1775022418, "0EA78E147DF3177C810D8AA032566199")).toBe("XTII792");
  });

  it("收藏不拿帖子发布时间当收藏时间，认不出的条目跳过", () => {
    const item = favoriteItem(favorite(5));
    expect(item).toMatchObject({ contentId: "5", coverUrl: "https://img/b.png", publishedAt: "2023-11-14T22:13:20.000Z", url: "https://www.xiaoheihe.cn/app/bbs/link/5" });
    expect(item.occurredAt).toBeUndefined();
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
  });
});
