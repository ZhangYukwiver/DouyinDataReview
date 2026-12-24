import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { renameRetrying } from "./renameRetrying.mjs";

export const HEYBOX_ROUTE_PREFIX = "/v1/heybox";
const API = "https://api.xiaoheihe.cn";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
const ALPHABET = "AB45STUVWZEFGJ6CH01D237IXYPQRKLMN89";
const PAGE_SIZE = 30;
const MAX_PAGES = 1000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const LISTS = ["history", "favorites"];
const MAX_AUTHORS = 300;
const ACTIVE_STATES = new Set(["starting", "login", "syncing"]);
const ID_PATTERN = /^\d{1,20}$/u;

export class HeyboxError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const md5 = value => createHash("md5").update(value).digest("hex");
const encode = (value, alphabet) => [...value].map(char => alphabet[char.charCodeAt(0) % alphabet.length]).join("");
// GF(2^8) 乘法；小黑盒的矩阵系数是 17、20、6、3，不是标准 AES 那组
const multiply = (value, factor) => {
  let result = 0;
  for (let base = value; factor; factor >>= 1, base = base & 0x80 ? ((base << 1) ^ 0x1b) & 0xff : base << 1) if (factor & 1) result ^= base;
  return result;
};

/** 网页端请求签名：路径、时间和随机串映射后交错取 20 位，再由 MD5 推出 5 位前缀和两位校验 */
export function signHeybox(pathname, time, nonce) {
  const route = `/${pathname.split("/").filter(Boolean).join("/")}/`;
  const parts = [encode(String(time + 1), ALPHABET.slice(0, -2)), encode(route, ALPHABET), encode(nonce, ALPHABET)];
  let mixed = "";
  for (let index = 0; index < 20; index += 1) for (const part of parts) mixed += part[index] ?? "";
  const digest = md5(mixed.slice(0, 20));
  const tail = [...digest.slice(-6)].map(char => char.charCodeAt(0));
  const head = tail.slice(0, 4);
  const columns = head.map((_, row) => head.reduce((sum, value, column) => sum ^ multiply(value, [17, 20, 6, 3][(column - row + 4) % 4]), 0));
  const checksum = [...columns, ...tail.slice(4)].reduce((sum, value) => sum + value, 0) % 100;
  return encode(digest.slice(0, 5), ALPHABET.slice(0, -4)) + String(checksum).padStart(2, "0");
}

const text = value => typeof value === "string" && value.trim() ? value.trim() : typeof value === "number" ? String(value) : null;
const count = value => Number.isFinite(Number(value)) && value !== null && value !== "" ? Number(value) : null;
const iso = seconds => Number(seconds) > 0 ? new Date(Number(seconds) * 1000).toISOString() : null;
const image = value => {
  const url = text(value)?.replace(/^\/\//u, "https://").replace(/^http:/u, "https:");
  return url?.startsWith("https://") ? url : null;
};

function postOf(link) {
  const id = text(link?.linkid);
  if (!id || !ID_PATTERN.test(id)) return null;
  return {
    contentId: id,
    title: text(link.title) ?? "",
    body: text(link.description),
    author: text(link.user?.username),
    authorId: text(link.user?.userid ?? link.userid),
    coverUrl: image(link.image ?? link.imgs?.[0] ?? link.thumbs?.[0]),
    mediaType: Number(link.has_video) === 1 ? "video" : "image",
    url: `https://www.xiaoheihe.cn/app/bbs/link/${id}`,
    // 浏览历史的接口只给所在社区（extra_tag），作者另外补，见 fillAuthors
    topics: [...new Set([...(Array.isArray(link.topics) ? link.topics : []).map(topic => text(topic?.name)), text(link.extra_tag)].filter(Boolean))],
    // create_at 是帖子的发布时间；小黑盒不给收藏时间
    publishedAt: iso(link.create_at),
    stats: link.up === undefined && link.comment_num === undefined ? null : { likeCount: count(link.link_award_num ?? link.up), commentCount: count(link.comment_num) },
  };
}

export function historyItem(row) {
  const post = row?.type === "link" ? postOf(row.content) : null;
  return post && iso(row.timestamp) ? { ...post, occurredAt: iso(row.timestamp) } : null;
}

export function favoriteItem(row) {
  const post = postOf(row?.link);
  return post ? { ...post, deleted: Number(row.is_deleted) === 1 } : null;
}

/** 历史按帖子合并，同一帖留最近一次浏览；服务器不再返回的旧记录照样留着，补过的作者也留着（历史接口不给） */
export function mergeHistory(current, incoming) {
  const byId = new Map(current.map(item => [item.contentId, item]));
  for (const item of incoming) {
    const old = byId.get(item.contentId);
    if (!old || old.occurredAt <= item.occurredAt) byId.set(item.contentId, { ...item, ...(old && !item.author ? { author: old.author, authorId: old.authorId, ...(old.noAuthor ? { noAuthor: true } : {}) } : {}) });
  }
  return [...byId.values()].sort((left, right) => right.occurredAt.localeCompare(left.occurredAt) || left.contentId.localeCompare(right.contentId));
}

async function readJson(file) {
  return readFile(file, "utf8").then(JSON.parse).catch(error => {
    if (error?.code === "ENOENT") return null;
    throw error instanceof SyntaxError ? new HeyboxError("heybox_data_broken", `小黑盒本地文件读不出来：${path.basename(file)}`, 500) : error;
  });
}

async function writeJson(file, value, signal) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, signal });
    signal?.throwIfAborted();
    await renameRetrying(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

const pause = (milliseconds, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, milliseconds);
  signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

/**
 * 小黑盒：扫码登录、读浏览历史和收藏。一次只登录一个账号，快照按账号编号分开存，
 * 换号扫码不会动旧号已读到的记录。只调读取接口；帖子详情会往本人的浏览历史里写一条，这里不碰。
 */
export function createHeybox({ dataDirectory, fetch: request = fetch, pageDelayMs = 900, pollDelayMs = 2500, authorDelayMs = 500 }) {
  const root = path.join(dataDirectory, "heybox");
  const sessionFile = path.join(root, "session.json");
  const snapshotFile = id => path.join(root, "snapshots", `${id}.json`);
  let job = null;
  let controller = null;
  let running = Promise.resolve();

  async function call(session, pathname, query = {}, signal) {
    const time = Math.floor(Date.now() / 1000);
    const nonce = md5(randomBytes(16)).toUpperCase();
    const params = new URLSearchParams({
      ...query, os_type: "web", app: query.app ?? "heybox", x_app: "heybox_website", client_type: "web", x_client_type: "web",
      x_os_type: "Windows", device_info: "Chrome", version: "999.0.4", web_version: "3.0",
      device_id: session.deviceId, heybox_id: session.cookies.heybox_id ?? "",
      hkey: signHeybox(pathname, time, nonce), _time: String(time), nonce,
    });
    const cookie = Object.entries(session.cookies).map(entry => entry.join("=")).join("; ");
    const timeout = AbortSignal.timeout(20_000);
    let response;
    try {
      response = await request(`${API}${pathname}?${params}`, {
        redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { Origin: "https://www.xiaoheihe.cn", Referer: "https://www.xiaoheihe.cn/", "User-Agent": USER_AGENT, ...(cookie ? { Cookie: cookie } : {}) },
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new HeyboxError("heybox_unreachable", "连不上小黑盒，请检查网络后重试。", 502);
    }
    for (const line of response.headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      if (at > 0 && pair.slice(at + 1)) session.cookies[pair.slice(0, at).trim()] = pair.slice(at + 1);
    }
    const body = await response.json().catch(error => {
      if (signal?.aborted) throw error;
      return null;
    });
    if (response.status === 429 || response.status === 403) throw new HeyboxError("heybox_restricted", "小黑盒限制了本次读取，请稍后再试。", response.status);
    if (body?.status === "ok") return body;
    if (["login", "relogin", "lack_token"].includes(body?.status)) throw new HeyboxError("heybox_login_required", "小黑盒登录失效了，请重新扫码。", 401);
    if (body?.status === "show_captcha") throw new HeyboxError("heybox_captcha", "小黑盒要求人机验证，先停下了。过一会儿再试，或在小黑盒 App 里正常用一会儿。", 429);
    throw new HeyboxError("heybox_rejected", `小黑盒没有返回数据${text(body?.msg) ? `：${text(body.msg).slice(0, 80)}` : `（${response.status}）`}。`, 502);
  }

  const loadSession = async () => {
    const value = await readJson(sessionFile);
    return value && ID_PATTERN.test(value.account?.id ?? "") && value.cookies?.pkey ? value : null;
  };
  // 快照文件坏了就报错停下，不当成空的覆盖掉
  const loadSnapshot = async id => {
    const value = await readJson(snapshotFile(id));
    if (value === null) return null;
    if (value.schemaVersion !== 1 || !Array.isArray(value.history) || !Array.isArray(value.favorites)) throw new HeyboxError("heybox_data_broken", "小黑盒本地记录的格式不对，没有覆盖它。", 500);
    return value;
  };

  async function login(current, signal) {
    const session = { deviceId: randomBytes(16).toString("hex"), cookies: {} };
    const deadline = Date.now() + LOGIN_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const created = await call(session, "/account/get_qrcode_url/", { app: "web" }, signal);
      const url = text(created.result?.qr_url);
      const qr = url ? new URL(url).searchParams.get("qr") : null;
      if (!qr) throw new HeyboxError("heybox_rejected", "没拿到小黑盒登录二维码，请重试。", 502);
      Object.assign(current, { state: "login", qr: url, message: "打开小黑盒 App 扫码登录" });
      const expires = Date.now() + Math.max(20, (Number(created.result.expire) || 120) - 5) * 1000;
      while (Date.now() < Math.min(expires, deadline)) {
        await pause(pollDelayMs, signal);
        const { result } = await call(session, "/account/qr_state/", { app: "web", qr }, signal);
        const state = text(result?.error);
        if (state === "ready") current.message = "已扫码，请在手机上确认";
        else if (state === "ok") {
          const id = text(result.heyboxid ?? result.heybox_id ?? session.cookies.heybox_id ?? session.cookies.user_heybox_id);
          const key = text(result.pkey ?? session.cookies.pkey ?? session.cookies.user_pkey);
          if (!id || !ID_PATTERN.test(id) || !key) throw new HeyboxError("heybox_rejected", "扫码成功了，但小黑盒没给登录资料，请重试。", 502);
          Object.assign(session.cookies, { heybox_id: id, user_heybox_id: id, pkey: key, user_pkey: key });
          session.account = { id, name: text(result.nickname) ?? text(result.profile?.nickname), avatar: image(result.avatar ?? result.profile?.avatar) };
          signal.throwIfAborted();
          current.qr = null;
          return session;
        } else if (state !== "wait") break; // 过期或作废：换一张
      }
    }
    throw new HeyboxError("heybox_login_timeout", "等了 10 分钟没有扫码，登录已取消。", 408);
  }

  async function pages(current, label, read, onPage, signal) {
    const items = [];
    let offset = 0;
    for (let page = 0; ; page += 1) {
      // 到了页数上限说明没读完，报错，别当成读全了
      if (page >= MAX_PAGES) throw new HeyboxError("heybox_too_many", `${label}超过 ${MAX_PAGES * PAGE_SIZE} 条，没有读完。`, 502);
      if (page) await pause(pageDelayMs, signal);
      const { rows, more } = await read(offset);
      if (!Array.isArray(rows)) throw new HeyboxError("heybox_rejected", `小黑盒返回的${label}格式变了。`, 502);
      offset += rows.length;
      const stop = onPage(rows, items);
      current.message = `正在读取${label}，已读 ${items.length} 条`;
      if (!rows.length || !more || stop) return items;
    }
  }

  /**
   * 浏览历史没有作者：收藏里有的直接用，其余逐条问 link/author_info（网页上作者小卡片用的，只回作者，不往浏览历史里写）。
   * 一次最多补 MAX_AUTHORS 条，剩下的下次接着补；帖子没了问不到的记下不再问。要验证或连不上就停，不影响这次读取。
   */
  async function fillAuthors(current, session, next, signal) {
    const known = new Map(next.favorites.filter(item => item.author).map(item => [item.contentId, item]));
    for (const item of next.history) {
      const favorite = item.author ? null : known.get(item.contentId);
      if (favorite) Object.assign(item, { author: favorite.author, authorId: favorite.authorId });
    }
    const pending = next.history.filter(item => !item.author && !item.noAuthor).slice(0, MAX_AUTHORS);
    // 连着几条都被拒多半是被限制了，不能都当成帖子没了：停下，这几条下次再问
    let refused = [];
    const settle = () => { for (const item of refused) item.noAuthor = true; refused = []; };
    for (const [index, item] of pending.entries()) {
      if (index) await pause(authorDelayMs, signal);
      current.message = `正在补浏览历史的作者，${index + 1} / ${pending.length}`;
      try {
        const { result } = await call(session, "/bbs/app/link/author_info", { link_id: item.contentId }, signal);
        const author = text(result?.author_info?.username);
        if (author) Object.assign(item, { author, authorId: text(result.author_info.userid) });
        else item.noAuthor = true;
        settle();
      } catch (error) {
        if (signal.aborted || error.code === "heybox_login_required") throw error;
        if (error.code !== "heybox_rejected") return;
        refused.push(item);
        if (refused.length >= 3) return;
      }
    }
    settle();
  }

  // full：完整读取，浏览历史从头翻到底；否则增量，碰到整页都没变就停。lists 里没有的那类不动
  async function sync(current, session, signal, { full, lists = LISTS } = {}) {
    const { id } = session.account;
    current.message = "正在核对登录";
    const { result: who } = await call(session, "/account/restore_login", {}, signal);
    if (text(who?.account_detail?.userid ?? who?.profile?.heybox_id) !== id) throw new HeyboxError("heybox_login_required", "小黑盒登录失效了，请重新扫码。", 401);
    const key = text(who.pkey);
    if (key) Object.assign(session.cookies, { pkey: key, user_pkey: key });
    session.account = { id, name: text(who.account_detail?.username) ?? session.account.name, avatar: image(who.account_detail?.avatar) ?? session.account.avatar };
    await writeJson(sessionFile, session, signal);
    signal.throwIfAborted();
    Object.assign(current, { verified: true, state: "syncing", message: "正在读取小黑盒记录" });

    const previous = await loadSnapshot(id) ?? { schemaVersion: 1, history: [], favorites: [], historyComplete: false, fetchedAt: null };
    const next = { ...previous, account: session.account };
    const known = new Map(previous.history.map(item => [item.contentId, item.occurredAt]));
    const history = [];
    if (lists.includes("history")) try {
      await pages(current, "浏览历史", async offset => {
        const { result } = await call(session, "/bbs/app/profile/history/visit", { type: "all", offset, limit: PAGE_SIZE, dw: 636 }, signal);
        return { rows: result?.history_visit, more: true };
      }, (rows, items) => {
        const found = rows.map(historyItem).filter(Boolean);
        items.push(...found);
        history.push(...found);
        // 之前完整读过一遍：遇到整页都没变就不用再往后翻
        return !full && previous.historyComplete && found.length > 0 && found.every(item => known.get(item.contentId) === item.occurredAt);
      }, signal);
      next.historyComplete = true;
    } catch (error) {
      // 半路断了：读到的先存下，但下次要从头翻到底，免得中间留个缺口
      if (history.length) await writeJson(snapshotFile(id), { ...next, history: mergeHistory(previous.history, history), historyComplete: false });
      throw error;
    }
    next.history = mergeHistory(previous.history, history);
    await writeJson(snapshotFile(id), next);

    if (lists.includes("favorites")) {
      const byId = new Map(previous.favorites.map(item => [item.contentId, item]));
      const favorites = await pages(current, "收藏", async offset => {
        const { result } = await call(session, "/bbs/app/profile/fav/folder/v2/links", { enable_new_style_collect: 1, dw: 604, no_more: "false", offset, limit: PAGE_SIZE }, signal);
        const more = Number(result?.has_next) === 1;
        if (![0, 1, "0", "1", false, true].includes(result?.has_next) || (more && result?.links?.length === 0)) {
          throw new HeyboxError("heybox_pagination_incomplete", "小黑盒收藏分页异常，没有读完，已保留原收藏。", 502);
        }
        return { rows: result?.links, more };
      }, (rows, items) => {
        const found = rows.map(favoriteItem).filter(Boolean);
        if (!found.length && rows.some(row => Number(row?.is_deleted) !== 1)) {
          throw new HeyboxError("heybox_pagination_incomplete", "无法识别小黑盒收藏，已保留原收藏。", 502);
        }
        items.push(...found);
        return full === false && found.length > 0 && found.every(item => byId.has(item.contentId));
      }, signal);
      // 旧客户端没有 full，沿用读全后替换收藏的约定。
      const merged = new Map(favorites.map(item => [item.contentId, item]));
      if (full === false) for (const [id, item] of byId) if (!merged.has(id)) merged.set(id, item);
      next.favorites = [...merged.values()];
    }
    next.fetchedAt = new Date().toISOString();
    await writeJson(snapshotFile(id), next);
    if (lists.includes("history")) {
      // 完整读取时把上次没问到的也再问一遍
      if (full) for (const item of next.history) delete item.noAuthor;
      try { await fillAuthors(current, session, next, signal); } finally { await writeJson(snapshotFile(id), next); }
    }
    const labels = { history: "浏览历史", favorites: "收藏" };
    const added = key => { const old = new Set(previous[key].map(item => item.contentId)); return next[key].filter(item => !old.has(item.contentId)).length; };
    current.message = `${full ? "读完了" : "增量读完"}：${LISTS.filter(key => lists.includes(key)).map(key => full ? `${labels[key]} ${next[key].length} 条` : `${labels[key]}新增 ${added(key)} 条`).join("、")}`;
  }

  function start(type, { full, lists = LISTS } = {}) {
    if (job && ACTIVE_STATES.has(job.state)) throw new HeyboxError("heybox_busy", "小黑盒正在登录或读取，请等它结束。", 409);
    const current = { id: randomUUID(), type, full, verified: false, state: "starting", message: "正在准备", qr: null, error: null, startedAt: new Date().toISOString(), finishedAt: null };
    const own = new AbortController();
    job = current;
    controller = own;
    // 取消后旧任务可能还在收尾，新任务排在它后面
    running = running.then(async () => {
      try {
        own.signal.throwIfAborted();
        let session = type === "login" ? await login(current, own.signal) : await loadSession();
        if (!session) throw new HeyboxError("heybox_login_required", "还没登录小黑盒。", 401);
        await sync(current, session, own.signal, { full, lists });
        own.signal.throwIfAborted();
        current.state = "done";
      } catch (error) {
        if (own.signal.aborted) {
          Object.assign(current, { state: "cancelled", message: type === "sync" || current.verified ? "已停止采集。" : "已取消登录。" });
          return;
        }
        // 登录被服务器作废：清掉登录资料，读到的记录留着
        if (error.code === "heybox_login_required" && (type === "sync" || current.verified)) await rm(sessionFile, { force: true }).catch(() => undefined);
        if (!(error instanceof HeyboxError)) console.warn("[heybox]", error);
        Object.assign(current, { state: "failed", error: error.code ?? "heybox_failed", message: error instanceof HeyboxError ? error.message : "小黑盒读取中断，请稍后重试。" });
      } finally {
        current.qr = null;
        current.finishedAt ??= new Date().toISOString();
      }
    });
    return { ...current };
  }

  async function cancel(jobId, loginOnly = false) {
    if (!job || !ACTIVE_STATES.has(job.state) || (jobId && job.id !== jobId)) return false;
    if (loginOnly && (job.type !== "login" || job.verified)) return false;
    controller.abort();
    await running;
    return true;
  }

  // 登录资料没了也要能看本机已读到的：退回最近更新的那份快照
  async function currentSnapshot(session) {
    if (session) return loadSnapshot(session.account.id);
    const all = await snapshots();
    return all.sort((left, right) => String(right.fetchedAt ?? "").localeCompare(String(left.fetchedAt ?? "")))[0] ?? null;
  }

  async function snapshotIds() {
    const names = await readdir(path.join(root, "snapshots")).catch(() => []);
    return names.map(name => /^(\d{1,20})\.json$/u.exec(name)?.[1]).filter(Boolean).sort();
  }

  async function snapshots() {
    const list = [];
    for (const id of await snapshotIds()) {
      const value = await loadSnapshot(id).catch(() => null);
      if (value) list.push({ ...value, account: value.account ?? { id, name: null, avatar: null } });
    }
    return list;
  }

  async function status() {
    const session = await loadSession();
    const snapshot = await currentSnapshot(session);
    return {
      account: session?.account ?? null, job: job ? { ...job } : null,
      snapshot: snapshot ? { account: snapshot.account, fetchedAt: snapshot.fetchedAt, history: snapshot.history, favorites: snapshot.favorites } : null,
    };
  }

  /** 账号目录里的那一组：和别的平台一个形状，最多一个号 */
  async function accounts() {
    const account = (await loadSession().catch(() => null))?.account;
    if (!account) return { platform: "heybox", activeId: null, accounts: [] };
    const fetchedAt = (await loadSnapshot(account.id).catch(() => null))?.fetchedAt ?? null;
    return { platform: "heybox", activeId: account.id, accounts: [{
      id: account.id, platform: "heybox", uid: account.id, nickname: account.name, avatar: account.avatar, note: null, loggedIn: true, lastSyncedAt: fetchedAt,
    }] };
  }

  async function handle({ method, pathname, loopback, body = null }) {
    if (pathname !== HEYBOX_ROUTE_PREFIX && !pathname.startsWith(`${HEYBOX_ROUTE_PREFIX}/`)) return null;
    const route = `${method} ${pathname.slice(HEYBOX_ROUTE_PREFIX.length)}`;
    if (!loopback) return { status: 403, body: { error: "loopback_only", message: "小黑盒账号只能在当前电脑管理。" } };
    try {
      if (route === "GET ") return { status: 200, body: await status() };
      if (route === "GET /job") return { status: 200, body: { job: job ? { ...job } : null } };
      if (route === "POST /login" || route === "POST /sync") {
        const lists = body?.lists === undefined ? LISTS : LISTS.filter(key => Array.isArray(body.lists) && body.lists.includes(key));
        if (!lists.length) throw new HeyboxError("invalid_request", "至少选浏览历史或收藏中的一类。", 400);
        return { status: 202, body: { job: start(route === "POST /login" ? "login" : "sync", { full: body?.full, lists }) } };
      }
      if (route === "POST /cancel") return { status: 200, body: { ok: await cancel(body?.jobId, body?.loginOnly === true) } };
      if (route === "POST /logout") { await cancel(); await rm(sessionFile, { force: true }); job = null; return { status: 200, body: { ok: true } }; }
      return { status: 404, body: { error: "not_found" } };
    } catch (error) {
      const known = error instanceof HeyboxError;
      if (!known) console.warn("[heybox]", error);
      return { status: known ? error.status : 500, body: { error: known ? error.code : "heybox_failed", message: known ? error.message : "小黑盒操作失败，请稍后重试。" } };
    }
  }

  return {
    handle, cancel, status, accounts, start, snapshots, idle: () => running,
    sourceFiles: async () => (await snapshotIds()).map(id => ({ platform: "heybox", accountId: id, file: snapshotFile(id) })),
  };
}
