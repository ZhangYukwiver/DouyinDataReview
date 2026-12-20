export type ChatMessageType =
  | "text"
  | "image"
  | "sticker"
  | "share"
  | "comment"
  | "call"
  | "system"
  | "voice"
  | "video"
  | "unknown";

export type ChatConversationKind = "friend" | "group" | "unknown";

export interface ChatShare {
  kind?: "video" | "photo" | "profile" | "unavailable";
  location?: string;
  multiImage?: boolean;
  subtitle?: string;
  buttonText?: string;
  title: string | null;
  author: string | null;
  coverUrl: string | null;
  url: string | null;
  /** 作者头像（抖音分享卡左下角那个），旧快照没有 */
  authorAvatarUrl?: string | null;
}

/** A video comment forwarded into a conversation; its author is not the sender. */
export interface ChatComment {
  id: string | null;
  author: string | null;
  text: string | null;
  mediaUrl: string | null;
  mediaType: "image" | "sticker" | "video" | null;
  sourceType?: "video" | "image" | null;
}

export interface ChatMessage {
  id: string;
  conversationId: string | null;
  /** 群聊正文由采集器按账号独立保存，通用快照只含好友正文。 */
  conversationType?: ChatConversationKind;
  conversationName: string | null;
  senderId: string | null;
  /** 群内序号，用于区分还没有资料的成员。 */
  senderNumber?: number;
  senderName: string | null;
  /** 联系人资料中的头像地址；可选，旧消息快照不会有该字段。 */
  senderAvatarUrl?: string | null;
  sentAt: string | null;
  type: ChatMessageType;
  text: string | null;
  mediaUrl: string | null;
  /** 普通视频私信的封面，独立于可播放文件。 */
  posterUrl?: string;
  share: ChatShare | null;
  /** Export-time transcription returned by Douyin; `text` holds the result. */
  voiceTranscription?: { status: "done" | "unavailable" | "failed"; reason?: string };
  /** Comment-specific fields, absent in older snapshots. `share` holds the source video. */
  comment?: ChatComment | null;
  /** 通话或语音的时长（秒）；接口未提供时保持 null，不从相邻消息时间推断。 */
  callDurationSeconds: number | null;
}

export function isOwnMessage(message: ChatMessage, selfId: string | null): boolean {
  if (selfId) return message.senderId?.trim() === selfId;
  return Boolean(message.senderName && /^(我|本人|自己)$/u.test(message.senderName.trim()));
}

export function groupSenderName(message: Pick<ChatMessage, "senderName" | "senderNumber" | "senderId">) {
  return message.senderName?.trim() || (message.senderNumber ? `群成员 #${message.senderNumber}` : message.senderId ? "群成员" : "未知成员");
}

export interface ChatConversationSummary {
  id: string;
  kind: ChatConversationKind;
  name: string | null;
  /** 联系人/群聊头像地址；旧快照可能没有该字段。 */
  avatarUrl?: string | null;
  /** 抖音在线状态按这个 id 下发，只有单聊才有。 */
  secUid?: string | null;
  /** 对方最后活跃的时刻，来自抖音自己的在线状态接口；旧快照没有。 */
  lastActiveAt?: string | null;
  messageCount: number;
  ownMessageCount: number;
}

/**
 * A share card is useful only when the collector found at least one piece of
 * share-specific metadata.  Some IM payloads carry a generic `title` next to
 * an `aweType`; treating that title alone as a share creates a misleading
 * video card for an ordinary text message.
 */
export function hasChatShareEvidence(share: ChatShare | null | undefined): boolean {
  return Boolean(share?.kind || share?.author || share?.coverUrl || share?.url);
}

export function countChatMessages(messages: readonly ChatMessage[], conversations: readonly ChatConversationSummary[] = []): number {
  const groupIds = new Set(conversations.filter((conversation) => conversation.kind === "group").map((conversation) => conversation.id));
  const groupCount = conversations
    .filter((conversation) => conversation.kind === "group")
    .reduce((total, conversation) => total + conversation.messageCount, 0);
  return messages.filter((message) => message.conversationType !== "group" && (!message.conversationId || !groupIds.has(message.conversationId))).length + groupCount;
}

export function formatChatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "通话时长未提供";
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const remaining = rounded % 60;
  return minutes > 0 ? `${minutes}分${remaining}秒` : `${remaining}秒`;
}
