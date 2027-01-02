// 下载进度的显示口径：单条下载浮层、批量下载弹窗、快手下载列表共用。

const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

export interface DownloadProgressView {
  /** 0–1；拿不到总大小时是 null，界面显示不确定进度条，不编百分比 */
  fraction: number | null;
  text: string;
}

export function describeDownloadProgress(bytes?: number | null, totalBytes?: number | null): DownloadProgressView {
  if (!bytes || bytes < 0) return { fraction: null, text: "正在获取视频地址…" };
  // 总大小比已下载的还小，说明响应头不可信，当作不知道
  if (!totalBytes || totalBytes < bytes) return { fraction: null, text: `已下载 ${megabytes(bytes)} MB` };
  const fraction = bytes / totalBytes;
  return { fraction, text: `${Math.floor(fraction * 100)}% · ${megabytes(bytes)} / ${megabytes(totalBytes)} MB` };
}

/** 用户自己取消的不算失败：浮层显示「已取消」，卡片上的按钮回到「下载」。 */
export const isDownloadCancelled = (code?: string | null) => code === "cancelled" || code === "download_aborted";

const KNOWN_ERRORS: Record<string, string> = {
  timeout: "视频下载超时，请稍后重试。",
  unreachable: "连不上采集服务，请确认应用仍在运行。",
  download_aborted: "视频下载已取消。",
  media_too_large: "文件超过大小限制，请尝试较低清晰度或在桌面端单独下载。",
  cancelled: "视频下载已取消。",
};

/** 采集服务自己写的中文原因原样用；英文报错、堆栈一类不直接给用户看。 */
export function downloadErrorText(code?: string | null, message?: string | null): string {
  const text = message?.trim();
  if (text && /[一-鿿]/u.test(text) && !/\n\s+at /u.test(text)) return text;
  return (code && KNOWN_ERRORS[code]) || "视频下载失败，请稍后重试。";
}
