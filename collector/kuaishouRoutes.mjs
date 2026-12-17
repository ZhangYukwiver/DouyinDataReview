import path from "node:path";

import { createKuaishou, KuaishouError } from "./kuaishou.mjs";
import { kuaishouLists } from "./kuaishouLibrary.mjs";
import { isPlatformAccountId } from "./platformAccounts.mjs";

export const KUAISHOU_ROUTE_PREFIX = "/v1/kuaishou";
const UUID_PATTERN = /^[0-9a-f-]{20,}$/iu;

const routeError = (status, error, message) => ({ status, body: { error, message } });

function inputAccountId(searchParams, body, accountRegistry) {
  const requested = body?.accountId ?? body?.account ?? searchParams?.get?.("account") ?? searchParams?.get?.("accountId") ?? null;
  const active = accountRegistry?.activeId ?? "default";
  const accountId = String(requested || active);
  if (!isPlatformAccountId(accountId)) throw new KuaishouError("invalid_account", "快手账号标识无效。", 400);
  return accountId;
}

function accountOf(accountRegistry, accountId) {
  if (!accountRegistry) return null;
  const account = accountRegistry.get?.(accountId);
  if (!account) throw new KuaishouError("account_not_found", "没有这个快手账号。", 404);
  if (account.platform && account.platform !== "kuaishou") throw new KuaishouError("account_platform_mismatch", "这个账号属于其他平台。", 409);
  return account;
}

function directoryOf(dataDirectory, accountRegistry, accountId) {
  const root = path.resolve(dataDirectory);
  let directory;
  if (accountRegistry?.directory) {
    const account = accountRegistry.get?.(accountId) ?? accountId;
    directory = accountRegistry.directory(account);
  } else {
    directory = accountId === "default" ? root : path.join(root, "accounts", accountId);
  }
  const resolved = path.resolve(directory);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new KuaishouError("invalid_account_directory", "快手账号目录不在应用数据目录内。", 500);
  }
  return resolved;
}

export function createKuaishouRoutes({
  dataDirectory,
  accountRegistry = null,
  contentLibrary = null,
  enabled = true,
  kuaishouOptions = {},
} = {}) {
  if (!dataDirectory) throw new TypeError("dataDirectory is required");

  const resolveDirectory = (accountId) => directoryOf(dataDirectory, accountRegistry, accountId);
  const pendingLibrary = new Map();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
      ...(account ? {
        ...(account.uid ?? account.user_id ? { uid: account.uid ?? account.user_id } : {}),
        ...(account.nickname ? { nickname: account.nickname } : {}),
        ...(account.avatar ? { avatar: account.avatar } : {}),
      } : {}),
      ...(lastSyncedAt ? { lastSyncedAt } : {}),
      ...(loggedIn !== undefined ? { loggedIn } : {}),
    }).catch(() => undefined);
  };

  const updateLibrary = async ({ accountId, account, snapshot, directory, reason, manualItem }) => {
    if (!contentLibrary || !snapshot) return;
    if (reason === "manual" && manualItem) {
      const task = () => contentLibrary.manualSave({
        platform: "kuaishou",
        contentId: manualItem.photo_id,
        contentType: manualItem.is_atlas ? "image" : "video",
        mediaType: manualItem.is_atlas ? "image" : "video",
        title: manualItem.title,
        author: manualItem.author,
        authorId: manualItem.author_id,
        url: manualItem.url,
        coverUrl: manualItem.cover_url,
        publishedAt: manualItem.published_at,
        stats: {
          likeCount: manualItem.like_count,
          viewCount: manualItem.view_count,
          commentCount: manualItem.comment_count,
        },
        accountId,
        accountName: account?.nickname ?? null,
      });
      await retryLibrary(`${accountId}:manual:${manualItem.key}`, task);
      return;
    }
    const task = () => contentLibrary.rebuildFromSnapshots([{
      platform: "kuaishou",
      accountId,
      accountName: account?.nickname ?? null,
      updatedAt: snapshot.fetchedAt ?? null,
      accountDirectory: path.relative(dataDirectory, directory),
      records: { lists: kuaishouLists(snapshot.items) },
    }]);
    await retryLibrary(`${accountId}:sync`, task);
  };

  const service = createKuaishou({
    dataDirectory,
    resolveAccountDirectory: resolveDirectory,
    getAccount: accountId => accountRegistry?.get?.(accountId),
    onAccountIdentity: updateIdentity,
    onSnapshot: updateLibrary,
    ...kuaishouOptions,
  });

  const isEnabled = (context) => (typeof enabled === "function" ? enabled(context) === true : enabled === true);
  const matches = (pathname) => pathname === KUAISHOU_ROUTE_PREFIX || pathname.startsWith(`${KUAISHOU_ROUTE_PREFIX}/`);

  async function handle({
    method = "GET",
    pathname,
    searchParams = new URLSearchParams(),
    body = null,
    loopback = true,
    signal,
    accountChanging = false,
  } = {}) {
    if (!matches(pathname)) return null;
    if (loopback === false) return routeError(403, "loopback_only", "快手功能仅允许在当前电脑管理。");
    const route = pathname.slice(KUAISHOU_ROUTE_PREFIX.length).replace(/\/$/u, "") || "/";
    if (!isEnabled({ method, pathname, route })) {
      return routeError(404, "kuaishou_not_released", "这台采集器已关闭快手接入。");
    }

    try {
      const accountId = inputAccountId(searchParams, body, accountRegistry);
      accountOf(accountRegistry, accountId);
      if (accountChanging && method !== "GET") {
        return routeError(409, "kuaishou_busy", "账号管理操作尚未结束，请稍后重试。");
      }
      await retryPendingContent();

      if (method === "GET" && (route === "/" || route === "/status")) {
        return { status: 200, body: await service.status(accountId) };
      }
      if (method === "POST" && route === "/login") {
        const interactive = body?.interactive === true;
        const fresh = body?.fresh === true;
        if (body?.async === false) {
          return { status: 200, body: await service.login(accountId, { signal, interactive, fresh }) };
        }
        const job = await service.startLogin(accountId, {
          interactive,
          fresh,
          replace: body?.replace === true || interactive,
        });
        return { status: 202, body: { job } };
      }
      if (method === "POST" && route === "/cancel") {
        return { status: 200, body: { ok: await service.cancelLogin(accountId, body?.jobId ?? null) } };
      }
      if (method === "POST" && route === "/session") {
        return {
          status: 200,
          body: await service.importSession(accountId, {
            cookie: body?.cookie,
            userAgent: body?.userAgent,
            verify: body?.verify !== false,
          }, { signal }),
        };
      }
      if ((method === "POST" && route === "/logout") || (method === "DELETE" && route === "/session")) {
        return { status: 200, body: await service.logout(accountId) };
      }
      if (method === "GET" && route === "/sync") {
        return { status: 200, body: { job: service.syncJob(accountId) } };
      }
      if (method === "POST" && route === "/sync/cancel") {
        return { status: 200, body: { ok: await service.cancelSync(accountId, body?.jobId) } };
      }
      // async：在后台采，进度从 GET /sync 看；不带就等采完一起回
      if (method === "POST" && route === "/sync" && body?.async === true) {
        return { status: 202, body: { job: service.startSync(accountId, { lists: body?.lists, full: body?.full }) } };
      }
      if (method === "POST" && route === "/sync") {
        return {
          status: 200,
          body: await service.sync(accountId, {
            lists: body?.lists,
            maxPages: body?.maxPages,
            full: body?.full,
            exportFile: body?.exportFile === true,
          }, { signal }),
        };
      }
      if (method === "POST" && route === "/export") {
        return {
          status: 200,
          body: await service.exportRecords(accountId, {
            lists: body?.lists,
            maxPages: body?.maxPages,
          }, { signal }),
        };
      }
      if (method === "POST" && route === "/save") {
        return { status: 200, body: await service.save(accountId, body ?? {}, { signal }) };
      }
      if (method === "POST" && route === "/feed") {
        return { status: 200, body: await service.feed(accountId, body ?? {}, { signal }) };
      }
      if (method === "POST" && route === "/search") {
        return { status: 200, body: await service.search(accountId, body ?? {}, { signal }) };
      }
      if (method === "POST" && route === "/detail") {
        return { status: 200, body: await service.detail(accountId, body ?? {}, { signal }) };
      }
      if (method === "POST" && route === "/comments") {
        return { status: 200, body: await service.comments(accountId, body ?? {}, { signal }) };
      }
      if (method === "POST" && route === "/profile") {
        return { status: 200, body: await service.profile(accountId, body ?? {}, { signal }) };
      }
      if (method === "GET" && route === "/downloads") {
        return { status: 200, body: { jobs: service.listDownloads(accountId) } };
      }
      if (method === "POST" && route === "/downloads") {
        return { status: 202, body: { job: service.startDownload(accountId, body ?? {}) } };
      }
      const downloadMatch = /^\/downloads\/([^/]+)(\/file)?$/u.exec(route);
      if (method === "GET" && downloadMatch) {
        const jobId = downloadMatch[1];
        if (!UUID_PATTERN.test(jobId)) return routeError(404, "download_not_found", "找不到该下载任务。");
        if (downloadMatch[2] === "/file") {
          return { status: 200, file: await service.getDownloadFile(accountId, jobId) };
        }
        return { status: 200, body: { job: service.getDownload(accountId, jobId) } };
      }
      if (method === "POST" && route === "/live/rooms") {
        return { status: 200, body: await service.openLiveRoom(accountId, body?.room) };
      }
      const liveMatch = /^\/live\/rooms\/([0-9a-f-]{36})$/u.exec(route);
      if (liveMatch) {
        if (method === "GET") {
          return { status: 200, body: service.readLiveRoom(accountId, liveMatch[1], Number(searchParams.get("after") ?? -1)) };
        }
        if (method === "DELETE") {
          return { status: 200, body: { closed: await service.closeLiveRoom(accountId, liveMatch[1]) } };
        }
      }
      if (method === "POST" && route === "/creator/read") {
        return { status: 200, body: { results: await service.readCreator(accountId, body?.requests, { signal }) } };
      }
      return routeError(404, "not_found", "没有这个快手接口。");
    } catch (error) {
      const invalid = error instanceof SyntaxError || error?.message === "body_too_large";
      const known = error instanceof KuaishouError || Boolean(error?.status);
      return routeError(
        known ? error.status : invalid ? 400 : 500,
        known ? error.code ?? "kuaishou_failed" : invalid ? "invalid_request" : "kuaishou_failed",
        known ? error.message : invalid ? "请求格式无效。" : "快手接口处理失败，请稍后重试。",
      );
    }
  }

  return { service, matches, handle, retryPendingContent, pendingLibrary };
}
