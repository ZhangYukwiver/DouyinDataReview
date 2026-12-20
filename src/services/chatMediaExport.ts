import type { ChatMessage } from "../domain/chatRecords";
import { loadBatchVideoFiles, MAX_BATCH_BYTES, zipVideoFiles } from "./batchVideoDownload";
import { videoLinks, type ChatExportContent } from "./chatExportContent";
import { loadChatMediaFile, type VoiceTarget } from "./chatVoice";
import { LocalCollectorError, type VideoDownloadFile } from "./localCollector";

export type ChatExportProgress = { completed: number; total: number; phase?: "media" | "zip" };
export type MediaFiles = ReadonlyMap<number, string[]>;
export interface ChatMediaOptions {
  target: VoiceTarget | null;
  downloadVideos: boolean;
  signal: AbortSignal;
  onProgress: (value: ChatExportProgress) => void;
}

type MediaJob = { index: number; message: ChatMessage; url?: string };

async function loadFile({ message, url }: MediaJob, target: VoiceTarget, signal: AbortSignal) {
  if (message.type === "image") {
    const blob = await loadChatMediaFile(target, message, signal);
    const extension = /^image\/(jpeg|png|webp|gif|avif|heic|heif)$/u.exec(blob.type)?.[1];
    if (!extension || !blob.size) throw new Error("未取得有效原图。");
    return { blob, extension: extension === "jpeg" ? "jpg" : extension };
  }
  // 私信视频只按消息编号读取，分享的抖音作品走内容库已有的下载流程。
  const blob = url
    ? (await loadBatchVideoFiles({ ...target.connection, accountId: target.accountId }, { url }, MAX_BATCH_BYTES, signal, true)).files[0]?.blob
    : await loadChatMediaFile(target, message, signal);
  if (!blob || blob.size > MAX_BATCH_BYTES) throw new Error("视频不可用或超过 500 MB。");
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (String.fromCharCode(...head.slice(4, 8)) === "ftyp") return { blob, extension: "mp4" };
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return { blob, extension: "webm" };
  throw new Error("没有取得可播放的视频文件。");
}

export function withMediaFiles<T extends { chatMessages: ChatMessage[] }>(data: T, names: MediaFiles) {
  if (!names.size) return data;
  return { ...data, chatMessages: data.chatMessages.map((message, index) =>
    names.has(index) ? { ...message, mediaFiles: names.get(index) } : message) };
}

/** 只处理筛选后的消息。纯媒体导出不附带会话正文，整份备份保留可重新导入的 JSON。 */
export async function saveChatFiles(messages: ChatMessage[], content: ChatExportContent, options: ChatMediaOptions, output: {
  name: string;
  record?: (files: MediaFiles) => Blob;
  save: (blob: Blob, name: string) => void;
}) {
  const { target, signal, onProgress, downloadVideos } = options;
  const jobs: MediaJob[] = [];
  const links: string[] = [];
  messages.forEach((message, index) => {
    if (/^\[仅看一次/u.test(message.text ?? "")) return;
    if (message.type === "image") jobs.push({ message, index });
    else if ((content === null || content.includes("video")) && (downloadVideos || !output.record)) {
      if (downloadVideos && message.type === "video") {
        jobs.push({ message, index });
        return;
      }
      for (const url of videoLinks(message)) {
        if (downloadVideos) jobs.push({ message, index, url });
        else links.push(url);
      }
    }
  });
  const names = new Map<number, string[]>();
  const errors: string[] = [];
  const files: VideoDownloadFile[] = [];
  const stem = output.name.replace(/\.[^.]+$/u, "");
  let bytes = 0, part = 0, completed = 0, saved = 0;
  const saveZip = async (last: boolean) => {
    onProgress({ phase: "zip", completed, total: jobs.length });
    const blob = await zipVideoFiles(files, signal);
    signal.throwIfAborted();
    output.save(blob, last && !part ? stem + ".zip" : stem + "_" + (++part) + ".zip");
    files.length = 0;
    bytes = 0;
  };
  signal.throwIfAborted();
  if (!target && jobs.length && !output.record && !links.length) throw new Error("请连接原账号的本地采集器后再导出媒体。");
  for (const job of jobs) {
    signal.throwIfAborted();
    onProgress({ phase: "media", completed, total: jobs.length });
    const number = String(job.index + 1).padStart(5, "0");
    const label = job.message.type === "image" ? "原图" : "视频";
    let file;
    try {
      if (!target) throw new Error("未连接原账号的采集器。");
      file = await loadFile(job, target, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof LocalCollectorError && ["account_changed", "account_mismatch", "collector_busy"].includes(error.code)) throw error;
      errors.push(`第 ${job.index + 1} 条 · ${label} · ${error instanceof Error ? error.message : "下载失败"}`);
      completed++;
      continue;
    }
    signal.throwIfAborted();
    if (bytes + file.blob.size > MAX_BATCH_BYTES) await saveZip(false);
    const list = names.get(job.index) ?? [];
    const fileName = `${label}_${number}${list.length ? "_" + (list.length + 1) : ""}.${file.extension}`;
    list.push(fileName);
    names.set(job.index, list);
    files.push({ fileName, blob: file.blob });
    bytes += file.blob.size;
    saved++;
    completed++;
  }
  if (links.length) files.push({ fileName: "视频链接.txt", blob: new Blob(["\uFEFF", links.join("\r\n")], { type: "text/plain;charset=utf-8" }) });
  if (output.record) files.push({ fileName: output.name, blob: output.record(names) });
  if (!files.length) throw new Error(errors[0] ?? "没有可导出的媒体。");
  if (errors.length) files.push({ fileName: "下载失败.txt", blob: new Blob(["\uFEFF", errors.join("\r\n")]) });
  signal.throwIfAborted();
  const zip = files.length > 1 || part > 0;
  if (!zip) {
    const only = files[0]!;
    output.save(only.blob, output.record ? output.name : stem + "_" + only.fileName);
  } else await saveZip(true);
  return { saved, failed: errors.length, parts: part, zip };
}
