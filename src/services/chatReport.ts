import { splitChatEmoji } from "../domain/chatEmoji";
import { resolveSelf } from "../domain/chatMemorial";
import { hasChatShareEvidence, type ChatConversationSummary, type ChatMessage, type ChatShare } from "../domain/chatRecords";
import { summarizeChatReport, type ReportMessage, type ReportRole } from "../domain/chatReportStats";
import { sparkDayKey, type Spark } from "../domain/chatSparks";
import { ReportMedia, type ReportMediaProgress } from "./chatReportMedia";

export type LocalChatSource = "微信" | "QQ" | "通用";
export interface ChatReportInput {
  conversation: ChatConversationSummary;
  messages: readonly ChatMessage[];
  selfId: string | null;
  spark: Spark | null;
  selfAvatarUrl?: string | null;
  /** 手选的单聊文件。身份别名只给匿名处理使用，不能写进成品。 */
  local?: { source: LocalChatSource; identities: ReadonlySet<string>; selfName: string | null };
}
export interface ChatReportOptions {
  anonymize?: boolean;
  embedMedia?: boolean;
  /** Omitted: resolveSelf. Explicit null: keep both sides unidentified. */
  selfIdOverride?: string | null;
  now?: Date;
  onProgress?: (progress: ReportMediaProgress) => void;
}
type Summary = ReturnType<typeof summarizeChatReport>;
export type ChatReportStats = Summary["stats"];
type Member = { name: string | null; avatar: string | null };
export interface ChatReportPayload {
  meta: {
    source?: LocalChatSource;
    conversationId: string; name: string | null; self: Member; peer: Member; startDate: string | null; endDate: string | null;
    spanDays: number | null; activeDays: number; exportedAt: string; timezoneOffsetMinutes: number; anonymized: boolean; embedMedia: boolean;
  };
  stats: ChatReportStats;
  chapters: Summary["chapters"];
  dateIndex: Summary["dateIndex"];
  messages: ReportMessage[];
  emojiAssets: Record<string, string | null>;
  assets: Record<string, string>;
  media: ReportMediaProgress;
}

// Local addresses and embedded binary data have no place in an offline transcript, including free text.
const localReference = /(?:\b(?:file|blob|data):[^\s<>"']+|(?:~\/|\/(?:Users|Volumes|private|home|tmp|var|mnt|storage|sdcard|data\/user)\/|\b[A-Za-z]:[\\/]|\\\\[^\\\s]+\\)[^\s<>"']+)/giu;
const links = /(?:(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>"']+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/?#][^\s<>"']*)?)/giu;
const phones = /(?:\+?\d[\s().-]*){6,}\d/gu;
const clean = (value: string | null | undefined) => value ? value.replace(localReference, "〔本地资源〕") : null;

/** Longest literal match handles renamed members, overlapping names/IDs and IDs quoted in prose.
 * A trie avoids constructing a regular expression containing the entire message ID history. */
function anonymizer(input: ChatReportInput, records: ChatMessage[], selfId: string | null) {
  interface Node { next: Map<string, Node>; end?: boolean }
  const root: Node = { next: new Map() };
  const add = (value?: string | null) => {
    if (!value?.trim()) return;
    let node = root;
    for (const ch of value.trim()) {
      let child = node.next.get(ch);
      if (!child) { child = { next: new Map() }; node.next.set(ch, child); }
      node = child;
    }
    node.end = true;
  };
  [input.conversation.id, input.conversation.name, input.conversation.secUid, input.selfId, selfId].forEach(add);
  input.local?.identities.forEach(add);
  add(input.local?.selfName);
  for (const m of records) {
    [m.id, m.conversationName, m.senderId, m.senderName, m.comment?.author, m.comment?.id, m.share?.author,
      m.share?.kind === "profile" ? m.share.title : null].forEach(add);
  }
  return (value?: string | null) => {
    const text = clean(value);
    if (!text) return null;
    // 本地文件先匹配完整账号，避免长数字被替换后留下 wxid 等账号的可识别前缀。
    const withoutLinks = text.replace(links, "〔链接〕");
    const chars = Array.from(input.local ? withoutLinks : withoutLinks.replace(phones, "〔号码〕"));
    let out = "";
    for (let i = 0; i < chars.length;) {
      let node: Node | undefined = root, end = i;
      for (let j = i; j < chars.length; j++) {
        node = node.next.get(chars[j]!);
        if (!node) break;
        if (node.end) end = j + 1;
      }
      if (end > i) { out += "〔已隐去〕"; i = end; }
      else out += chars[i++];
    }
    return input.local ? out.replace(phones, "〔号码〕") : out;
  };
}

function publicLink(url: string | null) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return /^https?:$/u.test(parsed.protocol) && !parsed.username && !parsed.password ? url : null;
  } catch { return null; }
}
function isWork(s: ChatShare) {
  if (s.kind) return s.kind === "video" || s.kind === "photo";
  // Older collector snapshots can retain a work permalink or a typed work title and card metadata.
  return /^https:\/\/(?:[\w-]+\.)*(?:ies)?douyin\.com\/(?:share\/)?(?:video|note)\/\d+(?:[/?#]|$)/iu.test(s.url ?? "") ||
    (hasChatShareEvidence(s) && /^\[分享(?:视频|图文)\]/u.test(s.title ?? ""));
}
function stamp(date: Date) {
  return sparkDayKey(date) + " " + [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(n => String(n).padStart(2, "0")).join(":") + "." + String(date.getMilliseconds()).padStart(3, "0");
}

export async function buildChatReport(input: ChatReportInput, options: ChatReportOptions = {}): Promise<ChatReportPayload> {
  const { conversation } = input;
  if (conversation.kind !== "friend" || !conversation.id.trim()) throw new Error("需要有会话 ID 的好友单聊。");
  const { anonymize = false, now = new Date(), onProgress } = options;
  const embedMedia = !input.local && (options.embedMedia ?? true);
  const selected = input.messages.filter(m => m.conversationId === conversation.id && m.conversationType !== "group");
  const said = selected.filter(m => m.type !== "system");
  const selfId = options.selfIdOverride !== undefined ? options.selfIdOverride :
    input.local ? input.selfId : resolveSelf(said, input.selfId, conversation.ownMessageCount);
  const others = new Set(said.map(m => m.senderId?.trim()).filter(id => id && id !== selfId));
  const peerId = selfId && others.size === 1 ? [...others][0] : null;
  const roleOf = (m: ChatMessage): ReportRole => {
    const id = m.senderId?.trim();
    if (m.type === "system") return "system";
    if (id && id === selfId) return "self";
    if (id && id === peerId) return "peer";
    return "unknown";
  };
  const text = anonymize ? anonymizer(input, selected, selfId) : clean;
  const media = new ReportMedia(embedMedia);
  const privateRef = (url?: string | null, max?: number) => anonymize ? null : media.ref(url, max);
  const emojiAssets: ChatReportPayload["emojiAssets"] = {};
  const roleNames = { self: "我", peer: "好友", system: "系统", unknown: "身份未知" };
  const ids = new Map<string, string>(), commentIds = new Map<string, string>();
  const pseudonym = (map: Map<string, string>, prefix: string, value: string | null) => {
    if (!value) return null;
    if (!map.has(value)) map.set(value, prefix + (map.size + 1));
    return map.get(value)!;
  };
  const ordered = selected.map(m => ({ m, time: Date.parse(m.sentAt ?? "") })).sort((a, b) =>
    (Number.isFinite(a.time) ? a.time : Infinity) - (Number.isFinite(b.time) ? b.time : Infinity) || a.m.id.localeCompare(b.m.id));
  const self: Member = { name: anonymize ? "我" : clean(input.local?.selfName), avatar: null };
  const peer: Member = { name: anonymize ? "好友" : clean(conversation.name), avatar: null };
  let selfAvatar = selfId && selfId === input.selfId ? input.selfAvatarUrl : null;
  let peerAvatar = conversation.avatarUrl;
  const messages: ReportMessage[] = ordered.map(({ m, time }, index) => {
    const role = roleOf(m);
    const date = Number.isFinite(time) ? new Date(time) : null;
    if (role === "peer" || role === "self") {
      if (m.senderName && !anonymize) (role === "peer" ? peer : self).name = clean(m.senderName);
      if (m.senderAvatarUrl && role === "self") selfAvatar = m.senderAvatarUrl;
      if (m.senderAvatarUrl && role === "peer") peerAvatar = m.senderAvatarUrl;
    }
    const s = m.share, c = m.comment;
    const message: ReportMessage = {
      id: anonymize ? "msg-" + (index + 1) : clean(m.id)!,
      senderId: anonymize ? role === "unknown" ? pseudonym(ids, "member-", m.senderId) : role : clean(m.senderId),
      senderName: anonymize ? roleNames[role] : clean(m.senderName), role, type: m.type,
      sentAt: date?.toISOString() ?? null, localTime: date ? stamp(date) : null, text: text(m.text),
      image: m.type === "image" || m.type === "sticker" ? privateRef(m.mediaUrl) : null,
      poster: m.type === "video" ? privateRef(m.posterUrl) : null,
      durationSeconds: m.callDurationSeconds != null && Number.isFinite(m.callDurationSeconds) && m.callDurationSeconds >= 0 ? m.callDurationSeconds : null,
      transcription: m.voiceTranscription?.status ?? null,
      share: s ? { kind: s.kind, title: text(s.title), author: anonymize ? null : clean(s.author), url: anonymize || input.local ? null : publicLink(s.url),
        location: anonymize ? undefined : clean(s.location) ?? undefined, subtitle: text(s.subtitle) ?? undefined,
        multiImage: s.multiImage, buttonText: text(s.buttonText) ?? undefined,
        cover: privateRef(s.coverUrl), work: isWork(s) } : null,
      comment: c ? { id: anonymize ? pseudonym(commentIds, "comment-", c.id) : clean(c.id), author: anonymize ? null : clean(c.author),
        text: text(c.text), mediaType: c.mediaType, sourceType: c.sourceType,
        image: c.mediaType === "image" || c.mediaType === "sticker" ? privateRef(c.mediaUrl) : null } : null,
    };
    if (!input.local) for (const field of [message.text, message.share?.title, message.share?.subtitle, message.comment?.text]) {
      if (field) for (const part of splitChatEmoji(field)) if ("emoji" in part && !(part.emoji in emojiAssets)) emojiAssets[part.emoji] = media.ref(part.url, 128);
    }
    return message;
  });
  self.avatar = privateRef(selfAvatar, 128);
  peer.avatar = privateRef(peerAvatar, 128);
  const { activeDays, ...summary } = summarizeChatReport(messages, input.spark?.id === conversation.id ? input.spark : null, anonymize);
  const dated = summary.dateIndex.filter(group => group.date !== null);
  const startDate = dated[0]?.date ?? null, endDate = dated.at(-1)?.date ?? null;
  const offset = now.getTimezoneOffset();
  const meta = { ...(input.local && { source: input.local.source }),
    conversationId: anonymize ? "conversation-1" : clean(conversation.id)!, name: anonymize ? "双人聊天" : clean(conversation.name),
    self, peer, startDate, endDate, spanDays: startDate && endDate ? 1 + (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 : null,
    activeDays, exportedAt: now.toISOString(), timezoneOffsetMinutes: offset === 0 ? 0 : -offset, anonymized: anonymize, embedMedia };
  // All input-dependent data and source URLs are captured before the first progress callback or await.
  return { meta, ...summary, messages, emojiAssets, ...await media.embed(onProgress) };
}
