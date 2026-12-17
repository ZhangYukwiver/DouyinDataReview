import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createKuaishou } from "./kuaishou.mjs";
import {
  KuaishouApiClient,
  KuaishouError,
  clearKuaishouSession,
  hasKuaishouCreatorCookie,
  importKuaishouCookieSession,
  kuaishouSessionCookies,
  loadKuaishouSession,
  loginKuaishouWithBrowser,
  parseCookieHeader,
  parseKuaishouUserTarget,
  parseKuaishouVideoTarget,
  readKuaishouStatus,
  saveKuaishouSession,
} from "./kuaishouApi.mjs";

const tempDirs = [];
async function makeTempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "ks-api-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

function createMockRequestFactory(handler) {
  const calls = [];
  return {
    calls,
    newContext: async ({ storageState }) => ({
      fetch: async (url, init) => {
        calls.push({ url, init });
        const result = await handler(url, init);
        const bodyBuf = Buffer.from(typeof result.body === "string" ? result.body : JSON.stringify(result.body ?? {}));
        return {
          status: () => result.status ?? 200,
          headers: () => result.headers ?? {},
          body: async () => bodyBuf,
          dispose: async () => {},
        };
      },
      storageState: async () => storageState,
      dispose: async () => {},
    }),
  };
}

describe("kuaishouApi cookies, session & targets", () => {
  it("filters cookies to Kuaishou domains and parses cookie headers & JSON", () => {
    const parsed = parseCookieHeader("did=web_123; userId=3xabc; kuaishou.server.web_st=token1; kuaishou.web.cp.api_ph=cp_ph_1");
    expect(parsed.map((c) => c.name)).toEqual(["did", "userId", "kuaishou.server.web_st", "kuaishou.web.cp.api_ph"]);
    expect(parsed.find((c) => c.name === "kuaishou.web.cp.api_ph")?.domain).toBe(".cp.kuaishou.com");
    expect(hasKuaishouCreatorCookie(parsed)).toBe(true);

    const filtered = kuaishouSessionCookies([
      { name: "kuaishou.server.web_st", value: "ok", domain: ".kuaishou.com" },
      { name: "evil", value: "x", domain: ".notkuaishou.com" },
      { name: "expired", value: "old", domain: ".kuaishou.com", expires: 1 },
    ]);
    expect(filtered.map((c) => c.name)).toEqual(["kuaishou.server.web_st"]);
  });

  it("persists, reads status, and clears sessions cleanly", async () => {
    const dir = await makeTempDir();
    expect((await readKuaishouStatus(dir)).loggedIn).toBe(false);

    const saved = await saveKuaishouSession(dir, {
      version: 1,
      uid: "3xuser01",
      nickname: "测试达人",
      cookies: parseCookieHeader("userId=3xuser01; kuaishou.server.web_st=st_abc; kuaishou.web.cp.api_ph=ph_1"),
    });
    expect(saved.uid).toBe("3xuser01");
    const loaded = await loadKuaishouSession(dir);
    expect(loaded.nickname).toBe("测试达人");
    expect(await readKuaishouStatus(dir)).toMatchObject({
      loggedIn: true,
      uid: "3xuser01",
      nickname: "测试达人",
      hasCreatorSession: true,
    });

    await clearKuaishouSession(dir);
    expect((await readKuaishouStatus(dir)).loggedIn).toBe(false);
  });

  it("parses Kuaishou video & profile links and blocks non-Kuaishou URLs", () => {
    expect(parseKuaishouVideoTarget("3x3zxz4mjrsc8ke")).toEqual({
      type: "photo",
      photoId: "3x3zxz4mjrsc8ke",
      url: "https://www.kuaishou.com/short-video/3x3zxz4mjrsc8ke",
    });
    expect(parseKuaishouVideoTarget("快来看这个视频 https://v.kuaishou.com/abc123 复制打开")).toEqual({
      type: "short",
      photoId: null,
      url: "https://v.kuaishou.com/abc123",
    });
    expect(parseKuaishouVideoTarget("https://www.kuaishou.com/short-video/3x99999999?authorId=3x1")).toMatchObject({
      type: "photo",
      photoId: "3x99999999",
    });
    expect(() => parseKuaishouVideoTarget("https://evil.example.com/short-video/3x99999999")).toThrow(KuaishouError);

    expect(parseKuaishouUserTarget("https://www.kuaishou.com/profile/3x4jtnbfter525a")).toEqual({
      userId: "3x4jtnbfter525a",
      url: "https://www.kuaishou.com/profile/3x4jtnbfter525a",
    });
    expect(() => parseKuaishouUserTarget("https://example.com/profile/3x4jtnbfter525a")).toThrow(KuaishouError);
  });
});

describe("KuaishouApiClient HTTP GraphQL, REST V2, signer and login", () => {
  it("拒绝错号、401 和取消的扫码，原会话保持不变", async () => {
    const dataDirectory = await makeTempDir();
    const cookie = (uid) => `userId=${uid}; kuaishou.server.web_st=synthetic`;
    const owner = (id) => createMockRequestFactory(() => ({ body: { data: { visionOwnerInfo: { id, name: "合成账号" } } } }));
    const denied = createMockRequestFactory(() => ({ status: 401 }));
    await importKuaishouCookieSession({ dataDirectory, cookie: cookie("12345"), requestFactory: owner("3xself") });
    const original = await loadKuaishouSession(dataDirectory);
    expect(original).toMatchObject({ uid: "12345", eid: "3xself" });
    for (const [uid, requestFactory, code] of [
      ["67890", denied, "kuaishou_login_required"], ["67890", owner("3xother"), "kuaishou_account_mismatch"],
      ["3xself", owner("3xother"), "kuaishou_account_mismatch"], ["12345", owner(987), "kuaishou_account_mismatch"],
    ]) {
      await expect(importKuaishouCookieSession({ dataDirectory, cookie: cookie(uid), requestFactory })).rejects.toMatchObject({ code });
      expect(await loadKuaishouSession(dataDirectory)).toEqual(original);
    }
    const controller = new AbortController();
    let cancel = false;
    const page = { isClosed: () => false, evaluate: async () => "", goto: async url => {
      if (url.includes("cp.kuaishou")) { if (cancel) controller.abort(); throw new Error("无创作者资料"); }
    } };
    const openContext = async () => ({ pages: () => [page], cookies: async () => parseCookieHeader(cookie("12345")), close: async () => {} });
    const login = () => loginKuaishouWithBrowser({ dataDirectory, openContext, requestFactory: denied, signal: controller.signal });
    await expect(login()).rejects.toMatchObject({ sessionExpired: true });
    cancel = true;
    await expect(login()).rejects.toMatchObject({ name: "AbortError" });
    expect(denied.calls).toHaveLength(2);
    expect(await loadKuaishouSession(dataDirectory)).toEqual(original);
  });

  it.each([
    [{ status: 403 }, "kuaishou_login_required", true],
    [{ body: { errors: [{ message: "login verification required" }] } }, "verification_required", true],
    [{ body: { errors: [{ message: "登录操作频繁" }] } }, "rate_limited", true],
    [{ body: { errors: [{ message: "auth failed" }] } }, "kuaishou_login_required", true],
    [{ body: { errors: [{ extensions: { code: "UNAUTHENTICATED" } }] } }, "kuaishou_login_required", false],
  ])("只在明确未登录时标记失效 %j", async (response, code, loggedIn) => {
    const dataDirectory = await makeTempDir();
    const service = createKuaishou({ dataDirectory, requestFactory: createMockRequestFactory(() => response) });
    try {
      await service.importSession("default", { cookie: "userId=3xself; kuaishou.server.web_st=test", verify: false });
      await expect(service.sync("default", { lists: ["likes"] })).rejects.toMatchObject({ code });
      expect((await service.status()).loggedIn).toBe(loggedIn);
    } finally { await service.close(); }
  });

  it("采集期间拒绝退出和换号，登录失效同时更新目录与磁盘，退出后仍校验已绑定账号", async () => {
    const dataDirectory = await makeTempDir();
    const started = Promise.withResolvers(), response = Promise.withResolvers();
    const onAccountIdentity = vi.fn();
    const service = createKuaishou({ dataDirectory, getAccount: () => ({ uid: "3xself" }), onAccountIdentity,
      requestFactory: createMockRequestFactory(() => { started.resolve(); return response.promise; }) });
    const login = (uid) => service.importSession("default", { cookie: `userId=${uid}; kuaishou.server.web_st=test`, verify: false });
    await login("3xself");
    const work = service.sync("default", { lists: ["likes"] });
    await started.promise;
    await expect(service.logout()).rejects.toMatchObject({ code: "kuaishou_busy" });
    await expect(login("3xother")).rejects.toMatchObject({ code: "kuaishou_busy" });
    response.resolve({ status: 401 });
    await expect(work).rejects.toMatchObject({ sessionExpired: true });
    expect(onAccountIdentity).toHaveBeenLastCalledWith({ accountId: "default", loggedIn: false });
    expect(await service.status()).toMatchObject({ loggedIn: false });
    await expect(service.sync()).rejects.toMatchObject({ code: "kuaishou_login_required" });
    await service.logout();
    await expect(login("3xother")).rejects.toMatchObject({ code: "kuaishou_account_mismatch" });
    expect(await service.status()).toMatchObject({ loggedIn: false, uid: null });
    await service.close();
  });

  it("退出完成后返回的旧请求不能恢复 Cookie", async () => {
    const dataDirectory = await makeTempDir();
    const started = Promise.withResolvers(), response = Promise.withResolvers();
    const service = createKuaishou({ dataDirectory, requestFactory: createMockRequestFactory(() => { started.resolve(); return response.promise; }) });
    await service.importSession("default", { cookie: "userId=3xself; kuaishou.server.web_st=test", verify: false });
    const work = service.feed("default", {}, { signal: new AbortController().signal });
    await started.promise;
    await service.logout();
    response.resolve({ body: { data: { brilliantTypeData: { pcursor: "no_more", feeds: [] } } } });
    await work;
    expect(await service.status()).toMatchObject({ loggedIn: false, uid: null });
    await service.close();
  });

  it("resolves short URLs, queries GraphQL, and calls REST V2 with optional signer", async () => {
    const dir = await makeTempDir();
    const factory = createMockRequestFactory((url, init) => {
      if (url === "https://v.kuaishou.com/shortTok") {
        return { status: 302, headers: { location: "https://www.kuaishou.com/short-video/3xresolved123" }, body: "" };
      }
      if (url === "https://www.kuaishou.com/graphql") {
        const parsed = JSON.parse(init.data);
        if (parsed.operationName === "visionProfileUserList") {
          return { body: { data: { visionProfileUserList: { result: 1, fols: [] } } } };
        }
        if (parsed.operationName === "visionProfile") {
          return { body: { data: { visionProfile: { result: 1, userProfile: { profile: { user_id: "3xme", user_name: "快手小明", headurl: "https://tx2.a.kwimgs.com/a.jpg" } } } } } };
        }
      }
      if (url.startsWith("https://www.kuaishou.com/rest/v/search/feed")) {
        expect(url).toContain("__NS_hxfalcon=sig_ok");
        return { body: { result: 1, pcursor: "2", feeds: [] } };
      }
      if (url === "https://www.kuaishou.com/rest/v/photo/comment/list") {
        return { body: { result: 50 } };
      }
      return { status: 404, body: {} };
    });

    const status = await importKuaishouCookieSession({
      dataDirectory: dir,
      cookie: "userId=3xme; kuaishou.server.web_st=st_token",
      requestFactory: factory,
    });
    expect(status).toMatchObject({ loggedIn: true, uid: "3xme", nickname: "快手小明" });

    const session = await loadKuaishouSession(dir);
    const signer = vi.fn(async ({ origin, pathname }) => `${origin}${pathname}?__NS_hxfalcon=sig_ok&caver=2`);
    const api = new KuaishouApiClient(session, { dataDirectory: dir, requestFactory: factory, signer });

    const resolved = await api.resolveVideoId("https://v.kuaishou.com/shortTok");
    expect(resolved.photoId).toBe("3xresolved123");

    const signedRes = await api.restV2("/rest/v/search/feed", { keyword: "编程" }, { sign: true });
    expect(signedRes.result).toBe(1);
    expect(signer).toHaveBeenCalledTimes(1);

    await expect(api.restV2("/rest/v/photo/comment/list", { photoId: "3x1" })).rejects.toMatchObject({
      code: "signature_required",
    });
    await api.close();
  });

  it("completes browser QR login, captures main & creator cookies, then closes browser", async () => {
    const dir = await makeTempDir();
    const closed = vi.fn(async () => {});
    const page = {
      isClosed: () => false,
      goto: vi.fn(async () => {}),
      evaluate: vi.fn(async () => "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/136.0.0.0 Safari/537.36"),
    };
    const fakeContext = {
      pages: () => [page],
      newPage: async () => page,
      cookies: vi.fn(async () => [
        { name: "userId", value: "3xqruser", domain: ".kuaishou.com", path: "/" },
        { name: "kuaishou.server.web_st", value: "web_st_99", domain: ".kuaishou.com", path: "/" },
        { name: "kuaishou.web.cp.api_ph", value: "cp_ph_99", domain: "cp.kuaishou.com", path: "/" },
      ]),
      close: closed,
    };
    const factory = createMockRequestFactory((url, init) => {
      if (url === "https://www.kuaishou.com/graphql") {
        const op = JSON.parse(init.data).operationName;
        if (op === "visionProfileUserList") return { body: { data: { visionProfileUserList: { result: 1 } } } };
        if (op === "visionProfile") return { body: { data: { visionProfile: { result: 1, userProfile: { profile: { user_id: "3xqruser", user_name: "扫码用户" } } } } } };
      }
      return { body: {} };
    });

    const result = await loginKuaishouWithBrowser({
      dataDirectory: dir,
      openContext: async () => fakeContext,
      requestFactory: factory,
    });
    expect(result).toMatchObject({
      loggedIn: true,
      uid: "3xqruser",
      nickname: "扫码用户",
      hasCreatorSession: true,
    });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("streams Kuaishou login QR via onQr callback in headless mode before cookies arrive", async () => {
    const dir = await makeTempDir();
    let scanned = false;
    let seenInteractive = null;
    const qrDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
    const qrEvents = [];
    const page = {
      isClosed: () => false,
      goto: vi.fn(async () => {}),
      evaluate: vi.fn(async (fn) => {
        if (String(fn).includes("navigator.userAgent")) {
          return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/136.0.0.0 Safari/537.36";
        }
        return { qr: qrDataUrl, hint: "打开快手 App，点左上角扫一扫并在手机上确认。", expired: false, scanned: false };
      }),
    };
    const fakeContext = {
      pages: () => [page],
      newPage: async () => page,
      cookies: vi.fn(async () => (scanned ? [
        { name: "userId", value: "3xqr2", domain: ".kuaishou.com", path: "/" },
        { name: "kuaishou.server.web_st", value: "web_st_2", domain: ".kuaishou.com", path: "/" },
      ] : [])),
      close: vi.fn(async () => {}),
    };
    const factory = createMockRequestFactory((url, init) => {
      if (url === "https://www.kuaishou.com/graphql") {
        const op = JSON.parse(init.data).operationName;
        if (op === "visionProfileUserList") return { body: { data: { visionProfileUserList: { result: 1 } } } };
        if (op === "visionProfile") return { body: { data: { visionProfile: { result: 1, userProfile: { profile: { user_id: "3xqr2", user_name: "快手扫码达人" } } } } } };
      }
      return { body: {} };
    });

    const result = await loginKuaishouWithBrowser({
      dataDirectory: dir,
      openContext: async (_dir, opts) => { seenInteractive = opts?.interactive; return fakeContext; },
      requestFactory: factory,
      onQr: (state) => {
        qrEvents.push(state);
        scanned = true;
      },
    });
    expect(seenInteractive).toBe(false);
    expect(qrEvents[0]).toMatchObject({ qr: qrDataUrl });
    expect(result).toMatchObject({ loggedIn: true, uid: "3xqr2", nickname: "快手扫码达人" });
  });

  it("recognizes modern Kuaishou webday7_st / webday7_ph and id.kuaishou.com passToken cookies", async () => {
    const dir = await makeTempDir();
    const page = {
      isClosed: () => false,
      goto: vi.fn(async () => {}),
      evaluate: vi.fn(async () => "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/136.0.0.0 Safari/537.36"),
    };
    const fakeContext = {
      pages: () => [page],
      newPage: async () => page,
      cookies: vi.fn(async () => [
        { name: "userId", value: "3xday7user", domain: ".kuaishou.com", path: "/" },
        { name: "passToken", value: "pt_123", domain: "id.kuaishou.com", path: "/" },
        { name: "kuaishou.server.webday7_st", value: "day7_st_1", domain: "www.kuaishou.com", path: "/" },
        { name: "kuaishou.server.webday7_ph", value: "day7_ph_1", domain: "www.kuaishou.com", path: "/" },
      ]),
      close: vi.fn(async () => {}),
    };
    const factory = createMockRequestFactory((url, init) => {
      if (url === "https://www.kuaishou.com/graphql") {
        const op = JSON.parse(init.data).operationName;
        if (op === "visionProfileUserList") return { body: { data: { visionProfileUserList: { result: 1 } } } };
        if (op === "visionProfile") return { body: { data: { visionProfile: { result: 1, userProfile: { profile: { user_id: "3xday7user", user_name: "七日令牌用户" } } } } } };
      }
      return { body: {} };
    });

    const result = await loginKuaishouWithBrowser({
      dataDirectory: dir,
      openContext: async () => fakeContext,
      requestFactory: factory,
    });
    expect(result).toMatchObject({ loggedIn: true, uid: "3xday7user", nickname: "七日令牌用户" });
    const saved = await loadKuaishouSession(dir);
    expect(saved.cookies.map((c) => c.name)).toContain("kuaishou.server.webday7_st");
    expect(saved.cookies.map((c) => c.name)).toContain("passToken");
  });
});
