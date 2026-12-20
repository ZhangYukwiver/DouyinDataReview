import { normalizeVoiceResource, VOICE_MESSAGE_TYPES } from "./chatVoice.mjs";
import { chatCoverUrl, chatShareFields, isVideoAddress } from "./chatShare.mjs";
import { normalizeMediaType } from "./normalizer.mjs";

const SUPPORTED_HOSTS = new Set(["imapi.douyin.com", "imapi.snssdk.com"]);
const SUPPORTED_PATHS = new Set([
  "/v1/message/get_by_conversation",
  "/v1/message/get_by_user",
  "/v1/message/get_message_by_init",
  "/v1/message/get_user_message",
  "/v1/message/get_by_id",
]);
const IMAGE_HOST_SUFFIXES = [
  "douyin.com",
  "douyinpic.com",
  "douyinvod.com",
  "byteimg.com",
  "ibytedtos.com",
  "snssdk.com",
];
const CHAT_TYPES = new Set(["text", "image", "sticker", "share", "comment", "call", "system", "voice", "video", "unknown"]);
const CONVERSATION_KINDS = new Set(["friend", "group", "unknown"]);
const STICKER_TYPES = new Set([500, 501, 507, 508, 510, 514, 516]);
const IMAGE_TYPES = new Set([2702, 2703, 2704]);
const SHARE_TYPES = new Set([700, 800, 801, 803, 10401, 10500, 11029, 11054, 11055, 11063, 11066, 11067, 11069, 11070]);
// 抖音网页聊天脚本里的消息类型编号（2026-11-30 核对，和 aweType 的编号不重叠）。只列光看内容形状会认错的。
const MESSAGE_CODE_KINDS = new Map([
  [1, "system"], [15, "system"], [1001, "system"], [1002, "system"],
  [5, "sticker"], [51, "sticker"], [7, "text"], [1004, "text"],
  [30, "video"], [73, "call"], [1017, "call"],
  [91, "image"], [92, "video"], [104, "unknown"],
]);
// 「仅看一次」的消息只留一句占位，正文和图片都不读也不存
const ONCE_VIEW_TEXT = new Map([[91, "[仅看一次图片]"], [92, "[仅看一次视频]"], [104, "[仅看一次消息]"]]);
const MAX_STRING = 500;
const MAX_URL = 2_048;
const MAX_CHAT_MESSAGES = 100_000;
const MAX_CHAT_CONVERSATIONS = 10_000;
const NUMERIC_CHAT_ID = /^(?:0|\d{15,})$/u;

export class CollectorAdapterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CollectorAdapterError";
    this.code = code;
  }
}

export function createEmptyChatMessages() {
  return [];
}

export function matchImapiEndpoint(value) {
  try {
    const url = new URL(value);
    const pathname = url.pathname.replace(/\/$/u, "") || "/";
    if (!SUPPORTED_HOSTS.has(url.hostname) || !SUPPORTED_PATHS.has(pathname)) return null;
    return { kind: "chat_messages", pathname };
  } catch {
    return null;
  }
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(value, limit = MAX_STRING) {
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    const text = String(value).trim();
    return text ? text.slice(0, limit) : null;
  }
  return null;
}

/**
 * Older versions could turn a pagination/metadata protobuf section into an
 * empty `unknown` message. Those records have a numeric snowflake-like id,
 * no readable payload, and no sender name. Keep unknown messages that carry
 * an explicit identity or payload, but discard this narrow legacy shape at
 * every persistence boundary.
 */
export function isSyntheticChatPlaceholder(value) {
  if (!isObject(value) || value.type !== "unknown") return false;
  const id = cleanString(value.id, 300);
  if (!id || !NUMERIC_CHAT_ID.test(id)) return false;
  return !cleanString(value.text)
    && !cleanString(value.senderName)
    && !value.mediaUrl
    && !value.share;
}

/**
 * A title by itself is not enough to identify a shared video.  The IM API
 * frequently places an `aweType` and a title on ordinary text messages; a
 * share card needs at least one piece of share-specific metadata.
 */
export function hasChatShareEvidence(value) {
  return isObject(value) && Boolean(["video", "photo", "profile", "unavailable"].includes(value.kind)
    || cleanString(value.author) || cleanString(value.coverUrl) || cleanString(value.url));
}

function normalizeConversationKind(value) {
  const text = cleanString(value, 50)?.toLowerCase();
  if (text === "1" || text === "one_to_one" || text === "one_to_one_chat" || text === "friend" || text === "private" || text === "好友" || text === "私聊") return "friend";
  if (text === "2" || text === "group" || text === "group_chat" || text === "群聊") return "group";
  return CONVERSATION_KINDS.has(text) ? text : "unknown";
}

function firstString(...values) {
  for (const value of values) {
    const text = cleanString(value);
    if (text) return text;
  }
  return null;
}

function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new CollectorAdapterError("invalid_response", "聊天响应不是有效的二进制数据。");
}

function readVarint(bytes, start) {
  let value = 0;
  let shift = 0;
  let pos = start;
  while (pos < bytes.length) {
    const byte = bytes[pos];
    pos += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return [value, pos];
    shift += 7;
    if (shift > 53) break;
  }
  throw new CollectorAdapterError("invalid_response", "聊天响应的 protobuf 数据被截断。");
}

function readVarintBig(bytes, start) {
  let value = 0n;
  let shift = 0n;
  let pos = start;
  while (pos < bytes.length) {
    const byte = bytes[pos];
    pos += 1;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [value, pos];
    shift += 7n;
    if (shift > 70n) break;
  }
  throw new CollectorAdapterError("invalid_response", "聊天响应的 protobuf 数据被截断。");
}

function readProtoFields(bytes) {
  const fields = new Map();
  let pos = 0;
  while (pos < bytes.length) {
    const [tag, next] = readVarint(bytes, pos);
    pos = next;
    const field = tag >> 3;
    const wireType = tag & 7;
    if (wireType === 0) {
      const [bigValue, nextValue] = readVarintBig(bytes, pos);
      const value = bigValue <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bigValue) : bigValue.toString();
      pos = nextValue;
      const list = fields.get(field) ?? [];
      list.push({ wireType, value });
      fields.set(field, list);
      continue;
    }
    if (wireType === 2) {
      const [length, nextValue] = readVarint(bytes, pos);
      const end = nextValue + length;
      if (end > bytes.length) throw new CollectorAdapterError("invalid_response", "聊天响应的 protobuf 长度字段无效。");
      const list = fields.get(field) ?? [];
      list.push({ wireType, value: bytes.slice(nextValue, end) });
      fields.set(field, list);
      pos = end;
      continue;
    }
    if (wireType === 1) {
      if (pos + 8 > bytes.length) throw new CollectorAdapterError("invalid_response", "聊天响应的 protobuf 数据被截断。");
      pos += 8;
      continue;
    }
    if (wireType === 5) {
      if (pos + 4 > bytes.length) throw new CollectorAdapterError("invalid_response", "聊天响应的 protobuf 数据被截断。");
      pos += 4;
      continue;
    }
    throw new CollectorAdapterError("invalid_response", "聊天响应包含不支持的 protobuf 字段。");
  }
  return fields;
}

function firstField(fields, fieldNumber, wireType = null) {
  const items = fields.get(fieldNumber);
  if (!items) return null;
  return items.find((item) => wireType === null || item.wireType === wireType) ?? null;
}

function fieldValues(fields, fieldNumber, wireType = null) {
  const items = fields.get(fieldNumber) ?? [];
  return wireType === null ? items.map((item) => item.value) : items.filter((item) => item.wireType === wireType).map((item) => item.value);
}

function decodeText(value, limit = MAX_STRING) {
  if (!(value instanceof Uint8Array)) return cleanString(value, limit);
  if (value.length === 0) return null;
  return cleanString(new TextDecoder().decode(value), limit);
}

function decodeJsonMaybe(value) {
  let text = decodeText(value, 20_000);
  if (!text) return null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const parsed = JSON.parse(text);
      if (isObject(parsed) || Array.isArray(parsed)) return parsed;
      text = String(parsed);
    } catch {
      return null;
    }
  }
  return null;
}

function parseTimestamp(value) {
  const text = cleanString(value, 100);
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/u.test(text)) {
    const numeric = Number(text);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    const milliseconds = numeric >= 1e14 ? numeric / 1_000
      : numeric >= 1e11 ? numeric
        : numeric >= 1e9 ? numeric * 1_000
          : numeric * 1_000;
    const date = new Date(milliseconds);
    return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 2100 ? date.toISOString() : null;
  }
  const date = new Date(text);
  return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 2100 ? date.toISOString() : null;
}

function parseSnowflakeTimestamp(value) {
  try {
    const numeric = BigInt(String(value));
    if (numeric <= 0n) return null;
    return parseTimestamp((numeric >> 32n).toString());
  } catch {
    return null;
  }
}

function normalizeImageUrl(value) {
  const text = cleanString(value, MAX_URL);
  if (!text) return null;
  try {
    const url = new URL(text);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !IMAGE_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
      return null;
    }
    return url.toString().slice(0, MAX_URL);
  } catch {
    return null;
  }
}

// Douyin returns avatar metadata in a few shapes depending on the endpoint:
// a plain URL, a `{ url_list: [...] }` object, or a nested profile object.
// Keep the traversal deliberately small and allow-listed so a malformed IM
// payload cannot make us persist arbitrary remote content.
function imageUrlFromValue(value, depth = 0, seen = new Set()) {
  if (depth > 4 || value === null || value === undefined) return null;
  const direct = normalizeImageUrl(value);
  if (direct) return direct;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) {
      const nested = imageUrlFromValue(item, depth + 1, seen);
      if (nested) return nested;
    }
    return null;
  }
  if (!isObject(value) || seen.has(value)) return null;
  seen.add(value);
  for (const key of [
    "avatarUrl",
    "avatar_url",
    "avatar",
    "avatarThumb",
    "avatar_thumb",
    "avatarLarger",
    "avatar_larger",
    "iconUrl",
    "icon_url",
    "icon",
    "url",
    "uri",
    "urlList",
    "url_list",
    "originUrlList",
    "origin_url_list",
    "largeUrlList",
    "large_url_list",
    "mediumUrlList",
    "medium_url_list",
    "thumbUrlList",
    "thumb_url_list",
  ]) {
    const nested = imageUrlFromValue(value[key], depth + 1, seen);
    if (nested) return nested;
  }
  return null;
}

export function normalizeChatAvatarUrl(value) {
  return imageUrlFromValue(value);
}

function normalizeConversationObject(value) {
  if (!isObject(value)) return null;
  const id = firstString(value.id, value.conversationId, value.conversation_id, value.conv_id);
  if (!id) return null;
  const core = isObject(value.coreInfo) ? value.coreInfo : isObject(value.core_info) ? value.core_info : null;
  const user = isObject(value.userInfo)
    ? value.userInfo
    : isObject(value.user_info)
      ? value.user_info
      : isObject(value.targetUser)
        ? value.targetUser
        : isObject(value.target_user)
          ? value.target_user
          : isObject(value.user)
            ? value.user
            : null;
  const coreUser = isObject(core?.userInfo)
    ? core.userInfo
    : isObject(core?.user_info)
      ? core.user_info
      : null;
  const kind = normalizeConversationKind(value.kind ?? value.type ?? value.conversationType ?? value.conversation_type);
  const name = kind === "friend"
    ? firstString(
        value.nickname,
        value.nickName,
        user?.nickname,
        user?.nickName,
        coreUser?.nickname,
        coreUser?.nickName,
        value.name,
        value.conversationName,
        value.conversation_name,
        value.displayName,
        value.display_name,
        core?.name,
        core?.nickname,
        core?.nickName,
        core?.conversationName,
        user?.name,
        user?.displayName,
        user?.display_name,
        coreUser?.name,
        coreUser?.displayName,
        coreUser?.display_name,
      )
    : firstString(
        value.name,
        value.conversationName,
        value.conversation_name,
        value.nickname,
        value.nickName,
        core?.name,
        core?.nickname,
        core?.nickName,
        core?.conversationName,
        user?.nickname,
        user?.nickName,
        user?.name,
        user?.displayName,
        user?.display_name,
        coreUser?.nickname,
        coreUser?.nickName,
        coreUser?.name,
        coreUser?.displayName,
        coreUser?.display_name,
      );
  const avatarUrl = normalizeChatAvatarUrl([
    value.avatarUrl,
    value.avatar_url,
    value.avatar,
    value.avatarThumb,
    value.avatar_thumb,
    value.avatarMedium,
    value.avatar_medium,
    value.avatarLarger,
    value.avatar_larger,
    value.iconUrl,
    value.icon_url,
    value.icon,
    core?.avatarUrl,
    core?.avatar_url,
    core?.avatar,
    core?.avatarThumb,
    core?.avatar_thumb,
    core?.avatarLarger,
    core?.avatar_larger,
    user?.avatarUrl,
    user?.avatar_url,
    user?.avatar,
    user?.avatarThumb,
    user?.avatar_thumb,
    user?.avatarLarger,
    user?.avatar_larger,
    coreUser?.avatarUrl,
    coreUser?.avatar_url,
    coreUser?.avatar,
    coreUser?.avatarThumb,
    coreUser?.avatar_thumb,
    coreUser?.avatarLarger,
    coreUser?.avatar_larger,
  ]);
  const secUid = firstString(value.secUid, value.sec_uid, value.toParticipantSecUserId, value.to_participant_sec_user_id);
  const result = {
    id,
    kind,
    name,
  };
  if (avatarUrl) result.avatarUrl = avatarUrl;
  if (secUid && kind !== "group") result.secUid = secUid;
  return result;
}

function normalizeDouyinUrl(value) {
  const text = cleanString(value, MAX_URL);
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || !(url.hostname === "douyin.com" || url.hostname.endsWith(".douyin.com"))) return null;
    url.search = "";
    url.hash = "";
    return url.toString().slice(0, MAX_URL);
  } catch {
    return null;
  }
}

function normalizeDurationSeconds(value) {
  const text = cleanString(value, 100);
  if (!text || !/^\d+(?:\.\d+)?$/u.test(text)) return null;
  const numeric = Number(text);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  const seconds = numeric > 86_400 ? numeric / 1_000 : numeric;
  return seconds <= 86_400 ? Math.round(seconds * 100) / 100 : null;
}

function parseDurationFromContent(content) {
  if (!isObject(content)) return null;
  const keys = [
    ["callDurationSeconds", "seconds"],
    ["call_duration_seconds", "seconds"],
    ["durationSeconds", "seconds"],
    ["duration_seconds", "seconds"],
    ["callDurationMs", "milliseconds"],
    ["call_duration_ms", "milliseconds"],
    ["durationMs", "milliseconds"],
    ["duration_ms", "milliseconds"],
    ["callDurationUs", "microseconds"],
    ["call_duration_us", "microseconds"],
    ["durationUs", "microseconds"],
    ["duration_us", "microseconds"],
    ["callDuration", "auto"],
    ["call_duration", "auto"],
    ["duration", "auto"],
  ];
  for (const [key, unit] of keys) {
    if (content[key] === undefined) continue;
    const text = cleanString(content[key], 100);
    if (!text || !/^\d+(?:\.\d+)?$/u.test(text)) continue;
    const numeric = Number(text);
    if (!Number.isFinite(numeric) || numeric < 0) continue;
    if (unit === "seconds") return numeric <= 86_400 ? Math.round(numeric * 100) / 100 : null;
    if (unit === "milliseconds") return numeric <= 86_400_000 ? Math.round((numeric / 1_000) * 100) / 100 : null;
    if (unit === "microseconds") return numeric <= 86_400_000_000 ? Math.round((numeric / 1_000_000) * 100) / 100 : null;
    return normalizeDurationSeconds(numeric > 86_400 ? numeric / 1_000 : numeric);
  }
  return null;
}

function parseDurationFromText(value) {
  const text = cleanString(value, MAX_STRING);
  if (!text) return null;
  let match = text.match(/(\d+)\s*(?:分|分钟)\s*(?:(\d+)\s*秒)?/u);
  if (match) {
    const seconds = Number(match[1]) * 60 + Number(match[2] ?? 0);
    return seconds <= 86_400 ? seconds : null;
  }
  match = text.match(/(\d{1,4})\s*[:：]\s*(\d{1,2})/u);
  if (match) {
    const seconds = Number(match[1]) * 60 + Number(match[2]);
    return seconds <= 86_400 ? seconds : null;
  }
  match = text.match(/(\d+(?:\.\d+)?)\s*秒/u);
  if (!match) return null;
  const seconds = Math.round(Number(match[1]));
  return seconds <= 86_400 ? seconds : null;
}

function isCallContent(typeCode, content) {
  const explicit = cleanString(typeCode, 50)?.toLowerCase();
  const contentCode = cleanString(content?.aweType ?? content?.awe_type, 50)?.toLowerCase();
  if (explicit === "call" || explicit === "193" || contentCode === "193") return true;
  if (!isObject(content)) return false;
  const text = [content.text, content.tips, content.hint_text, content.push_detail, content.description]
    .map((value) => cleanString(value))
    .filter(Boolean)
    .join(" ");
  return /通话|视频通话|voice.?call|video.?call|call.?duration/iu.test(text)
    || Object.keys(content).some((key) => /call.?duration|call.?time|elapsed/iu.test(key));
}

function parseCallDuration(content, depth = 0) {
  if (depth > 4) return null;
  if (Array.isArray(content)) {
    for (const item of content.slice(0, 20)) {
      const nested = parseCallDuration(item, depth + 1);
      if (nested !== null) return nested;
    }
    return null;
  }
  if (!isObject(content)) return null;
  const direct = parseDurationFromContent(content) ?? parseDurationFromText(parseText(content));
  if (direct !== null) return direct;
  for (const [key, value] of Object.entries(content)) {
    if (/call.?duration|duration.?seconds|elapsed|call.?time/iu.test(key)) {
      const fromText = parseDurationFromText(value);
      if (fromText !== null) return fromText;
    }
  }
  const entries = Object.entries(content);
  const startValue = entries.find(([key]) => /(?:start|begin).*(?:time|at)|(?:start|begin)$/iu.test(key))?.[1];
  const endValue = entries.find(([key]) => /(?:end|finish).*(?:time|at)|(?:end|finish)$/iu.test(key))?.[1];
  const start = parseTimestamp(startValue);
  const end = parseTimestamp(endValue);
  if (start && end) {
    const seconds = Math.round((Date.parse(end) - Date.parse(start)) / 1_000);
    if (seconds >= 0 && seconds <= 86_400) return seconds;
  }
  for (const child of Object.values(content)) {
    if (isObject(child)) {
      const nested = parseCallDuration(child, depth + 1);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function parseText(content) {
  if (!isObject(content)) return null;
  const nestedTextSource = [
    content.share,
    content.share_info,
    content.shareInfo,
    content.item,
    content.link,
    content.related_share_video,
    content.video,
  ].find((value) => isObject(value));
  return firstString(
    content.text,
    content.description,
    content.desc,
    content.content,
    content.message,
    content.caption,
    content.title,
    content.push_detail,
    content.hint_text,
    content.tips,
    content.display_name,
    content.comment,
    content.content_title,
    content.aweme_title,
    nestedTextSource?.text,
    nestedTextSource?.title,
    nestedTextSource?.description,
    nestedTextSource?.desc,
  );
}

/** Douyin's own notice lines, whose wording is not in the usual text fields. */
function parseNoticeText(code, content) {
  if (!isObject(content)) return null;
  if (code === 1004) return `[群公告] ${[content.notice_title, content.notice_content].map((value) => cleanString(value)).filter(Boolean).join("：")}`.trim();
  if (code === 15 || code === 1002) {
    const nickname = cleanString(content.nickname);
    return nickname ? `嗨～ 我是${nickname}，聊聊天吧` : "嗨～ 聊聊天吧";
  }
  if (code === 1001) {
    const names = (users) => (Array.isArray(users) ? users : []).map((user) => cleanString(user?.nickname)).filter(Boolean).join("、");
    return cleanString(content.locale_resources?.[0]?.text)?.replace("{0}", () => names(content.active_users)).replace("{1}", () => names(content.passive_users)) || null;
  }
  return code === 1 && Number(content.aweType) === 113 ? cleanString(content.tips) ?? "有人在聊天中截屏了" : null;
}

function parseShare(content, declared = false) {
  if (!isObject(content)) return null;
  const envelope = [content.share, content.share_info, content.shareInfo].find(isObject);
  const itemIdAtRoot = firstString(content.itemId, content.item_id, content.aweme_id);
  const source = envelope ?? [content.aweme_info, content.aweme_detail, content.item, content.link, content.related_share_video].find(isObject)
    ?? (itemIdAtRoot ? content : isObject(content.video) ? content.video : content);
  if (source === content && !declared && !itemIdAtRoot && !content.user_card && !content.share_user
    && ![content.content_title, content.aweme_title, content.cover_url, content.coverUrl, content.share_url, content.shareUrl,
      content.url, content.link, content.author_name, content.content_name, content.author].some(Boolean)) return null;
  const declaredKind = declared || envelope ? source.kind : undefined;
  const profile = declaredKind === "profile" ? source : source.user_card ?? source.share_user ?? content.user_card ?? content.share_user;
  if (isObject(profile) && (declaredKind === "profile" || (firstString(profile.uid, profile.sec_uid) && cleanString(profile.nickname)))) {
    const followers = profile.follower_count;
    const subtitle = firstString(profile.subtitle) ?? (Number.isSafeInteger(followers) && followers >= 0 ? `粉丝 ${followers}` : null);
    const buttonText = firstString(profile.buttonText, profile.button_text) ?? (profile.follow_status === 0 ? "关注"
      : profile.follow_status === 1 || profile.follow_status === 2 ? "已关注" : null);
    return { kind: "profile", title: firstString(profile.title, profile.nickname), author: null, coverUrl: null,
      url: normalizeDouyinUrl(profile.url ?? profile.share_url), authorAvatarUrl: imageUrlFromValue([profile.authorAvatarUrl, profile.avatar_thumb, profile.avatar_medium, profile.avatar_larger]),
      ...chatShareFields({ kind: "profile", subtitle, buttonText }, cleanString) };
  }
  const item = source.aweme_info ?? source.aweme_detail ?? source;
  const itemId = firstString(item.itemId, item.item_id, item.aweme_id, content.itemId, content.item_id, content.aweme_id);
  const photos = [item.images, item.image_list, item.imageList].find(images => Array.isArray(images) && images.length);
  const mediaType = itemId ? normalizeMediaType(item) : null;
  const deleted = mediaType === "video" && (item.status?.is_delete === true || item.status?.is_delete === 1);
  const kind = deleted ? "unavailable" : declaredKind ?? (mediaType === "image" ? "photo" : mediaType === "video" ? "video" : undefined);
  const coverUrl = chatCoverUrl([source.coverUrl, source.cover_url, source.cover, item.video?.cover, item.video?.origin_cover,
    photos, item.video?.dynamic_cover, item.cover, source.image_url, source.thumb_url, content.coverUrl, content.cover_url, content.cover,
    content.poster], normalizeImageUrl, content.mediaUrl);
  const sourceAuthor = isObject(item.author) ? item.author : null;
  const authorAvatar = imageUrlFromValue([source.authorAvatarUrl, content.content_thumb, sourceAuthor?.avatar_thumb]);
  const share = {
    title: deleted ? null : firstString(source.title, source.content_title, source.aweme_title, source.description, item.desc, source.text, source.push_detail, content.content_title, content.aweme_title, content.title, content.description),
    author: firstString(source.author_name, source.content_name, source.nickname, source.owner_name, source.display_name, typeof source.author === "string" ? source.author : null, sourceAuthor?.nickname, content.content_name, content.author_name, content.author?.nickname, typeof content.author === "string" ? content.author : null),
    coverUrl,
    // 抖音分享卡左下角的作者小头像
    ...(authorAvatar ? { authorAvatarUrl: authorAvatar } : {}),
    url: normalizeDouyinUrl(source.url ?? source.share_url ?? source.shareUrl ?? source.link ?? content.url ?? content.share_url ?? content.shareUrl)
      ?? (itemId ? `https://www.douyin.com/video/${encodeURIComponent(itemId)}` : null),
    ...chatShareFields({ ...source, kind, location: source.location ?? item.poi_info?.poi_name ?? content.poi_info?.poi_name ?? content.poi_name,
      multiImage: source.multiImage ?? (Array.isArray(photos) ? photos.length > 1 : undefined) }, cleanString),
  };
  return hasChatShareEvidence(share) ? share : null;
}

function parseMediaUrlFromContent(content, type) {
  if (!isObject(content)) return null;
  const media = [content.mediaUrl, content.media_url, content.url];
  const resource = type === "video" ? null : content.resource_url;
  return chatCoverUrl([
    type === "image" || type === "sticker" ? media : null,
    content.imageUrl,
    content.image_url,
    content.stickerUrl,
    content.sticker_url,
    content.image, content.sticker, content.cover,
    content.posterUrl, content.poster, content.video?.cover, content.video?.origin_cover, content.video?.dynamic_cover,
    resource?.large_url_list, resource?.origin_url_list, resource?.medium_url_list, resource?.thumb_url_list, resource?.url_list,
    content.stickers?.[0]?.static_url, content.joker_stickers?.[0]?.static_url,
  ], normalizeImageUrl, media);
}

// Douyin PC IM identifies SHARE_COMMENT by message type 105. Its payload
// carries comment/comment_id/comment_user_name separately from aweme_title.
// A comment body must never be used as the title of the source video.
function isCommentContent(typeCode, content) {
  const explicit = cleanString(typeCode, 50)?.toLowerCase();
  if (explicit === "105" || explicit === "comment" || explicit === "share_comment") return true;
  if (explicit && explicit !== "0" && explicit !== "unknown") return false;
  return Boolean(firstString(content?.comment_id, content?.commentId)
    && firstString(content?.itemId, content?.item_id, content?.aweme_id));
}

function parseComment(content) {
  const mediaCode = Number(content.comment_content_type ?? content.commentContentType);
  return {
    id: firstString(content.comment_id, content.commentId),
    author: firstString(content.comment_user_name, content.commentUserName),
    text: firstString(content.comment),
    mediaUrl: imageUrlFromValue(content.comment_url ?? content.commentUrl),
    mediaType: ({ 2: "image", 3: "sticker", 4: "video" })[mediaCode] ?? null,
    sourceType: ({ 1: "video", 2: "image" })[Number(content.media_type ?? content.mediaType)] ?? null,
  };
}

function parseCommentVideo(content) {
  return parseShare({
    itemId: firstString(content.itemId, content.item_id, content.aweme_id),
    aweme_title: firstString(content.aweme_title, content.awemeTitle),
    coverUrl: content.cover_url ?? content.coverUrl,
    share_url: content.share_url ?? content.shareUrl,
  });
}

function parseMessageType(typeCode, content) {
  const explicit = cleanString(typeCode, 50)?.toLowerCase();
  if (isCommentContent(typeCode, content)) return "comment";
  if (explicit === "call" || explicit === "193") return "call";
  if (VOICE_MESSAGE_TYPES.has(Number(explicit))) return "voice";
  if (!isObject(content)) return "unknown";
  const codeKind = MESSAGE_CODE_KINDS.get(Number(explicit));
  // 通话记录也会走系统提示这个编号，所以系统提示要等认完通话再定
  if (codeKind && codeKind !== "system" && cleanString(content.aweType, 50) !== "193") return codeKind;
  if (isCallContent(typeCode, content)) return "call";
  if (codeKind) return codeKind;
  const declaredShare = explicit === "share" || SHARE_TYPES.has(Number(explicit)) || SHARE_TYPES.has(Number(content.aweType ?? content.awe_type));
  const parsedShare = parseShare(content, declaredShare);
  // String message kinds are authoritative.  Inspecting the content shape
  // first would let an incidental `video`/`poster` property turn an ordinary
  // text payload into a media message.
  if (CHAT_TYPES.has(explicit) && explicit !== "unknown") {
    if (explicit === "share") return parsedShare ? "share" : parseText(content) ? "text" : "unknown";
    return explicit;
  }
  const numeric = /^\d+$/u.test(explicit ?? "") ? Number(explicit) : null;
  const contentNumericText = cleanString(content.aweType ?? content.awe_type, 50);
  const contentNumeric = /^\d+$/u.test(contentNumericText ?? "") ? Number(contentNumericText) : null;
  if (contentNumeric === 10900) return "voice";
  if (STICKER_TYPES.has(contentNumeric) || content.sticker || content.sticker_url || content.stickerUrl || content.stickers || content.joker_stickers) return "sticker";
  if (IMAGE_TYPES.has(contentNumeric)) return "image";
  if (declaredShare && parsedShare) return "share";
  if (contentNumeric !== null && contentNumeric >= 100_000) return "system";
  // A nested `video`/`poster` payload is the protocol's media-message shape;
  // do not reinterpret it as a share merely because it also has a title.
  if (content.video || content.poster) return "video";
  if (content.resource_url && content.duration) return "voice";
  if (STICKER_TYPES.has(numeric)) return "sticker";
  if (IMAGE_TYPES.has(numeric)) return "image";
  if (numeric !== null && numeric >= 100_000) return "system";
  if (parsedShare) return "share";
  if (parseMediaUrlFromContent(content)) return content.type === "sticker" ? "sticker" : "image";
  if (parseText(content)) return "text";
  return "unknown";
}

function parseMessageObject(value, fallbackConversationId = null, context = {}) {
  if (!isObject(value)) return null;
  const content = isObject(value.content_json)
    ? value.content_json
    : isObject(value.contentJson)
      ? value.contentJson
      : isObject(value.content)
        ? value.content
      : decodeJsonMaybe(value.content_json ?? value.contentJson ?? value.content);
  const contentObject = isObject(content) ? content : null;
  const embeddedConversation = normalizeConversationObject(
    isObject(value.conversation)
      ? value.conversation
      : isObject(value.conversationInfo)
        ? value.conversationInfo
        : isObject(value.conversation_info)
          ? value.conversation_info
          : isObject(contentObject?.conversation)
            ? contentObject.conversation
            : null,
  );
  const conversation = embeddedConversation ?? (typeof fallbackConversationId === "object" && fallbackConversationId !== null
    ? fallbackConversationId
    : { id: fallbackConversationId, kind: context.conversationType, name: context.conversationName });
  const sender = isObject(value.sender)
    ? value.sender
    : isObject(value.sender_info)
      ? value.sender_info
      : isObject(value.senderInfo)
        ? value.senderInfo
        : isObject(value.user)
          ? value.user
          : isObject(value.user_info)
            ? value.user_info
            : isObject(contentObject?.sender)
              ? contentObject.sender
              : isObject(contentObject?.sender_info)
                ? contentObject.sender_info
                : null;
  const conversationId = firstString(value.conv_id, value.conversation_id, value.conversationId, conversation.id, contentObject?.conv_id);
  const conversationType = normalizeConversationKind(value.conversation_type ?? value.conversationType ?? conversation.kind);
  const conversationName = firstString(
    value.conversation_name,
    value.conversationName,
    contentObject?.conversation_name,
    contentObject?.conversationName,
    conversation.name,
  );
  const senderId = firstString(
    value.sender_uid,
    value.sender_id,
    value.senderId,
    contentObject?.sender_uid,
    contentObject?.sender_id,
    sender?.uid,
    sender?.userId,
    sender?.user_id,
    sender?.id,
  );
  const serverId = firstString(value.server_id, value.serverId, value.message_id, value.messageId, value.id);
  const sentAt = parseTimestamp(value.created_at_us ?? value.createdAtUs ?? value.created_at ?? value.createdAt ?? value.timestamp ?? contentObject?.created_at_us ?? contentObject?.createdAt)
    ?? parseSnowflakeTimestamp(serverId);
  const rawTypeCode = value.type_code ?? value.typeCode ?? contentObject?.type_code ?? contentObject?.aweType ?? contentObject?.awe_type ?? contentObject?.type;
  const contentForClassification = contentObject ?? value;
  const type = parseMessageType(rawTypeCode, contentForClassification);
  const fallbackId = [conversationId, senderId, sentAt, type, JSON.stringify(contentObject ?? value)].filter(Boolean).join(":");
  const id = serverId ?? (fallbackId || null);
  if (!id) return null;
  const senderName = firstString(
    value.sender_name,
    value.senderName,
    contentObject?.sender_name,
    contentObject?.senderName,
    contentObject?.nickname,
    sender?.nickname,
    sender?.nickName,
    sender?.name,
    sender?.displayName,
    sender?.display_name,
  );
  const senderAvatarUrl = normalizeChatAvatarUrl([
    value.senderAvatarUrl,
    value.sender_avatar_url,
    value.sender_avatar,
    sender?.avatarUrl,
    sender?.avatar_url,
    sender?.avatar,
    sender?.avatarThumb,
    sender?.avatar_thumb,
    sender?.avatarLarger,
    sender?.avatar_larger,
    conversationType === "group" ? null : embeddedConversation?.avatarUrl,
  ]);
  const message = {
    id: id.slice(0, 300),
    conversationId,
    conversationType,
    conversationName,
    senderId,
    senderName,
    sentAt,
    type,
    text: null,
    mediaUrl: null,
    share: null,
    callDurationSeconds: null,
  };
  if (senderAvatarUrl) message.senderAvatarUrl = senderAvatarUrl;
  const onceViewText = ONCE_VIEW_TEXT.get(Number(rawTypeCode));
  if (onceViewText) {
    message.text = onceViewText;
    return message;
  }
  if (type === "voice") {
    // 抖音自己的语音气泡按毫秒读 duration，不足一秒算一秒
    const voiceMs = Number(contentObject?.duration);
    if (voiceMs > 0 && voiceMs <= 86_400_000) message.callDurationSeconds = Math.max(1, Math.floor(voiceMs / 1_000));
    const voiceResource = normalizeVoiceResource({
      uri: contentObject?.resource_url?.uri || contentObject?.tkey,
      skey: contentObject?.skey,
      urls: contentObject?.resource_url?.url_list,
      secUid: value.sec_sender ?? value.secSender,
      conversationShortId: firstString(value.conversation_short_id, value.conversationShortId),
      messageType: VOICE_MESSAGE_TYPES.has(Number(rawTypeCode)) ? Number(rawTypeCode)
        : Number(contentObject?.aweType) === 10900 ? 109 : 17,
    });
    if (voiceResource) message.voiceResource = voiceResource;
  }
  const comment = type === "comment" ? parseComment(contentForClassification) : null;
  const share = type === "comment" ? parseCommentVideo(contentForClassification)
    : type === "share" ? parseShare(contentForClassification, true) : null;
  const mediaUrl = parseMediaUrlFromContent(contentForClassification, type);
  const messageText = comment ? comment.text : parseNoticeText(Number(rawTypeCode), contentObject) ?? parseText(contentObject) ?? parseText(value);
  const duration = type === "call"
    ? parseCallDuration(contentForClassification) ?? parseCallDuration(value)
    : null;
  const text = comment ? messageText : messageText ?? share?.title ?? null;
  if (comment) message.comment = comment;
  // Douyin's own notices (e.g. the one it drops into a new chat with someone who does not follow you
  // back) carry template slots like {{0}}. They come from the site, not the user.
  if ((message.type === "text" || message.type === "system") && text && /\{\{\d+\}\}/u.test(text)) {
    message.type = "system";
    message.text = text.replace(/\{\{\d+\}\}/gu, "").trim();
    return message;
  }
  if (text) message.text = text;
  if (mediaUrl) message.mediaUrl = mediaUrl;
  if (type === "video") {
    if (mediaUrl) message.posterUrl = mediaUrl;
    const media = normalizeImageUrl(contentForClassification.mediaUrl ?? contentForClassification.media_url);
    const playUrl = imageUrlFromValue(contentForClassification.video?.play_addr) ?? (media && isVideoAddress(new URL(media)) ? media : null);
    message.mediaUrl = playUrl;
    // 直发视频的播放资料只交给本次按 ID 读取的调用方，不写入消息或快照。
    if (contentObject?.video?.tkey) context.onVideo?.(message, contentObject.video, contentObject.item_id);
  }
  if (share) message.share = share;
  if (duration !== null) message.callDurationSeconds = duration;
  if (type === "call" && message.callDurationSeconds === null) {
    message.callDurationSeconds = duration;
  }
  if (type === "image" && contentObject?.resource_url) {
    // 仅看一次的消息已在上面返回。图片密钥交给发起读取的客户端，不挂到消息上。
    context.onImage?.(message, contentObject.resource_url);
  }
  if (type === "sticker" && message.mediaUrl === null) {
    message.mediaUrl = mediaUrl;
  }
  if (message.text === null) {
    message.text = type === "call"
      ? "[通话]"
      : type === "sticker"
        ? "[表情包]"
        : type === "image"
          ? "[图片]"
          : type === "share"
            ? "[分享]"
            : type === "video"
              ? "[视频]"
              : null;
  }
  if (type === "share" && message.mediaUrl === null) message.mediaUrl = share?.coverUrl ?? null;
  return message;
}

function readJsonMessages(payload) {
  const pick = (value) => {
    if (Array.isArray(value)) return value;
    if (isObject(value)) {
      for (const key of ["msgs", "messages", "message_list", "msg_list", "chatMessages", "items", "list"]) {
        if (Array.isArray(value[key])) return value[key];
      }
    }
    return null;
  };
  if (Array.isArray(payload)) return payload;
  if (!isObject(payload)) return null;
  return pick(payload) ?? pick(payload.data) ?? pick(payload.result);
}

function findProtoImageUrl(bytes, depth = 0) {
  if (!(bytes instanceof Uint8Array) || depth > 4) return null;
  let fields;
  try {
    fields = readProtoFields(bytes);
  } catch {
    return null;
  }
  for (const items of fields.values()) {
    for (const item of items) {
      if (item.wireType !== 2 || !(item.value instanceof Uint8Array)) continue;
      const direct = normalizeImageUrl(decodeText(item.value, MAX_URL));
      if (direct) return direct;
      const nested = findProtoImageUrl(item.value, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function parseConversationInfo(bytes) {
  const fields = readProtoFields(bytes);
  const core = firstField(fields, 50, 2)?.value;
  const coreFields = core instanceof Uint8Array ? readProtoFields(core) : null;
  const result = {
    id: firstString(decodeText(firstField(fields, 1, 2)?.value), decodeText(firstField(fields, 1)?.value)),
    kind: normalizeConversationKind(firstField(fields, 3, 0)?.value ?? decodeText(firstField(fields, 3, 2)?.value)),
    name: firstString(
      coreFields ? decodeText(firstField(coreFields, 5, 2)?.value) : null,
      coreFields ? decodeText(firstField(coreFields, 5)?.value) : null,
    ),
  };
  const avatarUrl = findProtoImageUrl(core instanceof Uint8Array ? core : bytes);
  if (avatarUrl) result.avatarUrl = avatarUrl;
  return result;
}

function parseProtoMessage(bytes, fallbackConversation = null) {
  const fields = readProtoFields(bytes);
  const fallback = typeof fallbackConversation === "string"
    ? { id: fallbackConversation }
    : fallbackConversation ?? {};
  const conversationId = firstString(
    decodeText(firstField(fields, 1, 2)?.value),
    fallback.id,
    decodeText(firstField(fields, 1)?.value),
  );
  const senderId = firstString(
    firstField(fields, 7, 0)?.value,
    decodeText(firstField(fields, 7, 2)?.value),
  );
  const message = {
    server_id: firstString(firstField(fields, 3, 0)?.value, decodeText(firstField(fields, 3, 2)?.value)),
    message_index: firstString(firstField(fields, 17, 0)?.value, firstField(fields, 13, 0)?.value),
    created_at_us: firstString(
      firstField(fields, 10, 0)?.value,
      decodeText(firstField(fields, 10, 2)?.value),
      firstField(fields, 4, 0)?.value,
      decodeText(firstField(fields, 4, 2)?.value),
    ),
    order: firstString(firstField(fields, 5, 0)?.value, decodeText(firstField(fields, 5, 2)?.value)),
    type_code: firstField(fields, 6, 0)?.value ?? cleanString(decodeText(firstField(fields, 6, 2)?.value)),
    conversation_type: normalizeConversationKind(firstField(fields, 2, 0)?.value ?? decodeText(firstField(fields, 2, 2)?.value) ?? fallback.kind),
    conversation_name: fallback.name ?? null,
    sender_uid: senderId,
    conv_id: conversationId,
    content_json: decodeText(firstField(fields, 8, 2)?.value, 20_000) ?? null,
    conversation_short_id: firstString(firstField(fields, 5, 0)?.value, decodeText(firstField(fields, 5, 2)?.value)),
    sec_sender: decodeText(firstField(fields, 14, 2)?.value),
  };
  return message;
}

function boolField(fields, fieldNumber) {
  const value = firstField(fields, fieldNumber, 0)?.value;
  return value === undefined || value === null ? null : value === 1 || value === "1";
}

function unwrapResponseBody(bytes) {
  const topFields = readProtoFields(bytes);
  const body = firstField(topFields, 6, 2)?.value;
  return body instanceof Uint8Array
    ? { body, fields: readProtoFields(body) }
    : { body: bytes, fields: topFields };
}

function parseConversationMessage(bytes) {
  const fields = readProtoFields(bytes);
  const info = firstField(fields, 1, 2)?.value;
  const conversation = info instanceof Uint8Array ? parseConversationInfo(info) : { id: null, kind: "unknown", name: null };
  return {
    conversation,
    messages: fieldValues(fields, 2, 2)
      .map((message) => parseProtoMessage(message, conversation))
      .filter(Boolean),
  };
}

function parseMessageByInitResponse(bytes) {
  const fields = readProtoFields(bytes);
  const conversations = fieldValues(fields, 1, 2).map(parseConversationMessage);
  return {
    messages: conversations.flatMap((entry) => entry.messages),
    conversations: conversations.map((entry) => entry.conversation),
    pagination: {
      hasMore: boolField(fields, 2),
      cursor: firstString(firstField(fields, 3, 0)?.value, firstField(fields, 5, 0)?.value),
    },
  };
}

function parseUserMessageResponse(bytes) {
  const fields = readProtoFields(bytes);
  const messages = [];
  const conversations = [];
  let hasMore = null;
  let cursor = null;
  for (const recentBytes of fieldValues(fields, 1, 2)) {
    const recentFields = readProtoFields(recentBytes);
    hasMore ??= boolField(recentFields, 3);
    cursor ??= firstString(firstField(recentFields, 1, 0)?.value);
    for (const conversationBytes of fieldValues(recentFields, 2, 2)) {
      const conversationFields = readProtoFields(conversationBytes);
      const conversation = {
        id: firstString(
          decodeText(firstField(conversationFields, 5, 2)?.value),
          decodeText(firstField(conversationFields, 5)?.value),
        ),
        kind: "unknown",
        name: null,
      };
      const avatarUrl = findProtoImageUrl(conversationBytes);
      if (avatarUrl) conversation.avatarUrl = avatarUrl;
      conversations.push(conversation);
      for (const message of [
        ...fieldValues(conversationFields, 2, 2),
        ...fieldValues(conversationFields, 6, 2),
      ]) messages.push(parseProtoMessage(message, conversation));
    }
  }
  for (const commandBytes of fieldValues(fields, 2, 2)) {
    const commandFields = readProtoFields(commandBytes);
    hasMore ??= boolField(commandFields, 2);
    cursor ??= firstString(firstField(commandFields, 3, 0)?.value, firstField(commandFields, 4, 0)?.value);
    for (const message of fieldValues(commandFields, 1, 2)) messages.push(parseProtoMessage(message));
  }
  return { messages: messages.filter(Boolean), conversations, pagination: { hasMore, cursor } };
}

function parseMessageByIdResponse(bytes) {
  const { body, fields } = unwrapResponseBody(bytes);
  const command = firstField(fields, 211, 2)?.value;
  if (!(command instanceof Uint8Array)) return { messages: [], conversations: [], pagination: { hasMore: false, cursor: null } };
  const commandFields = readProtoFields(command);
  const messages = [];
  for (const envelopeBytes of fieldValues(commandFields, 1, 2)) {
    const envelopeFields = readProtoFields(envelopeBytes);
    for (const messageBytes of fieldValues(envelopeFields, 2, 2)) {
      const message = parseProtoMessage(messageBytes);
      if (message) messages.push(message);
    }
  }
  return { messages, conversations: [], pagination: { hasMore: false, cursor: null } };
}

function parseProtoMessages(payload, endpointPath = "") {
  const bytes = toUint8Array(payload);
  const { body, fields: bodyFields } = unwrapResponseBody(bytes);
  if (endpointPath === "/v1/message/get_message_by_init") {
    const command = firstField(bodyFields, 2043, 2)?.value ?? body;
    return parseMessageByInitResponse(command);
  }
  if (endpointPath === "/v1/message/get_user_message") {
    const command = firstField(bodyFields, 2048, 2)?.value ?? body;
    return parseUserMessageResponse(command);
  }
  if (endpointPath === "/v1/message/get_by_id") {
    return parseMessageByIdResponse(body);
  }
  const section = firstField(bodyFields, 301, 2)?.value ?? body;
  const sectionFields = section === body ? bodyFields : readProtoFields(section);
  const rows = fieldValues(sectionFields, 1, 2);
  const conversations = [];
  const pagination = {
    hasMore: boolField(sectionFields, 3),
    cursor: firstString(firstField(sectionFields, 2, 0)?.value, decodeText(firstField(sectionFields, 2, 2)?.value)),
  };
  if (rows.length > 0) {
    return { messages: rows.map(parseProtoMessage), conversations, pagination };
  }
  // A section with only pagination/metadata fields (for example cursor and
  // has-more) is not a message. The previous broad field-number check treated
  // those fields as an empty `unknown` message on every chat read.
  const looksLikeMessage = [6, 8].some((field) => (sectionFields.get(field)?.length ?? 0) > 0);
  if (!looksLikeMessage) return { messages: [], conversations, pagination };
  return { messages: [parseProtoMessage(section)], conversations, pagination };
}

function normalizeMessages(rawMessages, context) {
  const messages = [];
  const seen = new Set();
  let parsedCount = 0;
  for (const item of rawMessages) {
    if (messages.length >= MAX_CHAT_MESSAGES) break;
    const message = parseMessageObject(item, context?.conversationId, context);
    if (!message) continue;
    parsedCount += 1;
    // 没有文字的系统提示抖音自己也不显示
    if (isSyntheticChatPlaceholder(message) || (message.type === "system" && !message.text) || seen.has(message.id)) continue;
    seen.add(message.id);
    messages.push(message);
  }
  return {
    messages: messages.sort((left, right) => {
      const leftTime = left.sentAt ? Date.parse(left.sentAt) : 0;
      const rightTime = right.sentAt ? Date.parse(right.sentAt) : 0;
      return rightTime - leftTime || left.id.localeCompare(right.id);
    }),
    parsedCount,
  };
}

export function normalizeImapiMessage(value, fallbackConversationId = null) {
  return parseMessageObject(value, fallbackConversationId);
}

export function normalizeChatConversation(value) {
  return normalizeConversationObject(value);
}

export function normalizeImapiResponse(endpoint, payload, context) {
  if (!endpoint || endpoint.kind !== "chat_messages") {
    throw new CollectorAdapterError("unsupported_endpoint", "采集器收到了不支持的 IM API 响应。");
  }

  let rawMessages = null;
  let rawConversations = [];
  let pagination = { hasMore: null, cursor: null };
  if (payload instanceof Uint8Array || payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) {
    ({ messages: rawMessages, conversations: rawConversations = [], pagination } = parseProtoMessages(payload, endpoint.pathname));
  } else if (typeof payload === "string") {
    try {
      const parsed = JSON.parse(payload);
      rawMessages = readJsonMessages(parsed);
      if (!rawMessages) throw new CollectorAdapterError("invalid_response", "IM API 返回了无法识别的 JSON。");
      const source = isObject(parsed.data) ? parsed.data : isObject(parsed.result) ? parsed.result : parsed;
      rawConversations = Array.isArray(source?.conversations)
        ? source.conversations
        : Array.isArray(source?.conversation_list) ? source.conversation_list : [];
      pagination = {
        hasMore: source?.has_more === 1 || source?.has_more === "1" ? true : source?.has_more === 0 || source?.has_more === "0" ? false : null,
        cursor: firstString(source?.next_ts, source?.next_timestamp, source?.nextTimestamp, source?.cursor),
      };
    } catch (error) {
      if (error instanceof CollectorAdapterError) throw error;
      throw new CollectorAdapterError("invalid_response", "IM API 返回了无法识别的文本响应。");
    }
  } else if (isObject(payload) || Array.isArray(payload)) {
    rawMessages = readJsonMessages(payload);
    if (!rawMessages) {
      if (isObject(payload) && ("content_json" in payload || "contentJson" in payload || "server_id" in payload || "serverId" in payload)) {
        rawMessages = [payload];
      } else {
        throw new CollectorAdapterError("schema_changed", "IM API 响应缺少消息列表。请更新采集器适配器。");
      }
    }
    const source = isObject(payload.data) ? payload.data : isObject(payload.result) ? payload.result : payload;
    rawConversations = Array.isArray(source?.conversations)
      ? source.conversations
      : Array.isArray(source?.conversation_list) ? source.conversation_list : [];
    pagination = {
      hasMore: source?.has_more === 1 || source?.has_more === "1" ? true : source?.has_more === 0 || source?.has_more === "0" ? false : null,
      cursor: firstString(source?.next_ts, source?.next_timestamp, source?.nextTimestamp, source?.cursor),
    };
  } else {
    throw new CollectorAdapterError("invalid_response", "IM API 响应类型无效。");
  }

  const normalizedMessages = normalizeMessages(rawMessages, context);
  const chatMessages = normalizedMessages.messages;
  if (rawMessages.length > 0 && normalizedMessages.parsedCount === 0) {
    throw new CollectorAdapterError("schema_changed", "IM API 消息列表包含无法识别的数据。请更新采集器适配器。");
  }

  const conversations = new Map();
  for (const value of rawConversations) {
    const conversation = normalizeConversationObject(value);
    if (!conversation) continue;
    conversations.set(conversation.id, conversation);
  }
  for (const message of chatMessages) {
    if (!message.conversationId) continue;
    const previous = conversations.get(message.conversationId);
    conversations.set(message.conversationId, {
      id: message.conversationId,
      kind: previous?.kind && previous.kind !== "unknown" ? previous.kind : message.conversationType,
      name: previous?.name ?? message.conversationName,
      ...(previous?.avatarUrl || message.senderAvatarUrl
        ? { avatarUrl: normalizeChatAvatarUrl(previous?.avatarUrl ?? message.senderAvatarUrl) }
        : {}),
    });
  }

  return { chatMessages, conversations: [...conversations.values()], pagination };
}

// Internal collector names keep the chat listener independent from the
// endpoint's historical name.
export const ChatAdapterError = CollectorAdapterError;

const PRESENCE_PATH = "/aweme/v1/web/im/user/active/status";
// The site answers this one from sharded hosts — www.douyin.com on some loads,
// www-hj.douyin.com on others — so match the domain rather than one hostname.
const PRESENCE_HOST = /^(?:[a-z0-9-]+\.)*douyin\.com$/u;

export function matchChatEndpoint(value) {
  const imapi = matchImapiEndpoint(value);
  if (imapi) return imapi;
  try {
    const url = new URL(value);
    const pathname = url.pathname.replace(/\/$/u, "");
    if (!PRESENCE_HOST.test(url.hostname) || pathname !== PRESENCE_PATH) return null;
    return { kind: "chat_presence", pathname };
  } catch {
    return null;
  }
}

/**
 * The web client polls this endpoint by itself while the chat page is open,
 * so the collector only has to read the answer: one row per friend carrying
 * the second they were last active. Everything the site shows — the dot and
 * "5 分钟前在线" — is derived from that one timestamp on the client.
 */
export function normalizeChatPresence(payload) {
  // decodeText() caps at MAX_STRING, which would truncate a JSON body.
  const raw = ArrayBuffer.isView(payload) ? Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString("utf8") : payload;
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!isObject(value)) throw new CollectorAdapterError("invalid_response", "在线状态响应无效。");
  const rows = Array.isArray(value.data) ? value.data : [];
  const presence = [];
  for (const row of rows) {
    if (presence.length >= MAX_CHAT_CONVERSATIONS) break;
    if (!isObject(row)) continue;
    const secUid = cleanString(row.sec_user_id, 300);
    const seconds = Number(row.last_active_time);
    if (!secUid || !Number.isFinite(seconds) || seconds <= 0) continue;
    presence.push({ secUid, lastActiveAt: new Date(seconds * 1_000).toISOString() });
  }
  return presence;
}

export function normalizeChatPayload(payload, context = {}) {
  const endpoint = context.endpoint?.kind === "chat_messages"
    ? context.endpoint
    : { kind: "chat_messages", pathname: "/v1/message/get_by_conversation" };
  const result = normalizeImapiResponse(endpoint, payload, context);
  if (!context || Object.keys(context).length === 0 || !context.endpoint && !context.conversationId && !context.conversationName) {
    return {
      messages: result.chatMessages,
      conversations: result.conversations,
      hasMore: result.pagination.hasMore,
      nextTimestamp: result.pagination.cursor,
    };
  }
  const messages = result.chatMessages.map((message) => ({
    ...message,
    conversationId: message.conversationId ?? context.conversationId ?? null,
    conversationType: message.conversationType === "unknown"
      ? normalizeConversationKind(context.conversationType)
      : message.conversationType,
    conversationName: message.conversationName ?? context.conversationName ?? null,
  }));
  const contextAvatarUrl = normalizeChatAvatarUrl(
    context.avatarUrl ?? context.avatar_url ?? context.avatar ?? context.iconUrl ?? context.icon_url,
  );
  const conversations = result.conversations.length > 0
    ? result.conversations.map((conversation) => conversation.id === context.conversationId
      ? {
          ...conversation,
          name: conversation.name ?? context.conversationName ?? null,
          ...(conversation.avatarUrl || !contextAvatarUrl ? {} : { avatarUrl: contextAvatarUrl }),
        }
      : conversation)
    : !context.conversationId
      ? result.conversations
      : [{
          id: context.conversationId,
          kind: normalizeConversationKind(context.conversationType),
          name: context.conversationName ?? null,
          ...(contextAvatarUrl ? { avatarUrl: contextAvatarUrl } : {}),
        }];
  return {
    messages,
    conversations,
    hasMore: result.pagination.hasMore,
    nextTimestamp: result.pagination.cursor,
  };
}

const MAX_CHAT_FRAME_BYTES = 24 * 1024 * 1024;
const SOCKET_RESPONSE_PATHS = new Map([
  [301, "/v1/message/get_by_conversation"],
  [2043, "/v1/message/get_message_by_init"],
  [2048, "/v1/message/get_user_message"],
  [211, "/v1/message/get_by_id"],
]);

function decompressChatLz4(input) {
  let output = new Uint8Array(Math.min(MAX_CHAT_FRAME_BYTES, Math.max(1024, input.length * 4)));
  let source = 0;
  let target = 0;
  const invalid = () => new CollectorAdapterError("invalid_response", "即时消息的压缩数据无效。");
  const reserve = (length) => {
    if (length > MAX_CHAT_FRAME_BYTES) throw new CollectorAdapterError("response_too_large", "即时消息解压后过大。");
    if (length <= output.length) return;
    const next = new Uint8Array(Math.min(MAX_CHAT_FRAME_BYTES, Math.max(length, output.length * 2)));
    next.set(output);
    output = next;
  };
  const lengthOf = (length) => {
    if (length !== 15) return length;
    let extra;
    do {
      if (source >= input.length) throw invalid();
      extra = input[source++];
      length += extra;
      if (length > MAX_CHAT_FRAME_BYTES) throw invalid();
    } while (extra === 255);
    return length;
  };
  while (source < input.length) {
    const token = input[source++];
    const literals = lengthOf(token >> 4);
    if (source + literals > input.length) throw invalid();
    reserve(target + literals);
    output.set(input.subarray(source, source + literals), target);
    source += literals;
    target += literals;
    if (source === input.length) break;
    if (source + 2 > input.length) throw invalid();
    const offset = input[source] | input[source + 1] << 8;
    source += 2;
    if (offset === 0 || offset > target) throw invalid();
    const length = lengthOf(token & 15) + 4;
    reserve(target + length);
    for (let index = 0; index < length; index += 1) {
      output[target] = output[target - offset];
      target += 1;
    }
  }
  return output.subarray(0, target);
}

/** Decode incoming Frontier frames only; heartbeats and non-message commands are ignored. */
export function normalizeChatSocketPayload(payload) {
  if (typeof payload === "string") {
    if (!payload.trim() || payload.trim() === "hi" || payload.trim() === "pong") return null;
    if (payload.length > MAX_CHAT_FRAME_BYTES) throw new CollectorAdapterError("response_too_large", "即时消息响应过大。");
    const value = JSON.parse(payload);
    const notification = value?.body?.has_new_message_notify;
    if (!notification?.message) return null;
    const message = notification.message;
    return normalizeChatPayload({ msgs: [{
      ...message,
      server_id: message.server_id ?? message.server_message_id,
      sender_uid: message.sender_uid ?? message.sender,
      type_code: message.type_code ?? message.message_type,
      created_at: message.created_at ?? message.create_time,
      content_json: message.content_json ?? message.content,
    }] }, {
      conversationId: notification.conversation_id,
      conversationType: notification.conversation_type,
    });
  }
  let bytes = toUint8Array(payload);
  if (bytes.length > MAX_CHAT_FRAME_BYTES) throw new CollectorAdapterError("response_too_large", "即时消息响应过大。");
  if (bytes.length === 2 && bytes[0] === 104 && bytes[1] === 105) return null;
  if (bytes.length === 4 && decodeText(bytes) === "pong") return null;
  // Frontier Frame: service=3, encoding=6, type=7, response payload=8.
  const frame = readProtoFields(bytes);
  const type = decodeText(firstField(frame, 7, 2)?.value);
  const framedPayload = firstField(frame, 8, 2)?.value;
  if (type === "text/json" && framedPayload instanceof Uint8Array) {
    return normalizeChatSocketPayload(decodeText(framedPayload, MAX_CHAT_FRAME_BYTES) ?? "");
  }
  if (type === "pb" && framedPayload instanceof Uint8Array) {
    const encoding = decodeText(firstField(frame, 6, 2)?.value);
    if (encoding && encoding !== "__lz4") {
      throw new CollectorAdapterError("schema_changed", "即时消息使用了暂不支持的压缩格式。");
    }
    bytes = encoding === "__lz4" ? decompressChatLz4(framedPayload) : framedPayload;
  }
  const response = readProtoFields(bytes);
  const status = firstField(response, 3, 0)?.value ?? 0;
  if (status !== 0) return null;
  const command = firstField(response, 1, 0)?.value;
  const body = firstField(response, 6, 2)?.value;
  if (!(body instanceof Uint8Array)) return null;
  const bodyFields = readProtoFields(body);
  const notification = firstField(bodyFields, 500, 2)?.value;
  if (notification instanceof Uint8Array) {
    const fields = readProtoFields(notification);
    const message = firstField(fields, 5, 2)?.value;
    if (!(message instanceof Uint8Array)) return null;
    return normalizeChatPayload({ msgs: [parseProtoMessage(message, {
      id: decodeText(firstField(fields, 2, 2)?.value),
      kind: normalizeConversationKind(firstField(fields, 3, 0)?.value),
    })] });
  }
  const pathname = SOCKET_RESPONSE_PATHS.get(command);
  return pathname ? normalizeChatPayload(bytes, { endpoint: { kind: "chat_messages", pathname } }) : null;
}

export class ChatMessageAccumulator {
  constructor(initialMessages = createEmptyChatMessages()) {
    this.messages = new Map();
    this.addMessages(initialMessages);
  }

  addMessages(messages) {
    let added = 0;
    for (const message of messages ?? []) {
      const normalized = message?.id ? message : normalizeImapiMessage(message);
      if (!normalized) continue;
      if (isSyntheticChatPlaceholder(normalized)) continue;
      if (!this.messages.has(normalized.id)) added += 1;
      const previous = this.messages.get(normalized.id);
      this.messages.set(normalized.id, {
        ...previous,
        ...normalized,
        conversationId: normalized.conversationId ?? previous?.conversationId ?? null,
        conversationType: normalized.conversationType ?? previous?.conversationType ?? "unknown",
        conversationName: normalized.conversationName ?? previous?.conversationName ?? null,
        senderId: normalized.senderId ?? previous?.senderId ?? null,
        senderName: normalized.senderName ?? previous?.senderName ?? null,
        senderAvatarUrl: normalized.senderAvatarUrl ?? previous?.senderAvatarUrl ?? null,
        sentAt: normalized.sentAt ?? previous?.sentAt ?? null,
        text: normalized.type === "comment" ? normalized.comment?.text ?? null : normalized.text ?? previous?.text ?? null,
        mediaUrl: normalized.mediaUrl ?? previous?.mediaUrl ?? null,
        share: normalized.share ?? previous?.share ?? null,
        ...(normalized.comment || previous?.comment ? { comment: normalized.comment ?? previous.comment } : {}),
        callDurationSeconds: normalized.callDurationSeconds ?? previous?.callDurationSeconds ?? null,
      });
    }
    return added;
  }

  // 满了就淘汰最旧的，留最新的 MAX_CHAT_MESSAGES 条；每次存盘都要排一遍序，顺手在这里删，不用另外再排
  snapshot() {
    const sorted = [...this.messages.values()].sort((left, right) => {
      const leftTime = left.sentAt ? Date.parse(left.sentAt) : 0;
      const rightTime = right.sentAt ? Date.parse(right.sentAt) : 0;
      return rightTime - leftTime || left.id.localeCompare(right.id);
    });
    for (const message of sorted.splice(MAX_CHAT_MESSAGES)) this.messages.delete(message.id);
    return sorted;
  }
}

export class ChatConversationAccumulator {
  constructor(initialConversations = [], currentUserId = null) {
    this.currentUserId = cleanString(currentUserId, 300);
    this.conversations = new Map();
    this.messageIds = new Map();
    this.messageSenders = new Map();
    // Presence answers usually arrive before the conversation catalog is read,
    // so keep them keyed by sec UID and join whenever either side shows up.
    this.presence = new Map();
    this.addConversations(initialConversations);
  }

  setCurrentUserId(currentUserId) {
    this.currentUserId = cleanString(currentUserId, 300);
    for (const [id, conversation] of this.conversations) {
      const senders = this.messageSenders.get(id) ?? [];
      conversation.ownMessageCount = this.currentUserId
        ? senders.filter((senderId) => senderId === this.currentUserId).length
        : 0;
    }
  }

  addConversations(conversations) {
    for (const value of conversations ?? []) {
      const id = firstString(value?.id, value?.conversationId, value?.conversation_id);
      if (!id || this.conversations.size >= MAX_CHAT_CONVERSATIONS && !this.conversations.has(id)) continue;
      const kind = normalizeConversationKind(value?.kind ?? value?.type ?? value?.conversationType ?? value?.conversation_type);
      const previous = this.conversations.get(id);
      const avatarUrl = normalizeChatAvatarUrl(
        [
          value?.avatarUrl,
          value?.avatar_url,
          value?.avatar,
          value?.avatarThumb,
          value?.avatar_thumb,
          value?.avatarMedium,
          value?.avatar_medium,
          value?.avatarLarger,
          value?.avatar_larger,
          value?.iconUrl,
          value?.icon_url,
          value?.icon,
          value?.coreInfo,
          value?.core_info,
          value?.userInfo,
          value?.user_info,
        ],
      );
      const valueName = kind === "friend"
        ? firstString(
            value?.nickname,
            value?.nickName,
            value?.userInfo?.nickname,
            value?.user_info?.nickname,
            value?.name,
            value?.conversationName,
            value?.conversation_name,
            value?.coreInfo?.name,
            value?.coreInfo?.nickname,
            value?.core_info?.name,
            value?.core_info?.nickname,
          )
        : firstString(
            value?.name,
            value?.conversationName,
            value?.conversation_name,
            value?.coreInfo?.name,
            value?.core_info?.name,
            value?.nickname,
            value?.nickName,
            value?.userInfo?.nickname,
            value?.user_info?.nickname,
          );
      const secUid = firstString(
        value?.secUid,
        value?.sec_uid,
        value?.toParticipantSecUserId,
        value?.to_participant_sec_user_id,
      ) ?? previous?.secUid ?? null;
      this.conversations.set(id, {
        id,
        kind: previous?.kind === "group" || kind === "group"
          ? "group"
          : kind !== "unknown" ? kind : previous?.kind ?? "unknown",
        name: previous?.kind === "group"
          ? firstString(previous?.name, valueName)
          : firstString(valueName, previous?.name),
        avatarUrl: avatarUrl ?? previous?.avatarUrl ?? null,
        secUid,
        lastActiveAt: (secUid ? this.presence.get(secUid) : null) ?? previous?.lastActiveAt ?? null,
        messageCount: previous?.messageCount ?? 0,
        ownMessageCount: previous?.ownMessageCount ?? 0,
      });
      if (!this.messageIds.has(id)) this.messageIds.set(id, new Set());
    }
  }

  addMessages(messages) {
    for (const message of messages ?? []) {
      const id = firstString(message?.conversationId, message?.conversation_id);
      if (!id) continue;
      const kind = normalizeConversationKind(message?.conversationType ?? message?.conversation_type);
      const senderId = firstString(message?.senderId, message?.sender_id, message?.sender_uid);
      const senderName = firstString(message?.senderName, message?.sender_name);
      const explicitName = firstString(message?.conversationName, message?.conversation_name);
      const inferredName = explicitName
        ?? (kind !== "group" && senderName && senderId !== this.currentUserId && !/^(我|本人|自己)$/u.test(senderName) ? senderName : null);
      const avatarUrl = normalizeChatAvatarUrl(
        message?.avatarUrl ?? message?.avatar_url
          ?? (senderId !== this.currentUserId || /^0:1:(\d+):\1$/u.test(id)
            ? message?.senderAvatarUrl ?? message?.sender_avatar_url : null),
      );
      const previous = this.conversations.get(id);
      if (this.conversations.size >= MAX_CHAT_CONVERSATIONS && !previous) continue;
      if (!previous) {
        this.conversations.set(id, {
          id,
          kind,
          name: inferredName,
          avatarUrl: avatarUrl ?? null,
          secUid: null,
          lastActiveAt: null,
          messageCount: 0,
          ownMessageCount: 0,
        });
      } else if (previous.kind === "unknown" && kind !== "unknown") {
        previous.kind = kind;
      }
      const entry = this.conversations.get(id);
      if (entry && !entry.name && inferredName) entry.name = inferredName;
      if (entry && avatarUrl) entry.avatarUrl = avatarUrl;
      if (!entry) continue;
      const seen = this.messageIds.get(id) ?? new Set();
      this.messageIds.set(id, seen);
      const messageId = firstString(message?.id, message?.server_id, message?.serverId);
      if (!messageId || seen.has(messageId)) continue;
      seen.add(messageId);
      const senders = this.messageSenders.get(id) ?? [];
      senders.push(senderId);
      this.messageSenders.set(id, senders);
      entry.messageCount += 1;
      if (this.currentUserId && message?.type !== "system" && firstString(message?.senderId, message?.sender_id, message?.sender_uid) === this.currentUserId) {
        entry.ownMessageCount += 1;
      }
    }
  }

  /** Presence rows key on sec UID; only one-to-one conversations carry one. */
  applyPresence(presence) {
    if (!Array.isArray(presence) || presence.length === 0) return;
    for (const row of presence) {
      if (row?.secUid && row.lastActiveAt) this.presence.set(row.secUid, row.lastActiveAt);
    }
    for (const conversation of this.conversations.values()) {
      const lastActiveAt = conversation.secUid ? this.presence.get(conversation.secUid) : null;
      if (lastActiveAt) conversation.lastActiveAt = lastActiveAt;
    }
  }

  snapshot() {
    return [...this.conversations.values()]
      .map(({ id, kind, name, avatarUrl, secUid, lastActiveAt, messageCount, ownMessageCount }) => ({
        id,
        kind,
        name: name ?? null,
        avatarUrl: avatarUrl ?? null,
        secUid: secUid ?? null,
        lastActiveAt: lastActiveAt ?? null,
        messageCount,
        ownMessageCount,
      }))
      .sort((left, right) => (right.messageCount - left.messageCount) || left.id.localeCompare(right.id));
  }
}
