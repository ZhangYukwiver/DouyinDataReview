import type { ChatConversationSummary, ChatMessage } from "../domain/chatRecords";
import type { ChatSendConnection } from "./chatSend";
import { buildConversationExport } from "./conversationExport";
import { collectorFetch } from "./localCollector";

/** 聊天页和演绎台之间的联动：把会话打包交过去、读当前账号收藏的表情。 */


export interface StudioHandoff { raw: string; sparkDays: number; status: string }

/** 把会话按「导出 JSON」的格式打包给演绎台（工作台里直接传过去）。没有消息时报错。 */
export function studioHandoff(conversation: ChatConversationSummary, messages: readonly ChatMessage[], selfId: string | null,
  extra: { sparkDays?: number; status?: string } = {}): StudioHandoff {
  const data = buildConversationExport(conversation, messages, "从工作台聊天页带入演绎台。");
  return { raw: JSON.stringify(selfId ? { ...data, selfId } : data), sparkDays: extra.sparkDays ?? 0, status: extra.status ?? "" };
}

export interface StudioSticker { id: string; url: string; width: number | null; height: number | null }

const stickerUrl = (value: unknown) => typeof value === "string" && /^https:\/\/[^\s"'<>]+$/u.test(value) ? value : null;

/** 当前抖音账号收藏的表情包（私信表情面板「收藏」那一页）。 */
export async function loadAccountStickers(connection: ChatSendConnection): Promise<StudioSticker[]> {
  let response: Response;
  try { response = await collectorFetch(connection, "/v1/chat/stickers"); }
  catch { throw new Error("连不上采集器。"); }
  const value = await response.json().catch(() => null) as { stickers?: unknown; message?: unknown } | null;
  if (!response.ok) throw new Error(typeof value?.message === "string" ? value.message
    : response.status === 404 ? "采集器版本太旧，重启应用后再试。" : "暂时读不到收藏的表情。");
  const list = Array.isArray(value?.stickers) ? value.stickers as Record<string, unknown>[] : [];
  return list.flatMap(item => {
    const url = stickerUrl(item?.url);
    const id = typeof item?.id === "string" ? item.id : null;
    const size = (v: unknown) => typeof v === "number" && v > 0 ? v : null;
    return url && id ? [{ id, url, width: size(item.width), height: size(item.height) }] : [];
  });
}
