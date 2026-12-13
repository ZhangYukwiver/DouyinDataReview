import type { ChatComment, ChatMessage, ChatMessageType, ChatShare } from "../domain/chatRecords";
import { chatCoverUrl, chatShareFields, isDouyinPage } from "../../collector/chatShare.mjs";

export interface StudioMember {
  id: string;
  name: string;
  avatar: string;
  tag: string;
}

/** 分享卡可以挂在内容库的一条记录上（`libraryKey` = 内容库 key，如 `douyin:7xxx`），封面、标题、作者、链接从那条带过来。 */
export type StudioShare = ChatShare & { libraryKey?: string };

export interface StudioMessage {
  id: string;
  senderId: string;
  timestamp: string;
  /** 原文没有时间时，以导入时刻作为可编辑的草稿时间。 */
  timestampInferred?: true;
  type: ChatMessageType;
  text: string;
  quote?: { text: string; mediaUrl?: string };
  mediaUrl?: string;
  posterUrl?: string;
  share?: StudioShare;
  comment?: ChatComment;
  callDurationSeconds?: number;
  voiceTranscription?: ChatMessage["voiceTranscription"];
}

export interface StudioConversation {
  id: string;
  type: "direct" | "group";
  title: string;
  avatar: string;
  /** 演绎时手填的状态文案。 */
  status: string;
  sparkDays: number;
  /** 仅用于演绎页面的时间显示，省略时跟随系统时钟。 */
  referenceTime?: string;
  /** 原记录无法识别「我」时留空，可在草稿中指定。 */
  selfId: string;
  members: StudioMember[];
  messages: StudioMessage[];
}

export type StudioMessageInput = Pick<StudioMessage, "senderId"> & Partial<Omit<StudioMessage, "id" | "senderId" | "share" | "comment">>
  & { share?: Partial<StudioShare>; comment?: Partial<ChatComment> };

const labels: Record<ChatMessageType, string> = {
  text: "文字", image: "图片", sticker: "表情包", share: "分享", comment: "分享评论",
  call: "通话", system: "系统消息", voice: "语音", video: "视频", unknown: "未识别消息",
};
type Fields = Record<string, unknown>;
const fail = (message: string): never => { throw new Error(message); };
export const studioId = (): string => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const fields = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value)
  ? value as Fields : fail("会话、成员和消息须为 JSON 对象。");
const string = (value: unknown, fallback = ""): string => value == null ? fallback
  : typeof value === "string" ? value : fail("聊天记录中的文本和 ID 须为字符串。");
const required = (value: unknown, label: string) => string(value).trim() || fail(`缺少${label}。`);
const nameFor = (type: StudioConversation["type"]) => type === "group" ? "群聊" : "单聊";
function selfFromNames(members: StudioMember[]): string {
  const matches = members.filter(member => /^(我|本人|自己)$/u.test(member.name));
  return matches.length === 1 ? matches[0]!.id : "";
}

export function emptyStudioConversation(type: StudioConversation["type"] = "direct"): StudioConversation {
  const names = type === "direct" ? ["我", "对方"] : ["我", "群成员 1", "群成员 2"];
  const members = names.map(name => ({ id: studioId(), name, avatar: "", tag: "" }));
  return { id: studioId(), type, title: nameFor(type), avatar: "", status: "", sparkDays: 0, selfId: members[0]!.id, members, messages: [] };
}

export function studioSparkDays(value: unknown = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("火花天数须为非负整数。");
  return value;
}

export function studioReferenceTime(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/iu.test(value)
      || !Number.isFinite(Date.parse(value))) throw new Error("显示基准时间须为带时区的 ISO 时间。");
  return value;
}

function readShare(value: unknown): StudioShare {
  const share = fields(value);
  const result: StudioShare = {
    title: string(share.title) || null, author: string(share.author) || null, coverUrl: string(share.coverUrl) || null,
    url: string(share.url) || null, ...(share.authorAvatarUrl ? { authorAvatarUrl: string(share.authorAvatarUrl) } : {}),
  };
  Object.assign(result, chatShareFields(share, string));
  const libraryKey = string(share.libraryKey);
  if (/^[a-z]+:[^\s:]{1,200}$/u.test(libraryKey)) result.libraryKey = libraryKey;
  switch (result.kind) {
    case "profile":
      result.buttonText = string(share.buttonText) || "已关注";
      break;
    case "unavailable":
      result.title ||= "视频无法查看";
      result.subtitle = string(share.subtitle) || "视频无法查看，请浏览其他精彩内容吧";
      break;
  }
  return result;
}

function readComment(value: unknown): ChatComment {
  const c = fields(value);
  return { id: string(c.id) || null, author: string(c.author) || null, text: string(c.text) || null,
    mediaUrl: string(c.mediaUrl) || null, mediaType: c.mediaType === "image" || c.mediaType === "sticker" || c.mediaType === "video" ? c.mediaType : null,
    ...(c.sourceType === "image" || c.sourceType === "video" ? { sourceType: c.sourceType } : {}) };
}

function readMessage(row: Fields, fallbackTime: string): StudioMessage {
  const type = string(row.type, "text");
  if (!Object.hasOwn(labels, type)) fail(`无法识别消息类型「${type}」。`);
  const kind = type as ChatMessageType;
  const time = new Date(string(row.timestamp, fallbackTime));
  if (!Number.isFinite(time.getTime())) fail("消息时间无效。");
  const message: StudioMessage = {
    id: row.id == null ? studioId() : required(row.id, "消息 ID"), senderId: required(row.senderId, "发言人 ID"),
    timestamp: time.toISOString(), type: kind, text: string(row.text),
  };
  if (row.timestamp == null || row.timestampInferred === true) message.timestampInferred = true;
  if (row.quote != null) {
    const quote = fields(row.quote);
    if (typeof quote.text !== "string") throw new Error("引用消息缺少文字。");
    message.quote = { text: quote.text };
    if (quote.mediaUrl) message.quote.mediaUrl = string(quote.mediaUrl);
  }
  if (row.mediaUrl) message.mediaUrl = string(row.mediaUrl);
  if (kind === "video" && row.posterUrl) message.posterUrl = string(row.posterUrl);
  if (row.share != null) message.share = readShare(row.share);
  if (row.comment != null) message.comment = readComment(row.comment);
  if (row.callDurationSeconds != null) {
    if (typeof row.callDurationSeconds !== "number" || !Number.isFinite(row.callDurationSeconds) || row.callDurationSeconds < 0) throw new Error("消息时长无效。");
    message.callDurationSeconds = row.callDurationSeconds;
  }
  if (row.voiceTranscription != null) {
    const { status, reason } = fields(row.voiceTranscription);
    if (status !== "done" && status !== "unavailable" && status !== "failed") throw new Error("语音转写状态无效。");
    message.voiceTranscription = { status, ...(reason ? { reason: string(reason) } : {}) };
  }
  if (row.text == null) {
    if (kind === "text") fail("文字消息缺少正文。");
    message.text = message.comment?.text || message.share?.title || `[${labels[kind]}]`;
  }
  return message;
}

export function studioMessage(input: StudioMessageInput, id: string): StudioMessage {
  const { type = "text" } = input;
  const share = type === "share" && !("share" in input) ? { kind: "video" } : input.share;
  return readMessage({ type, id, senderId: input.senderId, timestamp: input.timestamp ?? new Date().toISOString(),
    timestampInferred: input.timestampInferred, text: input.text ?? "", quote: input.quote,
    share: type === "share" || type === "comment" ? share : undefined,
    comment: type === "comment" ? ("comment" in input ? input.comment : {}) : undefined,
    mediaUrl: ["image", "sticker", "video", "voice", "share", "comment", "unknown"].includes(type) ? input.mediaUrl : undefined,
    posterUrl: type === "video" ? input.posterUrl : undefined,
    callDurationSeconds: type === "voice" || type === "call" || type === "video" ? input.callDurationSeconds : undefined,
    voiceTranscription: type === "voice" ? input.voiceTranscription : undefined }, "");
}

export function editStudioMessage(message: StudioMessage, patch: Partial<StudioMessageInput>): StudioMessage {
  const changesType = patch.type !== undefined && patch.type !== message.type;
  const currentCard = message.share?.kind ?? "video";
  const changesCard = message.type === "share" && patch.share?.kind !== undefined && patch.share.kind !== currentCard;
  if (changesType || changesCard) {
    return studioMessage({ senderId: message.senderId, timestamp: message.timestamp, quote: message.quote, type: message.type,
      timestampInferred: patch.timestamp === undefined ? message.timestampInferred : undefined, ...patch }, message.id);
  }
  const edited = { ...message, ...patch, timestampInferred: patch.timestamp === undefined ? message.timestampInferred : undefined };
  if (patch.share) edited.share = { ...message.share, ...patch.share };
  if (patch.comment) edited.comment = { ...message.comment, ...patch.comment };
  return studioMessage(edited, message.id);
}

function validate(conversation: StudioConversation): StudioConversation {
  const members = new Set(conversation.members.map(member => member.id));
  if (!members.size || members.size !== conversation.members.length) fail("成员列表为空或含有重复 ID。");
  if (conversation.selfId && !members.has(conversation.selfId)) fail("「我」的 ID 不在成员列表中。");
  const ids = new Set<string>();
  for (const message of conversation.messages) {
    if (ids.has(message.id)) fail("消息 ID 重复。");
    if (!members.has(message.senderId)) fail("消息发言人不在成员列表中。");
    ids.add(message.id);
  }
  return conversation;
}

function fromDraft(row: Fields, fallbackTime: string): StudioConversation {
  const { type, members, messages } = row;
  if (type !== "direct" && type !== "group") throw new Error("会话类型须为 direct 或 group。");
  if (!Array.isArray(members) || !Array.isArray(messages)) throw new Error("会话需要 members 和 messages 数组。");
  return validate({
    id: row.id == null ? studioId() : required(row.id, "会话 ID"), type,
    title: string(row.title, nameFor(type)), avatar: string(row.avatar), status: string(row.status), selfId: string(row.selfId),
    sparkDays: studioSparkDays(row.sparkDays),
    ...(row.referenceTime === undefined ? {} : { referenceTime: studioReferenceTime(row.referenceTime) }),
    members: members.map(value => {
      const member = fields(value);
      return { id: required(member.id, "成员 ID"), name: required(member.name, "成员名称"), avatar: string(member.avatar), tag: string(member.tag) };
    }),
    messages: messages.map(value => readMessage(fields(value), fallbackTime)),
  });
}

const importedImage = (url: string) => /^https:\/\//iu.test(url) || /^data:image\/(?:png|jpeg|webp|gif);base64,/iu.test(url) ? url : null;

function importedShare(message: Fields): Fields | undefined {
  if (message.type !== "share") return undefined;
  const share = fields(message.share ?? {});
  const coverUrl = chatCoverUrl([share.coverUrl, share.cover_url, share.cover, share.thumb_url], importedImage, message.mediaUrl);
  let kind = share.kind;
  // 实际旧导出的图文也会使用 /video/ 链接。协议前缀与分享标题、正文一致且指向作品才可还原。
  if (!kind && typeof share.url === "string" && /^https:\/\/(?:www\.)?douyin\.com\/(?:video|note)\/\d+\/?(?:[?#].*)?$/u.test(share.url)
      && share.title === message.text && typeof message.text === "string") {
    if (/^\[分享(?:图文|图片)\]/u.test(message.text)) kind = "photo";
    else if (/^\[分享视频\]/u.test(message.text)) kind = "video";
  }
  if (!message.share && !coverUrl) return undefined;
  return { ...share, ...chatShareFields({ ...share, kind }, string), coverUrl,
    ...(kind === "profile" && !share.buttonText ? { buttonText: "查看主页" } : {}) };
}

/** 好友/群聊导出均可读。采集快照的通用解析器会剔除群聊正文，不能用于演绎草稿。 */
function fromCollector(data: Fields, fallbackTime: string): StudioConversation {
  if (!Array.isArray(data.chatConversations) || data.chatConversations.length !== 1 || !Array.isArray(data.chatMessages))
    throw new Error("请选择单个好友或群聊导出的聊天记录。");
  const row = fields(data.chatConversations[0]);
  if (row.kind !== "friend" && row.kind !== "group") throw new Error("请选择好友或群聊导出的聊天记录。");
  const type = row.kind === "group" ? "group" : "direct";
  const id = required(row.id, "会话 ID");
  const members = new Map<string, StudioMember>();
  const anonymous = new Map<string, string>();
  const messages = data.chatMessages.map(value => {
    const m = fields(value);
    if (m.conversationId !== id || (m.conversationType === "group" && type === "direct")) fail("文件混有其他会话的消息。");
    const name = string(m.senderName).trim();
    let senderId = string(m.senderId).trim();
    if (!senderId) {
      senderId = anonymous.get(name) ?? studioId();
      anonymous.set(name, senderId);
    }
    const member = members.get(senderId);
    const label = type === "group" && Number.isSafeInteger(m.senderNumber) ? `群成员 #${m.senderNumber}` : null;
    members.set(senderId, { id: senderId, name: name || member?.name || label || (m.senderId ? `成员 ${senderId}` : "未知发言人"),
      avatar: string(m.senderAvatarUrl) || member?.avatar || "", tag: "" });
    // 采集器允许文字消息的正文为 null。保留这一行，演绎草稿仍按原规则校验。
    const input = { ...m, senderId, timestamp: m.sentAt,
      text: m.type === "text" && m.text === null ? "[文字内容未提供]" : m.text,
      share: m.type === "share" ? importedShare(m) : m.share };
    if (m.type === "video") {
      const oldPoster = chatCoverUrl(null, importedImage, m.mediaUrl);
      const posterUrl = chatCoverUrl(m.posterUrl, importedImage, oldPoster);
      const source = typeof m.mediaUrl === "string" && URL.canParse(m.mediaUrl) && /^(?:https:\/\/|data:video\/)/iu.test(m.mediaUrl)
        && !isDouyinPage(new URL(m.mediaUrl)) ? m.mediaUrl : undefined;
      return readMessage({ ...input, posterUrl, mediaUrl: oldPoster || source === posterUrl ? undefined : source }, fallbackTime);
    }
    return readMessage(input, fallbackTime);
  });
  if (!messages.length) fail("这份导出中没有聊天消息。");
  // 单向历史中，未发言的另一方仍可能出现在抖音私聊 ID 中。
  const participants = type === "direct" && /^0:1:(\d+):(\d+)$/u.exec(id);
  if (participants && !anonymous.size && members.size === 1 && participants.slice(1).some(uid => members.has(uid))) {
    for (const uid of participants.slice(1)) {
      if (!members.has(uid)) members.set(uid, { id: uid, name: `成员 ${uid}`, avatar: "", tag: "" });
    }
  }
  const people = [...members.values()];
  const selfId = data.selfId === undefined && type === "group" ? selfFromNames(people)
    : members.has(string(data.selfId)) ? string(data.selfId) : "";
  return validate({ id, type, title: string(row.name) || nameFor(type), avatar: string(row.avatarUrl), status: "", sparkDays: 0,
    selfId, members: people, messages });
}

// 项目 TXT 为「[本地时间] 姓名」加多行正文；粘贴也支持「姓名：正文」。
const datedLine = /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d|时间未提供)\][ \t]+(.+)$/u;
const speakerLine = /^([^：:\n]{1,80}?)[：:](?!\/\/)[ \t]*(.*)$/u;

function fromText(content: string, fallbackTime: string): StudioConversation {
  const lines = content.split(/\r\n?|\n/u);
  const first = lines.findIndex(line => datedLine.test(line));
  const header = first > 0 ? lines.slice(0, first) : [];
  const people = new Map<string, StudioMember>();
  const messages: StudioMessage[] = [];
  let pending: { senderId: string; timestamp?: string; lines: string[] } | undefined;
  const finish = () => {
    if (!pending) return;
    const body = pending.lines.join("\n").trim();
    if (!body) fail("文本中有消息缺少正文。");
    const [label, ...rest] = body.split("\n");
    const kind = Object.entries(labels).find(([key, name]) => label === `[${key}]` || label === `[${name}]`)?.[0] ?? "text";
    const mediaUrl = ["image", "video", "sticker", "voice"].includes(kind) && rest.find(line => /^https?:\/\/\S+$/iu.test(line));
    messages.push(readMessage({ senderId: pending.senderId, timestamp: pending.timestamp, type: kind,
      text: kind === "text" ? body : [`[${labels[kind as ChatMessageType]}]`, ...rest].join("\n"), mediaUrl }, fallbackTime));
  };
  for (const line of lines.slice(Math.max(0, first))) {
    const match = (first < 0 ? speakerLine : datedLine).exec(line);
    if (match) {
      finish();
      const name = required(first < 0 ? match[1] : match[2], "发言人名称");
      const member = people.get(name) ?? { id: studioId(), name, avatar: "", tag: "" };
      people.set(name, member);
      const time = first >= 0 && match[1] !== "时间未提供" ? match[1]!.replace(" ", "T") : undefined;
      pending = { senderId: member.id, timestamp: time, lines: first < 0 ? [match[2]!] : [] };
    } else if (pending) pending.lines.push(line);
    else if (line.trim()) fail("请粘贴「姓名：消息」格式的对话，或导入项目导出的 JSON、TXT。");
  }
  finish();
  if (!messages.length) fail("没有找到聊天消息。");
  const type = people.size > 2 || header.some(line => line.startsWith("群消息从抖音现读") || line.startsWith("群消息来自本地记录")) ? "group" : "direct";
  const members = [...people.values()];
  // 好友 TXT 用「我」标记导出账号，其他姓名不能反推出账号 ID。
  const selfId = type === "direct" ? people.get("我")?.id ?? "" : selfFromNames(members);
  return { id: studioId(), type, title: header[0]?.trim() || nameFor(type), avatar: "", status: "", sparkDays: 0,
    members, selfId, messages };
}

export function parseStudioImport(raw: string, format?: "json"): StudioConversation {
  const content = raw.trim();
  if (!content) fail("请输入或选择一份聊天记录。");
  const fallbackTime = new Date().toISOString();
  if (!format && !/^[{\[]/u.test(content)) return fromText(content, fallbackTime);
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch {
    // TXT 的会话标题可能以方括号起头，也允许直接粘贴带时间的消息。
    if (!format && content.split(/\r\n?|\n/u).some(line => datedLine.test(line))) return fromText(content, fallbackTime);
    throw new Error("JSON 格式无效，请检查文件内容。");
  }
  const row = fields(parsed);
  return "chatConversations" in row || "chatMessages" in row ? fromCollector(row, fallbackTime) : fromDraft(row, fallbackTime);
}

export const exportStudioJSON = (conversation: StudioConversation) => JSON.stringify(conversation, null, 2);

/** 抖音分享链接里的作品编号（/video/123、/note/123），对内容库用。 */
export function douyinWorkId(url: string | null | undefined): string | null {
  return url ? /^https:\/\/(?:www\.|m\.|v\.)?(?:ies)?douyin\.com\/(?:share\/)?(?:video|note)\/(\d{8,24})(?:[/?#]|$)/u.exec(url)?.[1] ?? null : null;
}

/** 内容库的一条记录，演绎台只用这几项。 */
export interface StudioLibraryItem {
  key: string; platform: string; contentId: string; title: string; author: string | null; url: string | null;
  coverUrl?: string | null; mediaType?: string | null; contentType?: string | null;
}

export const isPhotoItem = (item: Pick<StudioLibraryItem, "mediaType" | "contentType">) => item.mediaType === "image" || item.contentType === "image";

/** 用内容库这条记录填分享卡：视频 / 图文跟着记录走，封面、标题、作者、链接照搬；地点、多图标记这些演绎时手填的留着。 */
export function shareFromLibrary(item: StudioLibraryItem, current?: StudioShare | null): StudioShare {
  return {
    ...current,
    kind: isPhotoItem(item) ? "photo" : "video",
    libraryKey: item.key,
    title: item.title || null,
    author: item.author || null,
    coverUrl: item.coverUrl || current?.coverUrl || null,
    url: item.url || null,
  };
}

/** 从聊天页带进来的会话：分享卡里的作品编号对得上内容库的，自动挂上。返回挂上了几条。 */
export function linkSharesToLibrary(conversation: StudioConversation, items: readonly StudioLibraryItem[]): { conversation: StudioConversation; linked: number } {
  const byId = new Map(items.filter(item => item.platform === "douyin").map(item => [item.contentId, item]));
  let linked = 0;
  const messages = conversation.messages.map(message => {
    const share = message.share;
    if (message.type !== "share" || !share || share.libraryKey || (share.kind && share.kind !== "video" && share.kind !== "photo")) return message;
    const item = byId.get(douyinWorkId(share.url) ?? "");
    if (!item) return message;
    linked++;
    // 聊天记录里自己带的封面优先（那是当时的分享画面），没有才用内容库的；视频还是图文以内容库为准（图文的分享链接也常是 /video/）
    return { ...message, share: { ...share, kind: isPhotoItem(item) ? "photo" as const : "video" as const, libraryKey: item.key, coverUrl: share.coverUrl || item.coverUrl || null } };
  });
  return { conversation: linked ? { ...conversation, messages } : conversation, linked };
}
