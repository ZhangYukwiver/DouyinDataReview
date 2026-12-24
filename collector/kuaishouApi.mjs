import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, request as playwrightRequest } from "playwright-core";
import { renameRetrying } from "./renameRetrying.mjs";

export const KUAISHOU_ORIGIN = "https://www.kuaishou.com";
export const KUAISHOU_GRAPHQL_URL = `${KUAISHOU_ORIGIN}/graphql`;
export const KUAISHOU_LIVE_ORIGIN = "https://live.kuaishou.com";
export const KUAISHOU_CREATOR_ORIGIN = "https://cp.kuaishou.com";
export const KUAISHOU_MOBILE_ORIGIN = "https://m.gifshow.com";

export const DEFAULT_KUAISHOU_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

const SESSION_FILE = "session.json";
const MAX_BYTES = 24 * 1024 * 1024;
const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60_000;

const ALLOWED_COOKIE_SUFFIXES = ["kuaishou.com", "gifshow.com"];
const ALLOWED_LINK_SUFFIXES = ["kuaishou.com", "kuaishou.cn", "gifshow.com", "chenzhongtech.com", "chenzhongtech.cn"];
const LOGIN_COOKIE_NAMES = new Set([
  "kuaishou.server.web_st",
  "kuaishou.server.web_ph",
  "kuaishou.server.webday7_st",
  "kuaishou.server.webday7_ph",
  "passToken",
  "userId",
  "kuaishou.web.cp.api_st",
  "kuaishou.web.cp.api_ph",
]);
const WEB_ST_COOKIE_PATTERN = /^kuaishou\.server\.web[\w]*_st$/u;
const WEB_PH_COOKIE_PATTERN = /^kuaishou\.server\.web[\w]*_ph$/u;
const CREATOR_COOKIE_NAMES = new Set(["kuaishou.web.cp.api_ph", "kuaishou.web.cp.api_st"]);
const REST_V2_PATHS = new Set([
  "/rest/v/photo/comment/list",
  "/rest/v/photo/comment/sublist",
  "/rest/v/search/feed",
  "/rest/v/profile/feed",
]);

const PHOTO_FRAGMENT = `
fragment photoContent on PhotoEntity {
  __typename
  id
  duration
  caption
  originCaption
  likeCount
  viewCount
  commentCount
  realLikeCount
  coverUrl
  photoUrl
  photoH265Url
  manifest
  manifestH265
  videoResource
  coverUrls { url __typename }
  timestamp
  expTag
  animatedCoverUrl
  videoRatio
  liked
  stereoType
  musicBlocked
}
fragment recoPhotoFragment on recoPhotoEntity {
  __typename
  id
  duration
  caption
  originCaption
  likeCount
  viewCount
  commentCount
  realLikeCount
  coverUrl
  photoUrl
  photoH265Url
  manifest
  manifestH265
  videoResource
  coverUrls { url __typename }
  timestamp
  expTag
  animatedCoverUrl
  videoRatio
  liked
  stereoType
  musicBlocked
}
fragment feedContent on Feed {
  type
  author {
    id
    name
    headerUrl
    following
    headerUrls { url __typename }
    __typename
  }
  photo {
    ...photoContent
    ...recoPhotoFragment
    __typename
  }
  canAddComment
  llsid
  status
  currentPcursor
  tags { type name __typename }
  __typename
}
`;

export const KUAISHOU_GRAPHQL_QUERIES = {
  visionOwnerInfo: `
query visionOwnerInfo {
  visionOwnerInfo {
    id
    name
    avatar
    __typename
  }
}`,
  visionProfileUserList: `
query visionProfileUserList($pcursor: String, $ftype: Int) {
  visionProfileUserList(pcursor: $pcursor, ftype: $ftype) {
    result
    fols { user_name headurl user_text isFollowing user_id __typename }
    hostName
    pcursor
    __typename
  }
}`,
  visionProfile: `
query visionProfile($userId: String) {
  visionProfile(userId: $userId) {
    result
    hostName
    userProfile {
      ownerCount { fan photo follow photo_public __typename }
      profile { gender user_name user_id headurl user_text user_profile_bg_url __typename }
      isFollowing
      __typename
    }
    __typename
  }
}`,
  visionProfilePhotoList: `${PHOTO_FRAGMENT}
query visionProfilePhotoList($pcursor: String, $userId: String, $page: String, $webPageArea: String) {
  visionProfilePhotoList(pcursor: $pcursor, userId: $userId, page: $page, webPageArea: $webPageArea) {
    result
    llsid
    webPageArea
    feeds { ...feedContent __typename }
    hostName
    pcursor
    __typename
  }
}`,
  visionProfileLikePhotoList: `${PHOTO_FRAGMENT}
query visionProfileLikePhotoList($pcursor: String, $page: String, $webPageArea: String) {
  visionProfileLikePhotoList(pcursor: $pcursor, page: $page, webPageArea: $webPageArea) {
    result
    llsid
    webPageArea
    feeds { ...feedContent __typename }
    hostName
    pcursor
    __typename
  }
}`,
  brilliantTypeDataQuery: `${PHOTO_FRAGMENT}
query brilliantTypeDataQuery($pcursor: String, $hotChannelId: String, $page: String, $webPageArea: String) {
  brilliantTypeData(pcursor: $pcursor, hotChannelId: $hotChannelId, page: $page, webPageArea: $webPageArea) {
    result
    llsid
    expTag
    serverExpTag
    pcursor
    feeds { ...feedContent __typename }
    __typename
  }
}`,
  visionSearchPhoto: `${PHOTO_FRAGMENT}
query visionSearchPhoto($keyword: String, $pcursor: String, $searchSessionId: String, $page: String, $webPageArea: String) {
  visionSearchPhoto(keyword: $keyword, pcursor: $pcursor, searchSessionId: $searchSessionId, page: $page, webPageArea: $webPageArea) {
    result
    llsid
    webPageArea
    feeds { ...feedContent __typename }
    searchSessionId
    pcursor
    __typename
  }
}`,
  visionVideoDetail: `
query visionVideoDetail($photoId: String, $type: String, $page: String, $webPageArea: String) {
  visionVideoDetail(photoId: $photoId, type: $type, page: $page, webPageArea: $webPageArea) {
    status
    type
    author { id name following headerUrl __typename }
    photo {
      id
      duration
      caption
      originCaption
      likeCount
      realLikeCount
      commentCount
      coverUrl
      photoUrl
      liked
      timestamp
      expTag
      llsid
      viewCount
      videoRatio
      stereoType
      musicBlocked
      manifest {
        mediaType
        businessType
        version
        adaptationSet {
          id
          duration
          representation {
            id
            defaultSelect
            backupUrl
            codecs
            url
            height
            width
            avgBitrate
            maxBitrate
            m3u8Slice
            qualityType
            qualityLabel
            frameRate
            featureP2sp
            hidden
            disableAdaptive
            __typename
          }
          __typename
        }
        __typename
      }
      manifestH265
      photoH265Url
      croppedPhotoUrl
      croppedPhotoH265Url
      videoResource
      __typename
    }
    tags { type name __typename }
    commentLimit { canAddComment __typename }
    llsid
    danmakuSwitch
    __typename
  }
}`,
  commentListQuery: `
query commentListQuery($photoId: String, $pcursor: String) {
  visionCommentList(photoId: $photoId, pcursor: $pcursor) {
    commentCount
    pcursor
    rootComments {
      commentId
      authorId
      authorName
      content
      headurl
      timestamp
      likedCount
      realLikedCount
      liked
      status
      authorLiked
      subCommentCount
      subCommentsPcursor
      subComments {
        commentId
        authorId
        authorName
        content
        headurl
        timestamp
        likedCount
        realLikedCount
        liked
        status
        authorLiked
        replyToUserName
        replyTo
        __typename
      }
      __typename
    }
    __typename
  }
}`,
  visionSubCommentList: `
mutation visionSubCommentList($photoId: String, $rootCommentId: String, $pcursor: String) {
  visionSubCommentList(photoId: $photoId, rootCommentId: $rootCommentId, pcursor: $pcursor) {
    pcursor
    subComments {
      commentId
      authorId
      authorName
      content
      headurl
      timestamp
      likedCount
      realLikedCount
      liked
      status
      authorLiked
      replyToUserName
      replyTo
      __typename
    }
    __typename
  }
}`,
};

export class KuaishouError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = "KuaishouError";
    this.code = code;
    this.status = status;
  }
}

export function isHostInSuffixes(hostname, suffixes) {
  const host = String(hostname ?? "").replace(/^\./u, "").toLowerCase();
  return Boolean(host) && suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export function validateKuaishouUserAgent(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > 500 || !/^Mozilla\/5\.0 /u.test(text) || /[\r\n]|HeadlessChrome/u.test(text)) {
    return DEFAULT_KUAISHOU_USER_AGENT;
  }
  return text;
}

export function kuaishouSessionCookies(cookies, now = Date.now()) {
  const result = [];
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    const rawDomain = String(cookie?.domain ?? ".kuaishou.com").trim().toLowerCase();
    const bare = rawDomain.replace(/^\./u, "");
    if (!isHostInSuffixes(bare, ALLOWED_COOKIE_SUFFIXES)) continue;
    const name = String(cookie?.name ?? "").trim();
    const value = typeof cookie?.value === "string" ? cookie.value : "";
    if (!/^[!#$%&'*+.^_`|~\w-]+$/u.test(name) || !value || /[;\r\n]/u.test(value)) continue;
    const expires = cookie?.expires === undefined || cookie?.expires === null ? -1 : Number(cookie.expires);
    if (Number.isFinite(expires) && expires !== -1 && expires * 1000 <= now) continue;
    result.push({
      name,
      value,
      domain: rawDomain.startsWith(".") ? rawDomain : `.${bare}`,
      path: typeof cookie?.path === "string" && cookie.path.startsWith("/") ? cookie.path : "/",
      expires: Number.isFinite(expires) ? expires : -1,
      httpOnly: Boolean(cookie?.httpOnly),
      secure: cookie?.secure !== false,
      sameSite: ["Strict", "Lax", "None"].includes(cookie?.sameSite) ? cookie.sameSite : "Lax",
    });
  }
  return result;
}

export function parseCookieHeader(input, defaultDomain = ".kuaishou.com") {
  if (Array.isArray(input)) return kuaishouSessionCookies(input);
  const text = typeof input === "string" ? input.trim() : "";
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return kuaishouSessionCookies(parsed);
    } catch { /* fall through to header string */ }
  }
  const cookies = [];
  for (const part of text.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name || !value) continue;
    const domain = name.startsWith("kuaishou.web.cp.") ? "cp.kuaishou.com" : defaultDomain;
    cookies.push({ name, value, domain, path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" });
  }
  return kuaishouSessionCookies(cookies);
}

export function hasKuaishouLoginCookie(cookies) {
  return kuaishouSessionCookies(cookies).some((cookie) =>
    LOGIN_COOKIE_NAMES.has(cookie.name)
    || WEB_ST_COOKIE_PATTERN.test(cookie.name)
    || WEB_PH_COOKIE_PATTERN.test(cookie.name),
  );
}

export function hasKuaishouCreatorCookie(cookies) {
  return kuaishouSessionCookies(cookies).some((cookie) => CREATOR_COOKIE_NAMES.has(cookie.name));
}

export function kuaishouDirectory(dataDirectory) {
  return path.join(dataDirectory, "kuaishou");
}

export function resolveKuaishouDirectory(dataDirectory, accountDirectory = null) {
  if (accountDirectory) return path.resolve(accountDirectory);
  if (!dataDirectory) throw new TypeError("dataDirectory or accountDirectory is required");
  return kuaishouDirectory(dataDirectory);
}

function validateSession(value) {
  const cookies = kuaishouSessionCookies(value?.cookies);
  if (value?.version !== 1 || !cookies.length) {
    throw new KuaishouError("kuaishou_login_required", "快手登录会话尚未建立或已过期，请先扫码登录或导入 Cookie。");
  }
  if (!hasKuaishouLoginCookie(cookies)) {
    throw new KuaishouError("kuaishou_login_required", "快手 Cookie 缺少登录凭据（如 kuaishou.server.web_st / passToken / userId），请重新登录。");
  }
  const userIdCookie = cookies.find((cookie) => cookie.name === "userId")?.value ?? null;
  const uid = typeof value.uid === "string" && /^[\w-]{1,64}$/u.test(value.uid) ? value.uid
    : userIdCookie && /^[\w-]{1,64}$/u.test(userIdCookie) ? userIdCookie : null;
  const eid = typeof value.eid === "string" && /^[\w-]{4,64}$/u.test(value.eid) ? value.eid
    : (uid && uid.startsWith("3x") ? uid : null);
  return {
    version: 1,
    uid,
    eid,
    nickname: typeof value.nickname === "string" ? value.nickname.trim().slice(0, 120) || null : null,
    avatar: typeof value.avatar === "string" && /^https:\/\//iu.test(value.avatar) ? value.avatar.slice(0, 2048) : null,
    userAgent: validateKuaishouUserAgent(value.userAgent),
    cookies,
    savedAt: value.savedAt ?? null,
    // 快手那边已经把这次登录作废（采集时回 109）：资料留着，状态算没登录，重新扫码会写一份新的
    expiredAt: typeof value.expiredAt === "string" ? value.expiredAt : null,
  };
}

export async function loadKuaishouSession(dataDirectory, { accountDirectory = null } = {}) {
  const directory = resolveKuaishouDirectory(dataDirectory, accountDirectory);
  let raw;
  try {
    raw = JSON.parse(await readFile(path.join(directory, SESSION_FILE), "utf8"));
  } catch {
    throw new KuaishouError("kuaishou_login_required", "快手登录会话尚未建立或已过期，请先扫码登录或导入 Cookie。");
  }
  return validateSession(raw);
}

// userId 可能是数字 UID，也可能已经是主页 EID。两类编号只能各自比较。
export function assertKuaishouIdentity(session, ...bindings) {
  const ids = new Map();
  const mismatch = () => { throw new KuaishouError("kuaishou_account_mismatch", "快手账号与本地记录不符，请登录原账号或添加新账号。"); };
  const kind = (value) => /^\d+$/u.test(value) ? "uid" : "eid";
  const cookieIds = (session.cookies ?? []).filter(c => c.name === "userId").map(c => c.value);
  for (const id of [session.uid, session.eid, ...cookieIds]) {
    if (!id) continue;
    if (ids.has(kind(id)) && ids.get(kind(id)) !== String(id)) mismatch();
    ids.set(kind(id), String(id));
  }
  for (const binding of bindings) {
    const expected = [binding?.uid, binding?.eid].filter(Boolean);
    if (expected.length && !expected.some(id => ids.has(kind(id)))) mismatch();
    for (const id of expected) if (ids.has(kind(id)) && ids.get(kind(id)) !== String(id)) mismatch();
  }
}

export function applyKuaishouOwnerId(session, value, ...bindings) {
  const id = String(value ?? "").trim();
  if (!/^[\w-]{1,64}$/u.test(id)) return;
  const owner = /^\d+$/u.test(id) ? { uid: id } : { eid: id };
  assertKuaishouIdentity({ ...session, ...owner }, session, ...bindings);
  Object.assign(session, owner);
  session.uid ??= id;
}

export async function saveKuaishouSession(dataDirectory, value, { accountDirectory = null, signal, onCommit } = {}) {
  const session = validateSession(value);
  const directory = resolveKuaishouDirectory(dataDirectory, accountDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const destination = path.join(directory, SESSION_FILE);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  const payload = { ...session, savedAt: new Date().toISOString() };
  try {
    await writeFile(temporary, JSON.stringify(payload, null, 2), { mode: 0o600, signal });
    signal?.throwIfAborted();
    onCommit?.();
    await renameRetrying(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  return payload;
}

export async function clearKuaishouSession(dataDirectory, { accountDirectory = null } = {}) {
  const directory = resolveKuaishouDirectory(dataDirectory, accountDirectory);
  await rm(path.join(directory, SESSION_FILE), { force: true });
  await rm(path.join(directory, "login-browser-profile"), { recursive: true, force: true });
}

export async function readKuaishouStatus(dataDirectory, { accountDirectory = null } = {}) {
  try {
    const session = await loadKuaishouSession(dataDirectory, { accountDirectory });
    return {
      loggedIn: !session.expiredAt,
      uid: session.uid,
      eid: session.eid ?? null,
      nickname: session.nickname,
      avatar: session.avatar,
      hasCreatorSession: hasKuaishouCreatorCookie(session.cookies),
      savedAt: session.savedAt,
    };
  } catch {
    return {
      loggedIn: false,
      uid: null,
      eid: null,
      nickname: null,
      avatar: null,
      hasCreatorSession: false,
      savedAt: null,
    };
  }
}

export function parseKuaishouVideoTarget(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > 2_048) {
    throw new KuaishouError("invalid_request", "请输入有效的快手作品链接或作品 ID。", 400);
  }
  if (/^[A-Za-z0-9_-]{6,64}$/u.test(text) && !text.includes(".")) {
    return { type: "photo", photoId: text, url: `${KUAISHOU_ORIGIN}/short-video/${text}` };
  }
  const extracted = text.match(/https?:\/\/[^\s"'<>]+/iu)?.[0] ?? text;
  let url;
  try {
    url = new URL(/^https?:\/\//iu.test(extracted) ? extracted : `https://${extracted}`);
  } catch {
    throw new KuaishouError("invalid_request", "请输入有效的快手作品链接或作品 ID。", 400);
  }
  if (!["https:", "http:"].includes(url.protocol) || !isHostInSuffixes(url.hostname, ALLOWED_LINK_SUFFIXES)
    || url.username || url.password || (url.port && !["80", "443"].includes(url.port))) {
    throw new KuaishouError("invalid_request", "只支持快手官方作品链接。", 400);
  }
  url.protocol = "https:";
  url.hash = "";
  const pathname = url.pathname.replace(/\/+$/u, "") || "/";

  if (url.hostname === "v.kuaishou.com" || url.hostname === "v.kuaishou.cn" || /^\/f\/[A-Za-z0-9_-]+$/u.test(pathname)) {
    return { type: "short", photoId: null, url: url.href };
  }
  const directMatch = /^\/(?:short-video|fw\/photo|photo|u\/[^/]+)\/([A-Za-z0-9_-]{6,64})$/u.exec(pathname);
  if (directMatch) {
    return { type: "photo", photoId: directMatch[1], url: `${KUAISHOU_ORIGIN}/short-video/${directMatch[1]}` };
  }
  const queryPhotoId = url.searchParams.get("photoId");
  if (queryPhotoId && /^[A-Za-z0-9_-]{6,64}$/u.test(queryPhotoId)) {
    return { type: "photo", photoId: queryPhotoId, url: `${KUAISHOU_ORIGIN}/short-video/${queryPhotoId}` };
  }
  throw new KuaishouError("invalid_request", "链接不是可识别的快手作品页面。", 400);
}

export function parseKuaishouUserTarget(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > 2_048) {
    throw new KuaishouError("invalid_request", "请输入有效的快手用户主页链接或用户 ID。", 400);
  }
  if (/^[A-Za-z0-9_-]{4,64}$/u.test(text) && !text.includes(".")) {
    return { userId: text, url: `${KUAISHOU_ORIGIN}/profile/${text}` };
  }
  let url;
  try {
    url = new URL(/^https?:\/\//iu.test(text) ? text : `https://${text}`);
  } catch {
    throw new KuaishouError("invalid_request", "请输入有效的快手用户主页链接或用户 ID。", 400);
  }
  if (!["https:", "http:"].includes(url.protocol) || !isHostInSuffixes(url.hostname, ALLOWED_LINK_SUFFIXES)
    || url.username || url.password) {
    throw new KuaishouError("invalid_request", "只支持快手官方用户主页链接。", 400);
  }
  const match = /^\/(?:profile|u)\/([A-Za-z0-9_-]{4,64})\/?$/u.exec(url.pathname);
  if (!match) throw new KuaishouError("invalid_request", "链接不是可识别的快手用户主页。", 400);
  return { userId: match[1], url: `${KUAISHOU_ORIGIN}/profile/${match[1]}` };
}

/**
 * 可选外部签名器加载：通过 KUAISHOU_SIGNER_MODULE 指定外部本地模块路径，
 * 避免在 MIT 主仓库内夹带非兼容许可的签名脚本。
 */
export async function loadOptionalKuaishouSigner(modulePath = process.env.KUAISHOU_SIGNER_MODULE) {
  if (!modulePath || typeof modulePath !== "string" || !modulePath.trim()) return null;
  const resolved = path.resolve(modulePath.trim());
  const loaded = await import(resolved);
  const fn = typeof loaded.default === "function" ? loaded.default
    : typeof loaded.signKuaishouRequest === "function" ? loaded.signKuaishouRequest : null;
  if (!fn) throw new KuaishouError("signer_invalid", "快手外部签名器缺少导出函数。", 500);
  return fn;
}

export class KuaishouApiClient {
  constructor(session, {
    dataDirectory = null,
    accountDirectory = null,
    requestFactory = playwrightRequest,
    signer = null,
  } = {}) {
    this.session = validateSession(session);
    this.dataDirectory = dataDirectory;
    this.accountDirectory = accountDirectory;
    this.requestFactory = requestFactory;
    this.usesDefaultRequestFactory = requestFactory === playwrightRequest;
    this.signer = signer;
    this.contextLease = null;
    this.retiredContexts = new Set();
    this.closed = false;
    this.pendingWrite = Promise.resolve();
  }

  cookie(name, host = "www.kuaishou.com") {
    const cookies = kuaishouSessionCookies(this.session.cookies).filter((item) => item.name === name);
    const exact = cookies.find((item) => item.domain === host || item.domain === `.${host}`);
    return (exact ?? cookies[0])?.value ?? "";
  }

  cookiesForUrl(urlString) {
    const parsed = new URL(urlString);
    return kuaishouSessionCookies(this.session.cookies).filter((cookie) => {
      const domain = cookie.domain.replace(/^\./u, "");
      return (parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`))
        && parsed.pathname.startsWith(cookie.path || "/");
    });
  }

  cookieHeader(urlString) {
    const seen = new Map();
    for (const cookie of this.cookiesForUrl(urlString)) seen.set(cookie.name, cookie.value);
    return [...seen.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  getContextLease() {
    if (this.contextLease) return this.contextLease;
    const lease = { active: 0, retired: false, disposal: null, promise: null };
    const options = {
      storageState: { cookies: kuaishouSessionCookies(this.session.cookies), origins: [] },
      userAgent: this.session.userAgent,
    };
    lease.promise = Promise.resolve().then(() => this.requestFactory.newContext(options)).catch((error) => {
      if (this.contextLease === lease) this.contextLease = null;
      throw error;
    });
    this.contextLease = lease;
    return lease;
  }

  disposeContextLease(lease) {
    lease.disposal ??= lease.promise.then((context) => context.dispose()).catch(() => {})
      .finally(() => this.retiredContexts.delete(lease));
    return lease.disposal;
  }

  retireCurrentContext() {
    const lease = this.contextLease;
    this.contextLease = null;
    if (!lease) return;
    lease.retired = true;
    this.retiredContexts.add(lease);
    if (!lease.active) void this.disposeContextLease(lease);
  }

  async close() {
    this.closed = true;
    this.retireCurrentContext();
    await Promise.all([this.pendingWrite, ...[...this.retiredContexts].map((lease) => this.disposeContextLease(lease))]);
  }

  async persistSession() {
    if (!this.closed && (this.accountDirectory || this.dataDirectory)) {
      const write = this.pendingWrite.then(() => saveKuaishouSession(this.dataDirectory, this.session, { accountDirectory: this.accountDirectory }));
      this.pendingWrite = write.catch(() => {});
      this.session.savedAt = (await write).savedAt;
    }
  }

  async raw(url, {
    method = "GET",
    body = null,
    referer = `${KUAISHOU_ORIGIN}/`,
    origin = KUAISHOU_ORIGIN,
    contentType = "application/json",
    headers = {},
    signal,
    allowErrorStatus = false,
    maxRedirects = 0,
    timeout = 30_000,
  } = {}) {
    signal?.throwIfAborted();
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol) || !isHostInSuffixes(parsed.hostname, ALLOWED_LINK_SUFFIXES)) {
      throw new KuaishouError("unsafe_url", "请求地址不在快手允许域名范围内。", 400);
    }
    const isolated = Boolean(signal);
    const requestSession = this.session;
    const lease = isolated ? null : this.getContextLease();
    if (lease) lease.active += 1;
    let context;
    let response;
    const abort = () => { void context?.dispose().catch(() => {}); };
    try {
      context = isolated
        ? await this.requestFactory.newContext({
          storageState: { cookies: kuaishouSessionCookies(requestSession.cookies), origins: [] },
          userAgent: requestSession.userAgent,
        })
        : await lease.promise;
      signal?.addEventListener("abort", abort, { once: true });
      signal?.throwIfAborted();

      const requestHeaders = {
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Origin: origin,
        Referer: referer,
        "User-Agent": requestSession.userAgent,
        ...(body !== null ? { "Content-Type": contentType } : {}),
        ...headers,
      };
      response = await context.fetch(parsed.href, {
        method,
        data: body ?? undefined,
        headers: requestHeaders,
        maxRedirects,
        maxRetries: 0,
        timeout,
        failOnStatusCode: false,
      });
      signal?.throwIfAborted();
      const status = response.status();
      if (!allowErrorStatus) {
        if (status === 401 || status === 403) {
          throw Object.assign(new KuaishouError("kuaishou_login_required", `快手接口返回 HTTP ${status}，请重新登录或检查验证状态。`), { sessionExpired: status === 401 });
        }
        if (status === 429) {
          throw new KuaishouError("rate_limited", "快手接口触发限流，请稍后再试。", 429);
        }
        if (status < 200 || status >= 300) {
          throw new KuaishouError("http_error", `快手接口返回 HTTP ${status}。`, 502);
        }
      }
      const responseHeaders = response.headers();
      if (Number(responseHeaders["content-length"] ?? 0) > MAX_BYTES) {
        throw new KuaishouError("response_too_large", "快手接口响应超过允许容量。", 502);
      }
      const buffer = await response.body();
      if (buffer.length > MAX_BYTES) {
        throw new KuaishouError("response_too_large", "快手接口响应超过允许容量。", 502);
      }
      const state = await context.storageState();
      signal?.throwIfAborted();
      if (!this.closed && this.session === requestSession && Array.isArray(state?.cookies) && state.cookies.length) {
        const merged = kuaishouSessionCookies(state.cookies);
        if (hasKuaishouLoginCookie(merged)) {
          assertKuaishouIdentity({ ...this.session, cookies: merged });
          this.session.cookies = merged;
          await this.persistSession().catch(() => {});
        }
      }
      return { status, text: buffer.toString("utf8"), buffer, headers: responseHeaders };
    } catch (error) {
      if (error instanceof KuaishouError) throw error;
      if (signal?.aborted) throw error;
      throw new KuaishouError("request_failed", "快手直连请求失败，请检查网络或代理后重试。", 502);
    } finally {
      signal?.removeEventListener("abort", abort);
      await response?.dispose().catch(() => {});
      if (isolated) await context?.dispose().catch(() => {});
      if (lease) {
        lease.active -= 1;
        if (lease.retired && !lease.active) await this.disposeContextLease(lease);
      }
    }
  }

  async graphql(operationName, variables = {}, { queryKey = operationName, query, referer = `${KUAISHOU_ORIGIN}/`, signal } = {}) {
    const queryText = query ?? KUAISHOU_GRAPHQL_QUERIES[queryKey];
    if (!queryText) throw new KuaishouError("invalid_request", `不支持的快手 GraphQL 查询：${operationName}`, 400);
    const payload = JSON.stringify({ operationName, variables, query: queryText });
    const response = await this.raw(KUAISHOU_GRAPHQL_URL, {
      method: "POST",
      body: payload,
      contentType: "application/json",
      referer,
      origin: KUAISHOU_ORIGIN,
      signal,
    });
    let parsed;
    try {
      parsed = JSON.parse(response.text);
    } catch {
      throw new KuaishouError("invalid_json", "快手 GraphQL 未返回有效 JSON。", 502);
    }
    if (Array.isArray(parsed?.errors) && parsed.errors.length) {
      const first = parsed.errors[0];
      const msg = String(first?.message ?? "快手 GraphQL 请求失败");
      if (/captcha|verify|verification|risk|slide|验证/iu.test(msg)) {
        throw new KuaishouError("verification_required", "快手触发安全验证，请在浏览器完成验证后重试。");
      }
      if (/rate.?limit|too many requests|限流|频繁/iu.test(msg)) {
        throw new KuaishouError("rate_limited", "快手接口触发限流，请稍后再试。", 429);
      }
      if (first?.extensions?.code === "UNAUTHENTICATED" || /login required|please log in|not logged in|unauthenticated|not authenticated|(?:cookie|token).*?(?:expired|invalid)|未登录|请先登录|登录已?失效/iu.test(msg)) {
        throw Object.assign(new KuaishouError("kuaishou_login_required", "快手登录已失效，请重新登录。"), { sessionExpired: true });
      }
      if (/login|log in|auth|cookie|token/iu.test(msg)) {
        throw new KuaishouError("kuaishou_login_required", "快手未能确认登录状态，请检查登录或验证状态。");
      }
      throw new KuaishouError("kuaishou_graphql_error", msg, 502);
    }
    if (!parsed || typeof parsed.data !== "object" || parsed.data === null) {
      throw new KuaishouError("schema_changed", "快手 GraphQL 响应缺少 data 字段。", 502);
    }
    return parsed.data;
  }

  async restV2(pathname, body = {}, { referer = `${KUAISHOU_ORIGIN}/`, signal, sign = false, maxRetries = 2 } = {}) {
    if (!REST_V2_PATHS.has(pathname)) {
      throw new KuaishouError("unsafe_url", `快手 REST 接口不在白名单内：${pathname}`, 400);
    }
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      let targetUrl = `${KUAISHOU_ORIGIN}${pathname}`;
      if (sign) {
        if (!this.signer) {
          throw new KuaishouError("signature_required", "此快手接口需要签名（__NS_hxfalcon / __NS_sig3），请配置 KUAISHOU_SIGNER_MODULE 或使用 GraphQL 接口。");
        }
        const signed = await this.signer({
          origin: KUAISHOU_ORIGIN,
          pathname,
          query: { caver: "2" },
          body,
          method: "POST",
          session: this.session,
        });
        const checked = new URL(signed);
        if (checked.origin !== KUAISHOU_ORIGIN || checked.pathname !== pathname) {
          throw new KuaishouError("unsafe_url", "签名结果偏离允许的快手接口。", 400);
        }
        targetUrl = checked.href;
      }
      const response = await this.raw(targetUrl, {
        method: "POST",
        body: JSON.stringify(body),
        contentType: "application/json",
        referer,
        origin: KUAISHOU_ORIGIN,
        signal,
      });
      let parsed;
      try {
        parsed = JSON.parse(response.text);
      } catch {
        throw new KuaishouError("invalid_json", "快手接口未返回有效 JSON。", 502);
      }
      const code = Number(parsed?.result);
      if (code === 1) return parsed;
      if (code === 2 && attempt < maxRetries) {
        await delay(1_500 * (attempt + 1), undefined, { signal });
        continue;
      }
      if (code === 50) {
        throw new KuaishouError("signature_required", "快手要求对该接口附加签名参数（result: 50），请配置签名器或在浏览器重新验证。");
      }
      if (code === 109 || code === 100001 || code === 401) {
        throw new KuaishouError("kuaishou_login_required", "快手登录状态已失效，请重新登录。");
      }
      throw new KuaishouError("platform_rejected", `快手接口返回异常状态（result: ${Number.isFinite(code) ? code : "未知"}）。`, 502);
    }
    throw new KuaishouError("rate_limited", "快手接口连续限流，请稍后再试。", 429);
  }

  async resolveVideoId(input, { signal } = {}) {
    const target = parseKuaishouVideoTarget(input);
    if (target.type === "photo") return target;
    let current = target.url;
    for (let hop = 0; hop < 4; hop += 1) {
      const response = await this.raw(current, {
        method: "GET",
        allowErrorStatus: true,
        maxRedirects: 0,
        referer: `${KUAISHOU_ORIGIN}/`,
        signal,
      });
      const location = response.headers.location;
      if (response.status >= 300 && response.status < 400 && location) {
        const nextUrl = new URL(location, current).href;
        const parsed = parseKuaishouVideoTarget(nextUrl);
        if (parsed.type === "photo") return parsed;
        current = parsed.url;
        continue;
      }
      break;
    }
    throw new KuaishouError("invalid_request", "未能从快手短链解析出作品 ID，请尝试粘贴完整作品链接。", 400);
  }

  async verifySession({ signal } = {}) {
    let ownerVerified = false;
    try {
      const ownerPayload = await this.graphql("visionOwnerInfo", {}, { signal });
      const owner = ownerPayload?.visionOwnerInfo;
      if (owner && (owner.id || owner.name)) {
        ownerVerified = true;
        applyKuaishouOwnerId(this.session, owner.id);
        if (typeof owner.name === "string" && owner.name.trim()) {
          this.session.nickname = owner.name.trim().slice(0, 120);
        }
        if (typeof owner.avatar === "string" && /^https?:\/\//iu.test(owner.avatar)) {
          this.session.avatar = owner.avatar.replace(/^http:\/\//iu, "https://").slice(0, 2048);
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (!["schema_changed", "kuaishou_graphql_error", "http_error"].includes(error?.code)) throw error;
    }

    if (!ownerVerified) {
      const pong = await this.graphql("visionProfileUserList", { ftype: 1 }, { signal });
      const listResult = pong?.visionProfileUserList;
      if (Number(listResult?.result) !== 1) {
        throw new KuaishouError("kuaishou_login_required", "快手登录状态已失效，请重新登录。");
      }
    }

    const uid = this.session.uid || this.cookie("userId") || null;
    if (uid) this.session.uid = uid;
    const profileKey = this.session.eid || uid;
    if (profileKey && (!this.session.nickname || !this.session.avatar)) {
      try {
        const profilePayload = await this.graphql("visionProfile", { userId: profileKey }, { referer: `${KUAISHOU_ORIGIN}/profile/${profileKey}`, signal });
        const profile = profilePayload?.visionProfile?.userProfile?.profile;
        if (profile?.user_name && !this.session.nickname) this.session.nickname = String(profile.user_name).trim().slice(0, 120);
        if (typeof profile?.headurl === "string" && /^https?:\/\//iu.test(profile.headurl) && !this.session.avatar) {
          this.session.avatar = profile.headurl.replace(/^http:\/\//iu, "https://").slice(0, 2048);
        }
      } catch (error) {
        if (error?.sessionExpired || error?.code === "kuaishou_account_mismatch") throw error;
        // 资料接口失败不影响已通过探活的会话校验
      }
    }
    signal?.throwIfAborted();
    assertKuaishouIdentity(this.session);
    await this.persistSession();
    return {
      loggedIn: true,
      uid: this.session.uid,
      eid: this.session.eid ?? null,
      nickname: this.session.nickname,
      avatar: this.session.avatar,
      hasCreatorSession: hasKuaishouCreatorCookie(this.session.cookies),
      savedAt: this.session.savedAt,
    };
  }
}

export async function launchKuaishouHeadlessBrowser() {
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launch({
        channel,
        headless: true,
        args: ["--disable-blink-features=AutomationControlled"],
      });
    } catch {
      // Try next locally installed Chromium channel.
    }
  }
  throw new KuaishouError("kuaishou_browser_unavailable", "无法启动快手后台浏览器，请确认本机已安装 Chrome 或 Edge。", 503);
}

async function launchKuaishouBrowser(profileDir, { interactive = false } = {}) {
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launchPersistentContext(profileDir, {
        channel,
        headless: !interactive,
        viewport: { width: 1280, height: 800 },
        locale: "zh-CN",
        ...(interactive ? {} : {
          userAgent: DEFAULT_KUAISHOU_USER_AGENT,
          args: ["--disable-blink-features=AutomationControlled"],
        }),
      });
    } catch {
      // Try next locally installed Chromium channel.
    }
  }
  throw new KuaishouError("kuaishou_browser_unavailable", "无法打开快手登录浏览器，请确认本机已安装 Chrome 或 Edge。", 503);
}

/**
 * 从快手主站登录弹窗中自动触发扫码面板并提取二维码 data URL 与扫码状态。
 * 忽略分享浮层里的微信二维码，只在登录弹窗内查找；在测试 stub 页面上安全返回 null。
 */
export async function readKuaishouLoginQr(page) {
  if (!page || typeof page.evaluate !== "function") return null;
  try {
    const result = await page.evaluate(() => {
      if (typeof document === "undefined") return null;
      const visible = (el) => {
        if (!el || typeof el.getBoundingClientRect !== "function") return false;
        const r = el.getBoundingClientRect();
        return r.width > 8 && r.height > 8;
      };

      const modal = document.querySelector(".qrcode-detail, .login-modal-bar, .login-header, [class*='login-modal']");
      if (!modal || !visible(modal)) {
        const trigger = document.querySelector(".sidebar-login-button")
          || [...document.querySelectorAll("button, a, span, div")].find((el) => {
            const t = String(el.textContent || "").trim();
            if (!["立即登录", "登录", "登录/注册"].includes(t)) return false;
            const r = el.getBoundingClientRect();
            return r.width > 16 && r.height > 16 && r.width < 220;
          });
        if (trigger && typeof trigger.click === "function") trigger.click();
        return null;
      }

      const qrTab = [...document.querySelectorAll(".navigation-link, .navigation-bar-item, button, div, span")].find((el) => {
        const t = String(el.textContent || "").trim();
        return (t === "快手APP登录" || t === "扫码登录") && visible(el) && !String(el.className || "").includes("active");
      });
      const qrDetail = document.querySelector(".qrcode-detail");
      if ((!qrDetail || !visible(qrDetail)) && qrTab && typeof qrTab.click === "function") {
        qrTab.click();
        return null;
      }

      const scope = qrDetail || modal.closest("[class*='modal'], [class*='dialog'], [class*='login']") || modal.parentElement || document;
      const scopeText = String(scope.textContent || "").replace(/\s+/gu, " ").trim();
      if (/失效|过期|点击刷新|重新获取/u.test(scopeText)) {
        const refreshEl = [...scope.querySelectorAll("button, a, div, span")].find((el) => {
          const t = String(el.textContent || "").trim();
          return visible(el) && /刷新|重试|失效|重新/u.test(t) && t.length <= 24;
        });
        if (refreshEl && typeof refreshEl.click === "function") refreshEl.click();
        return { qr: null, hint: "二维码已过期，正在自动刷新…", expired: true, scanned: false };
      }

      const scanned = /扫描成功|已扫描|请在手机|手机.*确认|确认登录/u.test(scopeText);
      let qr = null;
      const imgs = [...scope.querySelectorAll(".qrcode-img img, img[src^='data:image/']")].filter((img) => !img.closest(".share-panel"));
      for (const img of imgs) {
        const src = typeof img.src === "string" ? img.src : "";
        if (!src.startsWith("data:image/")) continue;
        const r = img.getBoundingClientRect();
        const w = r.width || img.naturalWidth || 0;
        const h = r.height || img.naturalHeight || 0;
        if (w >= 90 && h >= 90 && Math.abs(w - h) <= 20) {
          qr = src;
          break;
        }
      }
      if (!qr) {
        const canvas = scope.querySelector(".qrcode-img canvas, canvas");
        if (canvas && !canvas.closest(".share-panel") && canvas.width >= 90 && canvas.height >= 90 && Math.abs(canvas.width - canvas.height) <= 20) {
          try {
            const url = canvas.toDataURL("image/png");
            if (url.startsWith("data:image/")) qr = url;
          } catch { /* ignore tainted canvas */ }
        }
      }
      if (!qr && !scanned) return null;
      return {
        qr,
        hint: scanned ? "已扫码，请在快手 App 中确认登录。" : "打开快手 App，点左上角扫一扫并在手机上确认。",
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

/**
 * 仅在登录阶段启动一次 Chrome 会话扫码登录快手（默认无头模式将二维码实时透传到应用内，
 * 也可指定 interactive: true 打开窗口登录）；拿到 Cookie 并持久化后立刻关闭浏览器，
 * 后续所有接口调用均由 KuaishouApiClient 走纯 Node HTTP 直连。
 */
export async function loginKuaishouWithBrowser({
  dataDirectory,
  accountDirectory = null,
  signal,
  openContext = launchKuaishouBrowser,
  requestFactory = playwrightRequest,
  timeoutMs = DEFAULT_LOGIN_TIMEOUT_MS,
  interactive = false,
  fresh = false,
  onQr = null,
  checkIdentity, onCommit,
} = {}) {
  const directory = resolveKuaishouDirectory(dataDirectory, accountDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const profileDir = path.join(directory, "login-browser-profile");
  if (fresh) {
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
  signal?.throwIfAborted();
  const context = await openContext(profileDir, { interactive: Boolean(interactive) });
  const close = () => context.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(KUAISHOU_ORIGIN, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
    const deadline = Date.now() + timeoutMs;
    let cookies = [];
    let passTokenSeenAt = null;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (page.isClosed()) {
        throw new KuaishouError("kuaishou_login_cancelled", "快手登录窗口已关闭，未完成登录。");
      }
      try {
        // 不传 URL 过滤，确保同时采集 .kuaishou.com、www.kuaishou.com、id.kuaishou.com（passToken）、cp.kuaishou.com 与 live.kuaishou.com 的全部 Cookie
        cookies = kuaishouSessionCookies(await context.cookies());
      } catch {
        cookies = [];
      }
      const hasWebSt = cookies.some((item) => WEB_ST_COOKIE_PATTERN.test(item.name));
      const hasWebPh = cookies.some((item) => WEB_PH_COOKIE_PATTERN.test(item.name));
      const hasPassToken = cookies.some((item) => item.name === "passToken");
      if (hasWebSt) {
        break;
      }
      if (hasPassToken) {
        if (!passTokenSeenAt) {
          passTokenSeenAt = Date.now();
          if (typeof onQr === "function") {
            onQr({ qr: null, hint: "已确认登录，正在同步快手凭据…", scanned: true, expired: false });
          }
        }
        // 给主站留出短暂时间把 id.kuaishou.com 的 passToken 换成 www.kuaishou.com 的 webday7_st / web_st
        if (hasWebPh || Date.now() - passTokenSeenAt >= 3_000) {
          break;
        }
        await delay(400, undefined, { signal });
        continue;
      }
      if (!interactive && typeof onQr === "function") {
        const qrState = await readKuaishouLoginQr(page);
        if (qrState) onQr(qrState);
      }
      await delay(interactive ? 500 : 800, undefined, { signal });
    }
    if (!hasKuaishouLoginCookie(cookies)) {
      throw new KuaishouError("kuaishou_login_timeout", "等待快手扫码登录超时，请重试。");
    }
    try {
      await page.goto(KUAISHOU_CREATOR_ORIGIN, { waitUntil: "domcontentloaded", timeout: 12_000 });
      await delay(800, undefined, { signal });
      cookies = kuaishouSessionCookies(await context.cookies());
    } catch { signal?.throwIfAborted(); /* 创作者后台同步失败不影响主站直连 */ }
    const userAgent = validateKuaishouUserAgent(await page.evaluate(() => navigator.userAgent).catch(() => DEFAULT_KUAISHOU_USER_AGENT));
    return await commitLogin({ dataDirectory, directory, cookies, userAgent, requestFactory, signal, checkIdentity, onCommit, verify: true });
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}

export async function importKuaishouCookieSession({
  dataDirectory,
  accountDirectory = null,
  cookie,
  userAgent,
  verify = true,
  requestFactory = playwrightRequest,
  signal,
  checkIdentity, onCommit,
} = {}) {
  const directory = resolveKuaishouDirectory(dataDirectory, accountDirectory);
  const cookies = parseCookieHeader(cookie);
  if (!hasKuaishouLoginCookie(cookies)) {
    throw new KuaishouError("invalid_request", "Cookie 中未找到有效的快手登录凭据（如 kuaishou.server.web_st / passToken / userId）。", 400);
  }
  return commitLogin({ dataDirectory, directory, cookies, userAgent, requestFactory, signal, checkIdentity, onCommit, verify });
}

async function commitLogin({ dataDirectory, directory, cookies, userAgent, requestFactory, signal, checkIdentity, onCommit, verify }) {
  signal?.throwIfAborted();
  // 校验过程中刷新到的 Cookie 也只留在内存里。
  const client = new KuaishouApiClient({ version: 1, userAgent, cookies }, { requestFactory });
  try {
    if (verify) await client.verifySession({ signal });
    const current = await readKuaishouStatus(dataDirectory, { accountDirectory: directory });
    assertKuaishouIdentity(client.session, current);
    await checkIdentity?.(client.session);
    signal?.throwIfAborted();
    const saved = await saveKuaishouSession(dataDirectory, client.session, { accountDirectory: directory, signal, onCommit });
    return {
      loggedIn: true,
      uid: saved.uid,
      eid: saved.eid,
      nickname: saved.nickname,
      avatar: saved.avatar,
      hasCreatorSession: hasKuaishouCreatorCookie(saved.cookies),
      savedAt: saved.savedAt,
    };
  } finally {
    await client.close();
  }
}
