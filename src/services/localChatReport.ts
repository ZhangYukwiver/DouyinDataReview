import { decodeHTML } from "entities";
import type { ChatMessage, ChatMessageType } from "../domain/chatRecords";
import { sparkDayKey } from "../domain/chatSparks";
import type { ChatReportInput, LocalChatSource } from "./chatReport";
import { ChatFileError, GROUP_ERROR, MIXED_ERROR, readChatFile } from "./localChatFormats";

type Fields = Record<string, unknown>;
const string = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
const fields = (value: unknown): Fields => !value || typeof value !== "object" || Array.isArray(value) ? {} :
  Object.fromEntries(Object.entries(value).map(([k, v]) => [k.toLowerCase().replace(/[_\s-]/gu, ""), v]));
const all = (o: Fields, keys: string[]) => keys.map(key => string(o[key])).filter(Boolean);
function get(o: Fields, ...keys: string[]) {
  for (const key of keys) {
    const value = string(o[key]);
    if (value) return value;
  }
  return "";
}
function flag(value: unknown) {
  if (typeof value === "boolean") return value;
  if (/^(?:1|true|yes|是|本人|我|发送|发出|self|sent|outgoing)$/iu.test(string(value))) return true;
  if (/^(?:0|false|no|否|对方|接收|收到|peer|received|incoming)$/iu.test(string(value))) return false;
  return null;
}

function sentAt(value: string): string | null {
  if (/^(?:\d{9,10}(?:\.\d+)?|\d{12,13}|\d{16}|\d{19})$/u.test(value)) {
    const digits = value.split(".")[0]!.length;
    const ms = Number(value) * (digits <= 10 ? 1000 : digits >= 16 ? 10 ** (13 - digits) : 1);
    return new Date(ms).toISOString();
  }
  const parts = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?[ T]*(凌晨|早上|上午|中午|下午|晚上|am|pm)?\s*(\d{1,2})[:：](\d{1,2})(?:[:：](\d{1,2})(?:\.(\d+))?)?\s*(Z|[+-]\d\d:?\d\d)?$/iu.exec(value);
  if (!parts) return null;
  const [, y, m, d, period, h, min, sec = "0", fraction = "0", zone] = parts;
  let hour = Number(h);
  if (period && hour === 12 && /凌晨|早上|上午|am/iu.test(period)) hour = 0;
  if (period && hour < 12 && /中午|下午|晚上|pm/iu.test(period)) hour += 12;
  const year = Number(y), month = Number(m) - 1, day = Number(d);
  const date = new Date(year, month, day, hour, Number(min), Number(sec), Number((fraction + "00").slice(0, 3)));
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day ||
      date.getHours() !== hour || Number(min) > 59 || Number(sec) > 59) return null;
  if (!zone) return date.toISOString();
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const sessionKeys = ["conversationid", "sessionid", "chatid", "talkerid", "strtalker", "talker", "peerid", "peeruin", "peeruid",
  "conversationname", "sessionname", "chatname", "会话id", "会话名称", "聊天对象", "消息对象"];
const groupName = /@chatroom|群聊|交流群|讨论组|多人聊天|群消息|群组|..群(?:[（(]\d+[）)])?$/iu;
function checkChat(o: Fields, metadata = false) {
  const types = all(o, ["chattype", "conversationtype", "sessiontype", "聊天类型", "会话类型", ...(metadata ? ["type", "kind"] : [])]);
  const labels = all(o, [...sessionKeys, "wxid", "peername", ...(metadata ? ["name", "title", "nickname", "remark", "displayname"] : [])]);
  if ([o.isgroup, o.ischatroom, o.isgroupchat, o.group, o.是否群聊].some(v => flag(v)) ||
      all(o, ["groupid", "groupname", "groupcode", "groupuin", "chatroomid", "群名", "群名称", "群号", "群头衔"]).some(v => v !== "0") ||
      types.some(t => /^(?:2|group|groupchat|chatroom|room|群|群聊|群组|多人聊天)$/iu.test(t)) ||
      labels.some(v => groupName.test(v)) || Number(o.participantcount ?? o.membercount) > 2) throw new ChatFileError(GROUP_ERROR);
}

function sourceOf(head: Fields, row: Fields): LocalChatSource {
  const platform = get(head, "platform", "source", "generator", "exporter");
  if (/qq/iu.test(platform) || "selfuin" in head || "peeruin" in head || "uin" in fields(row.sender) ||
      ["发送者qq号", "发送人qq号", "qq号", "qq", "senderqq", "senderuin"].some(k => k in row)) return "QQ";
  if (/wechat|weixin|微信|weflow|memotrace/iu.test(platform) || "weflow" in head || "wxid" in head ||
      ["strcontent", "strtime", "issender", "issend", "微信号", "更多信息"].some(k => k in row)) return "微信";
  return "通用";
}

function messageType(row: Fields, text: string, name: string, chatlab: boolean, source: LocalChatSource): ChatMessageType {
  let kind = get(row, "type", "msgtype", "messagetype", "消息类型", "类型").toLowerCase();
  if (flag(row.system ?? row.issystemmessage ?? row.issystem) || /^(?:系统|系统消息|系统信息|系统通知|系统提示|消息助手|system)$/iu.test(name) ||
      /^(?:system|sys|notice|recall|系统消息|系统提示|系统通知|系统|撤回消息|10000|10002)$/u.test(kind) ||
      (row.issend === null && !name)) return "system";
  if (chatlab) {
    const types: Record<string, ChatMessageType> = { 1: "image", 2: "voice", 3: "video", 5: "sticker", 23: "call", 80: "system", 81: "system" };
    if (Object.hasOwn(types, kind)) return types[kind]!;
  } else if (source === "微信") {
    if (kind === "0" && "issend" in row) return "system";
    if (kind === "3") return /(?:^|[\\/])emoji[\\/]/iu.test(text) ? "sticker" : "image";
    if (kind === "34") return "voice";
    if (kind === "43") return "video";
    if (kind === "47") return "sticker";
    if (kind === "50") return "call";
    if (kind === "219043332145") return "share";
  } else if (source === "QQ" && !text) {
    // QCE 的 type_1 等编码不足以识别媒体。只取类型，不用预渲染 HTML、文件名或地址。
    const content = fields(row.content);
    const firstType = (items: unknown) => Array.isArray(items) ? get(fields(items[0]), "type") : "";
    kind = firstType(content.resources) || firstType(content.elements) || (firstType(content.emojis) ? "emoji" : kind);
  }
  if (/^(?:image|photo|图片(?:消息)?|图像)$/u.test(kind) || /^(?:\[图片\]|【图片】)$/u.test(text)) return "image";
  if (/^(?:sticker|emoji|face|market_face|表情包?|动画表情)$/u.test(kind) || /^(?:\[(?:动画)?表情包?\]$|【表情包】)/u.test(text)) return "sticker";
  if (/^(?:voice|audio|语音(?:消息)?|音频)$/u.test(kind) || /^(?:\[语音\]$|【语音】)/u.test(text)) return "voice";
  if (/^(?:video|视频(?:消息)?|小视频)$/u.test(kind) || /^(?:\[视频\]|【视频】)$/u.test(text)) return "video";
  if (/^(?:call|voip|(?:语音|视频|音视频)?通话)$/u.test(kind) || /^【音视频通话】/u.test(text)) return "call";
  if (kind === "视频号" || /^【视频号】/u.test(text)) return "share";
  return "text";
}

function callSeconds(row: Fields, text: string) {
  const value = get(row, "calldurationseconds", "durationseconds", "通话时长秒");
  if (value && Number.isFinite(+value) && +value >= 0) return +value;
  const clock = /通话时长\s*[:：]?\s*(?:(\d+):)?(\d+):([0-5]\d)/u.exec(text);
  return clock ? Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : null;
}

const accountKeys = ["id", "platformid", "userid", "wxid", "uid", "uin", "qq", "username"];
const nameKeys = ["displayname", "accountname", "name", "remark", "nickname", "群昵称", "昵称", "备注"];
const selfKeys = ["ownerid", "selfid", "selfuin", "selfuid", "selfwxid", "mywxid", "myid", "myqq", "本人账号"];
const peerKeys = ["peerid", "peeruin", "peeruid", "wxid", "strtalker", "聊天对象", "消息对象"];
const senderKeys = ["senderid", "senderusername", "senderuin", "senderuid", "senderqq", "fromid", "userid", "wxid", "uin", "qq",
  "发送者qq号", "发送人qq号", "qq号", "微信号", "发送者id", "发送人id", "账号"];
const senderNames = ["senderdisplayname", "sendername", "sendernickname", "sendnickname", "displayname", "accountname", "发送人", "发送者", "发言人", "发送者昵称", "发送人昵称", "name", "remark", "nickname", "昵称", "备注", "from"];
const timeKeys = ["strtime", "formattedtime", "sentat", "时间", "发送时间", "消息时间", "日期时间", "time", "datetime", "timestamp", "createtime", "msgtime", "时间戳", "date"];

function messageTime(row: Fields) {
  const day = get(row, "date", "日期");
  const clock = get(row, "time", "时间");
  if (day && clock) {
    const combined = sentAt(day + " " + clock);
    if (combined) return combined;
  }
  for (const key of timeKeys) {
    const raw = string(row[key]);
    if (!raw) continue;
    const time = sentAt(raw);
    if (time) return time;
  }
  return null;
}

type Side = 0 | 1;
const opposite = (side: Side) => side === 0 ? 1 : 0;
// “我 / 对方”是导出者视角的称呼。纠偏后交给报告按选中的方向填，避免把好友显示成“我”。
const displayName = (name: string) => !name || /^(?:我|本人|自己|对方|me|self|peer)$/iu.test(name) ? null : name;
type Party = { id: string; name: string; count: number; example: string };
const newParty = (id: string): Party => ({ id, name: "", count: 0, example: "" });
export interface LocalChat {
  source: LocalChatSource;
  format: string;
  parties: [Party, Party];
  self: Side | null;
  reason: string;
  system: number;
  start: string;
  end: string;
  messages: ChatMessage[];
  identities: Set<string>;
}

export function parseLocalChat(filename: string, bytes: Uint8Array): LocalChat {
  const file = readChatFile(filename, bytes);
  const root = fields(file.value);
  const data = fields(root.data);
  const header = [root, data, fields(root.metadata), fields(root.meta), fields(root.chatinfo), fields(root.session), fields(root.conversation), fields(root.chat)];
  const head: Fields = Object.create(null);
  for (const meta of header) {
    checkChat(meta, true);
    if ([meta.sessions, meta.conversations, meta.chatconversations].some(v => Array.isArray(v) && v.length > 1)) throw new ChatFileError(MIXED_ERROR);
    Object.assign(head, meta);
  }
  const rows = Array.isArray(file.value) ? file.value : head.messages ?? head.chatmessages ?? head.messagelist ?? head.msglist ?? head.records ?? head.msgs ?? head.data;
  if (groupName.test(file.title ?? "") || groupName.test(file.wxid ?? "")) throw new ChatFileError(GROUP_ERROR);
  if (!Array.isArray(rows) || !rows.length) throw new ChatFileError("没有找到聊天消息。请选择单聊明文记录，HTML 需要包含静态消息数据。");
  const detected = sourceOf(head, fields(rows[0]));
  const source = detected === "通用" && file.format === "HTML" ? "微信" : detected;
  const decode = (s: string) => file.encoded ? decodeHTML(s) : s;
  const identities = new Set<string>();
  const remember = (values: string[]) => { for (const v of values) if (displayName(v)) identities.add(decode(v)); };
  const me = fields(head.self ?? head.me ?? head.owner ?? head.user ?? head.myinfo);
  const mine = [...all(head, selfKeys), ...all(me, accountKeys)];
  const theirs = [...all(head, peerKeys), file.wxid ?? ""].filter(Boolean);
  const selfName = get(head, "selfname", "ownername", "myname") || get(me, ...nameKeys);
  const peerName = get(head, "peername", "displayname", "remark", "nickname", "name", "conversationname");
  for (const meta of header) remember(all(meta, [...nameKeys, ...sessionKeys, ...selfKeys, ...peerKeys, "selfname", "ownername", "myname"]));
  remember([...mine, ...theirs, ...all(me, nameKeys), selfName, peerName, file.title ?? ""]);
  const members = new Map<string, string>();
  if (Array.isArray(head.members)) for (const value of head.members) {
    const member = fields(value);
    const id = get(member, ...accountKeys);
    if (!id) continue;
    members.set(id, get(member, ...nameKeys));
    if (flag(member.isself ?? member.isme)) mine.push(id);
    remember(all(member, [...accountKeys, ...nameKeys, "groupnickname"]));
  }

  const parties: [Party, Party] = [newParty("local-0"), newParty("local-1")];
  const participants = new Map<string, Side>();
  const conversations = new Map<string, string>();
  const messages: ChatMessage[] = [];
  // 保留各级证据的一致方向。同名时退回手选，强证据始终覆盖弱推断。
  const hints = new Map<number, { side: Side | null; reason: string }>();
  function hint(side: Side, rank: number, reason: string) {
    const previous = hints.get(rank);
    if (!previous) hints.set(rank, { side, reason });
    else if (previous.side !== side) previous.side = null;
  }
  const chatlab = !!root.chatlab;
  let start = "", end = "";
  for (const [i, value] of rows.entries()) {
    const row = fields(value);
    // 留痕的合并转发也有嵌套 messages。只留一条占位，不展开其中的其它会话和发言人。
    const forwarded = get(row, "type") === "81604378673";
    if (!forwarded && (Array.isArray(row.messages) || Array.isArray(row.chatmessages))) throw new ChatFileError(MIXED_ERROR);
    checkChat(row);
    for (const key of sessionKeys) {
      const id = string(row[key]);
      if (!id) continue;
      if (conversations.has(key) && conversations.get(key) !== id) throw new ChatFileError(MIXED_ERROR);
      conversations.set(key, id);
      identities.add(id);
    }
    const sender = fields(row.sender);
    const ids = [...all(row, senderKeys), ...all(sender, accountKeys), string(row.sender)].filter(Boolean);
    const id = ids[0] ?? "";
    const name = get(row, ...senderNames) || get(sender, ...nameKeys) || members.get(id) || string(row.sender);
    const content = fields(row.content);
    let text = forwarded ? "[合并转发]" : get(row, "strcontent", "text", "content", "message", "msg", "消息内容", "内容", "正文", "消息", "文本") || get(content, "text") || get(row, "title", "displaycontent");
    const type = messageType(row, text, name, chatlab, source);
    const own = flag(row.isself ?? row.issender ?? row.issend ?? row.isme ?? row.是否本人 ?? row.是否发送 ?? row.direction ?? sender.isself);
    if (type === "text" && !text) continue;
    const time = messageTime(row);
    if (!time) throw new ChatFileError("第 " + (i + 1) + " 条消息缺少有效日期和时间，请检查导出格式。");
    const day = sparkDayKey(new Date(time));
    if (!start || day < start) start = day;
    if (!end || day > end) end = day;
    remember([...ids, ...all(row, senderNames), ...all(sender, [...nameKeys, "groupcard"]), ...all(fields(row.rawmessage), ["senderuin", "senderuid", "sendnickname", "sendmembername"])]);
    remember(all(row, ["id", "messageid", "msgid", "serverid", "msgsvrid", "platformmessageid", "localid", "消息id"]).filter(v => !/^\d{1,4}$/u.test(v)));
    if (type === "voice") text = get(row, "voicetotext") || text;
    if (type === "sticker") text = get(row, "desc") || text;
    if (/^(?:image|sticker|voice|video)$/u.test(type)) {
      text = text.replace(/^【(?:图片|表情包|视频|语音)】\s*/u, "");
      if (/^(?:\[(?:图片|表情包?|动画表情|视频|语音|音频)\]$|<|\.\.?[\\/]|[\\/]|[a-z]+:|(?:image|video|voice|emoji|media)[\\/])/iu.test(text)) text = "";
    }
    if (/^(?:<\?xml|<msg(?:\s|>))/iu.test(text)) text = "[非文本消息]";
    text = decode(text);
    let party: Party | undefined;
    if (type !== "system") {
      if (!id && !name && own === null) throw new ChatFileError("第 " + (i + 1) + " 条消息缺少发送者或本人标记，无法判断方向。");
      if ([...ids, name].some(v => /@chatroom/iu.test(v))) throw new ChatFileError(GROUP_ERROR);
      let key = id ? "id:" + id : name ? "name:" + name : "flag:" + own;
      // 留痕 HTML 不一定有账号。两个人同名时仍可由 is_send 区分。
      const markedSelf = hints.get(5)?.side;
      if (!id && name && own !== null && markedSelf != null && participants.has(key) &&
          (participants.get(key) === markedSelf) !== own) key = "other:" + key;
      if (!participants.has(key)) {
        if (participants.size >= 2) throw new ChatFileError(GROUP_ERROR);
        participants.set(key, participants.size as Side);
      }
      const side = participants.get(key)!;
      party = parties[side];
      party.name = decode(name || party.name || id);
      party.count++;
      party.example ||= text.slice(0, 66) || "非文字消息";
      const peerReason = file.format === "TXT" ? "QQ 消息对象" : "文件里的好友信息";
      if (own !== null) hint(own ? side : opposite(side), 5, "消息里的本人标记");
      else if (ids.some(v => mine.includes(v))) hint(side, 4, "文件里的本人账号");
      else if (ids.some(v => theirs.includes(v))) hint(opposite(side), 3, peerReason);
      else if (chatlab && mine.length && members.has(id)) hint(opposite(side), 3, "文件里的本人账号");
      else if (peerName && [id, name].includes(peerName)) hint(opposite(side), 2, peerReason);
      else if ((name && name === selfName) || /^(?:我|本人|自己|me|self)$/iu.test(name)) hint(side, 1, "发送者称呼");
    }
    const author = get(row, "publishernickname");
    remember([author]);
    messages.push({
      id: "row-" + String(i).padStart(9, "0"), conversationId: "local-chat", conversationType: "friend", conversationName: null,
      senderId: party?.id ?? null, senderName: displayName(party?.name ?? ""), sentAt: time, text: text || null, type,
      mediaUrl: null, callDurationSeconds: type === "call" ? callSeconds(row, text) : null,
      share: type === "share" ? { kind: "video", title: text || null, author: decode(author) || null, url: null, coverUrl: null } : null,
    });
  }
  if (!participants.size) throw new ChatFileError("没有找到有效的好友消息。请检查是否为空文件、只有系统提示或缺少正文。");
  if (hints.get(5)?.side === null) throw new ChatFileError("身份标记冲突，可能混入了群聊或其他会话。请选择一位好友的单聊。");
  const best = hints.get(Math.max(...hints.keys()));
  const self = best?.side ?? null;
  if (self !== null) {
    parties[self].name ||= decode(selfName || members.get(mine[0] ?? "") || "");
    parties[opposite(self)].name ||= decode(members.get(theirs[0] ?? "") || peerName);
  }
  const system = messages.length - parties[0].count - parties[1].count;
  return { source, format: file.format, parties, messages, system, identities, self, reason: best?.reason ?? "", start, end };
}

/** 只组装好友报告所需的最小数据。原始账号、文件路径和媒体引用都不会成为报告字段。 */
export function localReportInput(chat: LocalChat, self: Side, source: LocalChatSource): ChatReportInput {
  const me = chat.parties[self], peer = chat.parties[opposite(self)];
  return {
    conversation: { id: "local-chat", name: displayName(peer.name) || "好友", kind: "friend", messageCount: chat.messages.length, ownMessageCount: me.count },
    messages: chat.messages, selfId: me.id, spark: null,
    local: { source, identities: chat.identities, selfName: displayName(me.name) },
  };
}
