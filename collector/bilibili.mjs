import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { BrowserConnectionError } from "./browserConnection.mjs";
import { BILIBILI_API as API_ORIGIN, BILIBILI_ORIGIN, BilibiliError, bilibiliRateLimit, historyRequest, normalizeBvid, openBilibiliProtocol, parseResponse } from "./bilibiliProtocol.mjs";
import { clearBilibiliSession, openBilibiliSession, saveBilibiliSession } from "./bilibiliSession.mjs";
import { renameRetrying } from "./renameRetrying.mjs";

export { BilibiliError, normalizeBvid };

/**
 * 扫码登录用独立的临时浏览器目录，登录好后把 Cookie 存进该账号目录的
 * session.json；采集和在线功能都拿它直接发请求，不开浏览器。服务端挂载时传入 resolveAccountDirectory，把账号注册表和平台目录接起来。
 */

export const BILIBILI_LISTS = Object.freeze({
  favorites: { label: "收藏夹" },
  history: { label: "观看历史" },
});

export const BILIBILI_ACTIVE_STATES = Object.freeze(["starting", "login", "syncing"]);

const FAVORITES_PAGE_SIZE = 40;
const DEFAULT_REQUEST_DELAY_MS = 1_200;
const COOLDOWN_MINUTES = [30, 120, 360];
const DEFAULT_RETRY_BASE_DELAY_MS = 800;
const MAX_REQUEST_RETRIES = 2;
const SESSION_ORIGINS = [BILIBILI_ORIGIN, API_ORIGIN, "https://api.live.bilibili.com", "https://api.vc.bilibili.com", "https://member.bilibili.com"];

const text = (value, limit = 500) => typeof value === "string" ? value.trim().slice(0, limit) : (typeof value === "number" && Number.isFinite(value) ? String(value).slice(0, limit) : "");
const number = (value) => value != null && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
const safeId = (value) => text(value, 80).replace(/[^\w:-]/gu, "_");

export function bvidFromUrl(value) {
  try {
    const url = new URL(value);
    if (!/[.]bilibili[.]com$/u.test(url.hostname) && url.hostname !== "b23.tv") return null;
    return normalizeBvid(url.pathname.match(/\/video\/(BV[0-9A-Za-z]{10})/u)?.[1]);
  } catch {
    return null;
  }
}

export function normalizeAccount(raw, accountId) {
  if (!raw || typeof raw !== "object") return null;
  const data = raw.data ?? raw;
  const mid = text(data.mid ?? data.uid, 40);
  const uname = text(data.uname ?? data.name, 120);
  if (!mid || !uname) return null;
  return {
    platform: "bilibili",
    accountId: safeId(accountId || "default"),
    mid,
    uname,
    avatar: text(data.face ?? data.avatar, 1000) || null,
    isLogin: data.isLogin === true,
  };
}

export function normalizeFolder(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? raw.media_id ?? "");
  if (!/^\d{1,30}$/u.test(id)) return null;
  return {
    id,
    title: text(raw.title ?? raw.name, 100) || "未命名收藏夹",
    mediaCount: Math.max(0, number(raw.media_count ?? raw.count ?? raw.mediaCount) ?? 0),
    // fav_state 描述某个作品是否在夹中，list-all 的默认夹由 attr 标记。
    isDefault: typeof raw.attr === "number" ? (raw.attr & 2) === 0 : raw.isDefault === true || raw.type === 0 || id === "0",
  };
}

function sourceOf(value) {
  if (value === "history" || value === "favorite") return value;
  if (value === null || value === undefined) return null;
  return "manual";
}

export function normalizeItem(raw, { accountId, source = "manual", folderId = null } = {}) {
  if (!raw || typeof raw !== "object") return null;
  const bvid = normalizeBvid(raw.bvid ?? raw.bv_id) ?? bvidFromUrl(raw.url ?? raw.arcurl ?? "");
  if (!bvid) return null;
  const aid = text(raw.aid ?? raw.id ?? (raw.business === "archive" ? raw.oid : null), 30) || null;
  const owner = raw.owner ?? raw.upper ?? raw.author ?? {};
  const title = text(raw.title ?? raw.show_title, 300) || "无标题视频";
  const url = `https://www.bilibili.com/video/${bvid}`;
  const folderIds = Array.isArray(raw.folderIds) ? raw.folderIds.map(String).filter(id => /^\d{1,30}$/u.test(id)) : [];
  if (folderId && /^\d{1,30}$/u.test(String(folderId))) folderIds.push(String(folderId));
  const durationSeconds = Math.max(0, number(raw.duration ?? raw.duration_seconds ?? raw.durationSeconds) ?? 0) || null;
  const seconds = number(raw.progress);
  const progress = seconds === -1 ? durationSeconds : seconds !== null && seconds >= 0 ? seconds : null;
  const completed = seconds === -1 || raw.completed === true ? true : progress !== null || raw.completed === false ? false : null;
  return {
    platform: "bilibili",
    accountId: safeId(accountId || raw.accountId || "default"),
    key: `bilibili:${bvid}`,
    bvid,
    aid,
    title,
    author: text(typeof raw.author === "string" ? raw.author : owner.name ?? raw.author_name, 120) || null,
    authorId: text(raw.authorId ?? owner.mid ?? raw.author_mid, 40) || null,
    cover: text(raw.pic ?? raw.cover ?? raw.coverUrl, 1000).replace(/^http:\/\//u, "https://").replace(/^\/\//u, "https://") || null,
    url,
    durationSeconds,
    publishedAt: isoFromSeconds(raw.pubdate ?? raw.pubtime) ?? (text(raw.publishedAt, 40) || null),
    watchedAt: raw.view_at ? isoFromSeconds(raw.view_at) : text(raw.watchedAt, 40) || null,
    favoritedAt: isoFromSeconds(raw.fav_time) ?? (text(raw.favoritedAt, 40) || null),
    progress,
    completed,
    category: text(raw.tname ?? raw.tag_name ?? raw.category, 40) || null,
    sources: [...new Set([...(Array.isArray(raw.sources) ? raw.sources : []), sourceOf(source)].filter(Boolean))],
    folderIds: [...new Set(folderIds)],
    stats: {
      playCount: number(raw.stat?.view ?? raw.cnt_info?.play ?? raw.play_count ?? raw.stats?.playCount),
      likeCount: number(raw.stat?.like ?? raw.cnt_info?.thumb_up ?? raw.like_count ?? raw.stats?.likeCount),
      commentCount: number(raw.stat?.reply ?? raw.comment_count ?? raw.stats?.commentCount),
    },
    savedAt: text(raw.savedAt, 40) || null,
  };
}

function isoFromSeconds(value) {
  const seconds = number(value);
  return seconds && seconds > 0 && seconds < 4_102_444_800 ? new Date(seconds * 1000).toISOString() : null;
}

export function mergeItems(items) {
  const byKey = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const normalized = normalizeItem(item, { accountId: item?.accountId, source: Array.isArray(item?.sources) && item.sources.length ? null : "manual" });
    if (!normalized) continue;
    const previous = byKey.get(normalized.key);
    if (!previous) {
      byKey.set(normalized.key, normalized);
      continue;
    }
    const merged = {
      ...previous,
      ...Object.fromEntries(Object.entries(normalized).filter(([key, value]) => value !== null && value !== "" && value !== undefined)),
      stats: Object.fromEntries(Object.entries(normalized.stats).map(([key, value]) => [key, value ?? previous.stats[key]])),
      sources: [...new Set([...previous.sources, ...normalized.sources])],
      folderIds: [...new Set([...previous.folderIds, ...normalized.folderIds])],
      favoritedAt: [previous.favoritedAt, normalized.favoritedAt].filter(Boolean).sort().at(-1) ?? null,
      savedAt: previous.savedAt ?? normalized.savedAt,
    };
    byKey.set(normalized.key, merged);
  }
  return [...byKey.values()];
}

function defaultAccountDirectory(dataDirectory, accountId) {
  // The resolver returns the platform account root. The default account keeps
  // Bilibili alongside the other platform roots; additional accounts follow
  // the same root and never add a second `bilibili` segment.
  const platformRoot = path.join(dataDirectory, "bilibili");
  return accountId === "default" ? platformRoot : path.join(platformRoot, "accounts", safeId(accountId));
}

function defaultBrowserUserAgent() {
  if (process.platform === "win32") {
    return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
  }
  if (process.platform === "linux") {
    return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
  }
  return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
}

async function launchContext(directory, { interactive = false } = {}) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launchPersistentContext(directory, {
        channel,
        headless: !interactive,
        viewport: { width: 1280, height: 800 },
        locale: "zh-CN",
        ...(interactive ? {} : {
          userAgent: defaultBrowserUserAgent(),
          args: ["--disable-blink-features=AutomationControlled"],
        }),
      });
    } catch {
      // Try the next locally installed browser channel.
    }
  }
  throw new BrowserConnectionError("bilibili_browser_unavailable", "没有找到可用的 Chrome 或 Edge。B 站扫码登录需要本机浏览器。", 503);
}

/**
 * 从 B 站登录页（passport.bilibili.com/login）实时读取二维码 data URL 与扫码状态。
 * 若二维码已过期则自动点击页面内的刷新遮罩；在测试 stub 页面上安全返回 null。
 */
export async function readBilibiliLoginQr(page) {
  if (!page || typeof page.evaluate !== "function") return null;
  try {
    const result = await page.evaluate(() => {
      if (typeof document === "undefined") return null;
      const box = document.querySelector(".login-scan__qrcode, .login-scan-box, .qrcode-login, [class*='login-scan']");
      const scope = box || document;
      const textContent = String(scope.textContent || "").replace(/\s+/gu, " ").trim();
      const expired = /失效|过期|点击刷新|重新获取/u.test(textContent);
      if (expired) {
        const clickable = [...scope.querySelectorAll("button, a, div, span")].find(el => {
          const t = String(el.textContent || "").trim();
          const rect = el.getBoundingClientRect();
          return rect.width > 12 && rect.height > 12 && /刷新|重试|失效|重新/u.test(t);
        });
        if (clickable) clickable.click();
        return { qr: null, hint: "二维码已过期，正在自动刷新…", expired: true, scanned: false };
      }

      const scanned = /扫描成功|已扫描|请在手机|手机.*确认/u.test(textContent);
      let qr = null;
      const candidates = [
        ...scope.querySelectorAll("img[alt='Scan me!'], .login-scan__qrcode img, img[src^='data:image/']"),
      ];
      for (const img of candidates) {
        const src = typeof img.src === "string" ? img.src : "";
        if (!src.startsWith("data:image/")) continue;
        const rect = img.getBoundingClientRect();
        const w = rect.width || img.naturalWidth || 0;
        const h = rect.height || img.naturalHeight || 0;
        if (w >= 90 && h >= 90 && Math.abs(w - h) <= 20) {
          qr = src;
          break;
        }
      }
      if (!qr) {
        const canvas = scope.querySelector(".login-scan__qrcode canvas, canvas");
        if (canvas && canvas.width >= 90 && canvas.height >= 90 && Math.abs(canvas.width - canvas.height) <= 20) {
          try {
            const url = canvas.toDataURL("image/png");
            if (url.startsWith("data:image/")) qr = url;
          } catch { /* ignore tainted canvas */ }
        }
      }
      if (!qr && !scanned) return null;
      return {
        qr,
        hint: scanned ? "已扫码，请在哔哩哔哩 App 中确认登录。" : "打开哔哩哔哩 App，点扫一扫并在手机上确认。",
        expired: false,
        scanned,
      };
    });
    if (!result || typeof result !== "object") return null;
    if (result.qr && (typeof result.qr !== "string" || !result.qr.startsWith("data:image/"))) return null;
    return result;
  } catch {
    return null;
  }
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return null; }
}

async function writeJson(file, value, signal) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx", signal });
    await renameRetrying(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

function abortableDelay(milliseconds, signal) {
  signal?.throwIfAborted();
  if (!milliseconds || milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function endpointLabel(url) {
  try { return new URL(url).pathname; } catch { return ""; }
}

async function apiJson(context, url, signal, { beforeRequest, retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS, maxRetries = MAX_REQUEST_RETRIES } = {}) {
  const endpoint = endpointLabel(url);
  for (let attempt = 0; ; attempt += 1) {
    await beforeRequest?.(signal);
    signal?.throwIfAborted();
    let response;
    let status = 0;
    let body;
    try {
      response = await context.request.fetch(url, {
        method: "GET", headers: { Accept: "application/json", Referer: `${BILIBILI_ORIGIN}/` },
        timeout: 20_000, maxRedirects: 0, maxRetries: 0,
      });
      status = response.status();
      const raw = await response.text();
      try { body = parseResponse(raw); } catch { body = null; }
    } catch {
      signal?.throwIfAborted();
    } finally {
      await response?.dispose().catch(() => undefined);
    }
    signal?.throwIfAborted();
    const code = body?.code == null ? undefined : Number(body.code);

    const limit = bilibiliRateLimit(status, body);
    if (limit) {
      const stage = endpoint.endsWith("/nav") ? "检查登录状态" : endpoint.includes("/fav/") ? "读取收藏夹"
        : endpoint.includes("/history/") ? "读取观看历史" : "读取视频详情";
      throw new BilibiliError("bilibili_rate_limited", `${stage}时被 B 站拦截（${limit}）`, 429);
    }
    const transientUpstream = status >= 500 || status === 0 || (!body && status >= 200 && status < 300);
    if (transientUpstream && attempt < maxRetries) {
      await abortableDelay(retryBaseDelayMs * (attempt + 1), signal);
      continue;
    }

    if (status === 401 || code === -101 || body?.data?.isLogin === false) {
      throw new BilibiliError("bilibili_login_required", "B 站账号还没有登录，请先登录后重试。", 409);
    }
    if (status === 403 || [-111, -403].includes(code)) {
      throw new BilibiliError("bilibili_forbidden", text(body?.message, 200) || "当前 B 站账号无法访问该接口。", 403);
    }
    if (!body || status < 200 || status >= 300) {
      const suffix = [endpoint, status ? `HTTP ${status}` : ""].filter(Boolean).join("，");
      throw new BilibiliError(
        "bilibili_upstream_failed",
        suffix ? `B 站接口暂时没有返回有效数据（${suffix}）。` : "B 站接口暂时没有返回有效数据。",
        502,
      );
    }
    if (code !== undefined && code !== 0) {
      throw new BilibiliError("bilibili_upstream_failed", text(body.message, 200) || "B 站接口暂时不可用。", 502);
    }
    return body;
  }
}

async function currentAccount(context, signal, timing) {
  const response = await apiJson(context, `${API_ORIGIN}/x/web-interface/nav`, signal, timing);
  const account = normalizeAccount(response, "default");
  if (!account || account.isLogin !== true) throw new BilibiliError("bilibili_login_required", "B 站账号还没有登录，请先登录后重试。", 409);
  return account;
}

function profileDirectory(directory) {
  return path.join(directory, "browser-profile");
}

function snapshotFile(directory) {
  return path.join(directory, "snapshot.json");
}

async function ensurePage(context, url = BILIBILI_ORIGIN) {
  const page = context.pages?.()[0] ?? await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  return page;
}

async function readFolders(context, account, signal, timing) {
  const nav = account.mid;
  // `created/list` now returns -400 for web sessions. The page itself uses
  // list-all, which includes the default folder and remains available without
  // a client-side signature.
  const response = await apiJson(context, `${API_ORIGIN}/x/v3/fav/folder/created/list-all?up_mid=${encodeURIComponent(nav)}&web_location=333.1387`, signal, timing);
  const rawFolders = response.data?.list;
  const expectedCount = number(response.data?.count ?? response.data?.total);
  if (!Array.isArray(rawFolders)) throw new BilibiliError("bilibili_pagination_incomplete", "B 站没有返回有效的收藏夹列表，本次没有覆盖本地快照。", 502);
  const folders = rawFolders.map(normalizeFolder).filter(Boolean);
  if (folders.length !== rawFolders.length || (expectedCount !== null && expectedCount !== folders.length)) {
    throw new BilibiliError("bilibili_pagination_incomplete", "B 站收藏夹列表不完整，本次没有覆盖本地快照。", 502);
  }
  return folders;
}

function pageSignature(rows, selector = value => value) {
  const values = rows.map(row => {
    const value = selector(row);
    if (value) return String(value);
    try { return JSON.stringify(row); } catch { return String(row); }
  });
  return values.sort().join("|");
}

// known：增量读取时这个收藏夹里已有的 bvid，碰到整页都见过就停；读到的随时放进 result，停下也拿得到已读的
// 返回 missing：读到底后比收藏夹数量少几条（失效、隐藏的条目 B 站只计数、不给详情）；emptyEnd：最后是一张空页
async function readFolderItems(context, account, folder, signal, { known, result, onProgress, checkpoint, byId, timing }) {
  const seenPages = new Set();
  let pageNumber = 1;
  while (true) {
    const url = `${API_ORIGIN}/x/v3/fav/resource/list?media_id=${encodeURIComponent(folder.id)}&pn=${pageNumber}&ps=${FAVORITES_PAGE_SIZE}&keyword=&order=mtime&type=0&tid=0&platform=web`;
    const response = await apiJson(context, url, signal, timing);
    const medias = response.data?.medias;
    const more = response.data?.has_more;
    if (typeof more !== "boolean" || (medias !== null && !Array.isArray(medias)) || (!medias?.length && more)) {
      throw new BilibiliError("bilibili_pagination_incomplete", "B 站收藏夹分页返回不完整，本次没有覆盖本地快照。", 502);
    }
    if (!medias?.length) {
      if (pageNumber === 1) delete checkpoint[folder.id];
      return { missing: pageNumber === 1 ? folder.mediaCount : checkpoint[folder.id].missing, emptyEnd: true };
    }
    const signature = pageSignature(medias, raw => raw?.bvid ?? raw?.bv_id ?? raw?.id ?? raw?.aid);
    if (!signature || seenPages.has(signature)) throw new BilibiliError("bilibili_pagination_incomplete", "B 站收藏夹分页重复，本次没有覆盖本地快照。", 502);
    seenPages.add(signature);
    const found = medias.map(raw => normalizeItem(raw, { accountId: account.accountId, source: "favorite", folderId: folder.id })).filter(Boolean);
    if (!found.length && !medias.some(row => row?.id || row?.aid)) {
      throw new BilibiliError("bilibili_pagination_incomplete", "无法识别 B 站收藏夹内容，本次没有覆盖本地快照。", 502);
    }
    // 收藏夹是页码分页。重新核对数量和首页，避免冷却期间增删收藏后按旧页码跳过记录。
    if (pageNumber === 1) {
      const saved = checkpoint[folder.id];
      if (more && saved?.first === signature && saved.count === folder.mediaCount && saved.ids.every(id => byId.has(id))) {
        result.push(...found);
        for (const id of saved.ids.slice(found.length)) result.push({ ...byId.get(id), sources: ["favorite"], folderIds: [folder.id] });
        seenPages.add(saved.last);
        onProgress();
        if (!saved.next) return { missing: saved.missing, emptyEnd: false };
        pageNumber = saved.next;
        continue;
      }
      checkpoint[folder.id] = { first: signature, count: folder.mediaCount, ids: [], missing: folder.mediaCount };
    }
    const progress = checkpoint[folder.id];
    progress.ids.push(...found.map(item => item.bvid));
    progress.missing = Math.max(0, progress.missing - medias.length);
    progress.last = signature;
    progress.next = more ? pageNumber + 1 : null;
    result.push(...found);
    onProgress();
    if (!more) return { missing: progress.missing, emptyEnd: false };
    if (found.length && found.every(item => known?.has(item.bvid))) {
      delete checkpoint[folder.id]; // 增量提前结束的夹子不能当作全量断点
      return { missing: 0, emptyEnd: false };
    }
    pageNumber += 1;
  }
}

// known：增量读取时已有的 bvid → 看的时间，碰到整页都没变就停
async function readHistory(context, account, signal, { known, result, onProgress, checkpoint, byId, timing }) {
  const seenPages = new Set();
  const seenCursors = new Set();
  let cursor = {};
  while (true) {
    const { route, params } = historyRequest({ kind: "archive", pageSize: 30, ...cursor });
    const response = await apiJson(context, `${API_ORIGIN}${route}?${new URLSearchParams(params)}`, signal, timing);
    const rows = response.data?.list;
    if (!Array.isArray(rows)) throw new BilibiliError("bilibili_pagination_incomplete", "B 站没有返回有效的观看历史，本次没有覆盖本地快照。", 502);
    if (!rows.length) return result;
    const signature = pageSignature(rows, raw => raw?.history?.bvid ?? raw?.bvid ?? raw?.history?.oid ?? raw?.aid);
    if (!signature || seenPages.has(signature)) throw new BilibiliError("bilibili_pagination_incomplete", "B 站观看历史分页重复，本次没有覆盖本地快照。", 502);
    seenPages.add(signature);
    const found = rows.map(raw => normalizeItem(raw?.history && typeof raw.history === "object" ? { ...raw, ...raw.history } : raw,
      { accountId: account.accountId, source: "history" })).filter(Boolean);
    if (!found.length && !rows.some(row => row?.aid || row?.history?.oid || row?.history?.aid)) {
      throw new BilibiliError("bilibili_pagination_incomplete", "无法识别 B 站观看历史，本次没有覆盖本地快照。", 502);
    }
    const next = response.data.cursor;
    if (!next || !/^\d{1,20}$/u.test(next.max) || !/^\d{1,20}$/u.test(next.view_at)) {
      throw new BilibiliError("bilibili_pagination_incomplete", "B 站没有返回有效的历史游标，本次没有覆盖本地快照。", 502);
    }
    const max = Number(next.max) ? String(next.max) : undefined;
    const viewAt = Number(next.view_at) ? String(next.view_at) : undefined;
    const end = !max && !viewAt;
    const key = `${max}:${viewAt}`;
    if (seenCursors.has(key)) throw new BilibiliError("bilibili_pagination_incomplete", "B 站观看历史游标重复，本次没有覆盖本地快照。", 502);
    seenCursors.add(key);
    if (seenPages.size === 1) {
      // 首页相同才接上旧游标。若有新观看，重新顺着新游标读取，不能跳过新旧记录之间的空档。
      const saved = checkpoint.history;
      if (!end && saved?.first === signature && saved.firstCursor === key && saved.ids.every(id => byId.has(id))) {
        result.push(...found);
        for (const id of saved.ids.slice(found.length)) result.push({ ...byId.get(id), sources: ["history"], folderIds: [], favoritedAt: null });
        onProgress();
        cursor = saved.cursor;
        seenPages.add(saved.last);
        seenCursors.add(`${cursor.max}:${cursor.viewAt}`);
        continue;
      }
      checkpoint.history = { first: signature, firstCursor: key, ids: [] };
    }
    result.push(...found);
    onProgress();
    if (end || (found.length && found.every(item => known.has(item.bvid) && known.get(item.bvid) === item.watchedAt))) return result;
    cursor = { max, viewAt };
    checkpoint.history.last = signature;
    checkpoint.history.ids.push(...found.map(item => item.bvid));
    checkpoint.history.cursor = cursor;
  }
}

async function readDetail(context, bvid, signal, timing) {
  const id = normalizeBvid(bvid);
  if (!id) throw new BilibiliError("invalid_request", "请输入有效的 BVID。", 400);
  const response = await apiJson(context, `${API_ORIGIN}/x/web-interface/view?bvid=${encodeURIComponent(id)}`, signal, timing);
  const item = normalizeItem(response.data, { accountId: "default", source: "manual" });
  if (!item) throw new BilibiliError("bilibili_invalid_item", "B 站没有返回这个视频的有效信息。", 502);
  return { ...item, description: text(response.data?.desc, 10_000), pages: Array.isArray(response.data?.pages) ? response.data.pages.map(pageInfo => ({ cid: pageInfo.cid, part: text(pageInfo.part, 300), durationSeconds: number(pageInfo.duration) })) : [] };
}

// 这一类之前读到过底没有；旧快照没有这一项，当时只有读全了才写，有记录就算读到过底
function completeOf(snapshot) {
  const items = snapshot?.items ?? [];
  return snapshot?.complete ?? { favorites: items.some(item => item.sources?.includes("favorite")), history: items.some(item => item.sources?.includes("history")) };
}

/** replace：整份换掉这几类（完整读取）；不在里面的只并进去。keepFolders：整份换收藏时，这几个夹的旧记录留着。complete：这次之后各类算不算读到过底 */
function mergeSnapshot(snapshot, account, folders, folderItems, history, { replace = [], keepFolders = new Set(), complete = {}, fetchedAt = new Date().toISOString() } = {}) {
  const replaceFavorites = replace.includes("favorites");
  const replaceHistory = replace.includes("history");
  // 游标接口的部分记录没有统计数和发布时间。仍在历史中的视频沿用已知字段。
  const historyIds = replaceHistory ? new Set(history.map(item => item.bvid)) : null;
  const preserved = (snapshot?.items ?? []).map(item => {
    const folderIds = replaceFavorites ? (item?.folderIds ?? []).filter(id => keepFolders.has(id)) : item?.folderIds;
    const dropFavorite = replaceFavorites && !folderIds.length;
    const sources = Array.isArray(item?.sources) ? item.sources.filter(source =>
      !(dropFavorite && source === "favorite") && !(replaceHistory && source === "history" && !historyIds.has(item.bvid))) : [];
    return {
      ...item,
      sources,
      // Folder membership is wholly owned by a favorites sync. This removes
      // stale assignments after an upstream move/removal while retaining a
      // manual/history copy of the same video.
      folderIds,
      favoritedAt: dropFavorite ? null : item?.favoritedAt,
    };
  }).filter(item => item.sources.length || item.savedAt);
  const items = mergeItems([
    ...preserved,
    ...folderItems,
    ...history,
  ]);
  return {
    schemaVersion: 1,
    platform: "bilibili",
    account,
    fetchedAt,
    folders,
    complete: { ...completeOf(snapshot), ...complete },
    items,
  };
}

function activeCooldown(cooldown) {
  if (!cooldown || cooldown.until <= Date.now()) return null;
  const when = new Date(cooldown.until).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  return { until: cooldown.until, message: `${cooldown.reason}。已保留本地记录，${when} 后可继续采集。` };
}

export function createBilibili({ dataDirectory, resolveAccountDirectory = (id) => defaultAccountDirectory(dataDirectory, id), openContext = launchContext,
  openApi = null, onAccountIdentity = null, onSnapshot = null,
  requestDelayMs = DEFAULT_REQUEST_DELAY_MS, retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS, maxRetries = MAX_REQUEST_RETRIES } = {}) {
  if (!dataDirectory) throw new TypeError("dataDirectory is required");
  const requestTiming = { retryBaseDelayMs, maxRetries };
  // 所有采集轮次共用一个间隔，覆盖 nav、收藏夹目录、各页和网络重试。
  let nextRequestAt = 0;
  const syncTiming = { ...requestTiming, async beforeRequest(signal) {
    if (!requestDelayMs) return;
    while (nextRequestAt > Date.now()) await abortableDelay(nextRequestAt - Date.now(), signal);
    nextRequestAt = Date.now() + requestDelayMs;
  } };
  const jobs = new Map();
  const operations = new Map();
  const deviceIds = new Map();
  const shutdown = new AbortController();

  const directoryFor = accountId => resolveAccountDirectory(safeId(accountId || "default"));
  // 接口会话；老账号第一次从它自己的浏览器资料里取一次 Cookie
  const openSession = openApi ?? (directory => openBilibiliSession(directory, {
    userAgent: defaultBrowserUserAgent(),
    readProfile: async profile => {
      const browser = await openContext(profile, { interactive: false });
      try { return await browser.cookies(SESSION_ORIGINS); } finally { await browser.close().catch(() => undefined); }
    },
  }));
  const readSnapshot = accountId => readJson(snapshotFile(directoryFor(accountId)));
  const notify = async (callback, value) => {
    if (typeof callback !== "function") return;
    await Promise.resolve(callback(value)).catch(() => undefined);
  };

  async function markLoggedOut(accountId, { directory = directoryFor(accountId), previous = null, signal } = {}) {
    const snapshot = previous ?? await readSnapshot(accountId);
    const account = snapshot?.account ? { ...snapshot.account, isLogin: false } : null;
    if (snapshot?.account) {
      signal?.throwIfAborted();
      // Keep fetchedAt, folders, items, savedAt and topic-facing local records
      // untouched; only the online state is changed after auth loss or a MID
      // mismatch. Registry callbacks likewise patch loggedIn only.
      await writeJson(snapshotFile(directory), { ...snapshot, account });
    }
    await notify(onAccountIdentity, { accountId: safeId(accountId || "default"), account, loggedIn: false });
    return snapshot?.account ? { ...snapshot, account } : snapshot;
  }
  const isAuthFailure = error => error?.code === "bilibili_login_required" || error?.code === "bilibili_account_mismatch";

  function queued(accountId, task) {
    const key = safeId(accountId || "default");
    const previous = operations.get(key) ?? Promise.resolve();
    const run = previous.then(task);
    const settled = run.then(() => undefined, () => undefined);
    operations.set(key, settled);
    return run.finally(() => { if (operations.get(key) === settled) operations.delete(key); });
  }

  function activeJob(accountId) {
    return [...jobs.values()].find(value => value.accountId === safeId(accountId) && BILIBILI_ACTIVE_STATES.includes(value.state));
  }

  async function status(accountId = "default") {
    const job = [...jobs.values()].findLast(value => value.accountId === safeId(accountId)) ?? null;
    // 先记录任务状态，避免把写入前读到的旧快照和刚完成的任务一起返回。
    const jobAtRead = job ? { ...job } : null;
    const snapshot = await readSnapshot(accountId);
    const cooldown = activeCooldown(snapshot?.syncState?.cooldown);
    // 页码、游标和断点里的视频 ID 仅供采集器内部使用。
    if (snapshot) delete snapshot.syncState;
    return { account: snapshot?.account ?? null, snapshot, job: jobAtRead, cooldown };
  }

  function start(accountId, type, task, initial = {}) {
    const id = randomUUID();
    const key = safeId(accountId || "default");
    const current = activeJob(key);
    if (current) throw new BilibiliError("bilibili_busy", "B 站上一个操作还没结束，请稍等。", 409);
    const controller = new AbortController();
    const job = {
      id,
      accountId: key,
      type,
      state: type === "login" ? "starting" : "starting",
      message: type === "login"
        ? (initial.interactive ? "请在打开的 B 站窗口中完成登录。" : "正在获取 B 站登录二维码…")
        : "正在读取 B 站…",
      qr: null,
      qrHint: "",
      interactive: Boolean(initial.interactive),
      ...(type === "sync" ? { full: initial.full !== false, lists: initial.lists } : {}),
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    jobs.set(id, job);
    Object.defineProperty(job, "controller", { value: controller, enumerable: false });
    const completion = Promise.resolve().then(() => task(controller.signal, job)).then(() => {
      job.qr = null;
      job.qrHint = "";
      job.state = "done";
      job.message = type === "login" ? "B 站登录成功。" : job.summary ?? "B 站同步完成。";
    }, error => {
      job.qr = null;
      job.qrHint = "";
      job.state = controller.signal.aborted ? "cancelled" : "failed";
      job.message = controller.signal.aborted && job.summary ? job.summary : error instanceof Error ? error.message : "B 站操作失败。";
      job.error = error?.code ?? "bilibili_failed";
    }).finally(() => { job.finishedAt = new Date().toISOString(); });
    Object.defineProperty(job, "promise", { value: completion, enumerable: false });
    void completion;
    return { ...job };
  }

  function startLogin(accountId = "default", { expectedMid = null, interactive = false, pollIntervalMs = 900 } = {}) {
    return start(accountId, "login", (signal, job) => queued(accountId, async () => {
      signal.throwIfAborted();
      const directory = directoryFor(accountId);
      // 主动扫码每次都出新码。旧账号的浏览器资料仅用于 openSession 迁移。
      const profile = await mkdtemp(path.join(tmpdir(), "bilibili-login-"));
      let context;
      let closing;
      const close = () => { closing ??= context?.close().catch(() => undefined); return closing; };
      try {
        context = await openContext(profile, { interactive: Boolean(interactive) });
        signal.throwIfAborted();
        signal.addEventListener("abort", close, { once: true });
        const page = await ensurePage(context, "https://passport.bilibili.com/login").catch(async (err) => {
          signal.throwIfAborted();
          const existing = context.pages?.()?.[0];
          if (existing && !(typeof existing.isClosed === "function" && existing.isClosed())) return existing;
          throw err;
        });
        job.state = "login";
        if (interactive) {
          job.message = "已在窗口中打开 B 站登录页，完成登录后这里会自动更新。";
        }
        const readLoginNav = async () => {
          if (typeof context.request?.fetch === "function") {
            try {
              const res = await context.request.fetch(`${API_ORIGIN}/x/web-interface/nav`, {
                method: "GET",
                headers: { Accept: "application/json", Referer: `${BILIBILI_ORIGIN}/` },
                maxRedirects: 0,
                maxRetries: 0,
              });
              const body = await res.json().catch(() => null);
              await res.dispose?.().catch(() => undefined);
              if (body && typeof body === "object") return body;
            } catch {
              // 导航或短暂网络波动时继续回退或等待下一轮轮询
            }
          }
          try {
            return await page.evaluate(async target => {
              const res = await fetch(target, { credentials: "include" });
              return res.json().catch(() => null);
            }, `${API_ORIGIN}/x/web-interface/nav`);
          } catch {
            // 页面在跳转（例如扫码确认后从 passport 跳回主站）时执行上下文会重建，忽略并等待下一轮检查
            return null;
          }
        };
        const deadline = Date.now() + 5 * 60_000;
        while (Date.now() < deadline) {
          signal.throwIfAborted();
          if (typeof page.isClosed === "function" && page.isClosed()) {
            throw new BilibiliError("bilibili_login_cancelled", "B 站登录窗口已关闭，未完成登录。", 409);
          }
          const response = await readLoginNav();
          const account = normalizeAccount(response, safeId(accountId));
          if (account?.isLogin === true) {
            const previous = await readSnapshot(accountId);
            if ([expectedMid, previous?.account?.mid].some(mid => mid && account.mid !== String(mid))) {
              throw new BilibiliError("bilibili_account_mismatch", "登录后识别到的 B 站账号与当前账号不一致，本次没有覆盖原资料。", 409);
            }
            const cookies = await context.cookies?.(SESSION_ORIGINS).catch(() => null);
            signal.throwIfAborted();
            if (!await saveBilibiliSession(directory, { cookies, userAgent: defaultBrowserUserAgent() })) {
              throw new BilibiliError("bilibili_login_required", "没有取得可复用的 B 站登录凭据，请重新扫码。", 409);
            }
            await writeJson(snapshotFile(directory), { ...(previous ?? { schemaVersion: 1, platform: "bilibili", folders: [], items: [], fetchedAt: null }), account });
            await notify(onAccountIdentity, { accountId: safeId(accountId), account });
            return account;
          }
          if (!interactive) {
            const qrState = await readBilibiliLoginQr(page);
            if (qrState) {
              if (qrState.qr) job.qr = qrState.qr;
              else if (qrState.expired) job.qr = null;
              if (qrState.hint) {
                job.qrHint = qrState.hint;
                job.message = qrState.hint;
              }
            }
          }
          await abortableDelay(pollIntervalMs, signal);
        }
        throw new BilibiliError("bilibili_login_timeout", "B 站登录等待超时，请完成扫码后重试。", 408);
      } finally {
        signal.removeEventListener("abort", close);
        await close();
        await rm(profile, { recursive: true, force: true, maxRetries: 3 });
      }
    }), { interactive });
  }

  // full：完整读取，读到底并整份替换；否则增量，碰到整页都见过就停、只并不删。中途停下，读到的先并进快照
  function startSync(accountId = "default", { lists = ["favorites", "history"], expectedMid = null, full = true } = {}) {
    const requested = [...new Set(Array.isArray(lists) ? lists : [])].filter(value => Object.hasOwn(BILIBILI_LISTS, value));
    if (!requested.length) throw new BilibiliError("invalid_request", "至少选择收藏夹或观看历史。", 400);
    return start(accountId, "sync", (signal, job) => queued(accountId, async () => {
      signal.throwIfAborted();
      const directory = directoryFor(accountId);
      const previous = await readSnapshot(accountId);
      const cooldown = activeCooldown(previous?.syncState?.cooldown);
      if (cooldown) throw new BilibiliError("bilibili_rate_limited", cooldown.message, 429);
      const checkpoint = previous?.syncState?.checkpoint ?? {};
      const items = previous?.items ?? [];
      const byId = new Map(items.map(item => [item.bvid, item]));
      let context = null;
      let savePartial = null;
      try {
        job.state = "syncing";
        job.message = "正在检查 B 站登录状态…";
        context = await openSession(directory);
        const account = { ...(await currentAccount(context, signal, syncTiming)), accountId: safeId(accountId || "default") };
        if ([expectedMid, previous?.account?.mid].some(mid => mid && account.mid !== String(mid))) {
          throw new BilibiliError("bilibili_account_mismatch", "当前 B 站登录账号已变化，本次没有覆盖原资料。", 409);
        }
        const before = completeOf(previous);
        const folders = requested.includes("favorites") ? await readFolders(context, account, signal, syncTiming) : previous?.folders ?? [];
        const favorites = [];
        const history = [];
        const finished = {};
        const keepFolders = new Set();
        let missing = 0;
        const report = () => { job.message = `正在读取${finished.favorites || !requested.includes("favorites") ? `观看历史，已读 ${history.length}` : `收藏夹，已读 ${favorites.length}`} 条`; };
        await mkdir(path.dirname(snapshotFile(directory)), { recursive: true, mode: 0o700 });
        const save = async (replace, fetchedAt, pause = null) => {
          const snapshot = mergeSnapshot(previous, account, folders, favorites, history, {
            replace, keepFolders, fetchedAt, complete: Object.fromEntries(requested.map(key => [key, finished[key] === true])),
          });
          if (!pause) for (const key of requested) delete checkpoint[key];
          if (pause || Object.keys(checkpoint).length) snapshot.syncState = { cooldown: pause, checkpoint };
          await writeJson(snapshotFile(directory), snapshot);
          return snapshot;
        };
        savePartial = async pause => {
          if (!pause && !history.length && !favorites.length) return;
          // 只合并已读记录，不提前删除旧记录，也不更新上次成功时间。
          for (const key of requested) if (before[key] && !(key === "history" ? history.length : favorites.length)) finished[key] = true;
          const snapshot = await save([], previous?.fetchedAt ?? null, pause);
          if (!pause) job.summary = "已停止，读到的已存好。";
          await notify(onSnapshot, { accountId: safeId(accountId), account, snapshot, directory, reason: "sync" });
        };
        if (requested.includes("favorites")) {
          const knownByFolder = new Map();
          if (!full && before.favorites) {
            for (const item of items) for (const id of item.folderIds ?? []) {
              if (!knownByFolder.has(id)) knownByFolder.set(id, new Set());
              knownByFolder.get(id).add(item.bvid);
            }
          }
          checkpoint.favorites ??= {};
          for (const folder of folders) {
            const read = await readFolderItems(context, account, folder, signal, {
              result: favorites, onProgress: report, timing: syncTiming, known: knownByFolder.get(folder.id), checkpoint: checkpoint.favorites, byId,
            });
            missing += read.missing;
            // 空页收尾又对不上数量，分不清是真失效还是 B 站临时没给，旧记录先不删
            if (read.missing && read.emptyEnd) keepFolders.add(folder.id);
          }
          finished.favorites = true;
        }
        if (requested.includes("history")) {
          await readHistory(context, account, signal, {
            result: history, onProgress: report, timing: syncTiming, checkpoint, byId,
            known: new Map(full || !before.history ? [] : items.filter(item => item.sources?.includes("history")).map(item => [item.bvid, item.watchedAt])),
          });
          finished.history = true;
        }
        signal.throwIfAborted();
        savePartial = null;
        const snapshot = await save(full ? requested : [], new Date().toISOString());
        const read = { favorites: ["收藏夹", "favorite"], history: ["观看历史", "history"] };
        job.summary = `${full ? "读完了" : "增量读完"}：${["history", "favorites"].filter(key => requested.includes(key)).map(key => {
          const own = snapshot.items.filter(item => item.sources.includes(read[key][1]));
          const old = new Set(items.filter(item => item.sources?.includes(read[key][1])).map(item => item.bvid));
          return full ? `${read[key][0]} ${own.length} 条` : `${read[key][0]}新增 ${own.filter(item => !old.has(item.bvid)).length} 条`;
        }).join("、")}${missing ? `，收藏夹另有 ${missing} 条 B 站没有返回详情` : ""}`;
        await notify(onAccountIdentity, { accountId: safeId(accountId), account, lastSyncedAt: snapshot.fetchedAt });
        await notify(onSnapshot, { accountId: safeId(accountId), account, snapshot, directory, reason: "sync" });
        return snapshot;
      } catch (error) {
        if (error?.code === "bilibili_rate_limited") {
          const step = Math.min((previous?.syncState?.cooldown?.step ?? -1) + 1, COOLDOWN_MINUTES.length - 1);
          const pause = { step, until: Date.now() + COOLDOWN_MINUTES[step] * 60_000, reason: error.message };
          if (savePartial) await savePartial(pause);
          else {
            // 在核对登录状态或获取目录时已经被拦截，没有新记录。
            await mkdir(directory, { recursive: true, mode: 0o700 });
            const snapshot = previous ?? { schemaVersion: 1, platform: "bilibili", account: null, fetchedAt: null, items: [], folders: [] };
            await writeJson(snapshotFile(directory), { ...snapshot, syncState: { cooldown: pause, checkpoint } });
          }
          error.message = activeCooldown(pause).message;
        } else if (signal.aborted) await savePartial?.().catch(() => undefined);
        if (isAuthFailure(error)) await markLoggedOut(accountId, { directory, signal }).catch(() => undefined);
        throw error;
      } finally {
        await context?.close().catch(() => undefined);
      }
    }), { full, lists: requested });
  }

  async function withContext(accountId, signal, task) {
    const directory = directoryFor(accountId);
    signal.throwIfAborted();
    let context = null;
    let closing;
    const close = () => { closing ??= Promise.resolve(context?.close()).catch(() => undefined); return closing; };
    try {
      context = await openSession(directory);
      signal.addEventListener("abort", close, { once: true });
      signal.throwIfAborted();
      return await task(context);
    } catch (error) {
      signal.throwIfAborted();
      if (isAuthFailure(error)) await markLoggedOut(accountId, { directory, signal }).catch(() => undefined);
      throw error;
    } finally {
      signal.removeEventListener("abort", close);
      await close();
    }
  }

  function verifyMid(actual, expected) {
    if (expected && actual !== String(expected)) {
      throw new BilibiliError("bilibili_account_mismatch", "当前 B 站登录账号与所选账号不一致。", 409);
    }
  }

  function online(accountId, signal, task) {
    const requestSignal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
    return queued(accountId, () => withContext(accountId, requestSignal, context => task(context, requestSignal))).catch(error => {
      if (error?.name === "TimeoutError") throw new BilibiliError("bilibili_timeout", "B 站请求超时，请稍后重试。", 504);
      throw error;
    });
  }

  function getDetail(accountId = "default", bvid, { signal, expectedMid = null } = {}) {
    return online(accountId, signal, async (context, requestSignal) => {
      const account = await currentAccount(context, requestSignal, requestTiming);
      verifyMid(account.mid, expectedMid);
      const detail = await readDetail(context, bvid, requestSignal, requestTiming);
      return { ...detail, accountId: safeId(accountId || "default"), account };
    });
  }

  function runProtocol(accountId, operation, { signal, expectedMid, write, history }) {
    return online(accountId, signal, async (context, requestSignal) => {
      const snapshot = history || !expectedMid ? await readSnapshot(accountId) : null;
      const cooldown = history && activeCooldown(snapshot?.syncState?.cooldown);
      if (cooldown) throw new BilibiliError("bilibili_rate_limited", cooldown.message, 429);
      const session = await openBilibiliProtocol(context, { signal: requestSignal });
      const linkedMid = expectedMid ?? snapshot?.account?.mid;
      if (write && !linkedMid) throw new BilibiliError("bilibili_login_required", "请先在「账号与采集」里登录并绑定当前 B 站账号。", 409);
      verifyMid(session.mid, linkedMid);
      if (write && !deviceIds.has(accountId)) deviceIds.set(accountId, randomUUID());
      const data = await operation({ ...session, deviceId: deviceIds.get(accountId) });
      return { accountId, data };
    });
  }

  async function save(accountId = "default", raw) {
    const directory = directoryFor(accountId);
    const item = normalizeItem(raw, { accountId, source: "manual" });
    if (!item) throw new BilibiliError("invalid_request", "请输入可识别的 B 站视频或 BVID。", 400);
    return queued(accountId, async () => {
      const current = await readSnapshot(accountId);
      const now = new Date().toISOString();
      const snapshot = { ...(current ?? { schemaVersion: 1, platform: "bilibili", folders: [] }), account: current?.account ?? null, fetchedAt: now, items: mergeItems([...(current?.items ?? []), { ...item, savedAt: now }]) };
      await mkdir(path.dirname(snapshotFile(directory)), { recursive: true, mode: 0o700 });
      await writeJson(snapshotFile(directory), snapshot);
      await notify(onSnapshot, { accountId: safeId(accountId), account: snapshot.account, snapshot, directory, reason: "manual" });
      return snapshot.items.find(row => row.key === item.key) ?? item;
    });
  }

  async function logout(accountId = "default") {
    const active = activeJob(accountId);
    if (active) throw new BilibiliError("bilibili_busy", "B 站上一个操作还没结束，请稍等。", 409);
    const directory = directoryFor(accountId);
    const profile = profileDirectory(directory);
    // Keep the local snapshot and account association. Removing this directory only logs the
    // platform account out and lets the next login prove a new mid before replacing it.
    return queued(accountId, async () => {
      await rm(profile, { recursive: true, force: true });
      await clearBilibiliSession(directory);
      deviceIds.delete(accountId);
      const previous = await readSnapshot(accountId);
      if (previous?.account) {
        await writeJson(snapshotFile(directory), { ...previous, account: { ...previous.account, isLogin: false } });
      }
      await notify(onAccountIdentity, { accountId: safeId(accountId), account: previous?.account ? { ...previous.account, isLogin: false } : null, loggedIn: false });
      return { ok: true };
    });
  }

  async function close() {
    shutdown.abort();
    const active = [...jobs.values()].filter(value => BILIBILI_ACTIVE_STATES.includes(value.state));
    for (const job of active) job.controller?.abort?.();
    await Promise.allSettled(active.map(job => job.promise ?? Promise.resolve()));
    await Promise.allSettled([...operations.values()]);
  }

  async function cancelActiveLogin(accountId = "default") {
    const current = activeJob(accountId);
    if (!current || current.type !== "login") return false;
    current.controller?.abort?.();
    await (current.promise ?? Promise.resolve()).catch(() => undefined);
    return true;
  }

  return {
    status,
    startLogin,
    startSync,
    cancelActiveLogin,
    cancel(jobId, accountId = null) {
      const job = jobId ? jobs.get(jobId) : activeJob(accountId || "default");
      if (!job) return false;
      if (accountId !== null && job.accountId !== safeId(accountId || "default")) throw new BilibiliError("bilibili_account_mismatch", "不能取消其他 B 站账号的任务。", 409);
      if (!BILIBILI_ACTIVE_STATES.includes(job.state)) return false;
      job.controller?.abort?.();
      return true;
    },
    jobs,
    busy: accountId => operations.has(safeId(accountId || "default")) || Boolean(activeJob(accountId)),
    close,
    getDetail,
    runProtocol,
    save,
    logout,
    readSnapshot,
  };
}

export const bilibiliAccountDirectory = defaultAccountDirectory;

