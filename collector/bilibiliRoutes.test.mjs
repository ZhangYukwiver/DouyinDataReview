import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("./videoAnalysisMedia.mjs", async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    muxVideoTracks: vi.fn(async (_video, _audio, out) => { await writeFile(out, "muxed-mp4"); }),
  };
});

import { BILIBILI_DASH_MAX_BYTES, cacheDashVideo, dashTrackCandidates } from "./bilibiliDash.mjs";
import { createBilibiliRoutes } from "./bilibiliRoutes.mjs";

async function root() { return mkdtemp(path.join(tmpdir(), "bilibili-routes-")); }

const BVID = "BV1abCDefGHi";
const nav = {
  isLogin: true, mid: 123,
  wbi_img: { img_url: `https://i0.hdslb.com/${"a".repeat(32)}.png`, sub_url: `https://i0.hdslb.com/${"b".repeat(32)}.png` },
};

function protocolContext(upstream) {
  return {
    request: {
      fetch: vi.fn(async (url, options) => {
        const target = new URL(url);
        const { status = 200, data, body = JSON.stringify({ code: 0, data }) } = await upstream(target, options);
        return { status: () => status, text: async () => body, dispose: async () => {} };
      }),
    },
    cookies: async () => [{ name: "bili_jct", value: "test-only-csrf" }],
    close: vi.fn(async () => {}),
  };
}

const request = (routes, route, body, options) => routes.handle({ method: "POST", pathname: `/v1/bilibili${route}`, body, ...options });

function streamMocks() {
  const request = { headers: {}, aborted: false, once() {}, off() {} };
  const response = {
    headersSent: false,
    once() {}, off() {}, destroy() {},
    writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; },
    end(body) { this.body = body; },
  };
  return { request, response };
}

describe("bilibili route adapter", () => {
  it("采集触发冷却后，手动重试和在线历史也不再请求上游，其他账号仍可用", async () => {
    const directory = await root();
    const context = protocolContext(() => ({ status: 412, body: "" }));
    const routes = createBilibiliRoutes({ dataDirectory: directory, enabled: true, openApi: async () => context });
    try {
      const started = await request(routes, "/sync", { lists: ["history"], full: false });
      await routes.service.jobs.get(started.body.job.id).promise;
      const status = await routes.handle({ method: "GET", pathname: "/v1/bilibili" });
      expect(status.body.cooldown.message).toContain("HTTP 412");
      for (const path of ["/sync", "/history/read"]) {
        expect(await request(routes, path, {})).toMatchObject({ status: 429, body: { error: "bilibili_rate_limited" } });
      }
      expect(context.request.fetch).toHaveBeenCalledTimes(1);
      expect((await routes.service.status()).job.id).toBe(started.body.job.id);
      expect((await routes.service.status("aaaaaaaaaaaa")).cooldown).toBeNull();
    } finally { await routes.service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("keeps the normal entry closed until explicitly enabled", async () => {
    const directory = await root();
    try {
      const routes = createBilibiliRoutes({ dataDirectory: directory });
      expect(await routes.handle({ method: "GET", pathname: "/v1/bilibili", loopback: true })).toMatchObject({ status: 404, body: { error: "bilibili_not_released" } });
      expect(await routes.handle({ method: "GET", pathname: "/v1/health", loopback: true })).toBeNull();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("restricts every matching route to the local machine", async () => {
    const directory = await root();
    try {
      const routes = createBilibiliRoutes({ dataDirectory: directory, enabled: true });
      expect(await routes.handle({ method: "GET", pathname: "/v1/bilibili", loopback: false })).toMatchObject({ status: 403, body: { error: "loopback_only" } });
      expect(await routes.handle({ method: "GET", pathname: "/v1/bilibili", loopback: true })).toMatchObject({ status: 200, body: { account: null, snapshot: null, job: null } });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("rejects unsafe unregistered ids and retries a failed content-library callback", async () => {
    const directory = await root();
    let attempts = 0;
    try {
      const routes = createBilibiliRoutes({
        dataDirectory: directory,
        enabled: true,
        contentLibrary: { manualSave: async () => { attempts += 1; if (attempts === 1) throw new Error("temporary library failure"); } },
      });
      expect(await routes.handle({ method: "GET", pathname: "/v1/bilibili", searchParams: new URLSearchParams("account=../escape"), loopback: true })).toMatchObject({ status: 400, body: { error: "invalid_account" } });
      await routes.service.save("default", { bvid: "BV1abCDefGHi", title: "手动保存" });
      expect(attempts).toBe(2);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("does not let one account cancel another account's task", async () => {
    const directory = await root();
    try {
      const routes = createBilibiliRoutes({ dataDirectory: directory, enabled: true });
      routes.service.jobs.set("other-account-job", { accountId: "other", controller: { abort() {} } });
      expect(await routes.handle({ method: "POST", pathname: "/v1/bilibili/cancel", body: { account: "default", jobId: "other-account-job" }, loopback: true })).toMatchObject({
        status: 409, body: { error: "bilibili_account_mismatch" },
      });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("uses the registry platform root directly for the profile and snapshot", async () => {
    const directory = await root();
    const registry = {
      activeId: "default",
      get: id => id === "default" ? { id, platform: "bilibili" } : null,
      directory: account => path.join(directory, account.id === "default" ? "" : path.join("accounts", account.id)),
    };
    try {
      const routes = createBilibiliRoutes({ dataDirectory: directory, accountRegistry: registry, enabled: true });
      await routes.service.save("default", { bvid: "BV1abCDefGHi", title: "手动保存" });
      await expect(access(path.join(directory, "snapshot.json"))).resolves.toBeUndefined();
      await expect(access(path.join(directory, "bilibili", "snapshot.json"))).rejects.toThrow();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("validates before opening a profile and reads through signed, fixed platform routes", async () => {
    const directory = await root();
    let marksAvailable = true;
    let detailAvailable = true;
    const stat = { view: 127, like: 8, reply: 4, favorite: 0, share: 2 };
    const context = protocolContext(target => {
      if (target.pathname === "/x/web-interface/nav") return { data: { ...nav, uname: "UP主" } };
      if (target.pathname === "/x/web-interface/wbi/search/type") return { data: { result: [] } };
      if (target.pathname === "/x/web-interface/wbi/search/square") return { data: { trending: { list: [] } } };
      if (target.pathname === "/x/web-interface/view") return detailAvailable ? { data: { aid: 987, stat } } : { code: -404 };
      if (target.pathname === "/x/web-interface/archive/relation") return marksAvailable ? { data: { like: true, favorite: false } } : (() => { throw new Error("mark read failed"); })();
      if (target.pathname === "/x/player/wbi/playurl") return { data: { durl: [{ url: "https://xy.bilivideo.com/video.mp4" }] } };
      throw new Error(`unexpected ${target.pathname}`);
    });
    const openApi = vi.fn(async () => context);
    const routes = createBilibiliRoutes({ dataDirectory: directory, enabled: true, openApi });
    try {
      expect(await request(routes, "/search", { keyword: "", url: "https://example.com" })).toMatchObject({ status: 400 });
      expect(await request(routes, "/feed", [], {})).toMatchObject({ status: 400 });
      expect(await request(routes, "/feed", {}, { loopback: false })).toMatchObject({ status: 403 });
      expect(await request(routes, "/feed", {}, { accountChanging: true })).toMatchObject({ status: 409 });
      expect(await request(routes, "/interact", { action: "like", bvid: BVID, enabled: true })).toMatchObject({ status: 400 });
      expect(openApi).not.toHaveBeenCalled();

      expect(await request(routes, "/search", { keyword: "教程 & 音乐", type: "bili_user", page: 2 })).toEqual({
        status: 200, body: { accountId: "default", data: { result: [] } },
      });
      const [url, options] = context.request.fetch.mock.calls[1];
      const target = new URL(url);
      expect(target.origin).toBe("https://api.bilibili.com");
      expect(Object.fromEntries(target.searchParams)).toMatchObject({
        keyword: "教程 & 音乐", search_type: "bili_user", page: "2", w_rid: expect.stringMatching(/^[a-f0-9]{32}$/u),
      });
      expect(options).toMatchObject({ method: "GET", maxRedirects: 0, maxRetries: 0 });
      expect(await request(routes, "/hot", {})).toMatchObject({ status: 200, body: { data: { trending: { list: [] } } } });
      const session = await request(routes, "/playback-session", { bvid: BVID, cid: "678" });
      expect(session).toMatchObject({ status: 200, body: { accountId: "default", key: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/u) } });
      expect(session.body.expiresAt).toBeGreaterThan(Date.now());
      expect(await request(routes, "/playback", { bvid: BVID, cid: "678", format: "progressive" })).toMatchObject({
        status: 200, body: { data: { durl: [{ url: "https://xy.bilivideo.com/video.mp4" }] } },
      });
      const [playbackUrl] = context.request.fetch.mock.lastCall;
      expect(new URL(playbackUrl).searchParams.get("fnval")).toBe("0");
      expect(await request(routes, "/marks", { bvid: BVID })).toEqual({ status: 200, body: { accountId: "default", data: { like: true, collect: false, stat } } });
      marksAvailable = false;
      expect(await request(routes, "/marks", { bvid: BVID })).toEqual({ status: 200, body: { accountId: "default", data: { like: null, collect: null, stat } } });
      detailAvailable = false;
      expect(await request(routes, "/marks", { bvid: BVID })).toEqual({ status: 200, body: { accountId: "default", data: { like: null, collect: null } } });
    } finally { await routes.service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("binds writes to the linked account and sends the CSRF token only to the upstream request", async () => {
    const directory = await root();
    let mid = 456;
    const registry = { activeId: "default", get: id => ({ id, uid: "123" }), directory: () => directory };
    const context = protocolContext(target => {
      if (target.pathname === "/x/web-interface/nav") return { data: { ...nav, mid } };
      if (target.pathname === "/x/web-interface/view") return { data: { aid: 987 } };
      if (target.pathname === "/x/v2/reply/add") return { body: '{"code":0,"data":{"rpid":90071992547409931}}' };
      if (target.pathname === "/x/v3/fav/resource/deal") return { data: { success: true } };
      throw new Error(`unexpected ${target.pathname}`);
    });
    const routes = createBilibiliRoutes({ dataDirectory: directory, enabled: true, accountRegistry: registry, openApi: async () => context });
    const body = { accountId: "default", action: "comment", bvid: BVID, root: "111", text: "测试评论" };
    try {
      expect(await request(routes, "/interact", body)).toMatchObject({ status: 409, body: { error: "bilibili_account_mismatch" } });
      expect(context.request.fetch).toHaveBeenCalledTimes(1);
      mid = 123;
      expect(await request(routes, "/interact", body)).toEqual({ status: 200, body: { accountId: "default", data: { rpid: "90071992547409931" } } });
      expect(context.request.fetch.mock.lastCall).toMatchObject([
        "https://api.bilibili.com/x/v2/reply/add",
        { method: "POST", form: { oid: "987", type: "1", root: "111", parent: "111", message: "测试评论", csrf: "test-only-csrf" } },
      ]);
      expect(await request(routes, "/interact", { accountId: "default", action: "collect", bvid: BVID, enabled: true })).toEqual({
        status: 200, body: { accountId: "default", data: { success: true } },
      });
      expect(context.request.fetch.mock.lastCall).toMatchObject([
        "https://api.bilibili.com/x/v3/fav/resource/deal",
        { method: "POST", form: { rid: "987", type: "2", add_media: "1", platform: "web", csrf: "test-only-csrf" } },
      ]);
    } finally { await routes.service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("does not keep a playback stream alive after the account is switched or deleted", async () => {
    const directory = await root();
    let activeId = "default";
    let present = true;
    const registry = {
      get: id => present && ({ id, uid: "123", platform: "bilibili" }),
      get activeId() { return activeId; },
      directory: () => directory,
    };
    const routes = createBilibiliRoutes({ dataDirectory: directory, accountRegistry: registry, enabled: true });
    try {
      const first = await request(routes, "/playback-session", { accountId: "default", bvid: BVID, cid: "678" });
      expect(first.status).toBe(200);
      activeId = "other";
      const switched = streamMocks();
      await routes.stream({ method: "GET", pathname: "/v1/bilibili/stream", searchParams: new URLSearchParams(`account=default&key=${first.body.key}`), loopback: true, ...switched });
      expect(switched.response.status).toBe(409);
      activeId = "default";
      const second = await request(routes, "/playback-session", { accountId: "default", bvid: BVID, cid: "678" });
      expect(second.status).toBe(200);
      present = false;
      const deleted = streamMocks();
      await routes.stream({ method: "GET", pathname: "/v1/bilibili/stream", searchParams: new URLSearchParams(`account=default&key=${second.body.key}`), loopback: true, ...deleted });
      expect(deleted.response.status).toBe(404);
    } finally { await routes.service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("loads subtitle cues from a returned B 站 CDN track only", async () => {
    const directory = await root();
    const cues = [{ from: 0, to: 2.5, content: "测试字幕" }];
    const cdnFetch = vi.fn(async () => new Response(JSON.stringify({ body: cues }), { status: 200 }));
    let subtitleUrl = "//aisubtitle.hdslb.com/bfs/ai_subtitle/a.json";
    const context = protocolContext(target => {
      if (target.pathname === "/x/web-interface/nav") return { data: { ...nav, uname: "UP主" } };
      if (target.pathname === "/x/player/wbi/v2") return { data: { subtitle: { subtitles: [{ lan: "zh-CN", subtitle_url: subtitleUrl }] } } };
      throw new Error(`unexpected ${target.pathname}`);
    });
    const routes = createBilibiliRoutes({ dataDirectory: directory, enabled: true, openApi: async () => context });
    vi.stubGlobal("fetch", cdnFetch);
    try {
      const body = { bvid: BVID, cid: "678", language: "zh-CN" };
      expect(await request(routes, "/subtitles", body)).toMatchObject({ status: 200, body: { data: { cues } } });
      expect(String(cdnFetch.mock.lastCall[0])).toBe(`https:${subtitleUrl}`);
      expect(cdnFetch.mock.lastCall[1].redirect).toBe("error");
      subtitleUrl = "http://127.0.0.1/bfs/ai_subtitle/a.json";
      expect(await request(routes, "/subtitles", body)).toMatchObject({ status: 502, body: { error: "bilibili_upstream_failed" } });
      expect(cdnFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      await routes.service.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("serializes a profile while letting another account read, then releases it after throttling", async () => {
    const directory = await root();
    const firstRead = Promise.withResolvers();
    const releaseFirst = Promise.withResolvers();
    const otherId = "abcdef123456";
    const openApi = vi.fn(async accountDirectory => protocolContext(async target => {
      if (target.pathname === "/x/web-interface/nav") return { data: nav };
      if (target.pathname !== "/x/space/like/video") throw new Error(`unexpected ${target.pathname}`);
      if (path.basename(accountDirectory) === otherId) return { data: [] };
      firstRead.resolve();
      await releaseFirst.promise;
      return { status: 412, body: "" };
    }));
    const routes = createBilibiliRoutes({ dataDirectory: directory, enabled: true, openApi });
    try {
      const first = request(routes, "/likes/recent", { accountId: "default" });
      await firstRead.promise;
      const second = request(routes, "/likes/recent", { accountId: "default" });
      const other = await request(routes, "/likes/recent", { accountId: otherId });
      expect(other).toEqual({ status: 200, body: { accountId: otherId, data: [] } });
      expect(routes.service.busy("default")).toBe(true);
      expect(openApi).toHaveBeenCalledTimes(2);
      releaseFirst.resolve();
      expect(await first).toMatchObject({ status: 429, body: { error: "bilibili_rate_limited" } });
      expect(await second).toMatchObject({ status: 429 });
      expect(routes.service.busy("default")).toBe(false);
    } finally {
      releaseFirst.resolve();
      await routes.service.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("ranks dash tracks by estimated size within 2 GiB cap and auto-downgrades on overflow", async () => {
    expect(BILIBILI_DASH_MAX_BYTES).toBe(2 * 1024 * 1024 * 1024);
    const dash = {
      duration: 3600,
      audio: [{ codecs: "mp4a.40.2", bandwidth: 128_000, baseUrl: "https://xy.bilivideo.com/audio.m4s" }],
      video: [
        { codecs: "avc1.640032", bandwidth: 10_000_000, baseUrl: "https://xy.bilivideo.com/high.m4s" },
        { codecs: "avc1.64001f", bandwidth: 1_500_000, baseUrl: "https://xy.bilivideo.com/mid.m4s" },
        { codecs: "hev1.1.6.L120", bandwidth: 900_000, baseUrl: "https://xy.bilivideo.com/low.m4s" },
      ],
    };
    const candidates = dashTrackCandidates(dash, { maxBytes: 1000 * 1024 * 1024 });
    expect(candidates.map(c => c.video)).toEqual([
      "https://xy.bilivideo.com/mid.m4s",
      "https://xy.bilivideo.com/low.m4s",
      "https://xy.bilivideo.com/high.m4s",
    ]);

    const seen = [];
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      seen.push(url);
      if (url.endsWith("mid.m4s")) return new Response("too-large", { status: 200, headers: { "Content-Length": "9999999999" } });
      return new Response("ok-bytes", { status: 200, headers: { "Content-Length": "8" } });
    }));
    try {
      const cached = await cacheDashVideo(dash, BVID, new AbortController().signal, { maxBytes: 1000 * 1024 * 1024 });
      expect(seen).toEqual([
        "https://xy.bilivideo.com/mid.m4s",
        "https://xy.bilivideo.com/low.m4s",
        "https://xy.bilivideo.com/audio.m4s",
      ]);
      expect(await readFile(cached.file, "utf8")).toBe("muxed-mp4");
      await cached.clear();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reuses active playback session cache and fetches progressive source directly for analysis", async () => {
    const directory = await root();
    let mode = "dash";
    const context = protocolContext(target => {
      if (target.pathname === "/x/web-interface/nav") return { data: { ...nav, uname: "UP主" } };
      if (target.pathname === "/x/web-interface/view") return { data: { aid: 987, bvid: BVID, title: "测试视频", owner: { mid: 123, name: "UP" }, pages: [{ cid: 678, part: "P1", duration: 3600 }] } };
      if (target.pathname === "/x/player/wbi/playurl") {
        if (mode === "dash" && target.searchParams.get("fnval") === "0") return { data: { durl: [] } };
        if (mode === "dash") return { data: { dash: { video: [{ codecs: "avc1", bandwidth: 1000, baseUrl: "https://xy.bilivideo.com/v.m4s" }], audio: [{ codecs: "mp4a", bandwidth: 128, baseUrl: "https://xy.bilivideo.com/a.m4s" }] } } };
        return { data: { durl: [{ url: "https://xy.bilivideo.com/prog.mp4" }] } };
      }
      throw new Error(`unexpected ${target.pathname}`);
    });
    const routes = createBilibiliRoutes({ dataDirectory: directory, enabled: true, openApi: async () => context });
    const fetchMock = vi.fn(async (url) => new Response(url.endsWith("prog.mp4") ? "prog-data" : "dash-part", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const session = await request(routes, "/playback-session", { bvid: BVID, cid: "678" });
      const streamRes = streamMocks();
      const streamed = await routes.stream({ method: "GET", pathname: "/v1/bilibili/stream", searchParams: new URLSearchParams(`account=default&key=${session.body.key}`), loopback: true, ...streamRes });
      expect(streamed).toMatchObject({ cachedFile: expect.stringContaining("play.mp4") });
      const callsBeforeReuse = fetchMock.mock.calls.length;
      const reused = await routes.resolveAnalysisSource("default", BVID, { streamKey: session.body.key });
      expect(reused.filePath).toBe(streamed.cachedFile);
      expect(reused.cleanup).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(callsBeforeReuse);

      mode = "progressive";
      const fresh = await routes.resolveAnalysisSource("default", BVID, {});
      expect(await readFile(fresh.filePath, "utf8")).toBe("prog-data");
      await fresh.cleanup?.();
    } finally {
      vi.unstubAllGlobals();
      await routes.service.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

