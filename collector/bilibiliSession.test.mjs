import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBilibili } from "./bilibili.mjs";
import { bilibiliCookies, openBilibiliSession, saveBilibiliSession } from "./bilibiliSession.mjs";

let directory;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), "bilibili-session-")); });
afterEach(() => rm(directory, { recursive: true, force: true }));

const cookie = (name, value = "v", extra = {}) => ({ name, value, domain: ".bilibili.com", path: "/", expires: -1, ...extra });
/** 假的请求环境：记下带了哪些 Cookie，可以在中途换掉 */
const fakeFactory = (opened, state = {}) => ({ newContext: async (options) => {
  opened.push(options);
  let cookies = options.storageState.cookies;
  return { storageState: async () => ({ cookies: state.cookies ?? cookies }), dispose: async () => {}, fetch: state.fetch };
} });
const saved = async () => JSON.parse(await readFile(path.join(directory, "session.json"), "utf8"));

describe("B 站登录资料", () => {
  it("只留 bilibili.com 没过期的 Cookie，没有 SESSDATA 就不算登录", () => {
    expect(bilibiliCookies([cookie("bili_jct")])).toEqual([]);
    expect(bilibiliCookies([cookie("SESSDATA"), cookie("a", "v", { domain: ".evil.com" }), cookie("b", "v", { domain: "notbilibili.com" }), cookie("c", "v", { expires: 1 })]).map(item => item.name)).toEqual(["SESSDATA"]);
  });

  it("老账号第一次从浏览器资料里取，之后不再开浏览器；换过的 Cookie 存回去", async () => {
    const profile = path.join(directory, "browser-profile");
    let reads = 0;
    const opened = [];
    const state = {};
    const open = () => openBilibiliSession(directory, { userAgent: "UA", requestFactory: fakeFactory(opened, state), readProfile: async dir => { expect(dir).toBe(profile); reads += 1; return [cookie("SESSDATA", "one"), cookie("bili_jct", "csrf")]; } });
    await expect(open()).rejects.toMatchObject({ code: "bilibili_login_required" });
    expect(reads).toBe(0);
    await mkdir(profile);
    const first = await open();
    expect((await first.cookies()).find(item => item.name === "bili_jct")?.value).toBe("csrf");
    expect(await first.cookies("https://notbilibili.com/")).toEqual([]);
    await first.close();
    await (await open()).close();
    expect(reads).toBe(1);
    expect(opened[1].userAgent).toBe("UA");
    if (process.platform !== "win32") expect((await stat(path.join(directory, "session.json"))).mode & 0o777).toBe(0o600);
    state.cookies = [cookie("SESSDATA", "two")];
    await (await open()).close();
    expect((await saved()).cookies[0].value).toBe("two");
    // 服务端清掉会话后不能再使用旧资料。
    state.cookies = [];
    await (await open()).close();
    expect((await saved()).cookies).toEqual([]);
    await expect(open()).rejects.toMatchObject({ code: "bilibili_login_required" });
    expect(reads).toBe(1);
  });

  it("文件坏了当没登录，不会带着坏资料发请求", async () => {
    await writeFile(path.join(directory, "session.json"), "{坏的");
    await expect(openBilibiliSession(directory, { userAgent: "UA", requestFactory: fakeFactory([]) })).rejects.toMatchObject({ code: "bilibili_login_required" });
    expect(await saveBilibiliSession(directory, { cookies: [cookie("bili_jct")], userAgent: "UA" })).toBe(false);
  });

  it("重新扫码每次使用干净目录，错号、无凭据都不覆盖旧会话或采集时间", async () => {
    const previous = { account: { mid: "5", isLogin: true }, items: [], fetchedAt: "2026-12-01T00:00:00.000Z" };
    await writeFile(path.join(directory, "snapshot.json"), JSON.stringify(previous));
    await saveBilibiliSession(directory, { cookies: [cookie("SESSDATA", "old")], userAgent: "UA" });
    const profiles = [];
    let mid = 6, cookies = [];
    const page = { goto: async () => {}, evaluate: async () => ({ code: 0, data: { isLogin: true, mid, uname: "扫码账号" } }) };
    const service = createBilibili({ dataDirectory: directory, resolveAccountDirectory: () => directory, openContext: async profile => {
      profiles.push(profile);
      return { pages: () => [page], cookies: async () => cookies, close: async () => {} };
    } });
    const login = async () => {
      const job = service.startLogin("default", { expectedMid: "5" });
      await service.jobs.get(job.id).promise;
      return service.status();
    };
    expect(await login()).toMatchObject({ job: { error: "bilibili_account_mismatch" }, snapshot: previous });
    mid = 5;
    expect(await login()).toMatchObject({ job: { error: "bilibili_login_required" }, snapshot: previous });
    expect((await saved()).cookies[0].value).toBe("old");
    cookies = [cookie("SESSDATA", "new")];
    expect(await login()).toMatchObject({ job: { state: "done" }, snapshot: { fetchedAt: previous.fetchedAt } });
    expect(new Set(profiles).size).toBe(3);
    for (const profile of profiles) await expect(stat(profile)).rejects.toMatchObject({ code: "ENOENT" });
    await service.close();
  });

  it("扫码登录好就存下 Cookie，退出登录一起删掉", async () => {
    const page = { isClosed: () => false, goto: async () => {}, evaluate: async (_callback, target) => typeof target === "string" ? { code: 0, data: { isLogin: true, mid: 5, uname: "新登录" } } : null };
    const service = createBilibili({ dataDirectory: directory, resolveAccountDirectory: () => directory, openContext: async () => ({ pages: () => [page], cookies: async () => [cookie("SESSDATA", "fresh")], close: async () => {} }) });
    const job = service.startLogin("default", { pollIntervalMs: 5 });
    await service.jobs.get(job.id).promise;
    expect((await service.status("default")).job.state).toBe("done");
    expect((await saved()).cookies[0].value).toBe("fresh");
    await service.logout("default");
    await expect(saved()).rejects.toMatchObject({ code: "ENOENT" });
  });
});
