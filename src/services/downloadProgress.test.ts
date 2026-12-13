import { describe, expect, it } from "vitest";
import { describeDownloadProgress, downloadErrorText, isDownloadCancelled } from "./downloadProgress";

const MB = 1024 * 1024;

describe("describeDownloadProgress", () => {
  it("shows percent and sizes when the total is known", () => {
    expect(describeDownloadProgress(12.3 * MB, 48 * MB)).toEqual({ fraction: 12.3 / 48, text: "25% · 12.3 / 48.0 MB" });
    expect(describeDownloadProgress(48 * MB, 48 * MB).text).toBe("100% · 48.0 / 48.0 MB");
  });
  it("never invents a percentage without a trustworthy total", () => {
    expect(describeDownloadProgress(5 * MB, null)).toEqual({ fraction: null, text: "已下载 5.0 MB" });
    expect(describeDownloadProgress(5 * MB, 0).fraction).toBeNull();
    expect(describeDownloadProgress(5 * MB, 4 * MB)).toEqual({ fraction: null, text: "已下载 5.0 MB" });
  });
  it("says it is still resolving before any byte arrives", () => {
    expect(describeDownloadProgress(null, null)).toEqual({ fraction: null, text: "正在获取视频地址…" });
    expect(describeDownloadProgress(0, 48 * MB).fraction).toBeNull();
  });
});

describe("downloadErrorText", () => {
  it("keeps the collector's own Chinese reason", () => {
    expect(downloadErrorText("media_http_error", "抖音媒体地址返回 HTTP 403。")).toBe("抖音媒体地址返回 HTTP 403。");
  });
  it("hides raw English errors and stacks", () => {
    expect(downloadErrorText("download_failed", "fetch failed")).toBe("视频下载失败，请稍后重试。");
    expect(downloadErrorText("timeout", "TimeoutError: aborted\n    at foo (bar.js:1:1)")).toBe("视频下载超时，请稍后重试。");
    expect(downloadErrorText(null, "出错了\n    at foo (bar.js:1:1)")).toBe("视频下载失败，请稍后重试。");
  });
});

describe("isDownloadCancelled", () => {
  it("treats a user cancel as cancelled, not as a failure", () => {
    expect(isDownloadCancelled("cancelled")).toBe(true);
    expect(isDownloadCancelled("download_aborted")).toBe(true);
    expect(isDownloadCancelled("media_http_error")).toBe(false);
    expect(isDownloadCancelled(null)).toBe(false);
  });
});
