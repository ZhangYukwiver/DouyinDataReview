import { buildDataExport, transcribeExportVoices } from "../../collector/dataExport.mjs";
import type { PersonalRecordType } from "../domain/personalRecords";
import { filterChatExport, type ChatExportContent } from "./chatExportContent";
import type { ChatSendConnection } from "./chatSend";
import { collectorFetch, LocalCollectorError, type CollectorSnapshot } from "./localCollector";
import type { RecordFolders } from "./recordFolders";

export { buildDataExport };
export type DataExportSelection = Record<PersonalRecordType | "chat", boolean>;

export async function buildDataExportWithVoice(snapshot: CollectorSnapshot, selection: DataExportSelection, options: {
  connection: ChatSendConnection | null; accountId: string | null; signal: AbortSignal;
  chatContent?: ChatExportContent; selfId?: string | null; downloadVideos?: boolean;
  onProgress?: (progress: { completed: number; total: number }) => void;
  /** 只导这个时间之后的观看历史和聊天 */
  since?: string | null;
  /** 记录带上所在文件夹 */
  folders?: RecordFolders | null;
}) {
  const data = filterChatExport(buildDataExport(snapshot, selection, { since: options.since, folders: options.folders }),
    selection.chat ? options.chatContent ?? null : null, options.selfId ?? null, options.downloadVideos);
  return transcribeDataVoices(data, options);
}

/** 把导出数据里的语音交给抖音转写；整库导出和单个会话导出共用。 */
export function transcribeDataVoices<T extends Parameters<typeof transcribeExportVoices>[0]>(data: T, options: {
  connection: ChatSendConnection | null; accountId: string | null; signal: AbortSignal;
  onProgress?: (progress: { completed: number; total: number }) => void;
}): Promise<T> {
  return transcribeExportVoices(data, async messageIds => {
    if (!options.connection)
      throw new LocalCollectorError("voice_resource_missing", "请连接原账号后重新导出语音文字。");
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, 40_000);
    try {
      const response = await collectorFetch(options.connection, `/v1/chat/voice/transcribe${options.accountId ? `?account=${encodeURIComponent(options.accountId)}` : ""}`, {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageIds }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new LocalCollectorError(result?.error ?? "voice_transcription_failed", result?.message ?? "抖音语音转写失败。");
      return result?.results;
    } finally {
      clearTimeout(timeout);
      options.signal.removeEventListener("abort", abort);
    }
  }, options) as Promise<T>;
}
