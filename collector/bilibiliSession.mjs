import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { request as playwrightRequest } from "playwright-core";
import { BilibiliError } from "./bilibiliProtocol.mjs";
import { renameRetrying } from "./renameRetrying.mjs";

// B 站的登录资料：扫码登录后把 bilibili.com 的 Cookie 存在账号自己的目录里（只有本人可读，不上传），
// 之后采集和在线功能都直接发请求，不再开浏览器。和快手、小黑盒的做法一样。

const SESSION_FILE = "session.json";
const loginRequired = () => new BilibiliError("bilibili_login_required", "B 站账号还没有登录，请先登录后重试。", 409);

/** 只留 bilibili.com 的、没过期的 Cookie；没有 SESSDATA 就不算登录资料 */
export function bilibiliCookies(cookies, now = Date.now()) {
  const kept = (Array.isArray(cookies) ? cookies : []).filter((cookie) => typeof cookie?.name === "string" && typeof cookie.value === "string"
    && /^\.?([\w-]+\.)*bilibili\.com$/u.test(cookie.domain ?? "")
    && !(Number(cookie.expires) > 0 && Number(cookie.expires) * 1000 <= now))
    .map(({ name, value, domain, path: cookiePath = "/", expires = -1, httpOnly = false, secure = true, sameSite = "Lax" }) => ({ name, value, domain, path: cookiePath, expires, httpOnly, secure, sameSite }));
  return kept.some((cookie) => cookie.name === "SESSDATA" && cookie.value) ? kept : [];
}

async function writeSession(directory, cookies, userAgent) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, SESSION_FILE);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, userAgent, cookies }), { mode: 0o600, flag: "wx" });
    await renameRetrying(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function saveBilibiliSession(directory, { cookies, userAgent }) {
  const kept = bilibiliCookies(cookies);
  if (!kept.length) return false;
  await writeSession(directory, kept, userAgent);
  return true;
}

export const clearBilibiliSession = (directory) => rm(path.join(directory, SESSION_FILE), { force: true });

async function loadSession(directory) {
  try {
    const saved = JSON.parse(await readFile(path.join(directory, SESSION_FILE), "utf8"));
    const cookies = saved?.version === 1 ? bilibiliCookies(saved.cookies) : [];
    if (!cookies.length) throw loginRequired();
    return { userAgent: saved.userAgent, cookies };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw loginRequired();
  }
}

/**
 * 打开一个账号的接口会话：{ request, cookies, close }，和浏览器上下文里用到的那几样同名。
 * 老账号只有浏览器资料：第一次用 readProfile 取一次 Cookie 存下来，以后就不用浏览器了。
 */
export async function openBilibiliSession(directory, { readProfile, userAgent, requestFactory = playwrightRequest }) {
  let session = await loadSession(directory);
  const profile = path.join(directory, "browser-profile");
  if (!session && await lstat(profile).then(info => info.isDirectory(), () => false)) {
    const cookies = await readProfile(profile);
    if (await saveBilibiliSession(directory, { cookies, userAgent })) session = await loadSession(directory);
  }
  if (!session) throw loginRequired();
  const context = await requestFactory.newContext({ userAgent: session.userAgent || userAgent, storageState: { cookies: session.cookies, origins: [] } });
  const before = JSON.stringify(session.cookies);
  const current = async () => bilibiliCookies((await context.storageState()).cookies);
  return {
    request: context,
    cookies: async url => {
      const cookies = await current();
      if (!url) return cookies;
      const { hostname, pathname } = new URL(url);
      return cookies.filter(cookie =>
        (cookie.domain === hostname || (cookie.domain.startsWith(".") && (cookie.domain.slice(1) === hostname || hostname.endsWith(cookie.domain)))) &&
        (pathname === cookie.path || pathname.startsWith(cookie.path.replace(/\/$/u, "") + "/")));
    },
    close: async () => {
      try {
        const cookies = await current();
        // 空列表也要写回，避免恢复已失效的旧浏览器会话。
        if (JSON.stringify(cookies) !== before) await writeSession(directory, cookies, session.userAgent || userAgent);
      } finally { await context.dispose(); }
    },
  };
}
