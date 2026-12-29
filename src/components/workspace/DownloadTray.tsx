import React from "react";
import { createPortal } from "react-dom";
import { FeedbackButton } from "./Feedback";
import type { FeedbackEntry } from "../../services/feedback";
import { describeDownloadProgress } from "../../services/downloadProgress";
import { isDesktopApp } from "../../desktopRuntime";
import { workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";

export interface DownloadTrayItem {
  id: string;
  title: string;
  state: "idle" | "queued" | "running" | "complete" | "failed" | "cancelled";
  bytes?: number | null;
  totalBytes?: number | null;
  error?: string;
  feedback?: FeedbackEntry;
}

// 单条视频下载的进度浮层：挂在 body 右下角（AI 圆钮上方），不挡操作，盖得住播放器这类 Modal。
// 状态都在 App 里，切页面不丢；这里只管画。
// 颜色：进行中用主题色，完成用绿色，取消用中性色，红色只留给失败。
export function DownloadTray({ items, onDismiss, onCancel }: { items: DownloadTrayItem[]; onDismiss: (id: string) => void; onCancel?: (id: string) => void }) {
  if (typeof document === "undefined" || !items.length) return null;
  const surface = `linear-gradient(${color.surface}, ${color.surface}) ${color.black}`;
  return createPortal(<div data-testid="download-tray" role="status" aria-live="polite" style={{
    position: "fixed", right: 20, bottom: 84, zIndex: 10_050, width: 300, maxWidth: "calc(100vw - 40px)",
    display: "flex", flexDirection: "column", gap: 8, fontFamily: font.body, pointerEvents: "none",
  }}>
    {items.map((item) => {
      const active = item.state === "queued" || item.state === "running";
      const progress = describeDownloadProgress(item.bytes, item.totalBytes);
      const text = item.state === "queued" ? "排队中…"
        : item.state === "cancelled" ? "已取消"
        : item.state === "failed" ? `下载失败：${item.error ?? "请稍后重试。"}`
        : item.state === "complete" ? `下载完成${item.bytes ? ` · ${(item.bytes / 1024 / 1024).toFixed(1)} MB` : ""} · ${isDesktopApp() ? "已存到视频下载位置" : "已交给浏览器保存"}`
        : progress.text;
      const fraction = item.state === "complete" ? 1 : active ? progress.fraction : 0;
      return <div key={item.id} data-testid="download-tray-item" data-state={item.state} style={{
        pointerEvents: "auto", background: surface, border: `1px solid ${color.border}`, borderRadius: radius.medium,
        padding: "10px 12px", display: "flex", flexDirection: "column", gap: 7, boxShadow: "0 6px 24px rgba(0,0,0,.18)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: color.text, fontSize: 13 }}>{item.title || "抖音视频"}</div>
          {active ? onCancel ? <button type="button" data-testid="download-tray-cancel" onClick={() => onCancel(item.id)} style={{
            border: `1px solid ${color.border}`, borderRadius: radius.small, background: "none", color: color.textSecondary, cursor: "pointer", fontFamily: "inherit", fontSize: 12, lineHeight: "18px", padding: "1px 8px",
          }}>取消</button> : null : <button type="button" aria-label="关闭这条下载提示" onClick={() => onDismiss(item.id)} style={{
            border: 0, background: "none", color: color.textMuted, cursor: "pointer", fontSize: 16, lineHeight: 1, padding: 2,
          }}>×</button>}
        </div>
        {item.state === "failed" || item.state === "cancelled" ? null : <div role="progressbar" aria-label="下载进度" aria-valuemin={0} aria-valuemax={100}
          {...(fraction === null ? {} : { "aria-valuenow": Math.floor(fraction * 100) })}
          style={{ height: 4, borderRadius: 2, background: color.borderSoft, overflow: "hidden" }}>
          {fraction === null
            // 拿不到总大小：来回滑的一段，不编百分比
            ? <div data-motion="slide" data-testid="download-tray-indeterminate" style={{ width: "30%", height: 4, borderRadius: 2, background: color.cyan }} />
            : <div style={{ width: `${fraction * 100}%`, height: 4, background: item.state === "complete" ? color.green : color.cyan, transition: "width .25s linear" }} />}
        </div>}
        <div data-testid="download-tray-text" style={{ color: item.state === "failed" ? color.danger : color.textSecondary, fontSize: 12, lineHeight: "18px" }}>{text}</div>
        {item.state === "failed" && item.feedback && <FeedbackButton entry={item.feedback} />}
      </div>;
    })}
  </div>, document.body);
}
