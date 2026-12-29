import type { PersonalVideoRecord } from "../domain/personalRecords";
import { videoDownloadKey } from "./batchVideoDownload";
import type { ExploreConnection } from "./explorer";
import { collectorFetch, LocalCollectorError } from "./localCollector";
import { videoIdOf } from "./videoFeed";

export const MAX_BUNDLE_ITEMS = 40;
const DEFAULT_CLOUD_WORKBENCH_URL = "https://ddddouyyyyyin.site/";

export function mediaBundleItem(record: PersonalVideoRecord) {
  const mediaType = /\/note\/\d+/u.test(record.url ?? "") ? "image" : record.mediaType;
  return { videoId: videoIdOf(record) ?? videoDownloadKey(record), title: record.title.trim().slice(0, 200), mediaType };
}

export function mediaBundleSelectionKey(record: PersonalVideoRecord): string {
  return mediaBundleItem(record).videoId || record.id;
}

export interface MediaBundleJob {
  id: string;
  status: "running" | "done" | "failed" | "cancelled";
  message?: string;
  rows: Array<{ title: string; state: "waiting" | "processing" | "prepared" | "skipped"; message?: string; frameCount?: number }>;
  saved: { fileName: string; filePath: string; bytes: number; itemCount: number } | null;
}

export async function mediaBundleJob(connection: ExploreConnection, accountId?: string | null, items?: ReturnType<typeof mediaBundleItem>[] | "cancel", signal?: AbortSignal) {
  const query = accountId ? `?account=${encodeURIComponent(accountId)}` : "";
  const init = items === "cancel" ? { method: "DELETE" } : items ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }) } : {};
  const timeout = AbortSignal.timeout(20_000);
  const response = await collectorFetch(connection, `/v1/media-bundle${query}`, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  const value = await response.json().catch(() => null) as { job?: MediaBundleJob | null; error?: string; message?: string } | null;
  if (!response.ok || value?.job === undefined) throw new LocalCollectorError(value?.error ?? "bundle_export_failed", value?.message ?? "无法读取素材包导出状态。");
  return value.job;
}

export function cloudWorkbenchUrl(value = process.env.EXPO_PUBLIC_CLOUD_WORKBENCH_URL): string | null {
  try {
    const url = new URL(value?.trim() || DEFAULT_CLOUD_WORKBENCH_URL);
    if (url.username || url.password) return null;
    const loopbackHttp = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    return url.protocol === "https:" || loopbackHttp ? url.href : null;
  } catch { return null; }
}
