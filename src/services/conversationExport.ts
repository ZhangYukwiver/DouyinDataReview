import { conversationHtml, studioConversationHtml, type ConversationHtmlOptions } from "./conversationHtml";
import { CHAT_EXPORT_TYPES, filterChatExport, videoLinks, type ChatExportContent } from "./chatExportContent";
import { saveChatFiles, withMediaFiles, type ChatMediaOptions, type MediaFiles } from "./chatMediaExport";
import { buildDataExport } from "./exportData";
import type { CollectorSnapshot } from "./localCollector";
import { groupSenderName, type ChatConversationSummary, type ChatMessage } from "../domain/chatRecords";
import type { ChatReportPayload } from "./chatReport";
import { renderChatReport, reportTitles, type ChatReportStyle } from "./chatReportHtml";

export { buildChatReport, type ChatReportInput, type ChatReportOptions, type ChatReportPayload, type ChatReportStats } from "./chatReport";
export { renderChatReport, reportTitles, type ChatReportStyle };
export type { ReportMediaProgress } from "./chatReportMedia";

export { localDay, saveFile };
export { conversationHtml, studioConversationHtml };
export type ConversationExportFormat = "json" | "txt" | "html";

const pad = (value: number) => String(value).padStart(2, "0");
const localDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** 文本是给人读的，按这台电脑的时区写；JSON 保留原始 UTC。 */
export function localStamp(value: string | null): string {
  const date = new Date(value ?? NaN);
  if (!Number.isFinite(date.getTime())) return "时间未提供";
  return `${localDay(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Select by immutable conversation ID, never by nickname or visible list size.
 * 群聊消息由调用方从本机按时间和成员筛选，note 写明范围。
 */
export function buildConversationExport(conversation: ChatConversationSummary, messages: readonly ChatMessage[], note?: string,
  content: ChatExportContent = null, selfId: string | null = null, downloadVideos = false) {
  const group = conversation.kind === "group";
  if (!group && conversation.kind !== "friend") throw new Error("仅支持导出好友和群聊的聊天记录。");
  const selected = messages.filter(message => message.conversationId === conversation.id && (group || message.conversationType !== "group"));
  if (!selected.length) throw new Error(group ? "这个范围里没有选中成员的消息。" : "这个好友还没有本地聊天记录。");
  const snapshot: CollectorSnapshot = {
    schemaVersion: 2, warnings: [],
    records: { watch_history: [], liked_videos: [], favorite_videos: [] },
    chatConversations: [{ ...conversation, messageCount: selected.length }],
    chatMessages: selected,
    updatedAt: null,
  };
  const data = filterChatExport(buildDataExport(snapshot, { chat: true }), content, selfId, downloadVideos);
  data.warnings.push(note ?? "仅包含此好友已保存的本地消息，不保证完整历史。");
  if (content) data.warnings.push("导出内容：" + content.map(type => CHAT_EXPORT_TYPES[type]).join("、"));
  return data;
}

export function conversationText(data: ReturnType<typeof buildConversationExport>, selfId: string | null, files?: MediaFiles): string {
  if (data.chatContent?.every(type => type === "image" || type === "video")) {
    return data.chatMessages.flatMap(message => message.type === "image" ? [message.mediaUrl || "[图片链接未提供]"] : videoLinks(message)).join("\r\n");
  }
  const group = data.chatConversations[0]?.kind === "group";
  const lines = [data.chatConversations[0]?.name ?? (group ? "群聊" : "好友聊天"), ...data.warnings, ""];
  for (const [index, message] of data.chatMessages.entries()) {
    const own = selfId && message.senderId === selfId;
    const sender = own ? "我" : group ? groupSenderName(message) : message.senderName || "对方";
    lines.push(`[${localStamp(message.sentAt)}] ${sender}`);
    lines.push(message.text || `[${message.type}]`);
    if (message.share?.title) lines.push(message.share.title);
    if (message.share?.url) lines.push(message.share.url);
    const local = files?.get(index);
    if (local) lines.push(...local);
    else if (message.mediaUrl) lines.push(message.mediaUrl);
    lines.push("");
  }
  return lines.join("\r\n");
}

function safeName(name: string | null, fallback: string) {
  return (name || fallback).replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_").replace(/[. ]+$/u, "").slice(0, 60) || fallback;
}

export function conversationExportName(name: string | null, extension: ConversationExportFormat, fallback = "好友聊天"): string {
  return `抖音聊天_${safeName(name, fallback)}_${localDay(new Date())}.${extension}`;
}

function conversationBlob(
  data: ReturnType<typeof buildConversationExport>,
  selfId: string | null,
  format: ConversationExportFormat,
  files: MediaFiles,
  options?: ConversationHtmlOptions,
) {
  const text = format === "json"
    ? JSON.stringify(withMediaFiles(selfId ? { ...data, selfId } : data, files), null, 2)
    : format === "html"
      ? conversationHtml(data, selfId, { ...options, files })
      : "\uFEFF" + conversationText(data, selfId, files);
  const mime = format === "json"
    ? "application/json;charset=utf-8"
    : format === "html"
      ? "text/html;charset=utf-8"
      : "text/plain;charset=utf-8";
  return new Blob([text], { type: mime });
}

function saveFile(blob: Blob, download: string) {
  const url = URL.createObjectURL(blob);
  try {
    const link = Object.assign(document.createElement("a"), { href: url, download });
    document.body.append(link);
    link.click();
    link.remove();
  } finally { setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}

export function saveChatReport(payload: ChatReportPayload, style: ChatReportStyle): { filename: string; bytes: number } {
  const blob = new Blob([renderChatReport(payload, style)], { type: "text/html;charset=utf-8" });
  const name = style === "holo" ? safeName(payload.meta.peer.name, "好友") : safeName(payload.meta.name, "好友聊天");
  const { source, anonymized } = payload.meta;
  const label = source ? `${source}_${anonymized ? "匿名" : name}` : name;
  const filename = `${reportTitles[style].replace(":", "点")}_${label}_${localDay(new Date(payload.meta.exportedAt))}.html`;
  saveFile(blob, filename);
  return { filename, bytes: blob.size };
}

export function saveConversationExport(
  data: ReturnType<typeof buildConversationExport>, selfId: string | null, format: ConversationExportFormat | "media",
  options: ConversationHtmlOptions & Partial<ChatMediaOptions> = {},
) {
  const row = data.chatConversations[0];
  const name = conversationExportName(row?.name ?? null, format === "media" ? "txt" : format, row?.kind === "group" ? "群聊" : "好友聊天");
  return saveChatFiles(data.chatMessages, data.chatContent ?? null, {
    target: options.target ?? null, downloadVideos: options.downloadVideos ?? false,
    signal: options.signal ?? new AbortController().signal, onProgress: options.onProgress ?? (() => {}),
  }, { name, save: saveFile, record: format === "media" ? undefined : files => conversationBlob(data, selfId, format, files, options) });
}

export function saveChatVideo(message: ChatMessage, target: ChatMediaOptions["target"], signal: AbortSignal) {
  const name = conversationExportName(message.conversationName, "txt", "视频");
  return saveChatFiles([message], ["video"], { target, signal, downloadVideos: true, onProgress: () => {} }, { name, save: saveFile });
}

/** 范围里每个发过言的人和条数，发得多的在前；名字取最近一条消息上的（改过群昵称以新的为准） */
export function groupSenders(messages: readonly ChatMessage[], selfId: string | null) {
  const senders = new Map<string, { id: string; name: string; count: number }>();
  for (const message of messages) {
    const id = message.senderId ?? "";
    const name = selfId && id === selfId ? "我" : groupSenderName(message);
    const sender = senders.get(id);
    senders.set(id, { id, name: sender && !message.senderName ? sender.name : name, count: (sender?.count ?? 0) + 1 });
  }
  return [...senders.values()].sort((left, right) => right.count - left.count);
}
