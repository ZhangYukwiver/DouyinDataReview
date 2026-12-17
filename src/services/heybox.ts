import { toQR } from "toqr";
import type { ExploreConnection } from "./explorer";
import { workspaceRequest } from "./contentWorkspace";

export interface HeyboxItem {
  contentId: string; title: string; body: string | null; author: string | null; authorId: string | null; coverUrl: string | null;
  mediaType: "video" | "image"; url: string; topics: string[]; publishedAt: string | null;
  /** 只有浏览历史有：看这篇帖子的时间 */
  occurredAt?: string;
  /** 只有收藏有：帖子已被删除 */
  deleted?: boolean;
}
export interface HeyboxAccount { id: string; name: string | null; avatar: string | null }
export interface HeyboxJob {
  id: string; type: "login" | "sync"; state: "starting" | "login" | "syncing" | "done" | "failed" | "cancelled";
  message: string; qr: string | null; error: string | null; full?: boolean; verified?: boolean;
}
export interface HeyboxStatus {
  account: HeyboxAccount | null; job: HeyboxJob | null;
  snapshot: { account: HeyboxAccount; fetchedAt: string | null; history: HeyboxItem[]; favorites: HeyboxItem[] } | null;
}

export const heyboxJobActive = (job: HeyboxJob | null | undefined) => job?.state === "starting" || job?.state === "login" || job?.state === "syncing";
export const getHeyboxStatus = (connection: ExploreConnection, signal?: AbortSignal) => workspaceRequest<HeyboxStatus>(connection, "/v1/heybox", { signal });
export const getHeyboxJob = (connection: ExploreConnection, signal?: AbortSignal) => workspaceRequest<{ job: HeyboxJob | null }>(connection, "/v1/heybox/job", { signal });
export const postHeybox = (connection: ExploreConnection, action: "login" | "sync" | "cancel" | "logout", body?: { lists?: readonly string[]; full?: boolean; jobId?: string; loginOnly?: boolean }) =>
  workspaceRequest<{ job?: HeyboxJob; ok?: boolean }>(connection, `/v1/heybox/${action}`, { method: "POST", ...(body ? { body } : {}) });

/** 登录二维码画成 SVG data URL，四周留 4 格白边手机才认得稳 */
export function qrDataUrl(text: string) {
  const cells = toQR(text);
  const size = Math.sqrt(cells.length);
  let path = "";
  cells.forEach((cell, index) => { if (cell) path += `M${(index % size) + 4} ${Math.floor(index / size) + 4}h1v1h-1z`; });
  const side = size + 8;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${side}v${side}H0z"/><path d="${path}"/></svg>`)}`;
}

export function searchHeybox(items: HeyboxItem[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  return words.length ? items.filter(item => {
    const text = [item.title, item.body, item.author, ...item.topics].filter(Boolean).join("\n").toLowerCase();
    return words.every(word => text.includes(word));
  }) : items;
}
