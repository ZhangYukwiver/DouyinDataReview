import { isVideoAddress } from "../../collector/chatShare.mjs";
import { isOwnMessage, type ChatConversationSummary, type ChatMessage } from "../domain/chatRecords";

export const CHAT_EXPORT_TYPES = {
  image: "图片", video: "视频", text: "文字", photo: "图文", sticker: "表情包", voice: "语音", other: "其他",
};
export type ChatExportType = keyof typeof CHAT_EXPORT_TYPES;
// null 表示原样导出。手动取消最后一项时保留空选，不能变成导出全部。
export type ChatExportContent = readonly ChatExportType[] | null;

type ExportMessage = Pick<ChatMessage, "type" | "text"> & Partial<ChatMessage>;

// 旧版的图文卡也可能有 /video/ 链接，优先看卡片类型和分享标记。
function isPhotoShare({ type, text, share, comment }: ExportMessage) {
  if (type !== "share" && type !== "comment") return false;
  return comment?.sourceType === "image" || share?.kind === "photo"
    || (!share?.kind && (/^\[分享(?:图文|图片)\]/u.test(text ?? share?.title ?? "") || /\/note\//u.test(share?.url ?? "")));
}

const workLink = /^https:\/\/(?:(?:www\.|m\.)?(?:ies)?douyin\.com\/(?:video|share\/(?:video|item))\/\d+|v\.douyin\.com\/[\w-]+)\/?(?:[?#].*)?$/iu;

export function videoLinks(message: ExportMessage): string[] {
  const { type, text, share, mediaUrl } = message;
  if (type === "text") {
    return (text?.match(/https:\/\/[^\s"'<>，。！？、；）】]+/giu) ?? []).filter(url => workLink.test(url));
  }
  if (type === "video" && mediaUrl && mediaUrl !== message.posterUrl && URL.canParse(mediaUrl)) {
    const url = new URL(mediaUrl);
    return url.protocol === "https:" && isVideoAddress(url) ? [mediaUrl] : [];
  }
  if ((type !== "share" && type !== "comment") || !share?.url || isPhotoShare(message)) return [];
  if (share.kind && share.kind !== "video") return [];
  return workLink.test(share.url) ? [share.url] : [];
}

/** 同一条消息只选一次。单选链接时不带出分享封面、评论正文或粘贴链接时的附言。 */
export function selectChatMessages(messages: ChatMessage[], content: ChatExportContent, downloadVideos = false): ChatMessage[] {
  if (content === null) return messages;
  const selected: ChatMessage[] = [];
  for (const message of messages) {
    const { type } = message;
    if (/^\[仅看一次/u.test(message.text ?? "") && (type === "image" || type === "video")) continue;
    // 直发视频通常只有封面。下载时凭消息编号读取，链接模式仍只收真实播放地址。
    if (type === "video" && downloadVideos) {
      if (content.includes("video")) selected.push({ ...message, mediaUrl: videoLinks(message)[0] ?? null, posterUrl: undefined });
      continue;
    }
    if (type === "image" || type === "voice" || type === "sticker") {
      if (content.includes(type)) selected.push(message);
      continue;
    }
    if (type === "text" && content.includes("text")) {
      selected.push(message);
      continue;
    }
    if (isPhotoShare(message)) {
      if (content.includes("photo")) selected.push(message);
      continue;
    }
    if (!content.includes("video") && !content.includes("other")) continue;
    const urls = videoLinks(message);
    if (!urls.length) {
      if (type !== "text" && content.includes("other")) selected.push(message);
    } else if (content.includes("video")) {
      selected.push({
        ...message, text: type === "text" ? urls.join("\n") : null,
        mediaUrl: type === "video" ? urls[0]! : null, posterUrl: undefined, comment: undefined,
        share: type === "share" || type === "comment"
          ? { kind: "video", title: null, author: null, coverUrl: null, url: urls[0]! } : null,
      });
    }
  }
  return selected;
}

/** 在时间、会话和成员范围内筛选，移除未命中的会话并重算统计。 */
export function filterChatExport<T extends { chatMessages: ChatMessage[]; chatConversations: ChatConversationSummary[] }>(
  data: T, content: ChatExportContent, selfId: string | null, downloadVideos = false,
): T & { chatContent?: ChatExportContent } {
  if (content === null) return data;
  const chatMessages = selectChatMessages(data.chatMessages, content, downloadVideos);
  if (!chatMessages.length) throw new Error("没有符合所选内容的消息。");
  const counts = new Map<string, { messageCount: number; ownMessageCount: number }>();
  for (const message of chatMessages) {
    if (!message.conversationId) continue;
    const count = counts.get(message.conversationId) ?? { messageCount: 0, ownMessageCount: 0 };
    count.messageCount++;
    if (isOwnMessage(message, selfId)) count.ownMessageCount++;
    counts.set(message.conversationId, count);
  }
  const chatConversations = data.chatConversations.flatMap(row => {
    const count = counts.get(row.id);
    return count ? [{ ...row, ...count }] : [];
  });
  return { ...data, chatMessages, chatConversations, chatContent: content };
}
