import { useEffect, useMemo, useState } from "react";
import type { ChatMessage } from "../domain/chatRecords";
import type { OfficialStreak } from "../domain/chatSparks";
import type { ChatSendConnection } from "./chatSend";
import { LocalCollectorError, collectorFetch } from "./localCollector";

// 群聊正文只读当前账号的本地库。火花天数仍由采集器在线查询。
async function call<T>(connection: ChatSendConnection, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    signal?.throwIfAborted();
    const response = await collectorFetch(connection, `${path}`, {
      method: body === undefined ? "GET" : "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) {
      throw new LocalCollectorError(value?.error ?? `http_${response.status}`, value?.message
        ?? (response.status === 404 ? "当前采集器还不支持，请重启应用。" : "暂时读不到，请稍后再试。"));
    }
    return value as T;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalCollectorError) throw error;
    throw new LocalCollectorError("unreachable", "暂时连不上采集器，请稍后再试。");
  } finally { clearTimeout(timeout); signal?.removeEventListener("abort", abort); }
}

export async function loadChatStreaks(connection: ChatSendConnection): Promise<OfficialStreak[]> {
  const value = await call<{ streaks?: unknown }>(connection, "/v1/chat/streaks");
  return Array.isArray(value?.streaks) ? value.streaks as OfficialStreak[] : [];
}

export interface GroupConnection extends ChatSendConnection { accountId: string | null }
export interface LivePage { messages: ChatMessage[]; hasMore: boolean; cursor: string | null; historyComplete?: boolean; oldestId?: string }

/** before 不给就拿最新一批；给了就从这个位置往前翻一页（位置用上一页回的 cursor）。 */
export async function loadGroupMessages(connection: GroupConnection, conversationId: string, before: string | null = null,
  { forExport, signal }: { forExport?: boolean; signal?: AbortSignal } = {}): Promise<LivePage> {
  const account = connection.accountId ? `?account=${encodeURIComponent(connection.accountId)}` : "";
  const value = await call<LivePage>(connection, `/v1/chat/messages${account}`,
    { conversationId, local: true, before: before ?? undefined, forExport }, signal);
  const cursor = typeof value?.cursor === "string" && value.cursor ? value.cursor : null;
  return { messages: Array.isArray(value?.messages) ? value.messages : [], hasMore: value?.hasMore === true && cursor !== null, cursor,
    historyComplete: value.historyComplete === true, oldestId: value.oldestId };
}

export interface LiveHistory { messages: ChatMessage[]; cursor: string | null; complete: boolean; historyComplete?: boolean }

type GroupProfile = Pick<ChatMessage, "senderId" | "senderName" | "senderAvatarUrl">;

function loadGroupProfiles(connection: ChatSendConnection, conversationId: string) {
  return call<{ senderProfiles: GroupProfile[]; profilesPending: boolean }>(connection, "/v1/chat/messages", { conversationId, profilesOnly: true });
}

export function applyGroupProfiles(messages: ChatMessage[], profiles: GroupProfile[]): ChatMessage[] {
  const byId = new Map(profiles.map(profile => [profile.senderId, profile]));
  return messages.map(message => {
    const profile = message.senderId && message.type !== "system" && byId.get(message.senderId);
    if (!profile) return message;
    const senderName = profile.senderName ?? message.senderName;
    const senderAvatarUrl = profile.senderAvatarUrl ?? message.senderAvatarUrl;
    return senderName === message.senderName && senderAvatarUrl === message.senderAvatarUrl
      ? message : { ...message, senderName, senderAvatarUrl };
  });
}

// 只读采集器已缓存的群成员资料，保留所有已读页和翻页位置。
export function useGroupProfiles(connection: ChatSendConnection | null, id: string | null, messages: ChatMessage[] | undefined) {
  const [profiles, setProfiles] = useState<GroupProfile[]>([]);
  useEffect(() => {
    if (!connection || !id || !messages?.some(message => message.senderNumber)) return;
    let closed = false;
    const refresh = async () => {
      try {
        const result = await loadGroupProfiles(connection, id);
        if (closed) return;
        setProfiles(result.senderProfiles);
        if (result.profilesPending) timer = setTimeout(refresh, 800);
      } catch { /* 资料不可用时保留原消息和成员序号。 */ }
    };
    let timer = setTimeout(refresh, 350);
    return () => { closed = true; clearTimeout(timer); };
  }, [connection?.baseUrl, connection?.token, id, messages]);
  return useMemo(() => messages && profiles.length ? applyGroupProfiles(messages, profiles) : messages ?? [], [messages, profiles]);
}

const sentMs = (message: ChatMessage) => Date.parse(message.sentAt ?? "") || 0;
const byTime = (left: ChatMessage, right: ChatMessage) => sentMs(left) - sentMs(right);

/** 从最新的本地消息向前翻到范围起点，切换到更长的范围时继续读。 */
export async function extendLiveHistory(load: (before: string | null) => Promise<LivePage>, history: LiveHistory | null, sinceMs: number,
  { signal, onPage }: { signal?: AbortSignal; onPage?: (history: LiveHistory) => void } = {}): Promise<LiveHistory> {
  let current = history;
  const byId = new Map(history?.messages.map(message => [message.id, message]));
  while (!current || !current.complete) {
    if (current && sinceMs) {
      const oldest = current.messages.find(message => sentMs(message) > 0);
      if (oldest && sentMs(oldest) < sinceMs) return current;
    }
    signal?.throwIfAborted();
    const page = await load(current?.cursor ?? null);
    signal?.throwIfAborted();
    const recent: ChatMessage[] = current?.messages ?? [];
    for (const message of page.messages) byId.set(message.id, message);
    // 常规翻页只排新的一页。遇到重叠、同一时间或消息更新时保留原来的去重和稳定排序。
    const older = page.messages.slice().sort(byTime);
    const last = older.at(-1);
    const disjoint = byId.size === recent.length + older.length && (!last || !recent[0] || byTime(last, recent[0]) < 0);
    const messages = disjoint ? older.concat(recent) : [...byId.values()].sort(byTime);
    current = { messages, cursor: page.cursor, complete: !page.hasMore, historyComplete: page.historyComplete };
    onPage?.(current);
  }
  return current;
}
