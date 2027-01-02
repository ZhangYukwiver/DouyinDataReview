import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";

import {
  DIRECT_FAVORITE_ENDPOINT,
  DIRECT_HISTORY_ENDPOINT,
  DIRECT_LIKED_ENDPOINT,
  DirectHistoryError,
  captureDirectHistoryTemplate,
  countMissingDirectHistoryViewTimes,
  fetchDirectHistoryPage,
  loadDirectHistoryTemplate,
  RATE_LIMIT_WAITS_MS,
  retryBadPage,
  validateDirectHistoryUrl,
} from "./directHistory.mjs";
import {
  CollectorAdapterError,
  RecordAccumulator,
  matchDouyinEndpoint,
  createEmptyRecords,
  mergeRecords,
  normalizeAweme,
  normalizeDouyinResponse,
  normalizeRecord,
} from "./normalizer.mjs";
import {
  ChatAdapterError,
  ChatConversationAccumulator,
  ChatMessageAccumulator,
  normalizeChatAvatarUrl,
} from "./chatNormalizer.mjs";
import { normalizeDirectSyncState } from "./store.mjs";
import { GroupHistory } from "./groupHistory.mjs";
import { isVideoAddress } from "./chatShare.mjs";
import { downloadChatVideo } from "./chatVideo.mjs";
import {
  ANALYSIS_DOWNLOAD_TIMEOUT_MS,
  ANALYSIS_MAX_MEDIA_BYTES,
  videoDownloadLimits,
  downloadDouyinVideo,
  isAllowedMediaUrl,
  resolveDouyinStream,
  normalizeDouyinVideoUrl,
  videoIdFromUrl,
  VideoDownloadError,
} from "./videoDownloader.mjs";
import { ChatSendError, validateChatSend } from "./chatSender.mjs";
import { MyCommentStore, collectMyComments } from "./myComments.mjs";
import { CreatorCenter } from "./creatorCenter.mjs";
import { LiveRooms } from "./liveRoom.mjs";
import { readDouyinFolders } from "./douyinFolders.mjs";
import { DirectApiClient, loadDirectSession, saveDirectSession, sameDirectSession, needsDirectSessionRefresh } from "./directApi.mjs";
import { readDirectCredentialMaterial, initializeDirectCredentialMaterial, completeDirectCredentialExport, requireDirectCredentials } from "./directCredentials.mjs";
import { DirectChatClient } from "./directChat.mjs";
import { fetchCustomStickers } from "./chatStickers.mjs";
import { fetchVoiceAudio, transcribeVoiceMessages, VOICE_BATCH_SIZE } from "./chatVoice.mjs";
import { BrowserConnectionError } from "./browserConnection.mjs";
import { writeDesktopTemplate } from "./desktopClient.mjs";
import { readDesktopSecurity } from "./desktopSecurity.mjs";
import { importedReadPermissions, parseReadPermissions } from "./readPermissions.mjs";

const HOME_URL = "https://www.douyin.com/";
const SELF_PROFILE_URL = "https://www.douyin.com/user/self";
const LOGIN_COOKIE_NAMES = new Set(["sessionid", "sessionid_ss", "sid_tt", "sid_guard"]);
const REQUIRED_TYPES = ["watch_history", "liked_videos", "favorite_videos"];
const TYPE_LABELS = { watch_history: "观看历史", liked_videos: "点赞列表", favorite_videos: "收藏列表" };
const SHORT_LABELS = { watch_history: "观看", liked_videos: "点赞", favorite_videos: "收藏" };
const PAGE_LABELS = { watch_history: "观看历史", liked_videos: "点赞", favorite_videos: "收藏" };
// 某一类接口给的东西用不了、或者翻不下去时只跳过这一类（抖音桌面端的登录态读点赞就回空响应）；
// 登录失效、限流、要验证这些是整个会话的问题，照旧停下
const SKIPPABLE_LIST_ERRORS = new Set(["invalid_json", "schema_changed", "http_error", "pagination_stalled", "pagination_missing"]);
const ENDPOINT_ACTIVATION_WAIT_MS = 8_000;
// ponytail: bound a broken cursor chain while still allowing the 100k-message
// local cap to be reached for a genuinely long friend conversation.
const CHAT_FRIEND_HISTORY_PAGE_LIMIT = 2_000;
// 读聊天历史时碰上这些就是整个账号读不了，不是某个好友的问题
const CHAT_ACCOUNT_ERRORS = new Set(["browser_reconnect_required", "browser_import_failed", "direct_session_missing", "write_credentials_missing",
  "login_required", "im_login_required", "session_rejected", "verification_required", "account_mismatch", "rate_limited"]);
const CONTEXT_CLOSE_TIMEOUT_MS = 5_000;
const DIRECT_CREDENTIAL_EXPORT_TIMEOUT_MS = 45_000;
const LEGACY_CHAT_OBSERVATION_WARNING = "聊天监听模式：使用无头浏览器自动读取；群聊只保存群名和消息统计，好友对话保存已加载的完整消息内容。";
const LEGACY_CHAT_SNAPSHOT_WARNING = "聊天读取（单次）：使用无头浏览器自动读取，完成后自动停止；群聊只保存群名和消息统计，好友对话保存已加载的完整消息内容。";
const LEGACY_CHAT_RECEPTION_WARNING = "聊天实时接收：整理历史后保持连接，新消息自动更新；暂停接收或关闭采集器后停止。群聊只保存群名和消息统计，好友对话保存已接收的内容。";
const DIRECT_COMPLETE_WARNING_PREFIX = "无界面读取完成：";
const DOWNLOAD_JOB_RETENTION_MS = 30 * 60 * 1_000;
const DOWNLOAD_JOB_LIMIT = 64;
const IDENTITY_REUSE_MS = 5 * 60 * 1_000;
// 读取让着前台：刷视频、探索、下载这几秒内有过请求，整份读取和聊天历史就先不翻下一页
const FOREGROUND_QUIET_MS = 5_000;

function currentChatWarnings(warnings) {
  return (warnings ?? []).filter((warning) => warning !== LEGACY_CHAT_OBSERVATION_WARNING
    && warning !== LEGACY_CHAT_RECEPTION_WARNING
    && warning !== LEGACY_CHAT_SNAPSHOT_WARNING
    && !warning.startsWith("本次聊天读取已启用已读回执拦截"));
}

class CollectorCancelledError extends Error {
  constructor() {
    super("collector_cancelled");
    this.name = "CollectorCancelledError";
  }
}

function recordCounts(records, chatMessages = [], chatConversations = []) {
  const groupIds = new Set((chatConversations ?? [])
    .filter((conversation) => conversation?.kind === "group")
    .map((conversation) => conversation.id));
  const friendMessageCount = (chatMessages ?? []).filter((message) => (
    message?.conversationType !== "group" && !groupIds.has(message?.conversationId)
  )).length;
  const groupMessageCount = (chatConversations ?? [])
    .filter((conversation) => conversation?.kind === "group")
    .reduce((total, conversation) => total + (Number.isSafeInteger(conversation.messageCount) ? conversation.messageCount : 0), 0);
  return {
    watch_history: records.watch_history?.length ?? 0,
    liked_videos: records.liked_videos?.length ?? 0,
    favorite_videos: records.favorite_videos?.length ?? 0,
    chat_messages: Math.min(Number.MAX_SAFE_INTEGER, friendMessageCount + groupMessageCount),
  };
}

export async function readLoginIdentity(page) {
  if (!page || typeof page.evaluate !== "function") return null;
  const raw = await page.evaluate(() => {
    const str = (value) => (typeof value === "string" && value) ? value : (typeof value === "number" && value ? String(value) : null);
    const pickUrl = (value) => typeof value === "string" ? (value || null)
      : Array.isArray(value?.url_list) ? (value.url_list.find((url) => typeof url === "string" && url) ?? null) : null;
    let rendered = null;
    try {
      rendered = JSON.parse(decodeURIComponent(globalThis.document?.getElementById("RENDER_DATA")?.textContent ?? ""))?.app?.user ?? null;
    } catch {
      // 页面没有或改了格式就只看 store
    }
    const current = globalThis.userInfoStore?.curLoginUserInfo;
    const source = current?.uid ? current : (rendered?.isLogin && rendered.info?.uid ? rendered.info : null);
    let saved = null;
    try {
      saved = JSON.parse(globalThis.localStorage?.getItem("user_info") ?? "null");
    } catch {
      // 坏缓存不影响别的字段
    }
    const savedSecUid = typeof saved?.uid === "string" && saved.uid.startsWith("MS4w") ? saved.uid : null;
    return {
      uid: str(source?.uid) ?? str(source?.user_id),
      secUid: str(source?.secUid) ?? str(source?.sec_uid) ?? savedSecUid,
      nickname: str(source?.nickname) ?? str(source?.realName) ?? str(saved?.nickname),
      avatar: pickUrl(source?.avatar300Url) ?? pickUrl(source?.avatarUrl)
        ?? pickUrl(source?.avatar_300x300) ?? pickUrl(source?.avatar_larger) ?? pickUrl(source?.avatar_thumb)
        ?? pickUrl(saved?.avatarUrl),
    };
  }).catch(() => null);
  if (!raw || typeof raw !== "object") return null;
  const text = (value, limit) => typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : null;
  const uid = /^\d{1,32}$/u.test(raw.uid ?? "") ? raw.uid : null;
  const secUid = text(raw.secUid, 200);
  if (!uid && !secUid) return null;
  return {
    uid,
    secUid,
    nickname: text(raw.nickname, 100),
    avatar: normalizeChatAvatarUrl(text(raw.avatar, 2_048)?.replace(/^http:\/\//iu, "https://")) ?? null,
  };
}

function mergeChatConversationSnapshots(previous = [], current = []) {
  const merged = new Map((current ?? []).map((conversation) => [conversation.id, conversation]));
  for (const conversation of previous ?? []) {
    const next = merged.get(conversation.id);
    if (!next) {
      merged.set(conversation.id, conversation);
      continue;
    }
    merged.set(conversation.id, {
      ...conversation,
      ...next,
      kind: conversation.kind === "group" || next.kind === "group"
        ? "group"
        : next.kind === "unknown" ? conversation.kind : next.kind,
      name: conversation.kind === "group"
        ? conversation.name ?? next.name ?? null
        : next.name ?? conversation.name ?? null,
      avatarUrl: normalizeChatAvatarUrl(next.avatarUrl) ?? normalizeChatAvatarUrl(conversation.avatarUrl) ?? null,
      messageCount: Math.max(conversation.messageCount ?? 0, next.messageCount ?? 0),
      ownMessageCount: Math.max(conversation.ownMessageCount ?? 0, next.ownMessageCount ?? 0),
    });
  }
  return [...merged.values()];
}

function accountMismatchError(nickname) {
  return new CollectorAdapterError("account_mismatch", `导入的登录凭据属于另一个抖音号${nickname ? `「${nickname}」` : ""}，这次读到的没有保存。请在「账号与采集」里重新连接浏览器，确认正确账号后导入凭据。`);
}

function safeMessage(error, fallback) {
  if (error instanceof Error && error.message === "login_timeout") return "登录等待已超时，请重新同步。";
  if (error instanceof DirectHistoryError || error?.code === "records_file_full") return error.message;
  if (error instanceof CollectorAdapterError) return error.message;
  if (error instanceof ChatAdapterError) return error.message;
  if (error instanceof BrowserConnectionError) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return "抖音网页加载超时，请检查网络后重试。";
  return fallback;
}

export async function closeContextWithin(context) {
  if (context?.externalBrowser) return;
  if (!context || typeof context.close !== "function") return;
  const closeTask = Promise.resolve().then(() => context.close());
  closeTask.catch(() => undefined);
  let timeout;
  let completed = false;
  const deadline = new Promise((resolve) => {
    timeout = setTimeout(resolve, CONTEXT_CLOSE_TIMEOUT_MS);
  });
  try {
    await Promise.race([
      closeTask.then(() => { completed = true; }, () => undefined),
      deadline,
    ]);
  } finally {
    clearTimeout(timeout);
  }
  if (completed) return;

  let browser = null;
  try {
    browser = typeof context.browser === "function" ? context.browser() : null;
  } catch {
    return;
  }
  if (!browser || typeof browser.close !== "function") return;
  const browserTask = Promise.resolve().then(() => browser.close()).catch(() => undefined);
  let browserTimeout;
  try {
    await Promise.race([
      browserTask,
      new Promise((resolve) => {
        browserTimeout = setTimeout(resolve, CONTEXT_CLOSE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(browserTimeout);
  }
}

function mergeRecordList(type, existingRecords, fetchedRecords) {
  if (type !== "watch_history") return structuredClone(fetchedRecords);
  const fetchedById = new Map(fetchedRecords.map((record) => [record.id, record]));
  const existingIds = new Set(existingRecords.map((record) => record.id));
  return [
    ...fetchedRecords.filter((record) => !existingIds.has(record.id)),
    ...existingRecords.map((record) => {
      const fresh = fetchedById.get(record.id);
      return fresh ? mergeRecords(record, fresh) : record;
    }),
  ].sort((left, right) => {
    const leftTime = left.occurredAt ? Date.parse(left.occurredAt) : 0;
    const rightTime = right.occurredAt ? Date.parse(right.occurredAt) : 0;
    return rightTime - leftTime;
  });
}

const COMPLETION_PAGE_LIMIT = 300;
const COMPLETION_OVERLAP_MS = 60 * 60 * 1000;

// 上次标到哪就从哪接着读，往回多读一小时，免得漏掉读取途中才看完的
export function completionScanFloor(records) {
  let newest = -Infinity;
  for (const record of records) {
    if (typeof record.watchCompleted === "boolean") newest = Math.max(newest, Date.parse(record.occurredAt ?? "") || -Infinity);
  }
  return newest - COMPLETION_OVERLAP_MS;
}

// 抖音的「已看完」只认每个视频最近那次观看：时间对上就是看完了；
// 视频不在列表里、而且这是它最新的一条，才算没看完。其余（比如后来又看了一遍）保持原样。
export function labelWatchCompletion(records, completed, coveredFromMs) {
  const latest = new Map();
  for (const record of records) {
    const at = Date.parse(record.occurredAt ?? "");
    if (record.videoId && at > (latest.get(record.videoId) ?? -Infinity)) latest.set(record.videoId, at);
  }
  return records.map((record) => {
    const at = Date.parse(record.occurredAt ?? "");
    if (record.occurredAtSource !== "platform_action" || record.mediaType === "live" || !record.videoId || !(at >= coveredFromMs)) return record;
    const completedAt = completed.get(record.videoId);
    // 上次读取时还停在这条上、后来看完了：抖音把时间挪到了离开那一刻，这条的「没看完」作废
    if (completedAt > at && record.watchCompleted === false) {
      const { watchCompleted, ...rest } = record;
      return rest;
    }
    const label = completedAt === at ? true : !completed.has(record.videoId) && latest.get(record.videoId) === at ? false : undefined;
    return label === undefined || record.watchCompleted === label ? record : { ...record, watchCompleted: label };
  });
}

// 直播观看历史通过 HTTP 按游标分页。
async function collectLiveHistoryRecords(context) {
  const endpoint = { kind: "live_history", pathname: "/webcast/feed/" };
  {
    const records = [], seen = new Set(); let cursor = "0";
    for (let page = 0; page < 50; page += 1) {
      if (seen.has(cursor)) throw new DirectHistoryError("pagination_stalled", "直播观看记录分页游标重复。");
      seen.add(cursor);
      const payload = await context.request(endpoint.pathname, { query: { request_tag_from: "web", need_map: "1", source_key: "drawer_hot_live_history", app_name: "douyin_web", live_id: "1", language: "zh-CN", max_time: cursor }, referer: `${SELF_PROFILE_URL}?showTab=record` });
      const result = normalizeDouyinResponse(endpoint, payload);
      records.push(...result.records);
      if (result.pagination.hasMore === false) return records;
      if (!/^\d{1,20}$/u.test(result.pagination.cursor ?? "")) throw new DirectHistoryError("pagination_missing", "直播观看记录缺少下一页游标。");
      cursor = result.pagination.cursor; await delay(300);
    }
    throw new DirectHistoryError("record_limit", "直播观看记录超过读取页数上限。");
  }
}

function finalizeDirectType(type, incremental, existingRecords, fetchedRecords, knownIds, rejectedIds, final = true) {
  if (type === "watch_history") {
    return mergeRecordList(type, existingRecords, fetchedRecords);
  }
  if (!incremental && final) return structuredClone(fetchedRecords);
  if (!incremental) {
    // 整份重读还没读完时，没读到的旧记录先留着，中途被打断也不会把本地记录截短；读完才按这次的结果整份替换
    const fetchedIds = new Set(fetchedRecords.map((record) => record.id));
    return [...fetchedRecords, ...existingRecords.filter((record) => !fetchedIds.has(record.id))];
  }

  const fetchedById = new Map(fetchedRecords.map((record) => [record.id, record]));
  return [
    ...fetchedRecords.filter((record) => !knownIds.has(record.id)),
    ...existingRecords
      .filter((record) => !rejectedIds.has(record.id))
      .map((record) => {
        const fresh = fetchedById.get(record.id);
        return fresh ? mergeRecords(record, fresh) : record;
      }),
  ];
}

async function firstVisible(locator, limit = 8) {
  const count = Math.min(await locator.count().catch(() => 0), limit);
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    if (await candidate.isVisible().catch(() => false)) return candidate;
  }
  return null;
}

async function clickFirstVisible(locator) {
  const count = Math.min(await locator.count().catch(() => 0), 8);
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    if (!await candidate.isVisible().catch(() => false)) continue;
    try {
      await candidate.click({ timeout: 5_000 });
      return true;
    } catch {
      // A covered or detached candidate should not prevent trying the next match.
    }
  }
  return false;
}

async function clickSemanticTarget(page, labels, {
  roles = ["tab", "link", "button", "menuitem"],
  allowText = false,
  timeoutMs = ENDPOINT_ACTIVATION_WAIT_MS,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  do {
    for (const label of labels) {
      const locators = [
        ...roles.flatMap((role) => [
          page.getByRole(role, { name: label, exact: true }),
          page.getByRole(role, { name: label, exact: false }),
        ]),
        page.getByLabel(label, { exact: true }),
        page.getByTitle(label, { exact: true }),
      ];
      if (allowText) locators.push(page.getByText(label, { exact: true }));

      for (const locator of locators) {
        if (await clickFirstVisible(locator)) return true;
      }
    }
    if (Date.now() >= deadline) break;
    await delay(250);
  } while (true);
  return false;
}

export function normalizeOwnProfileUrl(value) {
  try {
    const url = new URL(value, HOME_URL);
    if (url.protocol !== "https:" || !["douyin.com", "www.douyin.com"].includes(url.hostname)) return null;
    const match = url.pathname.match(/^\/user\/([^/?#]+)\/?$/u);
    if (!match || match[1] === "self") return null;
    url.hostname = "www.douyin.com";
    url.pathname = `/user/${match[1]}`;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export function profileTabUrl(profileUrl, tab) {
  const normalized = normalizeOwnProfileUrl(profileUrl);
  if (!normalized || !["record", "like", "favorite_collection", "favorite_folder"].includes(tab)) return null;
  const url = new URL(normalized);
  url.searchParams.set("showTab", tab);
  return url.toString();
}

async function findOwnProfileLink(page) {
  for (const label of ["我的", "我的主页", "个人主页", "进入个人主页"]) {
    const candidates = [
      page.getByRole("link", { name: label, exact: true }),
      page.getByRole("link", { name: label, exact: false }),
      page.locator('a[href*="/user/"]').filter({ hasText: label }),
    ];
    for (const locator of candidates) {
      const candidate = await firstVisible(locator);
      if (!candidate) continue;
      const href = await candidate.getAttribute("href").catch(() => null);
      const normalized = normalizeOwnProfileUrl(href);
      if (normalized) return normalized;
    }
  }
  return null;
}

async function visibleLoginControl(page) {
  if (!page || page.isClosed()) return false;
  for (const role of ["button", "link"]) {
    const candidate = await firstVisible(page.getByRole(role, { name: "登录", exact: true }), 4);
    if (candidate) return candidate;
  }
  return null;
}

export async function openLoginDialog(page) {
  if (!page || page.isClosed()) return false;
  for (const role of ["button", "link"]) {
    if (await clickFirstVisible(page.getByRole(role, { name: "登录", exact: true }))) return true;
  }
  return false;
}

async function hasVisibleLoginControl(page) {
  return Boolean(await visibleLoginControl(page));
}

export class DouyinCollector {
  constructor({ dataDirectory, signerDirectory, store, account = null, onAccountIdentity = null }) {
    this.dataDirectory = dataDirectory;
    this.signerDirectory = signerDirectory;
    this.store = store;
    this.groupHistory = new GroupHistory(dataDirectory);
    // 内容库「我的评论」：读取流程和发评论都往这一份里写
    this.myComments = new MyCommentStore(dataDirectory);
    this.context = null;
    this.contextHeadless = null;
    this.externalConnection = null;
    this.externalSource = null;
    this.externalSessionState = "reconnect_required";
    this.directApi = null;
    this.directApiPromise = null;
    this.syncPromise = null;
    this.syncStopRequested = false;
    this.foregroundAt = 0;
    this.accountUid = account?.uid ?? null;
    // 核对时发现浏览器里登录的是别的号；登回原来的号核对通过前，无界面读取也不做
    this.accountMismatch = false;
    this.onAccountIdentity = onAccountIdentity;
    this.chat = null;
    this.chatPromise = null;
    this.chatRunId = 0;
    this.chatSends = new Map();
    this.chatSendPromise = null;
    this.syncRunId = 0;
    this.syncMode = null;
    // 这一轮读取里本地原来没有的记录，按读到的顺序攒着给工作台边读边取；读完就清掉，那时整份记录已经存好了
    this.newRecords = { run: 0, items: [] };
    // 边采边存的最小间隔，快照是整份重写的，不能每页都写
    this.progressPersistIntervalMs = 1_500;
    this.rateLimitWaitsMs = RATE_LIMIT_WAITS_MS;
    this.chatHistoryPageLimit = CHAT_FRIEND_HISTORY_PAGE_LIMIT;
    this.snapshot = null;
    this.videoDownloadJobs = new Map();
    this.videoDownloadQueue = Promise.resolve();
    this.videoDownloadControllers = new Set();
    this.videoDownloadActive = null;
    // 下载完成后的可选通知。
    this.afterVideoDownload = null;
    this.liveRooms = new LiveRooms(this);
    this.creatorCenter = new CreatorCenter(this);
    this.statusRevision = 0;
    this.statusListeners = new Set();
    this.status = {
      state: "idle",
      phase: null,
      message: "等待同步",
      counts: recordCounts({ watch_history: [], liked_videos: [], favorite_videos: [] }, [], []),
      progress: null,
      updatedAt: null,
      browserOpen: false,
      code: null,
      // 记录读取仅使用 HTTP。
      syncMode: null,
      syncFull: false,
      // 聊天接收单独一份状态，这样它和记录读取、视频下载可以同时跑，互不覆盖对方的进度
      chat: { state: "idle", connection: null, message: null, progress: null, code: null },
      chatConnection: null,
      // 当前是哪个账号；昵称头像登录后从页面读到才有
      account: account ? { id: account.id, uid: account.uid ?? null, nickname: account.nickname ?? null, avatar: account.avatar ?? null } : null,
    };
  }

  async initialize() {
    // Download jobs are intentionally in-memory only. Remove orphaned files
    // from a previous collector process because there is no job metadata left
    // that could authorize serving them after a restart.
    await rm(path.join(this.dataDirectory, "downloads"), { recursive: true, force: true }).catch(() => undefined);
    this.snapshot = await this.store.load();
    this.snapshot.chatMessages ??= [];
    this.snapshot.chatConversations ??= [];
    this.snapshot.warnings = currentChatWarnings(this.snapshot.warnings);
    try {
      const source = JSON.parse(await readFile(path.join(this.dataDirectory, "external-browser.json"), "utf8"));
      if (["app", "chrome", "edge", "comet", "desktop"].includes(source.browser)) this.externalSource = source;
    } catch { /* Credentials remain account-bound even when an older cache has no source marker. */ }
    try {
      const session = await loadDirectSession(this.dataDirectory, this.accountUid);
      if (this.getReadPermissions().videos) await loadDirectHistoryTemplate(this.dataDirectory);
      // 抖音桌面端只导出读接口要用的登录态，没有写操作凭据也算可用；要写的时候会单独再校验
      if (this.externalSource?.browser !== "desktop") requireDirectCredentials(session);
      // A browser's short token can expire while the imported login remains
      // usable. Verify the actual HTTP identity before asking for a new import.
      this.externalSessionState = "ready";
    } catch (error) { this.reconnectCause = error; /* Missing, incomplete or expired credentials need an explicit CDP import. */ }
    this.updateStatus({
      counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations),
      updatedAt: this.snapshot.updatedAt,
    });
  }

  updateStatus(patch) {
    // 错误码只跟着 error 状态走，进入其他状态时清掉，别让上一次的错误码留在新状态里
    if (patch.state && patch.state !== "error") patch = { code: null, ...patch };
    this.status = { ...this.status, ...patch };
    this.statusRevision += 1;
    for (const listener of this.statusListeners) {
      try { listener(this.getStatus()); } catch { /* A disconnected UI must not interrupt collection. */ }
    }
  }

  // 聊天接收只写自己这份状态，顶层 chatConnection 留作旧字段的镜像
  updateChat(patch) {
    if (patch.state) patch = { directoryReady: false, groupProgress: null, ...patch };
    if (patch.state && patch.state !== "error") patch = { code: null, ...patch };
    const chat = { ...this.status.chat, ...patch };
    this.updateStatus({ chat, chatConnection: chat.connection });
  }

  getStatus() {
    return { ...structuredClone(this.status), revision: this.statusRevision, recordsRevision: this.store?.recordsRevision,
      readPermissions: this.getReadPermissions(),
      browserSource: { mode: "cdp", browser: this.externalSource?.browser ?? null,
        connected: this.externalConnection?.connected === true, credentials: this.externalSessionState } };
  }

  getReadPermissions() {
    return importedReadPermissions(this.externalSource);
  }

  assertReadPermission(kind) {
    if (!this.getReadPermissions()[kind]) throw new BrowserConnectionError(`${kind}_read_disabled`,
      `当前账号未开启读取${kind === "videos" ? "视频" : "聊天"}。请在「账号与采集」里重新导入凭据并勾选对应权限。`, 403);
  }

  externalSessionError(error, { fromRequest = false } = {}) {
    if (!["direct_session_missing", "write_credentials_missing", "login_required", "im_login_required", "session_rejected",
      "verification_required", "account_mismatch", "template_missing", "template_invalid", "template_mismatch"].includes(error?.code)) return error;
    if (this.directApi) this.directApi.verifiedAt = 0;
    if (this.externalSessionState === "exporting") {
      const problem = new DirectHistoryError("browser_import_failed", `浏览器账号已识别，但凭据导入未完成。${error.message}`);
      problem.cause = error;
      return problem;
    }
    // 单个接口的拒绝、风控或缺少操作证书只中止当前操作。下一次任务仍会核对账号身份。
    if ((fromRequest && error.code !== "account_mismatch")
      || ["session_rejected", "verification_required", "write_credentials_missing"].includes(error.code)) return error;
    this.externalSessionState = "reconnect_required";
    this.reconnectCause = error;
    const problem = this.reconnectError(error);
    // Each caller owns its task state; only publish the shared credential flag here.
    this.updateStatus({});
    return problem;
  }

  // 提示里带上原因的第一句，光看用户截图就能分清是被踢下线、账号不符还是凭据文件不全
  reconnectError(cause) {
    const reason = String(cause?.message ?? "").split(/[，。]/u)[0];
    const problem = new DirectHistoryError("browser_reconnect_required",
      `导入的登录凭据已失效或不完整${reason ? `（${reason}）` : ""}，请在「账号与采集」里重新扫码登录或连接浏览器，完成登录或验证后再次导入。`);
    // 调用方要分清是登录失效还是安全验证
    problem.cause = cause;
    return problem;
  }

  async detachExternalBrowser() {
    const connection = this.externalConnection;
    this.externalConnection = null;
    if (connection && this.context === connection.context) {
      this.context = null;
      this.contextHeadless = null;
    }
    await connection?.disconnect();
  }

  // 导入期间仍按候选 UID 校验浏览器和直连请求，全部通过之后再更新账号目录。
  beginAccountImport(identity) {
    const previous = { accountUid: this.accountUid, accountMismatch: this.accountMismatch, reconnectCause: this.reconnectCause,
      externalSource: this.externalSource, externalSessionState: this.externalSessionState };
    this.pendingIdentity = identity;
    this.accountUid = identity.uid;
    this.accountMismatch = false;
    return previous;
  }

  async commitAccountImport() {
    const identity = this.pendingIdentity;
    this.pendingIdentity = null;
    this.externalSessionState = "ready";
    this.reconnectCause = null;
    await this.applyAccountIdentity(identity, { force: true });
  }

  async attachExternalBrowser(connection, identity, page, readPermissions = this.getReadPermissions()) {
    readPermissions = parseReadPermissions(readPermissions);
    if (!connection.connected || !identity?.uid) throw new BrowserConnectionError("browser_login_required", "请先在浏览器里登录抖音，再重新连接。");
    if (this.accountUid && this.accountUid !== identity.uid) throw accountMismatchError(identity.nickname);
    await this.close();
    const files = ["direct-session.json", "direct-history-template.json", "external-browser.json"];
    const backups = await Promise.all(files.map(async name => {
      try { return await readFile(path.join(this.dataDirectory, name)); }
      catch (error) { if (error.code === "ENOENT") return null; throw error; }
    }));
    const previous = this.beginAccountImport(identity);
    // Bootstrap the complete HTTP session while attached. A failed refresh
    // restores the previous import instead of destroying usable credentials.
    try {
      await Promise.all(files.slice(0, 2).map(name => rm(path.join(this.dataDirectory, name), { force: true })));
      this.externalSource = { browser: connection.browser, readPermissions };
      this.externalSessionState = "exporting";
      await writeFile(path.join(this.dataDirectory, "external-browser.json"), `${JSON.stringify(this.externalSource)}\n`, { mode: 0o600 });
      this.externalConnection = connection;
      this.context = connection.context;
      this.contextHeadless = false;
      this.updateStatus({ state: "idle", phase: null, progress: null, browserOpen: true, message: "正在导出登录凭据，完成前请保持浏览器打开。" });
      connection.context.once("close", () => {
        if (this.externalConnection !== connection) return;
        this.externalConnection = null;
        this.context = null;
        this.contextHeadless = null;
        this.updateStatus({ browserOpen: false });
      });
      await this.cacheDirectSession(connection.context, page, identity);
      await this.ensureDirectApi({ history: readPermissions.videos, security: true });
      const imported = await loadDirectSession(this.dataDirectory, identity.uid);
      if (readPermissions.videos) await loadDirectHistoryTemplate(this.dataDirectory);
      requireDirectCredentials(imported);
      await this.detachExternalBrowser();
      await this.commitAccountImport();
      this.updateStatus({ state: "idle", phase: null, progress: null, browserOpen: false,
        message: connection.browser === "app"
          ? `已导入「${identity.nickname || "抖音账号"}」的登录凭据；凭据失效后再到「账号与采集」里扫码登录。`
          : `已导入 ${connection.label} 中「${identity.nickname || "抖音账号"}」的登录凭据，可以关闭浏览器；凭据失效后再重新连接。` });
    } catch (error) {
      await this.close();
      Object.assign(this, previous, { pendingIdentity: null });
      await Promise.all(files.map((name, index) => backups[index] === null
        ? rm(path.join(this.dataDirectory, name), { force: true })
        : writeFile(path.join(this.dataDirectory, name), backups[index], { mode: 0o600 })));
      if (!this.externalSource) {
        this.externalSource = { browser: connection.browser };
        await writeFile(path.join(this.dataDirectory, "external-browser.json"), `${JSON.stringify(this.externalSource)}\n`, { mode: 0o600 });
      }
      this.updateStatus({ state: "error", phase: null, progress: null, browserOpen: false,
        message: safeMessage(error, "登录凭据导入未完成，请重新连接后重试。") });
      throw error;
    }
  }

  // 抖音桌面端：登录态直接从本机客户端取。没有浏览器连接，也不开调试端口
  async attachDesktopClient({ identity, cookies, userAgent, webid, directory, readPermissions = this.getReadPermissions() }) {
    readPermissions = parseReadPermissions(readPermissions);
    if (!identity?.uid) throw new BrowserConnectionError("desktop_login_required", "抖音桌面端里没有可用的登录账号，请先在客户端登录。");
    if (this.accountUid && this.accountUid !== identity.uid) throw accountMismatchError(identity.nickname);
    await this.close();
    const files = ["direct-session.json", "direct-history-template.json", "external-browser.json"];
    const backups = await Promise.all(files.map(async (name) => {
      try { return await readFile(path.join(this.dataDirectory, name)); }
      catch (error) { if (error.code === "ENOENT") return null; throw error; }
    }));
    const previous = this.beginAccountImport(identity);
    try {
      this.externalSource = { browser: "desktop", readPermissions };
      this.externalSessionState = "exporting";
      await writeFile(path.join(this.dataDirectory, "external-browser.json"), `${JSON.stringify(this.externalSource)}\n`, { mode: 0o600 });
      this.updateStatus({ state: "idle", phase: null, progress: null, browserOpen: false, message: "正在读取抖音桌面端的登录凭据。" });
      await writeDesktopTemplate(this.dataDirectory, { cookies, webid, userAgent });
      const template = await loadDirectHistoryTemplate(this.dataDirectory);
      // 客户端里同一套 ticket-guard 材料也能用：取到就一起导入，聊天和需要签名的操作都走它
      const security = await readDesktopSecurity({ directory, cookies, uid: identity.uid, userAgent }).catch(() => null);
      await saveDirectSession(this.dataDirectory, { version: 1, uid: identity.uid, secUid: identity.secUid ?? null,
        userAgent, values: template.values, requestHeaders: template.headers, cookies, ...(security ? { security } : {}) });
      await this.ensureDirectApi({ history: readPermissions.videos, security: Boolean(security) });
      await this.commitAccountImport();
      this.updateStatus({ state: "idle", phase: null, progress: null, browserOpen: false,
        message: security
          ? `已导入抖音桌面端里「${identity.nickname || "抖音账号"}」的登录凭据和操作证书，聊天与读取都不需要再打开客户端。`
          : `已导入抖音桌面端里「${identity.nickname || "抖音账号"}」的登录凭据，之后不打开客户端也能继续读取；聊天还需要客户端的操作证书，下次打开客户端再导入一次即可。` });
    } catch (error) {
      await this.close();
      Object.assign(this, previous, { pendingIdentity: null });
      await Promise.all(files.map((name, index) => backups[index] === null
        ? rm(path.join(this.dataDirectory, name), { force: true })
        : writeFile(path.join(this.dataDirectory, name), backups[index], { mode: 0o600 })));
      this.updateStatus({ state: "error", message: safeMessage(error, "抖音桌面端凭据导入未完成，请重试。") });
      throw error;
    }
  }

  async disconnectExternalBrowser() {
    await this.detachExternalBrowser();
    this.updateStatus({ browserOpen: false, message: this.externalSessionState === "ready"
      ? "已断开浏览器，导入的凭据仍可供接口使用；失效后再重新连接。"
      : "请重新扫码登录或连接浏览器，再导入登录凭据。" });
  }

  subscribeStatus(listener) {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  getSnapshot() {
    return structuredClone(this.snapshot);
  }

  // 只来了聊天时界面取这一份就够，不用每条消息都搬一遍几 MB 的记录
  getChatSnapshot() {
    const { schemaVersion, updatedAt, chatMessages, chatConversations, warnings } = this.snapshot;
    return structuredClone({ schemaVersion, updatedAt, chatMessages, chatConversations, warnings });
  }

  // 读取中只取第 after 条以后新读到的记录；问的不是这一轮就从头给，工作台按返回的 run 和 after 对齐
  getNewRecords(run, after) {
    const from = run === this.newRecords.run ? Math.min(after, this.newRecords.items.length) : 0;
    return { run: this.newRecords.run, after: from, records: this.newRecords.items.slice(from) };
  }

  // 存盘前核对浏览器里登录的还是不是这个账号：换成别的抖音号就抛 account_mismatch，两个人的记录不能混进一份；
  // 是同一个号就顺手更新昵称头像（不用等）。读不到身份一律放行，不能耽误采集
  async assertAccountMatches(page) {
    const identity = await readLoginIdentity(page).catch(() => null);
    if (this.externalSource && !identity?.uid) throw new BrowserConnectionError("browser_identity_unavailable", "没有确认浏览器里的登录账号，请完成登录或验证后重试。");
    if (!identity) return;
    if (this.accountUid && identity.uid && identity.uid !== this.accountUid) {
      this.accountMismatch = true;
      throw accountMismatchError(identity.nickname);
    }
    if (identity.uid) this.accountMismatch = false;
    void this.applyAccountIdentity(identity);
    if (identity.uid && this.context) await this.cacheDirectSession(this.context, page, identity).catch(() => {});
  }

  async cacheDirectSession(context, page, identity, { updateApi = true } = {}) {
    const template = await loadDirectHistoryTemplate(this.dataDirectory).catch(() => null);
    const userAgent = context.externalBrowser ? await page.evaluate(() => navigator.userAgent)
      : template?.headers["user-agent"] ?? await page.evaluate(() => navigator.userAgent);
    const previous = await loadDirectSession(this.dataDirectory, identity.uid).catch(() => null);
    const next = { version: 1, uid: identity.uid, secUid: identity.secUid,
      userAgent, values: template?.values ?? {}, requestHeaders: template?.headers ?? {}, cookies: await context.cookies() };
    if (previous && sameDirectSession(previous, next)) next.security = previous.security;
    const session = await saveDirectSession(this.dataDirectory, next);
    // A chat identity refresh must not dispose an HTTP request currently reading records.
    if (!updateApi) return session;
    if (this.directApi && !sameDirectSession(this.directApi.session, session)) {
      await this.directApi.close(); this.directApi = null;
    } else this.directApi?.replaceSession(session);
    return session;
  }

  async ensureDirectApi({ history = false, security = false, recent = false, signal } = {}) {
    if (history) this.assertReadPermission("videos");
    signal?.throwIfAborted();
    // 卡在「需要重连」时沿用当初的原因，别让后面每次重试都变成笼统的一句
    if (this.externalSessionState === "reconnect_required" && !this.externalConnection?.connected)
      throw this.reconnectError(this.reconnectCause);
    if (this.accountMismatch) throw accountMismatchError();
    // 换了登录 directApi 会重建，被抖音拒绝过也会清掉时间，这两种情况都要重新核对
    if (recent && Date.now() - this.directApi?.verifiedAt < IDENTITY_REUSE_MS) return this.directApi;
    if (this.directApiPromise) {
      const api = await this.directApiPromise;
      if (security) await this.ensureDirectWriteCredentials(api, signal);
      return api;
    }
    const work = (async () => {
      let session;
      try {
        session = await loadDirectSession(this.dataDirectory, this.accountUid);
        if (this.externalSource && this.externalConnection?.connected) {
          const cookies = await this.externalConnection.context.cookies();
          if (!sameDirectSession(session, { ...session, cookies }))
            throw new DirectHistoryError("direct_session_missing", "浏览器登录态已变化，需要重新核对账号。");
          session = await saveDirectSession(this.dataDirectory, { ...session, cookies });
        }
        if ((history || (this.getReadPermissions().videos && !session.values.webid)) && !await loadDirectHistoryTemplate(this.dataDirectory).catch(() => null))
          throw new DirectHistoryError("direct_session_missing", "登录会话尚未完成请求参数初始化。");
      }
      catch (error) {
        if (error?.code !== "direct_session_missing") throw error;
        if (!this.externalConnection?.connected) throw error;
        // Existing profiles need one session export. Subsequent reads use only the cached HTTP session.
        const context = this.ensureImportBrowser();
        const page = await context.newPage();
        try {
          await page.goto(SELF_PROFILE_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
          signal?.throwIfAborted();
          if (!await this.hasLoginSession(context, page)) throw new DirectHistoryError("login_required", "请先在采集器中登录抖音。");
          await this.assertAccountMatches(page);
          if (history || (this.getReadPermissions().videos && !session?.values.webid)) {
            await this.prepareDirectHistoryTemplate(context, page, this.syncRunId);
            const cached = await loadDirectSession(this.dataDirectory, this.accountUid);
            const template = await loadDirectHistoryTemplate(this.dataDirectory);
            await saveDirectSession(this.dataDirectory, { ...cached, values: template.values, userAgent: template.headers["user-agent"] });
          }
          session = await loadDirectSession(this.dataDirectory, this.accountUid);
        } finally {
          await page.close().catch(() => {});
        }
      }
      const template = history ? await loadDirectHistoryTemplate(this.dataDirectory)
        : await loadDirectHistoryTemplate(this.dataDirectory).catch(() => null);
      if (template) session = { ...session, values: template.values, requestHeaders: template.headers };
      if (this.directApi && !sameDirectSession(this.directApi.session, session)) {
        await this.directApi.close(); this.directApi = null;
      }
      this.directApi ??= new DirectApiClient(session, { dataDirectory: this.dataDirectory, directory: this.signerDirectory,
        onSessionError: error => this.externalSessionError(error, { fromRequest: true }) });
      this.directApi.replaceSession(session);
      try {
        // Refresh through the browser while importing; a detached cache still
        // has to pass the platform's HTTP identity check before any task runs.
        if (security || (this.externalConnection?.connected && needsDirectSessionRefresh(this.directApi.session)))
          await this.ensureDirectWriteCredentials(this.directApi, signal);
        const identity = await this.directApi.verifyIdentity(this.accountUid, signal);
        await this.applyAccountIdentity(identity);
        if (this.directApi) this.directApi.verifiedAt = Date.now();
        return this.directApi;
      } catch (error) {
        if (error?.code === "account_mismatch") this.accountMismatch = true;
        await this.directApi?.close(); this.directApi = null;
        throw error;
      }
    })();
    this.directApiPromise = work;
    let api;
    try { api = await work; }
    catch (error) { throw this.externalSessionError(error); }
    finally { if (this.directApiPromise === work) this.directApiPromise = null; }
    return api;
  }

  async ensureDirectWriteCredentials(api, signal) {
    try {
      const credentials = requireDirectCredentials(api.session);
      if (!needsDirectSessionRefresh(api.session) || !this.externalConnection?.connected) return credentials;
    } catch (error) { if (error.code !== "write_credentials_missing") throw error; }
    if (!this.externalConnection?.connected)
      throw this.externalSessionError(new DirectHistoryError("write_credentials_missing", "导入的签名凭据需要刷新。"));
    if (this.directSecurityPromise) return this.directSecurityPromise;
    const work = (async () => {
      const context = this.ensureImportBrowser();
      const page = await context.newPage();
      try {
        await page.goto(SELF_PROFILE_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
        // The page can identify the account before its security SDK finishes
        // initializing. Allow a cold browser to finish the paired export.
        const deadline = Date.now() + DIRECT_CREDENTIAL_EXPORT_TIMEOUT_MS;
        let initialized = false;
        let missing = ["登录账号信息"];
        while (Date.now() < deadline) {
          signal?.throwIfAborted();
          const identity = await readLoginIdentity(page);
          if (identity?.uid && identity.uid !== api.session.uid) throw accountMismatchError(identity.nickname);
          if (identity?.uid) {
            const material = await page.evaluate(readDirectCredentialMaterial);
            if (material) {
              // 页面初始化可能刚刷新 Cookie，旧 HTTP 会话里的快照还没有这枚令牌。
              const cookies = await context.cookies();
              material.msToken = [context.directMsToken, ...cookies.filter(cookie => cookie.name === "msToken").map(cookie => cookie.value)]
                .find(value => /^[A-Za-z0-9+/_=-]{100,1024}$/u.test(value || "")) || "";
            }
            missing = [[material?.trait?.blob, "设备校验信息"], [material?.ticket && material.tsSign, "登录票据"],
              [material?.privateKey && material.clientCert, "签名证书"], [material?.msToken, "会话令牌"]]
              .filter(([ready]) => !ready).map(([, label]) => label);
            if (!missing.length) {
              // A fresh login to the same account rotates Cookies. Complete
              // its paired export before replacing the active HTTP client.
              const session = await this.cacheDirectSession(context, page, identity, { updateApi: false });
              // Export with the browser's current Cookie jar, independently
              // of a previously created HTTP context.
              const exporter = new DirectApiClient(session, { dataDirectory: api.dataDirectory, directory: api.directory,
                requestFactory: api.requestFactory, signer: api.signer });
              try {
                const security = await completeDirectCredentialExport(exporter, material);
                api.replaceSession(exporter.session);
                return security;
              } finally { await exporter.close(); }
            }
            if (!initialized) initialized = await page.evaluate(initializeDirectCredentialMaterial);
          }
          await delay(500, undefined, { signal });
        }
        throw new DirectHistoryError("write_credentials_missing", `未能获取${missing.join("、")}，请在浏览器刷新抖音页面，完成登录或验证后重新连接。`);
      } finally {
        await page.close().catch(() => {});
      }
    })();
    this.directSecurityPromise = work;
    try { return await work; } finally { if (this.directSecurityPromise === work) this.directSecurityPromise = null; }
  }

  // 昵称头像和已知的不一样才报；名单先落盘再推状态，前端收到新昵称会马上去拉名单
  async applyAccountIdentity(identity, { force = false } = {}) {
    if (this.pendingIdentity) {
      this.pendingIdentity = { ...this.pendingIdentity, nickname: identity.nickname ?? this.pendingIdentity.nickname,
        avatar: identity.avatar ?? this.pendingIdentity.avatar };
      return;
    }
    const current = this.status.account;
    if (!current) return;
    const nickname = identity.nickname ?? current.nickname;
    const avatar = identity.avatar ?? current.avatar;
    const uid = identity.uid ?? this.accountUid;
    if (!force && nickname === current.nickname && avatar === current.avatar && uid === this.accountUid) return;
    this.accountUid = uid;
    try {
      await this.onAccountIdentity?.(identity);
    } catch {
      // 回写账号列表失败不影响采集
    }
    this.updateStatus({ account: { ...this.status.account, uid, nickname, avatar } });
  }

  // 只算要存成文件的下载；边下边播可以直接停掉
  hasSavingVideoDownload() {
    return [...this.videoDownloadJobs.values()].some((job) => !job.playback && (job.status === "queued" || job.status === "running"));
  }

  noteForeground() {
    this.foregroundAt = Date.now();
  }

  // ponytail: 一直有人在刷就一直等，读取会拖到空下来；stopped() 为真时不等了，交给调用方的检查去停
  async yieldToForeground(stopped) {
    while (Date.now() - this.foregroundAt < FOREGROUND_QUIET_MS && !stopped()) await delay(500);
  }

  hasActiveVideoDownload() {
    return this.videoDownloadActive !== null
      || [...this.videoDownloadJobs.values()].some((job) => job.status === "queued" || job.status === "running");
  }

  oldestTerminalVideoDownloadJob() {
    return [...this.videoDownloadJobs.values()]
      .filter((job) => job.status !== "queued" && job.status !== "running")
      .sort((left, right) => {
        const leftTime = Date.parse(left.updatedAt ?? left.createdAt ?? "");
        const rightTime = Date.parse(right.updatedAt ?? right.createdAt ?? "");
        return (Number.isFinite(leftTime) ? leftTime : 0) - (Number.isFinite(rightTime) ? rightTime : 0);
      })[0] ?? null;
  }

  scheduleVideoDownloadFileCleanup(job) {
    if (typeof job?.filePath !== "string" || !job.filePath) return;
    const downloadsDirectory = path.resolve(this.dataDirectory, "downloads");
    if (job.trackDirectory && path.dirname(path.resolve(job.trackDirectory)) === downloadsDirectory && path.basename(job.trackDirectory).startsWith("tracks-")) {
      void rm(job.trackDirectory, { recursive: true, force: true }).catch(() => undefined);
      return;
    }
    const resolved = path.resolve(job.filePath);
    if (resolved === downloadsDirectory || !resolved.startsWith(`${downloadsDirectory}${path.sep}`)) return;
    void rm(resolved, { force: true }).catch(() => undefined);
  }

  retireVideoDownloadJob(job) {
    if (!job || this.videoDownloadJobs.get(job.id) !== job) return false;
    this.videoDownloadJobs.delete(job.id);
    clearTimeout(job.releaseTimer);
    this.scheduleVideoDownloadFileCleanup(job);
    return true;
  }

  pruneVideoDownloadJobs() {
    const cutoff = Date.now() - DOWNLOAD_JOB_RETENTION_MS;
    for (const job of this.videoDownloadJobs.values()) {
      const updatedAt = Date.parse(job.updatedAt ?? job.createdAt ?? "");
      if (job.status === "queued" || job.status === "running") continue;
      if (Number.isFinite(updatedAt) && updatedAt >= cutoff) continue;
      this.retireVideoDownloadJob(job);
    }
    while (this.videoDownloadJobs.size > DOWNLOAD_JOB_LIMIT) {
      const oldest = this.oldestTerminalVideoDownloadJob();
      if (!oldest) break;
      this.retireVideoDownloadJob(oldest);
    }
  }

  reserveVideoDownloadJobSlot() {
    this.pruneVideoDownloadJobs();
    while (this.videoDownloadJobs.size >= DOWNLOAD_JOB_LIMIT) {
      const oldest = this.oldestTerminalVideoDownloadJob();
      if (!oldest) {
        throw new VideoDownloadError("download_job_limit", "视频下载任务队列已满，请稍后重试。", { retryable: true });
      }
      this.retireVideoDownloadJob(oldest);
    }
  }

  publicVideoDownloadJob(job) {
    if (!job) return null;
    return {
      id: job.id,
      sourceUrl: job.sourceUrl,
      status: job.status,
      fileName: job.fileName,
      ...(job.mode && job.mode !== "combined" ? { mode: job.mode } : {}),
      ...(job.savedFileNames ? { savedOnDesktop: true, fileNames: job.savedFileNames }
        : job.files ? { fileNames: job.files.map(file => file.fileName) } : {}),
      bytes: job.bytes,
      totalBytes: job.totalBytes ?? null,
      ...(job.status === "failed" && !job.playback ? { limitBytes: job.maxBytes ?? videoDownloadLimits.maxMediaBytes } : {}),
      errorCode: job.errorCode,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      ...(job.video ? { video: job.video } : {}),
      ...(Array.isArray(job.evidence) && job.evidence.length ? { evidence: job.evidence.slice(-20) } : {}),
      ...(job.playback ? { streamKey: job.streamKey } : {}),
      // 图文播放：图片和配乐由播放器直接加载，实况短视频只给个有无，地址走 /stream?live=序号
      ...(job.stream?.images ? {
        images: job.stream.images.map((image) => ({ url: image.url, live: Boolean(image.live) })),
        music: job.stream.music,
      } : {}),
      ...(job.stream?.article ? { article: job.stream.article, music: job.stream.music } : {}),
    };
  }

  touchVideoDownloadJob(job, patch = {}) {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    return this.publicVideoDownloadJob(job);
  }

  startVideoDownload(sourceUrl, { playback = false, saveCopy, fromExtension = false, quality = "auto", mode = "combined", maxBytes, timeoutMs } = {}) {
    this.assertReadPermission("videos");
    const normalizedSourceUrl = normalizeDouyinVideoUrl(sourceUrl);
    if (this.visibleBrowserWorkRunning()) {
      throw new VideoDownloadError("collector_busy", "采集器正在执行其他任务，请稍后再试。", { retryable: true });
    }
    this.reserveVideoDownloadJobSlot();
    const now = new Date().toISOString();
    const job = {
      id: randomUUID(),
      playback,
      saveCopy,
      fromExtension,
      quality,
      mode,
      // 直接存盘无需把媒体返回给渲染进程，可使用原片备份的大小和时长上限。
      maxBytes: maxBytes ?? (saveCopy ? ANALYSIS_MAX_MEDIA_BYTES : undefined),
      timeoutMs: timeoutMs ?? (saveCopy ? ANALYSIS_DOWNLOAD_TIMEOUT_MS : undefined),
      ...(playback ? { streamKey: randomBytes(24).toString("base64url") } : {}),
      sourceUrl: normalizedSourceUrl,
      status: "queued",
      fileName: null,
      filePath: null,
      bytes: null,
      errorCode: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
      evidence: [],
    };
    this.videoDownloadJobs.set(job.id, job);
    if (playback) {
      // Bound orphaned playback jobs even when a tab disappears before receiving its ID.
      job.releaseTimer = setTimeout(() => this.releaseVideoPlayback(job.id), 120_000);
      job.releaseTimer.unref?.();
    }
    const run = this.videoDownloadQueue
      .catch(() => undefined)
      .then(() => this.runVideoDownloadJob(job));
    this.videoDownloadQueue = run.catch(() => undefined);
    return this.publicVideoDownloadJob(job);
  }

  releaseVideoPlayback(jobId) {
    const job = this.videoDownloadJobs.get(jobId);
    if (!job) return true;
    if (!job.playback) return false;
    job.released = true;
    job.controller?.abort();
    if (job.status !== "running") {
      if (job.status === "queued") job.status = "failed";
      this.retireVideoDownloadJob(job);
    }
    return true;
  }

  /** 用户取消一条存盘下载：排队的直接结束，在跑的中断请求（半截的 .part 文件由下载函数自己删）。任务留着，页面还要读到「已取消」。 */
  cancelVideoDownload(jobId) {
    const job = this.videoDownloadJobs.get(jobId);
    if (!job || job.playback || (job.status !== "queued" && job.status !== "running")) return false;
    job.cancelled = true;
    if (job.status === "queued") {
      this.touchVideoDownloadJob(job, { status: "failed", errorCode: "cancelled", error: "视频下载已取消。", completedAt: new Date().toISOString() });
    } else job.controller?.abort();
    return true;
  }

  /** 复用播放器的下载队列和账号权限；取消解析只影响它自己发起的下载。 */
  async downloadVideoForAnalysis(videoId, signal, mode = "combined") {
    signal.throwIfAborted();
    const { id } = this.startVideoDownload(`https://www.douyin.com/video/${videoId}`, {
      mode,
      maxBytes: ANALYSIS_MAX_MEDIA_BYTES,
      timeoutMs: ANALYSIS_DOWNLOAD_TIMEOUT_MS,
    });
    const job = this.videoDownloadJobs.get(id);
    const run = this.videoDownloadQueue;
    let stop;
    const cancelled = new Promise((_, reject) => {
      stop = () => {
        if (job.status === "queued") this.touchVideoDownloadJob(job, { status: "failed", errorCode: "cancelled" });
        job.controller?.abort();
        reject(signal.reason);
      };
      signal.addEventListener("abort", stop, { once: true });
    });
    try {
      await Promise.race([run, cancelled]);
      signal.throwIfAborted();
      const file = this.getVideoDownloadFilePath(id);
      if (!file) throw Object.assign(new Error(job.error || "没有取得原片。"), { code: job.errorCode || "download_failed" });
      // 图文作品下载下来是一包图片
      if (/\.zip$/iu.test(file)) throw Object.assign(new Error("这是图文作品，没有视频可以解析。"), { code: "not_video" });
      if (job.video?.videoId && String(job.video.videoId) !== videoId)
        throw Object.assign(new Error("取得的文件不是当前作品的视频。"), { code: "not_video" });
      return file;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** The player's <video> cannot send the session header, so each playback job carries its own key. */
  playbackStream(jobId, key, live = null) {
    if (!this.getReadPermissions().videos) return null;
    const job = this.videoDownloadJobs.get(jobId);
    const expected = Buffer.from(job?.stream ? job.streamKey : "");
    const given = Buffer.from(String(key ?? ""));
    if (!expected.length || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    // Playing can outlast the orphan timer; the player's DELETE or retention pruning ends it now.
    clearTimeout(job.releaseTimer);
    this.touchVideoDownloadJob(job);
    if (live === null) return job.stream.url || job.stream.cachedFile ? job.stream : null;
    const url = job.stream.images?.[Number(live)]?.live;
    return url ? { url, referer: job.stream.referer } : null;
  }

  getVideoDownloadJob(jobId, { extensionOnly = false } = {}) {
    this.pruneVideoDownloadJobs();
    const job = this.videoDownloadJobs.get(jobId);
    if (extensionOnly) return job?.fromExtension
      ? { id: job.id, status: job.status, fileName: job.savedFileNames?.[0] ?? null,
        ...(job.savedFileNames?.length > 1 ? { fileNames: job.savedFileNames } : {}), error: job.error } : null;
    return this.publicVideoDownloadJob(job);
  }

  getVideoDownloadFilePath(jobId, index = 0) {
    const job = this.videoDownloadJobs.get(jobId);
    if (!job || job.status !== "complete" || !job.filePath) return null;
    const filePath = index === 0 ? job.filePath : job.files?.[index]?.filePath;
    if (!filePath) return null;
    const downloadsDirectory = path.resolve(this.dataDirectory, "downloads");
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(`${downloadsDirectory}${path.sep}`)) return null;
    return resolved;
  }

  async runVideoDownloadJob(job) {
    if (!job || job.status !== "queued") return;
    if (this.videoDownloadActive) {
      this.touchVideoDownloadJob(job, {
        status: "failed",
        errorCode: "collector_busy",
        error: "采集器正在执行其他下载任务，请稍后再试。",
        completedAt: new Date().toISOString(),
      });
      return;
    }
    const operation = {
      job,
      previousStatus: structuredClone(this.status),
      statusRevisionAfterLaunch: null,
    };
    this.videoDownloadActive = operation;
    let saveDirectory;
    const controller = new AbortController();
    job.controller = controller;
    let context = null;
    this.videoDownloadControllers.add(controller);
    this.touchVideoDownloadJob(job, {
      status: "running",
      startedAt: new Date().toISOString(),
      errorCode: null,
      error: null,
    });
    try {
      if (job.playback) {
        // 本机有原片就播本机的，断网、作品下架了也能看
        const videoId = videoIdFromUrl(job.sourceUrl);
        const cachedFile = await this.originalBackup?.source(videoId) ?? await this.videoAnalysis?.cachedSource(videoId);
        if (cachedFile) {
          controller.signal.throwIfAborted();
          job.stream = { cachedFile };
          this.touchVideoDownloadJob(job, { status: "complete", completedAt: new Date().toISOString() });
          return;
        }
      }
      if (this.visibleBrowserWorkRunning()) {
        throw new VideoDownloadError("collector_busy", "采集器正在执行其他任务，请稍后再试。", { retryable: true });
      }
      try {
        // 音轨不登录也拿得到，后台一条接一条取时不用条条核对账号
        context = await this.ensureDirectApi({ signal: controller.signal, recent: job.mode === "audio" });
      } catch (error) {
        operation.statusRevisionAfterLaunch = this.statusRevision;
        throw error;
      }
      operation.statusRevisionAfterLaunch = this.statusRevision;
      controller.signal.throwIfAborted();
      // Playback only resolves the media address; the bytes are streamed to the player, never saved.
      if (job.playback) job.stream = await resolveDouyinStream({ context, sourceUrl: job.sourceUrl, signal: controller.signal });
      const downloads = path.join(this.dataDirectory, "downloads");
      if (job.saveCopy) {
        await mkdir(downloads, { recursive: true, mode: 0o700 });
        saveDirectory = await mkdtemp(path.join(downloads, "save-"));
      }
      const result = job.playback ? {} : await downloadDouyinVideo({
        context,
        sourceUrl: job.sourceUrl,
        quality: job.quality,
        mode: job.mode,
        ...(job.maxBytes != null ? { maxBytes: job.maxBytes } : {}),
        ...(job.timeoutMs != null ? { timeoutMs: job.timeoutMs } : {}),
        outputDirectory: saveDirectory ?? downloads,
        signal: controller.signal,
        // 总大小来自媒体响应的 Content-Length；图文逐张拉、分块传输时拿不到，就是 null
        onProgress: (bytes, totalBytes = null) => this.touchVideoDownloadJob(job, { bytes, totalBytes }),
        onEvidence: (entry) => this.touchVideoDownloadJob(job, { evidence: [...(job.evidence ?? []), entry].slice(-20) }),
      });
      if (job.saveCopy) {
        controller.signal.throwIfAborted();
        try {
          const files = result.files ?? [result];
          const names = await job.saveCopy(files, controller.signal);
          if (names?.length !== files.length) throw new Error("missing_files");
          job.savedFileNames = names;
        } catch {
          throw new VideoDownloadError("save_failed", "无法写入视频下载目录，请检查应用里的下载位置和磁盘空间。");
        }
      } else if (result.files) {
        job.files = result.files;
        job.trackDirectory = result.trackDirectory;
      }
      this.touchVideoDownloadJob(job, {
        status: "complete",
        ...(Array.isArray(result.evidence) && result.evidence.length ? { evidence: result.evidence.slice(-20) } : {}),
        video: result.videoId === undefined ? null : {
          videoId: result.videoId, title: result.title, author: result.author, durationSeconds: result.durationSeconds,
          publishedAt: result.publishedAt, stats: result.stats, tags: result.tags, cover: result.cover,
        },
        fileName: job.savedFileNames?.[0] ?? result.fileName ?? null,
        filePath: job.saveCopy ? null : result.filePath ?? null,
        bytes: result.bytes ?? null,
        totalBytes: result.bytes ?? null,
        completedAt: new Date().toISOString(),
        errorCode: null,
        error: null,
      });
    } catch (error) {
      const message = error instanceof VideoDownloadError
        ? error.message
        : error instanceof Error && error.message
          ? error.message
          : "视频下载失败，请稍后重试。";
      this.touchVideoDownloadJob(job, {
        status: "failed",
        // 取消可能落在任何一步（还没开始拉媒体时抛的是 AbortError），统一成一个代码和一句话
        errorCode: job.cancelled ? "cancelled" : error?.code ?? "download_failed",
        error: job.cancelled ? "视频下载已取消。" : message,
        completedAt: new Date().toISOString(),
      });
    } finally {
      if (saveDirectory) await rm(saveDirectory, { recursive: true, force: true }).catch(() => undefined);
      this.videoDownloadControllers.delete(controller);
      delete job.controller;
      if (job.released) this.retireVideoDownloadJob(job);
      if (this.videoDownloadActive === operation) {
        const canRestoreStatus = operation.statusRevisionAfterLaunch !== null
          && operation.statusRevisionAfterLaunch === this.statusRevision
          && !this.syncPromise
          && !this.chat?.active;
        if (canRestoreStatus) this.updateStatus(operation.previousStatus);
        this.videoDownloadActive = null;
      }
      try { this.afterVideoDownload?.(); } catch { /* 回调出错不该影响下载结果 */ }
    }
  }

  async clearRecords() {
    await this.stopChatObservation({ silent: true });
    this.snapshot = await this.store.clear(this.snapshot);
    this.updateStatus({
      state: "idle",
      phase: null,
      progress: null,
      message: "本地记录已清除",
      counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations),
      updatedAt: this.snapshot.updatedAt,
    });
    return this.getSnapshot();
  }

  // 会话删掉以前的消息不再收；没删过的会话都收
  keepsChatMessage(message) {
    return !((Date.parse(message.sentAt ?? "") || 0) <= this.store.deletedChats?.[message.conversationId]);
  }

  // 只删本机存的这个会话，抖音上的不动。聊天接收不用停：正在攒的那份里一起去掉，之后来了新消息会话再出现
  async deleteConversation(id) {
    const conversation = this.snapshot.chatConversations.find((item) => item.id === id);
    // 聊天按时间从新到旧存，第一条就是最新的；电脑时钟慢了也要盖过它
    const latest = this.snapshot.chatMessages.find((item) => item.conversationId === id);
    if (!conversation && !latest) throw new ChatSendError("conversation_not_found", "本机没有这个会话。", 404);
    const until = Math.max(Date.now(), Date.parse(latest?.sentAt ?? "") || 0);
    this.store.deletedChats = { ...this.store.deletedChats, [id]: until };
    this.chat?.forget?.(id);
    await this.saveSnapshot((snapshot) => [snapshot.records, snapshot.warnings, {
      directSync: snapshot.directSync,
      // 排队等存盘时刚到的新消息留着
      chatMessages: snapshot.chatMessages.filter((item) => item.conversationId !== id || this.keepsChatMessage(item)),
      chatConversations: snapshot.chatConversations.filter((item) => item.id !== id),
    }]);
    if (conversation?.kind === "group") this.groupHistory.remove(id, until);
    this.updateStatus({
      counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations),
      updatedAt: this.snapshot.updatedAt,
    });
  }

  // 把本应用导出的文件并进本机记录：只补本机没有的，两边都有的以本机为准。
  // 聊天接收会拿内存里那份整份写回，所以和清除记录一样先停下，应用随后再接上
  async importRecords(data) {
    if (this.syncPromise) {
      throw Object.assign(new Error("正在读取，等它结束后再并入。"), { status: 409, code: "import_busy" });
    }
    await this.stopChatObservation({ silent: true });
    const before = this.snapshot;
    const records = createEmptyRecords();
    for (const type of Object.keys(records)) {
      const seen = new Set(before.records[type].map((record) => record.id));
      const added = (Array.isArray(data?.records?.[type]) ? data.records[type] : []).flatMap((item) => {
        const record = normalizeRecord(item);
        if (!record || seen.has(record.id)) return [];
        seen.add(record.id);
        return [record];
      });
      // 观看历史按时间排好；喜欢和收藏保留本机顺序，文件里多出来的接在后面
      records[type] = type === "watch_history"
        ? mergeRecordList(type, before.records[type], added)
        : [...before.records[type], ...added];
    }
    const conversations = Array.isArray(data?.chatConversations)
      ? data.chatConversations.filter((conversation) => typeof conversation?.id === "string")
      : [];
    // 文件里有的会话算用户要找回来，之前删过的也重新收
    for (const id of [...conversations.map((item) => item.id), ...(Array.isArray(data?.chatMessages) ? data.chatMessages : []).map((item) => item?.conversationId)])
      delete this.store.deletedChats[id];
    this.snapshot = await this.store.save(records, before.warnings, {
      directSync: before.directSync,
      // 存盘时按编号去重，排在前面的本机消息优先
      chatMessages: [...before.chatMessages, ...(Array.isArray(data?.chatMessages) ? data.chatMessages : [])],
      chatConversations: mergeChatConversationSnapshots(conversations, before.chatConversations),
    });
    this.updateStatus({
      message: "已并入导入的记录",
      counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations),
      updatedAt: this.snapshot.updatedAt,
    });
    // 新增条数和状态里的计数同一个口径：聊天含群聊统计
    const after = recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations);
    const previous = recordCounts(before.records, before.chatMessages, before.chatConversations);
    return {
      added: Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - previous[key]])),
      snapshot: this.getSnapshot(),
    };
  }

  // types：只读其中几类（只读观看历史、只读喜欢…），不给或给错就三类都读
  startSync({ mode = "full_records", types } = {}) {
    this.assertReadPermission("videos");
    if (this.syncPromise) return false;
    this.syncStopRequested = false;
    const full = mode === "full_records";
    const picked = REQUIRED_TYPES.filter((type) => Array.isArray(types) && types.includes(type));
    const readTypes = picked.length ? picked : REQUIRED_TYPES;
    const names = readTypes.map((type) => SHORT_LABELS[type]).join("、").replace(/、([^、]*)$/u, "和$1");
    this.syncMode = "direct_records";
    const runId = this.syncRunId + 1;
    this.syncRunId = runId;
    this.newRecords = { run: runId, items: [] };
    this.updateStatus({
      syncMode: "direct_records",
      syncFull: full,
      newRecords: { run: runId, count: 0 },
      state: "collecting",
      phase: readTypes[0],
      progress: null,
      message: `正在读取${full ? "全部" : "新增"}${names}记录`,
    });
    const promise = this.runDirectRecords(runId, { full, types: readTypes })
      .catch((error) => {
        if (error instanceof CollectorCancelledError || runId !== this.syncRunId) return;
        this.updateStatus({
          state: "error",
          code: error?.code ?? null,
          phase: null,
          progress: null,
          message: safeMessage(error, "记录接口读取失败。"),
        });
      })
      .finally(() => {
        if (this.newRecords.run === runId) this.newRecords.items = [];
        if (this.syncPromise === promise) {
          this.syncPromise = null;
          this.syncMode = null;
          this.updateStatus({ syncMode: null });
        }
      });
    this.syncPromise = promise;
    return true;
  }

  stopSync({ silent = false } = {}) {
    const promise = this.syncPromise;
    if (!promise || this.syncStopRequested) return false;

    this.syncStopRequested = true;
    const cancellationRunId = this.syncRunId + 1;
    this.syncRunId = cancellationRunId;
    if (!silent) {
      this.updateStatus({
        state: "collecting",
        phase: null,
        progress: null,
        message: "正在停止读取",
      });
    }

    void promise.finally(() => {
      this.syncStopRequested = false;
      if (silent || this.syncRunId !== cancellationRunId) return;
      this.updateStatus({
        state: "idle",
        phase: null,
        progress: null,
        message: "已停止读取，已保留上次保存的记录",
        counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations),
        updatedAt: this.snapshot.updatedAt,
        browserOpen: Boolean(this.context),
      });
    });
    return true;
  }

  startDirectRecords({ types } = {}) {
    return this.startSync({ mode: "direct_records", types });
  }

  // 聊天接收独立于接口记录读取和视频下载。
  startChatObservation() {
    this.assertReadPermission("chat");
    if (this.chatPromise) return false;
    const runId = this.chatRunId + 1;
    this.chatRunId = runId;
    let releaseStop;
    const chat = {
      active: true,
      mode: "chat",
      direct: true,
      runId,
      stop: () => releaseStop?.(),
      stopPromise: new Promise((resolve) => {
        releaseStop = resolve;
      }),
    };
    this.chat = chat;
    this.updateChat({ state: "launching_browser", connection: "connecting", progress: null, message: "正在连接抖音实时消息" });
    const promise = this.runChatObservation(runId, chat)
      .catch(async (error) => {
        if (error instanceof CollectorCancelledError || !chat.active || runId !== this.chatRunId) return;
        this.updateChat({
          state: "error",
          code: error?.code ?? null,
          connection: null,
          progress: null,
          message: safeMessage(error, "聊天读取启动失败，请稍后重试。"),
        });
      })
      .finally(() => {
        if (this.chat === chat) this.chat = null;
        if (this.chatPromise === promise) this.chatPromise = null;
      });
    this.chatPromise = promise;
    return true;
  }

  async stopChatObservation({ silent = false } = {}) {
    const chat = this.chat;
    const promise = this.chatPromise;
    if (!chat || !promise) return false;
    chat.stopping = true;
    // Let an in-flight send settle so its result is known; bounded because
    // callers of the stop endpoint time out after ten seconds.
    if (this.chatSendPromise) {
      const settled = new AbortController();
      await Promise.race([this.chatSendPromise.catch(() => undefined), delay(8_000, undefined, { signal: settled.signal }).catch(() => undefined)]);
      settled.abort();
    }
    chat.active = false;
    this.chatRunId += 1;
    chat.stop();
    if (chat.direct) await chat.client?.close();
    await promise.catch(() => undefined);
    // Silent stops are used while another operation owns the shared browser.
    // Keep the nested chat state truthful even though the top-level status is
    // intentionally left to that other operation.
    this.updateChat({
      state: "idle",
      connection: null,
      progress: null,
      message: silent ? null : chat.saveError ? "已暂停实时接收，最后一批聊天没能存上，下次开始接收时会重新读取" : "已暂停实时接收，已保留聊天记录",
    });
    if (!silent) {
      this.updateStatus({
        counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations),
        updatedAt: this.snapshot.updatedAt,
        browserOpen: Boolean(this.context),
      });
    }
    return true;
  }

  // Only credential export temporarily owns browser pages.
  visibleBrowserWorkRunning() {
    return this.externalSessionState === "exporting";
  }

  isChatReceiving() {
    return this.chat?.active === true && this.status.chat.state === "observing";
  }

  async sendChatMessage(_input) {
    throw new ChatSendError("chat_send_disabled", "私信发送功能已关闭。", 403);
  }

  chatClientForReading() {
    this.assertReadPermission("chat");
    const chat = this.chat;
    if (!this.isChatReceiving() || chat.stopping || !chat.client)
      throw new ChatSendError("not_receiving", "先开始接收消息，才能看群消息和抖音上的火花。");
    if (!this.status.chat.directoryReady && !chat.historyReady) throw new ChatSendError("collector_busy", "正在读取会话列表，读完就能看。");
    return chat.client;
  }

  async readChatMessages(input, options) {
    if (input.local || input.forExport) {
      this.assertReadPermission("chat");
      options?.signal?.throwIfAborted();
      return this.groupHistory.page(input.conversationId, input.before, input.forExport);
    }
    const { pageMessages, ...result } = await this.chatClientForReading().messages(input);
    return result;
  }

  // 一批最多 VOICE_BATCH_SIZE 条：只核对一次账号、只发一次请求（一条一条转时，每条光核对账号就要半秒）
  async transcribeChatVoices(messageIds, { signal } = {}) {
    this.assertReadPermission("chat");
    if (!Array.isArray(messageIds) || !messageIds.length || messageIds.length > VOICE_BATCH_SIZE
      || !messageIds.every(id => typeof id === "string" && /^\d{1,30}$/u.test(id)))
      throw new ChatSendError("invalid_request", "语音消息标识无效。", 400);
    const results = new Map(), pending = [];
    for (const id of new Set(messageIds)) {
      const message = this.snapshot.chatMessages.find(item => item.id === id);
      if (!message || message.type !== "voice" || message.conversationType === "group")
        results.set(id, { id, error: "voice_not_found", message: "本地没有这条好友语音，请重新读取聊天记录。" });
      else if (message.voiceTranscription?.status === "done" && message.text) results.set(id, { id, text: message.text });
      else if (!message.voiceResource) results.set(id, { id, error: "voice_resource_missing", message: "缺少语音转写资料，请重新读取聊天记录后再导出。" });
      else pending.push(message);
    }
    if (pending.length) {
      const api = await this.ensureDirectApi({ signal });
      for (const result of await transcribeVoiceMessages(api, pending, { signal })) {
        // 记进本机快照：再导出就直接用，不再问抖音；随下一次存盘写进文件
        if (result.text) Object.assign(pending.find(message => message.id === result.id), { text: result.text, voiceTranscription: { status: "done" } });
        results.set(result.id, result);
      }
    }
    return messageIds.map(id => results.get(id));
  }

  async transcribeChatVoice(input, options) {
    if (typeof input?.messageId !== "string") throw new ChatSendError("invalid_request", "语音消息标识无效。", 400);
    let [result] = await this.transcribeChatVoices([input.messageId], options);
    // 群里的语音不存本机：工作台带上会话和时间，回抖音那一页拿转写资料
    if (result.error === "voice_not_found" && input.conversationId) {
      const voice = await this.resolveChatVoice(input, options);
      [result] = await transcribeVoiceMessages(await this.ensureDirectApi(options), [voice], options);
      if (result.text) Object.assign(voice, { text: result.text, voiceTranscription: { status: "done" } });
    }
    if (result.error === "voice_not_found") throw new ChatSendError(result.error, result.message, 404);
    if (result.error) throw new DirectHistoryError(result.error, result.message);
    return result;
  }

  // 语音：本机的好友语音，或者群里现读到的（工作台给会话和发送时间）。旧快照没存音频地址、地址过期了，
  // 就按发送时间回抖音拿那一页，找到同一条消息换上新的资料（好友语音随下一次存盘写进文件）
  async resolveChatVoice({ messageId, conversationId, sentAt } = {}, { signal, refresh = false } = {}) {
    this.assertReadPermission("chat");
    if (typeof messageId !== "string" || !/^\d{1,30}$/u.test(messageId)) throw new ChatSendError("invalid_request", "语音消息标识无效。", 400);
    const local = this.snapshot.chatMessages.find(item => item.id === messageId && item.type === "voice" && item.conversationType !== "group");
    if (local?.voiceResource?.urls && !refresh) return local;
    const id = local?.conversationId ?? conversationId, time = Date.parse(local?.sentAt ?? sentAt ?? "");
    if (typeof id !== "string" || !Number.isFinite(time)) throw new ChatSendError("voice_not_found", "本地没有这条语音，请重新读取聊天记录。", 404);
    const api = await this.ensureDirectApi({ security: true, signal });
    const client = api.chatClient ||= new DirectChatClient(api);
    const shortId = local?.voiceResource?.conversationShortId;
    const known = client.conversations.get(id) ?? (shortId && /^0:1:/u.test(id) ? { id, type: 1, shortId } : null);
    if (!known) throw new ChatSendError("not_receiving", "先开始接收消息，才能听群里的语音。");
    const page = await client.messages({ conversationId: id, before: String(BigInt(time + 1) * 1000n), known }, { signal });
    const fresh = page.messages.find(item => item.id === messageId && item.type === "voice" && item.voiceResource);
    if (!fresh) throw new ChatSendError("voice_not_found", "抖音那边找不到这条语音了。", 404);
    if (local) Object.assign(local, { voiceResource: fresh.voiceResource, callDurationSeconds: local.callDurationSeconds ?? fresh.callDurationSeconds ?? null });
    return local ?? fresh;
  }

  async chatVoiceAudio(input, { signal } = {}) {
    const voice = await this.resolveChatVoice(input, { signal });
    try { return await fetchVoiceAudio(voice.voiceResource, { signal }); }
    catch (error) {
      if (error?.code !== "voice_audio_unavailable") throw error;
      // 存着的地址过期了：拿一次新的再试
      return fetchVoiceAudio((await this.resolveChatVoice(input, { signal, refresh: true })).voiceResource, { signal });
    }
  }

  // 导出请求只传会话与消息编号，不接受客户端指定的媒体地址。
  storedChatMedia({ conversationId, messageId }, type) {
    this.assertReadPermission("chat");
    if (typeof conversationId !== "string" || !conversationId || typeof messageId !== "string" || !messageId)
      throw new ChatSendError("invalid_request", "消息标识无效。", 400);
    const item = this.snapshot.chatMessages.find(row => row.id === messageId && row.conversationId === conversationId)
      ?? this.groupHistory.message(conversationId, messageId);
    if (item?.type !== type || /^\[仅看一次/u.test(item.text ?? ""))
      throw new ChatSendError("media_not_found", "未找到可导出的本地媒体消息。", 404);
    return item;
  }

  async chatMediaClient(signal) {
    if (this.chat?.client) return this.chat.client;
    const api = await this.ensureDirectApi({ security: true, signal });
    return api.chatClient ||= new DirectChatClient(api);
  }

  async chatVideo(input, { signal }) {
    const message = this.storedChatMedia(input, "video");
    const { id, mediaUrl, posterUrl, conversationId } = message;
    if (mediaUrl && mediaUrl !== posterUrl && isAllowedMediaUrl(mediaUrl) && isVideoAddress(new URL(mediaUrl)))
      return { url: mediaUrl, referer: "https://www.douyin.com/" };
    if (!/^[1-9]\d{0,19}$/u.test(id)) throw new ChatSendError("invalid_request", "视频消息标识无效。", 400);
    const client = await this.chatMediaClient(signal);
    const resource = await client.chatVideoResource(conversationId, id, { local: message.conversationType !== "group", signal });
    return { data: await downloadChatVideo(resource, signal) };
  }

  async chatImage({ conversationId, messageId, original } = {}, { signal, originalOnly = false } = {}) {
    this.assertReadPermission("chat");
    if (typeof messageId !== "string" || !/^[1-9]\d{0,19}$/u.test(messageId) || typeof conversationId !== "string" || !conversationId)
      throw new ChatSendError("invalid_request", "图片消息标识无效。", 400);
    const local = originalOnly ? this.storedChatMedia({ conversationId, messageId }, "image").conversationType !== "group"
      : this.snapshot.chatMessages.some(item => item.id === messageId && item.conversationId === conversationId
      && item.type === "image" && item.conversationType !== "group" && item.text !== "[仅看一次图片]");
    const client = local || originalOnly ? await this.chatMediaClient(signal) : this.chatClientForReading();
    if (!local && !originalOnly && client.conversations.get(conversationId)?.type !== 2)
      throw new ChatSendError("image_not_found", "找不到这条群图片。", 404);
    return client.chatImage(conversationId, messageId, { original: original === true, originalOnly, signal, local });
  }

  async readChatStreaks() {
    return this.chatClientForReading().streaks();
  }

  // 账号自己收藏的表情包（信息演绎台的表情面板用）。只读，半小时内不重复拉；换账号时整个采集器会重建，缓存跟着清掉
  async readChatStickers({ signal } = {}) {
    this.assertReadPermission("chat");
    if (this.stickerCache && Date.now() - this.stickerCache.at < 1_800_000) return { stickers: this.stickerCache.stickers };
    const stickers = await fetchCustomStickers(await this.ensureDirectApi({ signal }), { signal });
    this.stickerCache = { at: Date.now(), stickers };
    return { stickers };
  }

  async getDirectChatClient(options = {}) {
    this.assertReadPermission("chat");
    const api = await this.ensureDirectApi({ ...options, security: true });
    if (!api.chatClient) api.chatClient = new DirectChatClient(api);
    const client = api.chatClient;
    if (!client.conversations.size) {
      await client.initialize({ signal: options.signal });
      for (const known of this.snapshot?.chatConversations || []) {
        const item = client.conversations.get(known.id);
        if (item) { item.name ||= known.name; item.avatarUrl ||= known.avatarUrl; item.secUid ||= known.secUid; }
      }
    }
    return client;
  }

  async runChatObservation(runId, observation) {
    return this.runDirectChatObservation(runId, observation);
  }

  async readFriendHistory(client, runId, signal, accept) {
    const queue = [...client.conversations.values()].filter(c => c.type === 1)
      .map(conversation => ({ conversation, pages: 0, before: null, readyAt: 0 }));
    const total = queue.length;
    let skipped = 0, completed = 0;
    const progress = () => this.updateChat({ progress: { current: completed, total }, message: `正在读取聊天历史 ${completed}/${total}` });
    // 先读每个好友的近期消息，旧页排到队尾。等同一好友翻页的间隔里可以读其他好友。
    const readPages = async () => {
      while (queue.length) {
        const job = queue.shift();
        const wait = job.readyAt - Date.now();
        if (wait > 0) await delay(wait, undefined, { signal });
        await this.yieldToForeground(() => signal.aborted || runId !== this.chatRunId);
        signal.throwIfAborted();
        this.assertChatActive(runId);
        // 自己带游标，避免和聊天窗口共享翻页位置。
        const before = job.before ?? String(BigInt(Date.now()) * 1_000n);
        let page;
        try {
          page = await client.messages({ conversationId: job.conversation.id, before }, { signal });
        } catch (error) {
          if (signal.aborted || runId !== this.chatRunId || CHAT_ACCOUNT_ERRORS.has(error?.code)) throw error;
          skipped++;
        }
        signal.throwIfAborted();
        if (page) {
          await accept({ messages: page.pageMessages, conversations: job.pages ? [] : [job.conversation] });
          signal.throwIfAborted();
          job.pages++;
          // 翻到删除会话以前的消息就不用再往前读
          if (page.hasMore && job.pages < this.chatHistoryPageLimit && page.pageMessages.every((item) => this.keepsChatMessage(item))) {
            job.before = page.cursor;
            job.readyAt = Date.now() + 200;
            queue.push(job);
            continue;
          }
        }
        completed++;
        progress();
      }
    };
    progress();
    await Promise.all(Array.from({ length: Math.min(total, 3) }, readPages));
    return skipped;
  }

  async readGroupHistory(client, runId, signal, onSaved) {
    const queue = [...client.conversations.values()].filter(c => c.type === 2)
      .map(conversation => ({ conversation, previous: this.groupHistory.checkpoint(conversation.id),
        newer: true, newest: 0, before: null, retries: 0 }));
    const total = queue.length;
    let skipped = 0;
    const report = () => this.updateChat({ groupProgress: { current: total - queue.length, total, skipped } });
    if (total) report();
    // 每个群先取最新一页，再轮流补早期记录。新消息补到上一次连续读到的位置，才推进 newest。
    while (queue.length) {
      await this.yieldToForeground(() => signal.aborted || runId !== this.chatRunId);
      signal.throwIfAborted();
      this.assertChatActive(runId);
      const job = queue.shift();
      const room = job.conversation.id;
      let page;
      try {
        page = await client.messages({ conversationId: room, before: job.before, forExport: true }, { signal });
      } catch (error) {
        if (signal.aborted || runId !== this.chatRunId || CHAT_ACCOUNT_ERRORS.has(error.code)) throw error;
        if (error.code === "request_failed" && job.retries++ < 2) {
          await delay(1000 * job.retries, undefined, { signal });
          queue.push(job);
        } else { skipped++; report(); }
        continue;
      }
      signal.throwIfAborted();
      job.retries = 0;
      const inRoom = page.messages.filter(m => m.conversationId === room);
      const rows = inRoom.filter(m => this.keepsChatMessage(m));
      // 翻到删除会话以前的消息就算到头
      const next = page.hasMore && rows.length === inRoom.length ? page.cursor : null;
      let checkpoint;
      if (job.newer) {
        const times = rows.map(m => Date.parse(m.sentAt)).filter(Number.isFinite);
        job.newest = Math.max(job.newest, ...times);
        if (!job.previous || !next || times.some(ms => ms < job.previous.newest)) {
          job.newer = false;
          job.newest = Math.max(job.newest, job.previous?.newest ?? 0);
          checkpoint = { newest: job.newest, older: job.previous ? job.previous.older : next };
        }
      } else checkpoint = { newest: job.newest, older: next };
      this.groupHistory.save(room, rows, checkpoint);
      await onSaved(job.conversation);
      job.before = checkpoint ? checkpoint.older : next;
      if (job.before) queue.push(job);
      else report();
      if (queue.length) await delay(200, undefined, { signal });
    }
  }

  async runDirectChatObservation(runId, observation) {
    const controller = new AbortController();
    const originalStop = observation.stop;
    observation.stop = () => { controller.abort(); originalStop(); };
    const signal = controller.signal;
    const api = await this.ensureDirectApi({ security: true, signal });
    this.assertChatActive(runId);
    const client = api.chatClient ||= new DirectChatClient(api);
    observation.client = client;
    const messages = new ChatMessageAccumulator(this.snapshot.chatMessages);
    const conversations = new ChatConversationAccumulator(this.snapshot.chatConversations.map(conversation=>({
      ...conversation, messageCount: 0, ownMessageCount: 0,
    })), api.session.uid);
    conversations.addMessages(messages.snapshot());
    const initialGroups = new Map(this.snapshot.chatConversations.filter(c=>c.kind==="group").map(c=>[c.id,c]));
    const initialSnapshotTime = Date.parse(this.snapshot.updatedAt || "") || 0;
    const newGroupMessages = new Map();
    const groupCounts = new Map();
    const changedGroups = new Set();
    observation.forget = (id) => {
      for (const [key, item] of messages.messages) if (item.conversationId === id) messages.messages.delete(key);
      for (const held of [conversations.conversations, conversations.messageIds, conversations.messageSenders, initialGroups, newGroupMessages, groupCounts, changedGroups]) held.delete(id);
    };
    let processing = Promise.resolve();
    // 存一次就是整份 records.json 重写，读历史时一页存一次会让同进程的窗口一卡一卡：
    // 读历史期间按读取进度的间隔攒着存，读完、停止或出错时补存最后一批；实时消息来一条存一条
    let lastSavedAt = 0;
    let unsaved = false;
    const persist = async () => {
      unsaved = false;
      lastSavedAt = Date.now();
      try {
        for (const id of changedGroups) groupCounts.set(id, this.groupHistory.counts(id, api.session.uid));
        changedGroups.clear();
        await this.saveSnapshot((snapshot) => [snapshot.records, currentChatWarnings(snapshot.warnings), { directSync: normalizeDirectSyncState(snapshot.directSync),
          chatMessages: messages.snapshot(), chatConversations: mergeChatConversationSnapshots(snapshot.chatConversations, conversations.snapshot().map(conversation=>{
            if (conversation.kind !== "group") return conversation;
            const baseline = initialGroups.get(conversation.id), fresh = newGroupMessages.get(conversation.id);
            const saved = groupCounts.get(conversation.id);
            return { ...conversation,
              messageCount: Math.max(conversation.messageCount, saved?.messageCount ?? 0, (baseline?.messageCount ?? 0) + (fresh?.size ?? 0)),
              ownMessageCount: Math.max(conversation.ownMessageCount, saved?.ownMessageCount ?? 0, (baseline?.ownMessageCount ?? 0) + (fresh ? [...fresh.values()].filter(sender=>sender===api.session.uid).length : 0)),
            };
          })) }]);
      } catch (error) {
        unsaved = true; // 没存上就还算没存，下一次存盘或停止时的补存会带上它
        throw error;
      }
      this.updateStatus({ counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations), updatedAt: this.snapshot.updatedAt });
    };
    const flush = () => {
      const work = processing.then(() => unsaved ? persist() : undefined);
      processing = work.catch(()=>{});
      return work;
    };
    const accept = (payload) => {
      const work = processing.then(async () => {
        if (!observation.active || runId !== this.chatRunId) return;
        const incoming = (payload.messages || []).filter(message=>this.keepsChatMessage(message));
        // 删过的会话等有了新消息才重新进列表
        conversations.addConversations((payload.conversations || []).filter(({ id })=>!this.store.deletedChats?.[id]
          || conversations.conversations.has(id) || incoming.some(message=>message.conversationId === id)));
        const normalized = incoming.map(message=>({ ...message,
          conversationType: client.conversations.get(message.conversationId)?.kind ?? message.conversationType }));
        const groups = new Map();
        for (const message of normalized) {
          if (message.conversationType !== "group" || !message.conversationId || !message.id) continue;
          const rows = groups.get(message.conversationId) ?? [];
          rows.push(message);
          groups.set(message.conversationId, rows);
          if ((Date.parse(message.sentAt || "") || 0) <= initialSnapshotTime) continue;
          const fresh = newGroupMessages.get(message.conversationId) || new Map();
          fresh.set(message.id, message.senderId); newGroupMessages.set(message.conversationId, fresh);
        }
        for (const [room, rows] of groups) {
          this.groupHistory.save(room, rows);
          changedGroups.add(room);
        }
        conversations.addMessages(normalized.map(message=>message.conversationType === "group"
          ? { id: message.id, conversationId: message.conversationId, conversationType: "group", senderId: message.senderId } : message));
        messages.addMessages(normalized.filter(message=>message.conversationType !== "group"));
        unsaved = true;
        if (observation.historyReady || Date.now() - lastSavedAt >= this.progressPersistIntervalMs) await persist();
      });
      processing = work.catch(()=>{});
      return work;
    };
    observation.acceptSent = message=>{ void accept({ messages: [message], conversations: [] }).catch(()=>{}); };
    let groupWork;
    try {
      this.updateChat({ state: "observing", connection: "connecting", progress: { current: 0, total: 0 }, message: "正在通过接口读取聊天会话" });
      try {
        await client.initialize({ signal, onPayload: accept, onProgress: progress=>this.updateChat({ progress: { current: progress.pages, total: progress.pages }, message: `已读取 ${progress.conversations} 个会话` }) });
      } catch (error) {
        if (["login_required", "im_login_required", "account_mismatch"].includes(error?.code)) throw this.externalSessionError(error);
        throw error;
      }
      for (const known of this.snapshot.chatConversations) {
        const item = client.conversations.get(known.id);
        if (item) { item.name ||= known.name; item.avatarUrl ||= known.avatarUrl; item.secUid ||= known.secUid; }
      }
      // Connect before reading older pages, so pushes during hydration share
      // the same serialized accumulator and cannot be lost.
      let fatalError = null;
      await client.connect({ onPayload: accept, onConnection: connection=>{
        if (observation.active && runId === this.chatRunId && !fatalError) this.updateChat({ connection });
      }, onError: error=>{
        if (!observation.active || runId !== this.chatRunId) return;
        if (["login_required", "im_login_required", "account_mismatch", "direct_session_missing", "write_credentials_missing", "browser_reconnect_required"].includes(error?.code)) {
          fatalError = this.externalSessionError(error);
          observation.stop();
          return;
        }
        this.updateChat({ message: safeMessage(error, "实时消息暂不可用，正在重连") });
      } });
      // 列表就绪即可进群、导出群消息，好友历史继续在后台读。
      await flush();
      signal.throwIfAborted();
      this.updateChat({ directoryReady: true });
      // 补群历史单独排队，不占用好友的三个读取位置，也不阻塞实时接收。
      client.onGroupProfiles = (room, profiles) => {
        if (!signal.aborted) this.groupHistory.saveProfiles(room, profiles);
      };
      groupWork = this.readGroupHistory(client, runId, signal, async conversation => {
        if (this.store.deletedChats?.[conversation.id] && !this.groupHistory.counts(conversation.id, api.session.uid).messageCount) return;
        conversations.addConversations([conversation]);
        changedGroups.add(conversation.id);
        unsaved = true;
        if (Date.now() - lastSavedAt >= 15_000) await flush();
      }).then(flush).catch(error => {
        if (!signal.aborted) { fatalError = error; observation.stop(); }
      });
      let skipped;
      try {
        skipped = await this.readFriendHistory(client, runId, signal, accept);
      } catch (error) {
        throw fatalError ?? error;
      }
      await flush();
      if (fatalError) throw fatalError;
      observation.historyReady = true;
      this.updateChat({ progress: null, message: skipped
        ? `正在通过接口实时接收消息，有 ${skipped} 个好友的聊天历史这次没读到，下次开始接收时再读`
        : "正在通过接口实时接收消息" });
      await observation.stopPromise;
      if (fatalError) throw fatalError;
    } finally {
      // 停止时 chatRunId 已经换了，这里不再认它：新的一轮要等这一轮的 promise 收尾才开得起来，补存不会盖掉别人。
      // 补存失败记在 observation 上，停止提示据此说明最后一批没存上
      controller.abort(); await client.close(); await flush().catch((error)=>{ observation.saveError = error; });
      await groupWork;
      client.onGroupProfiles = null;
    }
  }

  // 归进来的记录可能来自备份：喜欢和收藏记成读过一遍，以后只往上加，不按平台现有列表整份替换（用户点完整读取除外）
  async keepLocalLists() {
    const directSync = { ...normalizeDirectSyncState(this.snapshot.directSync, this.snapshot.warnings), liked_videos: true, favorite_videos: true };
    await this.saveSnapshot((snapshot) => [snapshot.records, snapshot.warnings, {
      directSync,
      chatMessages: snapshot.chatMessages,
      chatConversations: snapshot.chatConversations,
    }]);
  }

  // 聊天接收和记录读取会同时存盘，存的又都是整份快照：排成一队，轮到自己才从当前快照里取对方那部分，
  // 否则后写的一方会拿调用时的旧快照，把对方刚存的记录或聊天盖掉
  saveSnapshot(build) {
    const task = (this.saveChain ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const [records, warnings, options] = build(this.snapshot);
      this.snapshot = await this.store.save(records, warnings, options);
      return this.snapshot;
    });
    this.saveChain = task;
    return task;
  }

  // 工作台里点赞 / 收藏成功后同步本机「喜欢」「收藏」：点了放到最前面，取消就拿掉；整份读取时会整份替换，到时以抖音为准
  async syncInteraction(type, aweme, present) {
    const videoId = String(aweme?.aweme_id ?? "");
    const record = present ? normalizeAweme(aweme, type, null) : null;
    if (!videoId || (present && !record) || this.syncPromise) return;
    await this.saveSnapshot((snapshot) => {
      const rest = snapshot.records[type].filter((item) => item.videoId !== videoId);
      return [{ ...snapshot.records, [type]: record ? [record, ...rest] : rest }, snapshot.warnings,
        { directSync: snapshot.directSync, chatMessages: snapshot.chatMessages, chatConversations: snapshot.chatConversations }];
    });
  }

  // 刷推荐记进抖音观看历史后，等几秒读回观看历史第一页并进本机：时间和抖音一致，下次读取不会重复；连着看几条只读一次
  scheduleWatchHistoryRefresh() {
    clearTimeout(this.watchHistoryTimer);
    this.watchHistoryTimer = setTimeout(() => void this.refreshWatchHistoryHead().catch(() => {}), 4_000);
    this.watchHistoryTimer.unref?.();
  }

  // 刷推荐时每条什么时候进的、离开时看到哪；读回观看历史时写进本机那条
  noteFeedWatch({ awemeId, previous }) {
    const now = Date.now();
    this.feedWatch ??= new Map();
    for (const [id, item] of this.feedWatch) if (now - item.enteredAt > 6 * 60 * 60 * 1000) this.feedWatch.delete(id);
    const left = previous && this.feedWatch.get(String(previous.awemeId));
    if (left) {
      const { durationMs, positionMs, finished } = previous;
      left.left = { moved: finished && Boolean(awemeId), watchCompleted: finished, watchProgress: finished
        ? { watchedSeconds: durationMs / 1000, percent: 100 }
        : { watchedSeconds: Math.min(positionMs, durationMs) / 1000, percent: Math.round(Math.min(positionMs, durationMs) / durationMs * 10_000) / 100 } };
    }
    if (awemeId) this.feedWatch.set(String(awemeId), { enteredAt: now });
  }

  async refreshWatchHistoryHead() {
    if (this.syncPromise) return;
    const api = await this.ensureDirectApi({ history: true });
    const { records } = normalizeDouyinResponse(matchDouyinEndpoint(DIRECT_HISTORY_ENDPOINT), await this.readDirectHistory(api, "0"));
    if (this.syncPromise) return;
    // 只追踪本页尚未匹配的 ID。首屏没变化时，通常读到本地列表的前几十条就能结束。
    const newRecords = (snapshot) => {
      const pending = new Set(records.map(item => item.id));
      for (const item of snapshot.records.watch_history) {
        if (!pending.size) break;
        pending.delete(item.id);
      }
      return records.filter(item => pending.has(item.id));
    };
    const watched = [...(this.feedWatch ?? [])].filter(([, item]) => item.left);
    if (!watched.length && !newRecords(this.snapshot).length) return;
    await this.saveSnapshot((snapshot) => {
      const fresh = newRecords(snapshot);
      let list = [...fresh, ...snapshot.records.watch_history];
      for (const [videoId, item] of watched) {
        const at = (record) => Date.parse(record.occurredAt ?? "") || 0;
        const own = list.filter((record) => record.videoId === videoId && at(record) >= item.enteredAt - 60_000);
        const latest = own.reduce((best, record) => (!best || at(record) > at(best) ? record : best), null);
        // 看完的那条抖音会把时间挪到离开那一刻：等读到挪过的那条（这次新读进来的）再标，进入时那条就作废
        if (!latest || (item.left.moved && !fresh.includes(latest))) continue;
        list = list.filter((record) => !own.includes(record) || record === latest)
          .map((record) => record === latest ? { ...record, watchCompleted: item.left.watchCompleted, watchProgress: item.left.watchProgress } : record);
        this.feedWatch.delete(videoId);
      }
      return [{ ...snapshot.records, watch_history: list }, snapshot.warnings,
        { directSync: snapshot.directSync, chatMessages: snapshot.chatMessages, chatConversations: snapshot.chatConversations }];
    });
  }

  assertSyncActive(runId) {
    if (runId !== this.syncRunId) throw new CollectorCancelledError();
  }

  assertChatActive(runId) {
    if (runId !== this.chatRunId) throw new CollectorCancelledError();
  }

  ensureImportBrowser() {
    if (!this.externalConnection?.connected || !this.context)
      throw this.externalSessionError(new DirectHistoryError("direct_session_missing", "请先导入浏览器登录凭据。"));
    return this.context;
  }

  async hasLoginSession(context, page) {
    const cookies = await context.cookies(HOME_URL);
    const hasCookie = cookies.some((cookie) => LOGIN_COOKIE_NAMES.has(cookie.name) && cookie.value.length > 0);
    return hasCookie && !await hasVisibleLoginControl(page);
  }

  async visit(page, url, runId, assertActive = (id) => this.assertSyncActive(id)) {
    assertActive(runId);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await delay(1_500);
    assertActive(runId);
  }

  async resolveOwnProfileUrl(page, runId) {
    const current = normalizeOwnProfileUrl(page.url());
    if (current) return current;

    await this.visit(page, HOME_URL, runId);
    let profileUrl = await findOwnProfileLink(page);
    if (profileUrl) return profileUrl;

    await clickSemanticTarget(page, ["我的", "我的主页", "个人主页"], {
      roles: ["link", "button", "menuitem"],
      allowText: true,
      timeoutMs: 4_000,
    });
    await delay(750);
    this.assertSyncActive(runId);
    for (const candidatePage of [...(this.externalSource ? this.context.pages() : page.context().pages())].reverse()) {
      profileUrl = normalizeOwnProfileUrl(candidatePage.url()) ?? await findOwnProfileLink(candidatePage);
      if (profileUrl) return profileUrl;
    }

    await this.visit(page, SELF_PROFILE_URL, runId);
    return normalizeOwnProfileUrl(page.url()) ?? await findOwnProfileLink(page);
  }

  async runSync(runId) {
    return this.runDirectRecords(runId, { full: true });
  }

  async readDirectHistory(context, cursor = "0", { completedOnly = false } = {}) {
    const currentUserAgent = context.currentUserAgent;
    return fetchDirectHistoryPage({
      context,
      currentUserAgent,
      dataDirectory: this.dataDirectory,
      directory: this.signerDirectory,
      cursor,
      completedOnly,
    });
  }

  // 「已看完」列表按观看时间倒序，读到比 stopBeforeMs 更早就停；返回视频 id → 那次观看的时间，以及读到的最早时间
  async readCompletedWatchTimes(context, runId, stopBeforeMs) {
    const completed = new Map();
    const cursors = new Set();
    let cursor = "0";
    let oldest = Infinity;
    for (let page = 1; page <= COMPLETION_PAGE_LIMIT; page += 1) {
      this.assertSyncActive(runId);
      if (cursors.has(cursor)) throw new DirectHistoryError("pagination_stalled", "看完标记分页游标重复，已停止读取。");
      cursors.add(cursor);
      const payload = await this.readDirectHistory(context, cursor, { completedOnly: true });
      this.assertSyncActive(runId);
      const field = (key) => payload?.[key] ?? payload?.data?.[key];
      const dates = field("aweme_date") ?? {};
      for (const item of field("aweme_list") ?? []) {
        const id = String(item?.aweme_id ?? "");
        if (!id) continue;
        // 和观看历史一样，没有 aweme_date 就退回 view_time；都没有也得记下它看完了，只是对不上具体哪次
        const raw = Number(dates[id] ?? item?.history_info?.view_time);
        const at = raw > 0 ? (raw < 10_000_000_000 ? raw * 1_000 : raw) : Number.NaN;
        completed.set(id, at);
        if (at > 0) oldest = Math.min(oldest, at);
      }
      this.updateStatus({ phase: "watch_history", message: `正在读取看完标记（第 ${page} 页，${completed.size} 条）` });
      const hasMore = field("has_more") === true || field("has_more") === 1;
      if (!hasMore || oldest < stopBeforeMs) break;
      cursor = String(field("max_cursor") ?? "");
      if (!/^\d{1,20}$/u.test(cursor)) break;
      await delay(900);
      await this.yieldToForeground(() => runId !== this.syncRunId);
    }
    return { completed, coveredFromMs: oldest };
  }

  async collectDirectList(source, type, onPage, limitRetry) {
    return source.collectRecordPages(type, onPage, limitRetry);
  }

  async prepareDirectHistoryTemplate(context, page, runId) {
    try {
      return await loadDirectHistoryTemplate(this.dataDirectory);
    } catch (error) {
      if (!error || !["template_missing", "template_invalid"].includes(error.code)) throw error;
    }

    // A valid login session can bootstrap the request template in a hidden
    // page. This keeps the first usable incremental read headless even when a
    // prior visible sync failed to persist its template.
    if (typeof page?.waitForResponse !== "function") {
      throw new DirectHistoryError("template_missing", "增量读取配置尚未建立，请先完成一次观看历史读取。");
    }
    await this.visit(page, HOME_URL, runId);
    if (!await this.hasLoginSession(context, page)) {
      throw new DirectHistoryError("login_required", "增量读取需要先在浏览器中完成登录并导入凭据。");
    }
    await this.assertAccountMatches(page);
    const profileUrl = await this.resolveOwnProfileUrl(page, runId);
    const responsePromise = page.waitForResponse((response) => (
      Boolean(validateDirectHistoryUrl(response.url(), { allowSignature: true }))
    ), { timeout: 30_000 });
    await this.visit(page, profileTabUrl(profileUrl, "record") ?? `${SELF_PROFILE_URL}?showTab=record`, runId);
    const response = await responsePromise;
    const request = typeof response.request === "function" ? response.request() : null;
    const browserUserAgent = await page.evaluate(() => navigator.userAgent).catch(() => null);
    const captured = await captureDirectHistoryTemplate(this.dataDirectory, request, browserUserAgent).catch(() => false);
    if (!captured) {
      throw new DirectHistoryError("template_missing", "无法从观看历史请求建立增量读取配置。");
    }
    return loadDirectHistoryTemplate(this.dataDirectory);
  }

  async runDirectRecords(runId, { full = false, types = REQUIRED_TYPES } = {}) {
    this.assertSyncActive(runId);
    // 核对时发现浏览器里登录的是别的号：登回原来的号之前不用那份登录态读，也别关掉用户正拿来换号的窗口
    if (this.accountMismatch) throw accountMismatchError();
    const context = await this.ensureDirectApi({ history: true });
    try {
      this.assertSyncActive(runId);
      const accumulator = new RecordAccumulator();
      const existingRecords = structuredClone(this.snapshot.records);
      const stagedRecords = structuredClone(existingRecords);
      const directSync = normalizeDirectSyncState(this.snapshot.directSync, this.snapshot.warnings);
      const incrementalByType = new Map(REQUIRED_TYPES.map((type) => [type, !full && directSync[type]]));
      const allIncremental = types.every((type) => incrementalByType.get(type));
      const knownIds = new Map(REQUIRED_TYPES.map((type) => [
        type,
        new Set(incrementalByType.get(type) ? existingRecords[type].map((record) => record.id) : []),
      ]));
      // knownIds 只给增量读取判断停在哪；「新增」要和本地已有的比，整份重读时也一样，否则读到的每条都算新的
      const existingIds = new Map(REQUIRED_TYPES.map((type) => [type, new Set(existingRecords[type].map((record) => record.id))]));
      const newIds = new Map(REQUIRED_TYPES.map((type) => [type, new Set()]));
      const rejectedIds = new Map(REQUIRED_TYPES.map((type) => [type, new Set()]));
      const returnedCounts = new Map(REQUIRED_TYPES.map((type) => [type, 0]));
      const filteredCounts = new Map(REQUIRED_TYPES.map((type) => [type, 0]));
      const pageCounts = {};
      let missingViewTimes = 0;
      const phases = [
        ["watch_history", DIRECT_HISTORY_ENDPOINT],
        ["liked_videos", DIRECT_LIKED_ENDPOINT],
        ["favorite_videos", DIRECT_FAVORITE_ENDPOINT],
      ].filter(([type]) => types.includes(type));

      const trackResult = (type, result) => {
        returnedCounts.set(type, returnedCounts.get(type) + result.pageSize);
        filteredCounts.set(type, filteredCounts.get(type) + result.rejectedRecordIds.length);
        const fresh = result.acceptedRecordIds.filter((id) => !existingIds.get(type).has(id) && !newIds.get(type).has(id));
        for (const id of fresh) newIds.get(type).add(id);
        for (const id of result.rejectedRecordIds) rejectedIds.get(type).add(id);
        if (fresh.length === 0) return;
        for (const id of fresh) {
          const record = accumulator.find(type, id);
          if (record) this.newRecords.items.push({ type, record: structuredClone(record) });
        }
      };
      const newRecordsStatus = () => ({ run: this.newRecords.run, count: this.newRecords.items.length });
      const previewRecords = (type, final = false) => ({
        ...stagedRecords,
        [type]: finalizeDirectType(
          type,
          incrementalByType.get(type),
          existingRecords[type],
          accumulator.sortedRecords(type),
          knownIds.get(type),
          rejectedIds.get(type),
          final,
        ),
      });
      // 每读一页都要报数：新读到的不和本地重复，直接加，不用为一个数字把整份记录算一遍
      const liveCounts = (type) => ({ ...this.status.counts, [type]: existingRecords[type].length + newIds.get(type).size });
      const progressMessage = (type, pageCount) => (
        `正在读取${TYPE_LABELS[type]}${incrementalByType.get(type) ? "新增" : "全部"}记录（第 ${pageCount} 页，接口 ${returnedCounts.get(type)} 条，新增 ${newIds.get(type).size} 条，过滤 ${filteredCounts.get(type)} 条）`
      );
      // 每读一段就落盘，工作台边采边能看到新记录；限流是因为快照要整份重写
      let nextProgressPersistAt = Date.now() + this.progressPersistIntervalMs;
      const persistProgress = async (type) => {
        // 喜欢和收藏的增量一般一两页就读完，读完再一起存：中途存下的新记录会让下次读取在它们身上停住，中间那段就补不回来了
        if (type !== "watch_history" && incrementalByType.get(type)) return;
        if (Date.now() < nextProgressPersistAt) return;
        const persistStartedAt = Date.now();
        this.assertSyncActive(runId);
        await this.saveSnapshot((snapshot) => [previewRecords(type), snapshot.warnings, {
          // 观看历史读到一半存下的新记录，下次增量读取会在它们身上停住，被打断时中间那段就再也补不回来。
          // 存了新记录就先把它标成没读完，被打断的话下次整段重读（观看历史是合并，不会丢旧记录），读完再标回去
          directSync: newIds.get(type).size > 0 ? { ...directSync, [type]: false } : directSync,
          chatMessages: snapshot.chatMessages,
          chatConversations: snapshot.chatConversations,
        }]);
        this.updateStatus({ updatedAt: this.snapshot.updatedAt });
        // 记录多了整份存一次要一两秒：存盘时间压在读取时间的一成以内，别一直堵着窗口所在的主进程
        const persistMs = Date.now() - persistStartedAt;
        nextProgressPersistAt = Date.now() + Math.max(this.progressPersistIntervalMs, persistMs >= 200 ? persistMs * 10 : 0);
      };
      // 翻页碰上限流：等的时候把原因写在状态上，点了停止就不等了
      const limitRetry = (type) => ({
        waits: this.rateLimitWaitsMs,
        stopped: () => runId !== this.syncRunId,
        onWait: (ms, attempt) => this.updateStatus({
          phase: type,
          message: `抖音限流了，等 ${Math.round(ms / 1_000)} 秒后接着读${TYPE_LABELS[type]}（第 ${attempt} 次等待）`,
        }),
      });
      const skipped = [];
      // completed=false：这一类被跳过，「读完过」标记不动，下次再整份读
      const persistCompletedType = async (type, finalPhase, { completed = true } = {}) => {
        this.assertSyncActive(runId);
        if (completed) {
          stagedRecords[type] = previewRecords(type, true)[type];
          directSync[type] = true;
        }
        const newCounts = Object.fromEntries(REQUIRED_TYPES.map((kind) => [kind, newIds.get(kind).size]));
        const warnings = [...new Set([
          ...(finalPhase
            ? [`${DIRECT_COMPLETE_WARNING_PREFIX}新增${types.map((kind) => `${SHORT_LABELS[kind]} ${newCounts[kind]}`).join("、")}；读取${types.map((kind) => `${PAGE_LABELS[kind]} ${pageCounts[kind]} 页`).join("、")}。`]
            : completed ? [`无界面读取阶段完成：${TYPE_LABELS[type]}已保存，其他分类继续读取。`] : []),
          ...skipped.map(({ kind, message, pages }) => (pages
            ? `${TYPE_LABELS[kind]}读到第 ${pages + 1} 页出错，已读到的先留下了，下次读取会再从头读一遍：${message}`
            : `${TYPE_LABELS[kind]}这次没读到，保留了本地原有的记录：${message}`)),
          ...(missingViewTimes > 0
            ? [`其中 ${missingViewTimes} 条缺少观看日期，已保持为空，未使用发布时间或采集时间替代。`]
            : []),
        ])];
        await this.saveSnapshot((snapshot) => [stagedRecords, warnings, {
          directSync,
          chatMessages: snapshot.chatMessages,
          chatConversations: snapshot.chatConversations,
        }]);
        this.updateStatus({
          counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations),
          updatedAt: this.snapshot.updatedAt,
        });
      };

      // 某一类读到一半碰上用不了的响应：只跳过这一类。整份读取（观看历史本来就是合并）时前面读到的留下、旧记录不删，标成没读完
      const skipType = async (type, error, readPages, finalPhase) => {
        if (!SKIPPABLE_LIST_ERRORS.has(error?.code)) throw error;
        const kept = readPages > 0 && (type === "watch_history" || !incrementalByType.get(type));
        if (kept) { stagedRecords[type] = previewRecords(type)[type]; directSync[type] = false; }
        pageCounts[type] = kept ? readPages : 0;
        skipped.push({ kind: type, message: error.message, pages: kept ? readPages : 0 });
        await persistCompletedType(type, finalPhase, { completed: false });
      };

      for (const [phaseIndex, [type, endpointUrl]] of phases.entries()) {
        const endpoint = matchDouyinEndpoint(endpointUrl);
        if (type !== "watch_history") {
          let readPages = 0;
          try {
            pageCounts[type] = await this.collectDirectList(context, type, async (payload, pageCount) => {
              this.assertSyncActive(runId);
              const result = accumulator.addResponse(endpoint, payload);
              trackResult(type, result);
              this.updateStatus({
                phase: type,
                message: progressMessage(type, pageCount),
                counts: liveCounts(type),
                newRecords: newRecordsStatus(),
              });
              readPages = pageCount;
              await persistProgress(type);
              await this.yieldToForeground(() => runId !== this.syncRunId);
              this.assertSyncActive(runId);
              return !result.recordIds.some((id) => knownIds.get(type).has(id));
            }, limitRetry(type));
          } catch (error) {
            await skipType(type, error, readPages, phaseIndex === phases.length - 1);
            continue;
          }
          await persistCompletedType(type, phaseIndex === phases.length - 1);
          continue;
        }
        const cursors = new Set();
        const pageFingerprints = new Set();
        let cursor = "0";
        pageCounts[type] = 0;
        try {
          while (true) {
            this.assertSyncActive(runId);
            if (cursors.has(cursor)) {
              throw new DirectHistoryError("pagination_stalled", `${TYPE_LABELS[type]}分页游标重复，已停止且未保存本次结果。`);
            }
            cursors.add(cursor);
            const payload = await retryBadPage(() => this.readDirectHistory(context, cursor), undefined, limitRetry(type));
            this.assertSyncActive(runId);
            const result = accumulator.addResponse(endpoint, payload);
            trackResult(type, result);
            pageCounts[type] += 1;
            if (type === "watch_history") missingViewTimes += countMissingDirectHistoryViewTimes(payload);
            if (result.pageFingerprint && pageFingerprints.has(result.pageFingerprint)) {
              throw new DirectHistoryError("pagination_stalled", `${TYPE_LABELS[type]}分页内容重复，已停止且未保存本次结果。`);
            }
            if (result.pageFingerprint) pageFingerprints.add(result.pageFingerprint);
            this.updateStatus({
              phase: type,
              message: progressMessage(type, pageCounts[type]),
              counts: liveCounts(type),
              newRecords: newRecordsStatus(),
            });
            await persistProgress(type);
            if (result.recordIds.some((id) => knownIds.get(type).has(id))) break;
            if (result.pagination.hasMore === false) break;
            if (result.pagination.hasMore !== true || !result.pagination.cursor) {
              throw new DirectHistoryError("pagination_missing", `${TYPE_LABELS[type]}响应缺少下一页游标，已停止且未保存本次结果。`);
            }
            cursor = result.pagination.cursor;
            await delay(900);
            await this.yieldToForeground(() => runId !== this.syncRunId);
          }
        } catch (error) {
          await skipType(type, error, pageCounts[type], phaseIndex === phases.length - 1);
          continue;
        }
        await persistCompletedType(type, phaseIndex === phases.length - 1);
      }
      // 收藏夹分组也是附加信息：读不全就不动本地文件夹，下次再对
      if (this.onDouyinFolders && types.includes("favorite_videos")) {
        this.updateStatus({ phase: "favorite_videos", message: "正在读取收藏夹分组" });
        const folders = await readDouyinFolders(context).catch(() => null);
        this.assertSyncActive(runId);
        if (folders) await this.onDouyinFolders(folders).catch(() => {});
      }
      // 直播和看完标记跟着观看历史读，评论回复只在三类都读时顺带读：只读喜欢就只读喜欢
      const readsWatch = types.includes("watch_history");
      // 直播记录只是观看历史的附加分栏：改版、读不到都不影响上面已经存好的视频记录
      if (readsWatch) this.updateStatus({ phase: "watch_history", message: "正在读取看过的直播" });
      const liveRecords = readsWatch ? await collectLiveHistoryRecords(context).catch(() => []) : [];
      this.assertSyncActive(runId);
      const withLive = mergeRecordList("watch_history", stagedRecords.watch_history, liveRecords);
      const liveAdded = withLive.length - stagedRecords.watch_history.length;
      const saveStaged = async () => {
        await this.saveSnapshot((snapshot) => [stagedRecords, snapshot.warnings, {
          directSync,
          chatMessages: snapshot.chatMessages,
          chatConversations: snapshot.chatConversations,
        }]);
      };
      // 没有新增也要写回：已有的直播记录可能刚补上封面、改了昵称
      if (liveRecords.length > 0) {
        stagedRecords.watch_history = withLive;
        await saveStaged();
      }
      // 看完标记也是附加信息：读不到就沿用按时间的估算，不影响上面已经存好的记录
      if (readsWatch) this.updateStatus({ phase: "watch_history", message: "正在读取看完标记" });
      const completion = readsWatch ? await this.readCompletedWatchTimes(context, runId, completionScanFloor(stagedRecords.watch_history))
        .catch((error) => {
          if (error instanceof CollectorCancelledError) throw error;
          return null;
        }) : null;
      this.assertSyncActive(runId);
      if (completion) {
        const labelled = labelWatchCompletion(stagedRecords.watch_history, completion.completed, completion.coveredFromMs);
        if (labelled.some((record, index) => record !== stagedRecords.watch_history[index])) {
          stagedRecords.watch_history = labelled;
          await saveStaged();
        }
      }
      // 我的评论也是附加信息：读不到不影响上面已经存好的记录。抖音那边只留最近 100 条，读到就并进本机这份
      let repliesAdded = 0;
      if (types.length === REQUIRED_TYPES.length) {
        this.updateStatus({ phase: "watch_history", message: "正在读取评论回复" });
        await this.myComments.update(async (current) => {
          const result = await collectMyComments(context, current, { signal: { throwIfAborted: () => this.assertSyncActive(runId) } });
          repliesAdded = result.added;
          return result.comments;
        }).catch((error) => {
          if (error instanceof CollectorCancelledError) throw error;
        });
      }
      this.assertSyncActive(runId);
      const newCounts = Object.fromEntries(REQUIRED_TYPES.map((type) => [type, newIds.get(type).size]));
      this.updateStatus({
        state: "complete",
        phase: null,
        progress: null,
        message: (allIncremental
          ? `已读取新增记录（${types.map((type) => `${SHORT_LABELS[type]} ${newCounts[type]}`).join("、")}${liveAdded > 0 ? `、直播 ${liveAdded}` : ""}${repliesAdded > 0 ? `、评论回复 ${repliesAdded}` : ""}）`
          : `已读取并合并全部可见记录（${types.map((type) => `${SHORT_LABELS[type]} ${stagedRecords[type].length}`).join("、")}）`)
          + skipped.map(({ kind, message, pages }) => `；${TYPE_LABELS[kind]}${pages ? `在第 ${pages + 1} 页停下了` : "这次没读到"}（${message.replace(/。$/u, "")}）`).join(""),
        counts: recordCounts(this.snapshot.records, this.snapshot.chatMessages, this.snapshot.chatConversations),
        updatedAt: this.snapshot.updatedAt,
      });
    } finally {
      this.syncMode = null;
    }
  }

  async close() {
    clearTimeout(this.liveRooms.releaseTimer);
    await this.liveRooms.closeAll({ release: false });
    for (const job of this.videoDownloadJobs.values()) {
      if (job.playback) {
        this.releaseVideoPlayback(job.id);
        continue;
      }
      if (job.status === "queued") {
        this.touchVideoDownloadJob(job, {
          status: "failed",
          errorCode: "collector_closed",
          error: "采集器已关闭，下载任务未执行。",
          completedAt: new Date().toISOString(),
        });
      }
    }
    for (const controller of this.videoDownloadControllers) controller.abort(new Error("collector_closed"));
    this.stopSync({ silent: true });
    await this.stopChatObservation({ silent: true });
    this.groupHistory.close();
    await this.directApi?.chatClient?.close();
    await this.directApi?.close(); this.directApi = null;
    const context = this.context;
    this.context = null;
    this.contextHeadless = null;
    if (context) await closeContextWithin(context);
    const external = this.externalConnection;
    this.externalConnection = null;
    await external?.disconnect();
  }

  // 换账号前把这个账号的活全收掉：关直播间和浏览器，再等挂着的读取、监听、下载和存盘落地
  async shutdown() {
    await this.autoIndex?.suspend();
    await this.recordChecks?.suspend();
    await this.originalBackup?.suspend();
    await this.videoAnalysis?.stop();
    clearTimeout(this.liveRooms.releaseTimer);
    await this.liveRooms.closeAll({ release: false });
    await this.close();
    await Promise.allSettled([
      this.syncPromise,
      this.chatPromise,
      this.videoDownloadQueue,
      this.liveRooms.queue,
      this.store?.writeQueue,
    ]);
    await this.liveRooms.closeAll({ release: false });
    // 收尾途中刚起来的浏览器（比如正在启动的那次）也一起关掉
    if (this.context) await this.close();
  }
}
