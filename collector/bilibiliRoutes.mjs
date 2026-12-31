import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { BilibiliError, createBilibili } from "./bilibili.mjs";
import { fetchBilibiliMediaStream, isBilibiliMediaUrl, normalizeBvid, prepareBilibiliProtocol } from "./bilibiliProtocol.mjs";
import { isPlatformAccountId } from "./platformAccounts.mjs";
import { BILIBILI_DASH_MAX_BYTES, cacheDashVideo } from "./bilibiliDash.mjs";

/**
 * HTTP adapter for the B 站 collector. The server owns CORS, bearer-token
 * authentication and request-body parsing. It only needs to call
 * `await routes.handle({ method, pathname, searchParams, body, loopback })`.
 * A non-matching path returns null. A matching path always returns
 * `{ status, body }`, so the server can use its existing `sendJson` helper.
 *
 * Mounting example:
 *
 *   const bilibiliRoutes = createBilibiliRoutes({
 *     dataDirectory,
 *     accountRegistry: bilibiliAccounts,
 *     contentLibrary,
 *     enabled: process.env.DY_BILIBILI_ENABLED !== "0",
 *   });
 *   const reply = await bilibiliRoutes.handle({
 *     method: request.method,
 *     pathname: url.pathname,
 *     searchParams: url.searchParams,
 *     body,
 *     loopback: isLoopbackAddress(request.socket.remoteAddress),
 *   });
 *   if (reply) sendJson(response, reply.status, reply.body);
 */

export const BILIBILI_ROUTE_PREFIX = "/v1/bilibili";
const PLAYBACK_SESSION_TTL_MS = 5 * 60 * 1000;

const routeError = (status, error, message) => ({ status, body: { error, message } });

function inputAccountId(searchParams, body, accountRegistry) {
  const requested = body?.accountId ?? body?.account ?? searchParams?.get?.("account") ?? null;
  const active = accountRegistry?.activeId ?? "default";
  const accountId = String(requested || active);
  if (!isPlatformAccountId(accountId)) throw new BilibiliError("invalid_account", "B 站账号标识无效。", 400);
  return accountId;
}

function accountOf(accountRegistry, accountId) {
  if (!accountRegistry) return null;
  const account = accountRegistry.get?.(accountId);
  if (!account) throw new BilibiliError("account_not_found", "没有这个 B 站账号。", 404);
  if (account.platform && account.platform !== "bilibili") throw new BilibiliError("account_platform_mismatch", "这个账号属于其他平台。", 409);
  return account;
}

function directoryOf(dataDirectory, accountRegistry, accountId) {
  const root = path.resolve(dataDirectory);
  let directory;
  if (accountRegistry?.directory) {
    // PlatformAccountRegistry.directory(account) is required to return the
    // platform root, for example <data>/bilibili or
    // <data>/accounts/<id>/bilibili. The Bilibili service appends only
    // browser-profile and snapshot.json below that root.
    const account = accountRegistry.get?.(accountId) ?? accountId;
    directory = accountRegistry.directory(account);
  } else {
    const platformRoot = path.join(dataDirectory, "bilibili");
    directory = accountId === "default" ? platformRoot : path.join(platformRoot, "accounts", accountId);
  }
  const resolved = path.resolve(directory);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) throw new BilibiliError("invalid_account_directory", "B 站账号目录不在应用数据目录内。", 500);
  return resolved;
}

function callbackRecords(snapshot) {
  const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
  return {
    favorites: items.filter(item => item.sources?.includes("favorite")),
    history: items.filter(item => item.sources?.includes("history")),
  };
}

export function createBilibiliRoutes({ dataDirectory, accountRegistry = null, contentLibrary = null, enabled = false, openContext = undefined, openApi = undefined } = {}) {
  if (!dataDirectory) throw new TypeError("dataDirectory is required");

  const resolveDirectory = accountId => directoryOf(dataDirectory, accountRegistry, accountId);
  const pendingLibrary = new Map();
  const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
  async function retryLibrary(key, task) {
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const result = await task();
        pendingLibrary.delete(key);
        return result;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await wait(150 * (attempt + 1));
      }
    }
    pendingLibrary.set(key, task);
    return { pending: true, error: lastError };
  }
  async function retryPendingContent() {
    for (const [key, task] of [...pendingLibrary]) await retryLibrary(key, task);
    return pendingLibrary.size;
  }
  const updateIdentity = async ({ accountId, account, lastSyncedAt, loggedIn }) => {
    if (!accountRegistry?.update) return;
    await accountRegistry.update(accountId, {
      ...(account ? { uid: account.mid, nickname: account.uname, avatar: account.avatar } : {}),
      ...(lastSyncedAt ? { lastSyncedAt } : {}),
      ...(loggedIn !== undefined ? { loggedIn } : { loggedIn: Boolean(account?.isLogin) }),
    }).catch(() => undefined);
  };
  const updateLibrary = async ({ accountId, account, snapshot, directory, reason }) => {
    if (!contentLibrary || !snapshot) return;
    if (reason === "manual") {
      const item = [...(snapshot.items ?? [])].sort((left, right) => String(right.savedAt ?? "").localeCompare(String(left.savedAt ?? "")))[0];
      if (item) {
        const task = () => contentLibrary.manualSave({
          platform: "bilibili", contentId: item.bvid, contentType: "video", title: item.title, author: item.author,
          authorId: item.authorId, url: item.url, coverUrl: item.cover, publishedAt: item.publishedAt,
          durationSeconds: item.durationSeconds, stats: item.stats,
          accountId, accountName: account?.uname ?? null,
        });
        await retryLibrary(`${accountId}:manual:${item.key}`, task);
      }
      return;
    }
    const task = () => contentLibrary.rebuildFromSnapshots([{
      platform: "bilibili",
      accountId,
      accountName: account?.uname ?? null,
      accountDirectory: path.relative(dataDirectory, directory),
      records: callbackRecords(snapshot),
    }]);
    await retryLibrary(`${accountId}:sync`, task);
  };
  const serviceOptions = {
    dataDirectory,
    resolveAccountDirectory: resolveDirectory,
    ...(openContext ? { openContext } : {}),
    ...(openApi ? { openApi } : {}),
    onAccountIdentity: updateIdentity,
    onSnapshot: updateLibrary,
  };
  const service = createBilibili(serviceOptions);
  // A browser <video> element cannot attach the collector bearer token or the
  // B 站 referer. Keep a short-lived, account/video-bound key for the stream
  // endpoint; the key is never accepted by the JSON protocol routes.
  const playbackSessions = new Map();
  const discard = (key, session) => {
    playbackSessions.delete(key);
    clearTimeout(session.timer);
    if (session.local) void session.local.then(value => value.clear()).catch(() => {});
  };
  const touch = (key, session) => {
    session.expiresAt = Date.now() + PLAYBACK_SESSION_TTL_MS;
    clearTimeout(session.timer);
    session.timer = setTimeout(() => discard(key, session), PLAYBACK_SESSION_TTL_MS);
    session.timer.unref();
  };
  const prunePlaybackSessions = () => {
    const now = Date.now();
    for (const [key, session] of playbackSessions) if (session.expiresAt <= now) discard(key, session);
  };
  const createPlaybackSession = (accountId, body) => {
    const bvid = normalizeBvid(body?.bvid);
    if (!bvid) throw new BilibiliError("invalid_request", "请输入有效的 BVID。", 400);
    const cid = body?.cid == null ? body?.cid : String(body.cid);
    const quality = body?.quality ?? 80;
    // Reuse the protocol validator so the stream key can never hold an
    // arbitrary URL or an unbounded CID/quality value.
    prepareBilibiliProtocol("/playback", { bvid, cid, quality, format: "progressive" });
    prunePlaybackSessions();
    const key = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + PLAYBACK_SESSION_TTL_MS;
    playbackSessions.set(key, { accountId, bvid, cid, quality, expiresAt });
    return { key, expiresAt };
  };
  const activeAccountOf = accountId => {
    const account = accountOf(accountRegistry, accountId);
    if (accountRegistry && accountRegistry.activeId != null && accountRegistry.activeId !== accountId) {
      throw new BilibiliError("account_not_active", "这个 B 站账号已切换，请重新打开当前视频。", 409);
    }
    return account;
  };

  async function stream({ method = "GET", pathname = `${BILIBILI_ROUTE_PREFIX}/stream`, searchParams = new URLSearchParams(), loopback = true, request, response } = {}) {
    if (method !== "GET" || pathname !== `${BILIBILI_ROUTE_PREFIX}/stream`) return routeError(404, "not_found", "没有这个 B 站媒体接口。");
    if (loopback === false) return routeError(403, "loopback_only", "B 站账号只能在当前电脑播放。");
    if (!isEnabled({ method, pathname, route: "/stream" })) return routeError(404, "bilibili_not_released", "这台采集器已关闭 B 站接入。");
    prunePlaybackSessions();
    const key = searchParams.get("key") ?? "";
    const accountId = inputAccountId(searchParams, null, accountRegistry);
    const session = playbackSessions.get(key);
    if (!session || session.accountId !== accountId) return routeError(404, "playback_not_found", "B 站播放会话已过期，请重新打开视频。");
    if (!request || !response) return routeError(500, "invalid_stream_mount", "B 站媒体接口没有正确挂载。");

    const controller = new AbortController();
    const abort = () => controller.abort();
    const requestAborted = () => abort();
    request.once?.("aborted", requestAborted);
    if (request.aborted) abort();
    response.once?.("close", abort);
    try {
      const registryAccount = activeAccountOf(accountId);
      if (session.local) {
        touch(key, session);
        return { cachedFile: (await session.local).file };
      }
      const play = format => prepareBilibiliProtocol("/playback", { bvid: session.bvid, cid: session.cid, quality: session.quality, format });
      const result = await service.runProtocol(accountId, async context => {
        const progressive = await play("progressive")(context);
        const durl = progressive?.durl;
        const url = durl?.length === 1 && [durl[0].url, ...(durl[0].backup_url || [])].find(isBilibiliMediaUrl);
        return url ? { url } : { dash: progressive?.dash ?? (await play("dash")(context))?.dash };
      }, { signal: controller.signal, expectedMid: registryAccount?.uid, write: false });
      const sourceUrl = result.data?.url;
      if (!sourceUrl) {
        const cached = [...playbackSessions].filter(([, value]) => value.local).sort((a, b) => a[1].expiresAt - b[1].expiresAt);
        if (cached.length >= 4) discard(...cached[0]);
        session.local ??= cacheDashVideo(result.data?.dash, session.bvid, controller.signal).catch(error => { session.local = null; throw error; });
        touch(key, session);
        return { cachedFile: (await session.local).file };
      }
      const requestedRange = request.headers?.range;
      if (requestedRange && !/^bytes=\d*-(?:\d*)$/u.test(requestedRange)) {
        response.writeHead(416);
        response.end();
        return true;
      }
      const upstream = await fetchBilibiliMediaStream({
        url: sourceUrl, bvid: session.bvid, range: requestedRange, signal: controller.signal,
      });
      touch(key, session);
      const contentType = upstream.headers.get("content-type") ?? "video/mp4";
      const headers = {
        "Content-Type": /^video\//iu.test(contentType) ? contentType : "video/mp4",
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
        ...(upstream.headers.get("content-length") ? { "Content-Length": upstream.headers.get("content-length") } : {}),
        ...(upstream.headers.get("content-range") ? { "Content-Range": upstream.headers.get("content-range") } : {}),
      };
      response.writeHead(upstream.status, headers);
      await pipeline(Readable.fromWeb(upstream.body), response);
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      if (!response.headersSent) {
        const status = error?.status ?? 502;
        response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: error?.code ?? "bilibili_media_failed", message: error?.message ?? "B 站视频流暂时不可用。" }));
      } else response.destroy?.();
      return false;
    } finally {
      request.off?.("aborted", requestAborted);
      response.off?.("close", abort);
    }
  }

  const isEnabled = context => typeof enabled === "function" ? enabled(context) === true : enabled === true;
  const matches = pathname => pathname === BILIBILI_ROUTE_PREFIX || pathname.startsWith(`${BILIBILI_ROUTE_PREFIX}/`);

  async function handle({ method = "GET", pathname, searchParams = new URLSearchParams(), body = null, loopback = true, signal, accountChanging = false } = {}) {
    if (!matches(pathname)) return null;
    if (loopback === false) return routeError(403, "loopback_only", "B 站账号只能在当前电脑管理。");
    const route = pathname.slice(BILIBILI_ROUTE_PREFIX.length).replace(/\/$/u, "") || "/";
    if (!isEnabled({ method, pathname, route })) return routeError(404, "bilibili_not_released", "这台采集器已关闭 B 站接入。");
    try {
      const accountId = inputAccountId(searchParams, body, accountRegistry);
      const registryAccount = accountOf(accountRegistry, accountId);
      if (method === "POST" && route === "/playback-session") {
        if (accountChanging) return routeError(409, "bilibili_busy", "账号管理操作尚未结束，请稍后重试。");
        activeAccountOf(accountId);
        const session = createPlaybackSession(accountId, body);
        return { status: 200, body: { accountId, ...session } };
      }
      const operation = method === "POST" ? prepareBilibiliProtocol(route, body) : null;
      if (operation) {
        if (accountChanging) return routeError(409, "bilibili_busy", "账号管理操作尚未结束，请稍后重试。");
        const write = route === "/interact";
        if (write && !(body?.accountId ?? body?.account)) return routeError(400, "invalid_request", "互动操作须指定 B 站账号。");
        return { status: 200, body: await service.runProtocol(accountId, operation, { signal, expectedMid: registryAccount?.uid, write, history: route === "/history/read" }) };
      }
      await retryPendingContent();
      const snapshotStatus = ["/login", "/sync", "/detail"].includes(route) ? await service.status(accountId) : null;
      const expectedMid = registryAccount?.uid ?? snapshotStatus?.account?.mid ?? null;

      if (method === "GET" && route === "/") return { status: 200, body: await service.status(accountId) };
      if (method === "POST" && route === "/login") {
        const interactive = body?.interactive === true;
        if (interactive || body?.replace === true) {
          await service.cancelActiveLogin(accountId);
        }
        return { status: 202, body: { job: service.startLogin(accountId, { expectedMid, interactive }) } };
      }
      if (method === "POST" && route === "/sync") {
        if (snapshotStatus.cooldown) return routeError(429, "bilibili_rate_limited", snapshotStatus.cooldown.message);
        return { status: 202, body: { job: service.startSync(accountId, { lists: body?.lists, expectedMid, full: body?.full !== false }) } };
      }
      if (method === "POST" && route === "/cancel") return { status: 200, body: { ok: service.cancel(body?.jobId, accountId) } };
      if (method === "POST" && route === "/logout") return { status: 200, body: await service.logout(accountId) };
      if (method === "GET" && route === "/folders") {
        const status = await service.status(accountId);
        return { status: 200, body: { account: status.account, folders: status.snapshot?.folders ?? [] } };
      }
      if (method === "GET" && route === "/history") {
        const status = await service.status(accountId);
        return { status: 200, body: { account: status.account, items: (status.snapshot?.items ?? []).filter(item => item.sources?.includes("history")) } };
      }
      if (method === "POST" && route === "/detail") {
        if (typeof body?.bvid !== "string") return routeError(400, "invalid_request", "请输入 BVID。");
        return { status: 200, body: await service.getDetail(accountId, body.bvid, { expectedMid, signal }) };
      }
      if (method === "POST" && route === "/save") {
        if (!body?.item || typeof body.item !== "object") return routeError(400, "invalid_request", "缺少要保存的视频。");
        return { status: 200, body: await service.save(accountId, { ...body.item, accountId }) };
      }
      return routeError(404, "not_found", "没有这个 B 站接口。");
    } catch (error) {
      const invalid = error instanceof SyntaxError || error?.message === "body_too_large";
      return routeError(error?.status ?? (invalid ? 400 : 500), error?.code ?? (invalid ? "invalid_request" : "bilibili_failed"), error?.status ? error.message : invalid ? "请求格式无效。" : "B 站操作失败，请稍后重试。");
    }
  }

  async function resolveAnalysisSource(accountId, rawBvid, { streamKey, signal } = {}) {
    const bvid = normalizeBvid(rawBvid);
    if (!bvid) throw new BilibiliError("invalid_request", "请输入有效的 BVID。", 400);
    const registryAccount = activeAccountOf(accountId);
    let session = null;
    if (typeof streamKey === "string" && streamKey) {
      prunePlaybackSessions();
      const candidate = playbackSessions.get(streamKey);
      if (candidate && candidate.accountId === accountId && candidate.bvid === bvid) {
        session = candidate;
        if (session.local) {
          try {
            const local = await session.local;
            if (local?.file) {
              touch(streamKey, session);
              return { filePath: local.file };
            }
          } catch {
            // 已有会话合流失败时，改用当前信号重新解析下载
          }
        }
      }
    }
    let cid = session?.cid ?? null;
    if (!cid) {
      const detail = await service.getDetail(accountId, bvid, { expectedMid: registryAccount?.uid, signal });
      cid = detail.pages?.[0]?.cid == null ? null : String(detail.pages[0].cid);
    }
    if (!cid) throw new BilibiliError("playback_unavailable", "B 站没有找到可播放的分 P。", 502);
    const play = format => prepareBilibiliProtocol("/playback", { bvid, cid, quality: session?.quality ?? 80, format });
    const result = await service.runProtocol(accountId, async context => {
      const progressive = await play("progressive")(context);
      const durl = progressive?.durl;
      const url = durl?.length === 1 && [durl[0].url, ...(durl[0].backup_url || [])].find(isBilibiliMediaUrl);
      return url ? { url } : { dash: progressive?.dash ?? (await play("dash")(context))?.dash };
    }, { signal, expectedMid: registryAccount?.uid, write: false });
    const sourceUrl = result.data?.url;
    if (sourceUrl) {
      const dir = await mkdtemp(path.join(os.tmpdir(), "dy-bilibili-src-"));
      const file = path.join(dir, "source.mp4");
      const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {});
      try {
        const upstream = await fetchBilibiliMediaStream({ url: sourceUrl, bvid, signal });
        const contentLength = Number(upstream.headers.get("content-length") ?? 0);
        if (contentLength > BILIBILI_DASH_MAX_BYTES) {
          await upstream.body?.cancel().catch(() => undefined);
          throw new BilibiliError("video_too_large", "这条 B 站视频超过 2 GB 解析上限。", 413);
        }
        let bytes = 0;
        await pipeline(
          Readable.fromWeb(upstream.body),
          new Transform({
            transform(chunk, _encoding, done) {
              bytes += chunk.length;
              done(bytes > BILIBILI_DASH_MAX_BYTES ? new BilibiliError("video_too_large", "这条 B 站视频超过 2 GB 解析上限。", 413) : null, chunk);
            },
          }),
          createWriteStream(file, { mode: 0o600 }),
          { signal },
        );
        return { filePath: file, cleanup };
      } catch (error) {
        await cleanup();
        throw error;
      }
    }
    const cached = await cacheDashVideo(result.data?.dash, bvid, signal, { maxBytes: BILIBILI_DASH_MAX_BYTES });
    return { filePath: cached.file, cleanup: cached.clear };
  }

  return { service, matches, handle, stream, resolveAnalysisSource, retryPendingContent, pendingLibrary };
}

