import { createHash, randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { DIRECT_IM_PATHS, DirectHistoryError } from "./directHistory.mjs";
import { directSecurityHeaders, requireDirectCredentials } from "./directCredentials.mjs";
import { signDirectRequest, parseDirectJson } from "./directWrites.mjs";
import { decodeProto, encodeProto, protoNumber as n, protoString as s, protoMessage as m, protoMapEntry as kv,
  protoField, protoText, protoInteger, protoChild, protoChildren } from "./directProto.mjs";
import { normalizeChatAvatarUrl, normalizeChatPayload, normalizeChatSocketPayload } from "./chatNormalizer.mjs";
import { chatImageResource, fetchChatImage } from "./chatMedia.mjs";
import { normalizeStreaks } from "./chatViewer.mjs";
import { ChatSendError, validateChatSend } from "./chatSender.mjs";

export function buildDirectImRequest(session, command, body, { sequence = randomInt(10_000, 1_000_000), headers = {} } = {}) {
  const values = session.values || {};
  const map = { session_aid: "6383", session_did: "0", app_name: "douyin_pc", priority_region: "cn", user_agent: session.userAgent,
    cookie_enabled: "true", browser_language: values.browser_language || "zh-CN", browser_platform: values.browser_platform || "MacIntel",
    browser_name: "Mozilla", browser_version: session.userAgent.replace(/^Mozilla\//u, ""), browser_online: "true",
    screen_width: values.screen_width || "1920", screen_height: values.screen_height || "1080", referer: "https://www.douyin.com/jingxuan",
    timezone_name: "Asia/Shanghai", deviceId: "0", "is-retry": "0", ...headers };
  const writing = command === 100 || command === 609;
  return encodeProto([n(1, command), n(2, sequence), s(3, "0.1.8"), s(4, ""), n(5, 3), n(6, writing ? 0 : 1), s(7, "0d50935:feat/pc-im-group"),
    m(8, body), s(9, "0"), s(11, "douyin_pc"), s(14, "360000"), ...Object.entries(map).map(([key, value]) => kv(15, key, value)),
    n(18, 1), s(21, "douyin_web"), s(22, "web_sdk")]);
}

export function parseDirectConversation(fields) {
  const id = protoText(fields, 1), shortId = protoInteger(fields, 2), type = Number(protoInteger(fields, 3));
  if (!/^[\w:.-]{1,200}$/u.test(id) || !/^\d{1,30}$/u.test(shortId || "") || ![1, 2].includes(type)) return null;
  const core = protoChild(fields, 50);
  const ext = Object.fromEntries(protoChildren(core, 11).map((entry) => [protoText(entry, 1), protoText(entry, 2)]));
  const aliases = new Map();
  if (type === 2) {
    for (const member of [...protoChildren(protoChild(fields, 6), 1), ...protoChildren(fields, 20)]) {
      const uid = protoInteger(member, 1);
      if (uid) aliases.set(uid, profileName(protoText(member, 4)));
    }
  }
  return { id, shortId, type, ticket: protoText(fields, 4), kind: type === 1 ? "friend" : "group", name: protoText(core, 5) || null,
    avatarUrl: normalizeChatAvatarUrl(protoText(core, 7)), ext, ...(aliases.size ? { aliases } : {}) };
}

function conversationUserId(id, ownUid) {
  const match = /^0:1:(\d{1,30}):(\d{1,30})$/u.exec(id || "");
  if (!match || (match[1] !== ownUid && match[2] !== ownUid)) return null;
  return match[1] === ownUid ? match[2] : match[1];
}

const profileName = value => typeof value === "string" ? value.trim().slice(0, 300) || null : null;
const PROFILE_CACHE_MS = 5 * 60_000;
const CHAT_TERMINAL_SESSION_ERRORS = new Set([
  "login_required", "im_login_required", "account_mismatch",
  "direct_session_missing", "write_credentials_missing", "browser_reconnect_required",
]);

export class DirectChatClient {
  constructor(api, { socketFactory = (url, options) => new WebSocket(url, ["binary", "base64", "pbbp2"], options) } = {}) {
    this.api = api; this.socketFactory = socketFactory; this.conversations = new Map(); this.messagePages = new Map();
    this.userProfiles = new Map(); this.profileRequests = new Map(); this.profileCheckedAt = new Map();
    this.groupSenders = new Map();
    this.imageResources = new Map();
    this.profileSlots = 3;
    this.profileWaiters = [];
    this.identity = null; this.socket = null; this.controller = null;
  }
  async userProfile(uid, { signal } = {}) {
    signal?.throwIfAborted();
    if (Date.now() - (this.profileCheckedAt.get(uid) || 0) < PROFILE_CACHE_MS) return this.userProfiles.get(uid) || null;
    if (this.profileRequests.has(uid)) return this.profileRequests.get(uid);
    const work = (async () => {
      if (this.profileSlots > 0) this.profileSlots--;
      else await new Promise(resolve => this.profileWaiters.push(resolve));
      try {
        signal?.throwIfAborted();
        const payload = await this.api.request("/aweme/v1/web/user/profile/other/", {
          query: { user_id: uid, publish_video_strategy_type: "2" }, signal,
        });
        const user = payload.user;
        // Never attach a profile returned for another uid to this conversation.
        if (user && String(user.uid) === uid) {
          this.userProfiles.set(uid, { uid, name: profileName(user.remark_name) || profileName(user.nickname),
            avatarUrl: normalizeChatAvatarUrl([user.avatar_larger, user.avatar_medium, user.avatar_thumb]),
            secUid: /^MS4w[\w-]{10,200}$/u.test(user.sec_uid || "") ? user.sec_uid : null });
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (["login_required", "account_mismatch", "verification_required", "direct_session_missing", "write_credentials_missing"].includes(error.code)) throw error;
        // A deleted/unavailable contact must not prevent reading chat history.
      } finally {
        const next = this.profileWaiters.shift();
        if (next) next();
        else this.profileSlots++;
      }
      this.profileCheckedAt.set(uid, Date.now());
      return this.userProfiles.get(uid) || null;
    })();
    this.profileRequests.set(uid, work);
    try { return await work; } finally { if (this.profileRequests.get(uid) === work) this.profileRequests.delete(uid); }
  }
  async enrichPayload(payload, { signal } = {}) {
    const ids = new Set([...(payload.conversations || []).map(row => row.id), ...(payload.messages || []).map(row => row.conversationId)]);
    const metadata = new Map();
    for (const id of ids) {
      const uid = conversationUserId(id, this.api.session.uid);
      if (!uid) continue;
      const profile = await this.userProfile(uid, { signal });
      if (!profile) continue;
      const previous = this.conversations.get(id) || (payload.conversations || []).find(row => row.id === id);
      const conversation = { ...previous, id, kind: "friend",
        name: uid === this.api.session.uid ? "我自己" : profile.name || previous?.name || null,
        avatarUrl: profile.avatarUrl || previous?.avatarUrl || null, secUid: profile.secUid || previous?.secUid || null };
      metadata.set(id, conversation);
      if (this.conversations.has(id)) this.conversations.set(id, conversation);
    }
    return { ...payload,
      conversations: [...new Map([...(payload.conversations || []), ...metadata.values()].map(row => [row.id, row])).values()],
      messages: (payload.messages || []).map(message => {
        const conversation = metadata.get(message.conversationId) || this.conversations.get(message.conversationId);
        const sender = this.userProfiles.get(message.senderId);
        return { ...message, conversationName: conversation?.name || message.conversationName || null,
          senderName: sender?.name || message.senderName || null, senderAvatarUrl: sender?.avatarUrl || message.senderAvatarUrl || null };
      }),
    };
  }
  async request(pathname, command, body, { signal, headers, onDispatch = () => {} } = {}) {
    if (!DIRECT_IM_PATHS.has(pathname)) throw new DirectHistoryError("unsafe_url", "消息请求不在允许的接口内。");
    const security = requireDirectCredentials(this.api.session);
    const url = new URL(pathname, "https://imapi.douyin.com");
    url.search = new URLSearchParams({ verifyFp: this.api.cookie("s_v_web_id"), fp: this.api.cookie("s_v_web_id"),
      msToken: security.msToken || this.api.cookie("msToken") }).toString();
    const writing = command === 100 || command === 609;
    const signed = writing ? await signDirectRequest(this.api, url)
      : `${url.origin}${url.pathname}`;
    const bodyBytes = buildDirectImRequest(this.api.session, command, body, { headers });
    const auth = writing ? directSecurityHeaders(this.api.session, pathname) : {};
    delete auth["x-secsdk-csrf-token"];
    onDispatch();
    const response = await this.api.raw(signed, { method: "POST", body: bodyBytes, contentType: "application/x-protobuf", signal,
      referer: "https://www.douyin.com/", headers: { ...auth, Accept: "application/x-protobuf", Origin: "https://www.douyin.com" } });
    if (!response.buffer?.length || response.text?.trim() === "blocked") throw new DirectHistoryError("verification_required", "消息接口要求安全验证，请在登录窗口完成后重试。");
    // 抖音安全网关（bd_passport_security_gateway）拦截写请求时会返回 {"decision": "KICK"} 并当场注销当前会话。
    if (response.buffer.length <= 256 && response.buffer[0] === 0x7b) {
      let gateway = null;
      try { gateway = JSON.parse(response.buffer.toString("utf8")); } catch { /* fall through to protobuf decode */ }
      if (gateway && typeof gateway === "object" && typeof gateway.decision === "string") {
        const decision = gateway.decision.trim().toUpperCase();
        if (decision === "KICK") {
          this.identity = null;
          const error = new DirectHistoryError("login_required", "抖音安全网关拦截了本次消息请求并退出了当前登录，消息未提交。请重新登录，或切换其他登录来源后再试。");
          error.platformStatus = "KICK";
          throw error;
        }
        const error = new DirectHistoryError("platform_rejected", `抖音安全网关拦截了本次消息请求（决策 ${decision}），消息未提交。`);
        error.platformStatus = decision;
        throw error;
      }
    }
    const fields = decodeProto(response.buffer);
    const status = protoInteger(fields, 3);
    if (protoInteger(fields, 1) !== String(command)) throw new DirectHistoryError("schema_changed", "消息接口回执类型不一致。");
    if ((status && status !== "0") || (protoField(fields, 3)?.wire === 2 && protoText(fields, 3))) {
      const error = status === "1" || status === "100"
        ? new DirectHistoryError("im_login_required", `私信登录凭据无效或已过期（接口码 ${status}）。请在账号管理中重新登录当前抖音账号。`)
        : new DirectHistoryError("platform_rejected", `抖音拒绝了这次消息请求（接口码 ${status ?? "无"}）。`);
      error.platformStatus = status;
      throw error;
    }
    return { fields, buffer: response.buffer, body: protoChild(fields, 6) };
  }
  acceptConversations(section, initial = false) {
    const accepted = new Set();
    const infos = initial ? protoChildren(section, 1).map((entry) => protoChild(entry, 1)) : protoChildren(section, 1);
    for (const fields of infos) {
      const conversation = parseDirectConversation(fields);
      if (conversation) {
        accepted.add(conversation.id);
        const previous = this.conversations.get(conversation.id);
        this.conversations.set(conversation.id, { ...previous, ...conversation, name: conversation.name || previous?.name || null,
          avatarUrl: conversation.avatarUrl || previous?.avatarUrl || null });
      }
    }
    return accepted;
  }
  async initialize({ signal, onPayload = () => {}, onProgress = () => {} } = {}) {
    await this.api.verifyIdentity(this.api.session.uid, signal);
    let cursor = null; const seen = new Set();
    for (let page = 0; page < 10_000; page += 1) {
      signal?.throwIfAborted();
      if (seen.has(cursor)) throw new DirectHistoryError("pagination_stalled", "聊天初始化游标重复，已保留读取到的消息。");
      seen.add(cursor);
      const response = await this.request("/v1/message/get_message_by_init", 2043, [m(2043, [...(cursor ? [n(1, cursor)] : []), n(2, page)])], { signal });
      const section = protoChild(response.body, 2043);
      this.acceptConversations(section, true);
      const normalized = await this.enrichPayload(normalizeChatPayload(response.buffer, { endpoint: { kind: "chat_messages", pathname: "/v1/message/get_message_by_init" } }), { signal });
      await onPayload(normalized); onProgress({ pages: page + 1, conversations: this.conversations.size });
      if (typeof normalized.hasMore !== "boolean") throw new DirectHistoryError("pagination_missing", "聊天初始化缺少分页状态。");
      if (!normalized.hasMore) return [...this.conversations.values()];
      if (!/^\d{1,30}$/u.test(normalized.nextTimestamp || "")) throw new DirectHistoryError("pagination_missing", "聊天初始化缺少下一页游标。");
      cursor = normalized.nextTimestamp; await delay(200, undefined, { signal });
    }
    throw new DirectHistoryError("record_limit", "聊天初始化达到读取容量，已保留读取到的消息。");
  }
  async refreshConversation(id, { signal } = {}) {
    const refreshed = await this.refreshConversations([id], { signal });
    if (!refreshed.has(id)) throw new ChatSendError("conversation_unavailable", "抖音未返回这个会话的最新资料，请刷新聊天后重试。", 410);
    return this.conversations.get(id);
  }
  async refreshConversations(ids, { signal } = {}) {
    const refreshed = new Set();
    const list = ids.map(id=>{
    const conversation = this.conversations.get(id);
    if (!conversation) throw new ChatSendError("conversation_unavailable", "当前账号找不到这个会话，请刷新聊天后重试。", 410);
      return conversation;
    });
    for (let offset = 0; offset < list.length; offset += 50) {
    const response = await this.request("/v2/conversation/get_info_list", 610,
        [m(610, list.slice(offset, offset + 50).map(conversation=>m(1, [s(1, conversation.id), n(2, conversation.shortId), n(3, conversation.type)])))], { signal });
      for (const id of this.acceptConversations(protoChild(response.body, 610))) refreshed.add(id);
    }
    return refreshed;
  }
  async loadGroupAliases(conversation, ids, senders, signal) {
    const body = [s(1, conversation.id), n(2, conversation.shortId), n(3, 2), ...ids.map(uid => n(4, uid))];
    const response = await this.request("/v1/conversation/mget_participants", 654, [m(654, body)], { signal });
    for (const member of protoChildren(protoChild(response.body, 654), 1)) {
      const uid = protoInteger(member, 1);
      if (ids.includes(uid)) senders.get(uid).alias = profileName(protoText(member, 4));
    }
  }
  // 群名片仅在本群生效。个人头像和昵称可复用好友资料缓存，群头像不能当作发言人头像。
  groupProfile(conversation, uid, sender) {
    const contact = this.userProfiles.get(uid);
    const alias = conversation.aliases?.has(uid) ? conversation.aliases.get(uid) : sender.alias;
    return { senderId: uid, senderNumber: sender.number,
      senderName: alias || sender.name || contact?.name || null,
      senderAvatarUrl: sender.avatarUrl || contact?.avatarUrl || null };
  }
  groupPage(conversation, messages, signal) {
    const group = this.groupSenders.get(conversation.id) ?? { senders: new Map(), pending: 0 };
    this.groupSenders.set(conversation.id, group);
    const { senders } = group;
    const ids = new Set();
    for (const message of messages) {
      const uid = message.senderId;
      if (!uid || message.type === "system") continue;
      const sender = senders.get(uid) ?? { number: senders.size + 1 };
      sender.name ||= message.senderName;
      sender.avatarUrl ||= message.senderAvatarUrl;
      senders.set(uid, sender);
      ids.add(uid);
    }
    // 首屏和翻页不等资料接口。只补这页实际发言的人，慢请求结束后界面只取本机缓存。
    const pending = [];
    const background = work => {
      group.pending++;
      pending.push(work.catch(error => {
        if (!signal?.aborted && CHAT_TERMINAL_SESSION_ERRORS.has(error.code)) this.onSessionError?.(error);
      }).finally(() => { group.pending--; }));
    };
    const missing = [];
    for (const uid of ids) {
      if (!/^[1-9]\d{0,19}$/u.test(uid)) continue;
      const sender = senders.get(uid);
      if (!conversation.aliases?.has(uid) && Date.now() - (sender.aliasRequestedAt ?? 0) >= PROFILE_CACHE_MS) {
        sender.aliasRequestedAt = Date.now();
        missing.push(uid);
      }
      const profile = this.groupProfile(conversation, uid, sender);
      if (uid !== this.api.session.uid && (!profile.senderName || !profile.senderAvatarUrl)
        && Date.now() - (this.profileCheckedAt.get(uid) ?? 0) >= PROFILE_CACHE_MS) {
        background(this.userProfile(uid, { signal }));
      }
    }
    for (let i = 0; i < missing.length; i += 50) {
      background(this.loadGroupAliases(conversation, missing.slice(i, i + 50), senders, signal));
    }
    if (pending.length && this.onGroupProfiles) {
      void Promise.all(pending).then(() => {
        if (!signal?.aborted) this.onGroupProfiles?.(conversation.id,
          [...ids].map(uid => this.groupProfile(conversation, uid, senders.get(uid))));
      }).catch(error => this.onSessionError?.(error));
    }
    return messages.map(message => {
      const sender = senders.get(message.senderId);
      return { ...message, conversationType: "group", conversationName: conversation.name || message.conversationName,
        ...(sender && message.type !== "system" ? this.groupProfile(conversation, message.senderId, sender) : {}) };
    });
  }
  rememberImage(message, raw) {
    const resource = chatImageResource(raw);
    if (!resource) return;
    this.imageResources.set(message.id, { conversationId: message.conversationId, resource });
    if (this.imageResources.size > 2000) this.imageResources.delete(this.imageResources.keys().next().value);
    return resource;
  }
  async chatImage(conversationId, messageId, { original, originalOnly, signal, local }) {
    const cached = this.imageResources.get(messageId);
    if (cached?.conversationId === conversationId) {
      try { return await fetchChatImage(cached.resource, { original, originalOnly, signal }); }
      catch (error) { if (error.code !== "chat_image_unavailable") throw error; }
    }
    const buffer = await this.mediaMessage(conversationId, messageId, { local, signal, lookup: local || originalOnly });
    let resource;
    normalizeChatPayload(buffer, { endpoint: { kind: "chat_messages", pathname: "/v1/message/get_by_id" },
      onImage: (message, raw) => {
        if (message.id === messageId && message.conversationId === conversationId) resource = this.rememberImage(message, raw);
      } });
    if (!resource) throw new ChatSendError("image_not_found", "图片已失效或暂时不可用。", 404);
    return fetchChatImage(resource, { original, originalOnly, signal });
  }
  // 只刷新指定消息，不移动聊天翻页游标。暂停接收时也可按本机保存的会话 ID 查目录。
  async mediaMessage(conversationId, messageId, { local, signal, lookup }) {
    let conversation = this.conversations.get(conversationId);
    if (!conversation && lookup) {
      const info = await this.request("/v2/conversation/get_info_list", 610, [m(610, [m(1, [s(1, conversationId), n(3, local ? 1 : 2)])])], { signal });
      this.acceptConversations(protoChild(info.body, 610));
      conversation = this.conversations.get(conversationId);
    }
    if (!conversation || conversation.type !== (local ? 1 : 2)) throw new ChatSendError("media_not_found", "找不到这条媒体消息的会话。", 404);
    const response = await this.request("/v1/message/get_message_by_server_id", 211,
      [m(211, [s(1, conversationId), n(2, conversation.type), n(3, conversation.shortId), n(4, messageId)])], { signal });
    return response.buffer;
  }
  async chatVideoResource(conversationId, messageId, { local, signal }) {
    const buffer = await this.mediaMessage(conversationId, messageId, { local, signal, lookup: true });
    let resource;
    normalizeChatPayload(buffer, { endpoint: { kind: "chat_messages", pathname: "/v1/message/get_by_id" },
      onVideo: (message, video, itemId) => {
        if (message.id === messageId && message.conversationId === conversationId && typeof video.tkey === "string")
          resource = { tkey: video.tkey, skey: video.skey, itemId: itemId || 0 };
      } });
    if (!resource) throw new ChatSendError("video_unavailable", "抖音未返回这条私信视频的下载资料。", 404);
    const result = await this.api.request("/aweme/v1/web/maya/story/batch_play_info/v1/", {
      method: "POST", query: { app_name: "douyin_web" }, signal, contentType: "application/json; charset=UTF-8",
      body: JSON.stringify({ req_infos: [{ item_id: resource.itemId, tos_key: resource.tkey, type: 2 }], with_caption: true }),
    });
    const info = result?.data?.play_infos?.[0]?.encrypted_url;
    if (!info?.main_url && !info?.backup_url) throw new ChatSendError("video_unavailable", "这条私信视频已失效或暂不可用。", 404);
    return { urls: [info.main_url, info.backup_url], skey: resource.skey };
  }
  /** before：调用方自己拿着的游标（上一页回的 cursor），按它翻、不动这里记的翻页位置；不给就按 older 走这里记的位置 */
  // known：会话目录里没有时（没在接收、只拿一页找某条消息）由调用方给出 { type, shortId }
  async messages({ conversationId, older = false, before = null, known = null, profilesOnly = false, forExport = false }, { signal } = {}) {
    let conversation = this.conversations.get(conversationId) ?? known;
    if (!conversation) throw new ChatSendError("conversation_unavailable", "当前账号找不到这个会话。", 410);
    if (profilesOnly) {
      const group = this.groupSenders.get(conversationId);
      return { conversationId, profilesPending: Boolean(group?.pending), senderProfiles: group
        ? [...group.senders].map(([uid, sender]) => this.groupProfile(conversation, uid, sender)) : [] };
    }
    if (before !== null && !/^\d{1,30}$/u.test(String(before))) throw new ChatSendError("invalid_request", "翻页位置无效，请重新打开会话。", 400);
    const group = conversation.type === 2 && this.conversations.has(conversationId);
    // 后台批量读取使用独立游标，不挪动实时查看的位置。
    const exporting = group && forExport === true;
    const previous = exporting ? undefined : this.messagePages.get(conversationId);
    if (before === null && older && previous?.hasMore === false) return { conversationId, messages: previous.messages, pageMessages: [], hasMore: false, cursor: null };
    const cursor = before !== null ? String(before) : older && previous ? previous.cursor : String(BigInt(Date.now()) * 1_000n);
    const response = await this.request("/v1/message/get_by_conversation", 301,
      [m(301, [s(1, conversationId), n(2, conversation.type), n(3, conversation.shortId), n(4, 1), n(5, cursor), n(6, exporting ? 200 : 50)])], { signal });
    const normalized = normalizeChatPayload(response.buffer, { conversationId, conversationType: conversation.type,
      onImage: (message, raw) => { if (message.conversationId === conversationId) this.rememberImage(message, raw); },
      endpoint: { kind: "chat_messages", pathname: "/v1/message/get_by_conversation" } });
    if (typeof normalized.hasMore !== "boolean") throw new DirectHistoryError("pagination_missing", "聊天历史缺少分页状态。");
    if (normalized.hasMore === true && (!/^\d{1,30}$/u.test(normalized.nextTimestamp || "") || normalized.nextTimestamp === cursor))
      throw new DirectHistoryError("pagination_stalled", "聊天历史分页游标无效，已保留当前消息。");
    const next = normalized.hasMore ? normalized.nextTimestamp : null;
    const pageMessages = group
      ? this.groupPage(conversation, normalized.messages.filter(message => message.conversationId === conversationId), this.controller?.signal ?? signal)
      : (await this.enrichPayload(normalized, { signal })).messages;
    const page = { conversationId, pageMessages, hasMore: normalized.hasMore, cursor: next };
    if (before !== null || exporting) return { ...page, messages: pageMessages };
    const messages =[...new Map([...(older ? previous?.messages || [] : []), ...pageMessages].map((message) => [message.id, message])).values()]
      .sort((a, b) => (Date.parse(a.sentAt) || 0) - (Date.parse(b.sentAt) || 0)).slice(-1_000);
    this.messagePages.set(conversationId, { cursor: normalized.nextTimestamp, messages, hasMore: normalized.hasMore === true });
    return { ...page, messages };
  }
  async streaks({ signal } = {}) {
    const rows = [];
    const refreshed = await this.refreshConversations([...this.conversations.keys()], { signal });
    for (const [id, conversation] of this.conversations) {
      const raw = conversation.ext?.["a:consecutive_chat_data"];
      if (refreshed.has(id) && raw) rows.push([id, raw]);
    }
    return { streaks: normalizeStreaks(rows) };
  }
  async identityToken() {
    if (this.identity && Date.now() - this.identity.createdAt < 240_000) return this.identity;
    const path = "/passport/safe/get_identity_security_token/", security = requireDirectCredentials(this.api.session);
    const traceId = randomUUID().slice(0, 8);
    const url = new URL(path, "https://www.douyin.com");
    url.search = new URLSearchParams({ passport_jssdk_version: "4.2.3", passport_jssdk_type: "lite", is_from_ttaccountsdk: "1", aid: "6383",
      language: "zh", scene: "web_im", auto_retry_req: "0", skip_verify: "false", identity_token_force_get_tag: "0",
      biz_trace_id: traceId, id_token_version: "1.2.10", msToken: security.msToken || this.api.cookie("msToken") }).toString();
    const signed = await signDirectRequest(this.api, url);
    const response = await this.api.raw(signed, { referer: "https://www.douyin.com/chat?isPopup=1", headers: { ...directSecurityHeaders(this.api.session, path),
      Accept: "application/json, text/javascript", "x-tt-passport-trace-id": traceId,
      "x-tt-passport-csrf-token": this.api.cookie("passport_csrf_token") || this.api.cookie("passport_csrf_token_default") } });
    const payload = parseDirectJson(response), token = payload.data?.identity_security_token, deviceId = String(payload.data?.device_id || "");
    if (payload.message !== "success" || typeof token !== "string" || !token || token.length > 20_000 || !deviceId) {
      const code = String(payload.data?.error_code ?? "");
      const platformStatus = /^-?\d{1,12}$/u.test(code) ? code : null;
      // 登录会话在服务端已失效时，get_identity_security_token 会直接回「接口码 3：缺少参数」。
      // 先核对账号登录态，避免把已失效的会话误报成接口缺参。
      try { await this.api.verifyIdentity(this.api.session.uid); }
      catch (loginError) {
        if (["login_required", "account_mismatch", "direct_session_missing"].includes(loginError?.code)) {
          this.identity = null;
          loginError.step = "identity_token";
          loginError.platformStatus = platformStatus;
          throw loginError;
        }
      }
      const missing = payload.data?.description === "缺少参数";
      const reason = missing ? "：缺少参数" : "";
      const error = new ChatSendError("identity_token_rejected",
        `抖音未签发私信发送令牌${platformStatus ? `（接口码 ${platformStatus}${reason}）` : reason}，消息未提交。`);
      error.step = "identity_token";
      error.platformStatus = platformStatus;
      throw error;
    }
    this.identity = { token, deviceId, createdAt: Date.now() };
    return this.identity;
  }
  async send(input, { content, messageType = 7, onDispatch = () => {} } = {}) {
    const request = validateChatSend(input);
    const { conversationId, recipientUid } = request;
    const selfUid = this.api.session.uid;
    if (recipientUid && conversationUserId(conversationId, selfUid) !== recipientUid)
      throw new ChatSendError("invalid_request", "当前账号与私信收件人不匹配，请重新打开评论。", 400);
    if (!this.conversations.has(conversationId) && !recipientUid)
      throw new ChatSendError("conversation_unavailable", "当前账号找不到这个会话。", 410);
    const identity = await this.identityToken();
    const headers = { identity_security_token: JSON.stringify({ token: identity.token }), identity_security_device_id: identity.deviceId, identity_security_aid: "6383" };
    if (!this.conversations.has(conversationId)) {
      // 仅在用户发送第一条消息时向抖音申请单聊，核对回执里的双方账号后再发正文。
      const result = await this.request("/v2/conversation/create", 609, [m(609, [n(1, 1), n(2, recipientUid), n(2, selfUid)])]);
      const body = protoChild(result.body, 609);
      const created = parseDirectConversation(protoChild(body, 1));
      if ((protoInteger(body, 5) ?? "0") !== "0" || (protoInteger(body, 2) ?? "0") !== "0" || created?.type !== 1 || created.id !== conversationId)
        throw new ChatSendError("conversation_unavailable", "抖音未能打开与这位用户的私信会话。", 409);
      this.conversations.set(conversationId, created);
    }
    let conversation;
    try { conversation = await this.refreshConversation(conversationId); }
    catch (error) {
      // 会话查询和发送使用不同凭据。查询凭据失效时，先核对票据所属账号是否仍已登录。
      const cached = this.conversations.get(conversationId);
      error.step = "conversation_info";
      if (error.code !== "im_login_required" || !cached?.ticket) {
        if (error.code === "platform_rejected") error.message = `抖音拒绝了发送前的会话资料查询（接口码 ${error.platformStatus ?? "无"}），消息未提交。`;
        throw error;
      }
      try { await this.api.verifyIdentity(selfUid); }
      catch (loginError) {
        if (this.identity === identity) this.identity = null;
        loginError.step = "conversation_info";
        loginError.platformStatus = error.platformStatus;
        throw loginError;
      }
      conversation = cached;
    }
    if (recipientUid && conversation.type !== 1)
      throw new ChatSendError("conversation_unavailable", "抖音返回的会话与私信收件人不匹配。", 409);
    if (!conversation.ticket) throw new ChatSendError("conversation_unavailable", "抖音尚未提供这个会话的发送票据。", 410);
    const payload = content || { aweType: 700, type: 0, richTextInfos: [], text: request.text };
    const clientId = request.requestId;
    const body = [s(1, conversation.id), n(2, conversation.type), n(3, conversation.shortId), s(4, JSON.stringify(payload)),
      kv(5, "s:mentioned_users", ""), kv(5, "s:client_message_id", clientId), kv(5, "s:stime", `${Date.now()}.${String(randomInt(100_000)).padStart(5, "0")}`),
      n(6, messageType), s(7, conversation.ticket), s(8, clientId)];
    let dispatched = false;
    try {
      const response = await this.request("/v1/message/send", 100, [m(100, body)], {
        headers,
        onDispatch: () => { dispatched = true; onDispatch(); },
      });
      const acknowledgement = protoChild(response.body, 100), serverId = protoInteger(acknowledgement, 1);
      // 抖音用 status 判定发送结果。check_code 是附加检查信息，成功回执也可以携带。
      const status = protoInteger(acknowledgement, 3);
      const echoedClientId = protoText(acknowledgement, 4);
      const echoField = protoField(acknowledgement, 4);
      if ((protoField(acknowledgement, 3) && status === null) || (echoField && echoField.wire !== 2)
        || (echoedClientId && echoedClientId !== clientId))
        return { outcome: "unknown", message: "回执与这条消息不匹配，请查看手机后再决定是否重发。" };
      if (status === "1") return { outcome: "rejected", code: "not_conversation_member", platformStatus: status,
        message: "抖音提示当前账号不在会话成员中，请核对账号和会话（发送状态 1）。" };
      if (status && status !== "0") {
        const checkCode = protoInteger(acknowledgement, 5);
        const reason = status === "4" ? "这条消息仅自己可见" : "抖音没有接收这条消息";
        return { outcome: "rejected", code: "message_rejected", platformStatus: status,
          message: `${reason}（发送状态 ${status}${checkCode && checkCode !== "0" ? `，检查码 ${checkCode}` : ""}）。` };
      }
      if (!/^[1-9]\d*$/u.test(serverId || "") || protoText(response.fields, 4) !== "OK")
        return { outcome: "unknown", message: "还未确认发送结果，请查看手机后再决定是否重发。" };
      const chatMessage = normalizeChatPayload({ msgs: [{ server_id: serverId, sender_uid: this.api.session.uid, type_code: messageType,
        created_at: Date.now(), content_json: payload }] }, { conversationId: conversation.id, conversationType: conversation.type }).messages[0] || null;
      return { outcome: "confirmed", message: "已发送", chatMessage };
    } catch (error) {
      if (!dispatched) throw error;
      if ((error.code === "im_login_required" || error.code === "login_required") && this.identity === identity) this.identity = null;
      const rejected = error.code === "platform_rejected" || error.code === "im_login_required" || error.code === "login_required";
      return { outcome: rejected ? "rejected" : "unknown", code: error.code || null, platformStatus: error.platformStatus ?? null,
        message: rejected ? error.message : "发送结果尚未确认，请查看手机后再决定是否重发。" };
    }
  }
  async connect({ onPayload, onConnection, onError }) {
    this.onSessionError = onError;
    this.controller = new AbortController(); const signal = this.controller.signal;
    const run = async () => {
      let backoff = 1_000;
      while (!signal.aborted) {
        onConnection("connecting");
        try {
          const user = await this.api.request("/aweme/v1/web/query/user/", { query: { publish_video_strategy_type: "2" }, signal });
          // 会话失效时 query/user 仍可能返回原 uid 但 user_uid_type=0；建连前必须核对登录态，避免死循环重连。
          if ([0, "0"].includes(user.user_uid_type)) await this.api.verifyIdentity(this.api.session.uid, signal);
          const deviceId = String(user.id || "");
          if (!/^\d{1,30}$/u.test(deviceId) || String(user.user_uid) !== this.api.session.uid) throw new DirectHistoryError("account_mismatch", "实时消息账号身份不一致。");
          const url = new URL("wss://frontier-im.douyin.com/ws/v2");
          url.search = new URLSearchParams({ aid: "6383", device_platform: "douyin_pc", fpid: "9", device_id: deviceId, token: this.api.cookie("sessionid"),
            access_key: createHash("md5").update(`9e1bd35ec9db7b8d846de66ed140b1ad9${deviceId}f8a69f1719916z`).digest("hex") }).toString();
          const cookies = await this.api.cookies(url.toString());
          await new Promise((resolve) => {
            const socket = this.socketFactory(url.toString(), { origin: "https://www.douyin.com", headers: { "User-Agent": this.api.currentUserAgent,
              Cookie: cookies.map(c=>`${c.name}=${c.value}`).join("; ") }, handshakeTimeout: 20_000, maxPayload: 24 * 1024 * 1024 });
            this.socket = socket;
            const abort = () => { socket.terminate(); resolve(); };
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
            socket.on("open", () => {
              backoff = 1_000; onConnection("connected");
              // Re-read the server's latest pages after every handshake. This
              // also recovers pushes that arrived during a disconnected window.
              void this.initialize({ signal, onPayload }).catch(error=>{
                if (signal.aborted) return;
                onError(error);
                if (CHAT_TERMINAL_SESSION_ERRORS.has(error?.code)) { this.controller?.abort(); socket.terminate(); }
              });
            });
            socket.on("message", (data, binary) => { try { const payload = normalizeChatSocketPayload(binary ? data : data.toString());
              if (payload) void this.enrichPayload(payload, { signal }).then(onPayload).catch(onError); } catch (error) { onError(error); } });
            socket.on("error", () => { onConnection("reconnecting"); });
            socket.on("close", () => { signal.removeEventListener("abort", abort); this.socket = null; resolve(); });
          });
        } catch (error) {
          if (!signal.aborted) onError(error);
          if (CHAT_TERMINAL_SESSION_ERRORS.has(error?.code)) break;
        }
        if (signal.aborted) break;
        onConnection("reconnecting"); await delay(backoff, undefined, { signal }).catch(() => {}); backoff = Math.min(backoff * 2, 30_000);
      }
    };
    this.connectionPromise = run();
    return () => this.close();
  }
  async close() { this.controller?.abort(); this.socket?.terminate(); await this.connectionPromise?.catch(() => {}); }
}
