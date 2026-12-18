import React, { useEffect, useRef, useState } from "react";
import { Modal } from "react-native";
import { ArrowUpRight, Folder, X } from "lucide-react-native";
import type { PersonalVideoRecord } from "../../domain/personalRecords";
import { openDesktopMediaBundleDirectory } from "../../desktopRuntime";
import { cloudWorkbenchUrl, mediaBundleItem, mediaBundleJob, type MediaBundleJob } from "../../services/clientBundle";
import type { ExploreConnection } from "../../services/explorer";
import "./RecordVideoPlayer.css";

const rowStatus = { waiting: "等待中", processing: "提取中", prepared: "已准备", skipped: "已跳过" };

export function MediaBundleDialog({ records, connection, accountId, onClose }: {
  records: PersonalVideoRecord[]; connection: ExploreConnection; accountId?: string | null; onClose: () => void;
}) {
  const [job, setJob] = useState<MediaBundleJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const action = useRef<AbortController | null>(null);
  const settledJob = useRef<string | null>(null);
  const { baseUrl, token } = connection;
  const running = job?.status === "running";
  const saved = job?.saved;
  const canStart = !starting && (!job || job.status === "failed");
  const workbench = cloudWorkbenchUrl();

  useEffect(() => () => action.current?.abort(), []);
  useEffect(() => {
    if (!running) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await mediaBundleJob({ baseUrl, token }, accountId, undefined, controller.signal);
        if (controller.signal.aborted || next?.id === settledJob.current) return;
        setJob(next);
        setError("");
        if (next?.status === "running") timer = setTimeout(poll, 500);
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "正在重新连接采集器。");
          timer = setTimeout(poll, 1_500);
        }
      }
    };
    timer = setTimeout(poll, 350);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [running, baseUrl, token, accountId]);

  async function request(cancel = false) {
    if (action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setError("");
    if (cancel) setCancelling(true); else setStarting(true);
    try {
      const next = await mediaBundleJob(connection, accountId, cancel ? "cancel" : records.map(mediaBundleItem), controller.signal);
      if (!controller.signal.aborted) {
        if (cancel) settledJob.current = next?.id ?? job?.id ?? null;
        setJob(next);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "素材包导出失败。");
    } finally {
      action.current = null;
      if (!controller.signal.aborted) { setStarting(false); setCancelling(false); }
    }
  }

  async function reveal() {
    try { if (saved && await openDesktopMediaBundleDirectory(saved.filePath)) return; }
    catch { /* 显示可手动打开的保存路径 */ }
    setError("无法打开文件夹，可按上方路径查找素材包。");
  }

  const close = () => { if (!starting && !running) onClose(); };
  const rows = job?.rows ?? [];
  const finished = rows.filter(row => row.state === "prepared" || row.state === "skipped").length;
  return <Modal transparent animationType="fade" visible onRequestClose={close}>
    <div className="rv-backdrop rv-library-analysis" role="dialog" aria-modal="true" aria-label="导出素材包"
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <section className="rv-analysis" data-ws="w-dialog" onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") close(); }}>
        <header className="rv-analysis-header"><div><strong>导出素材包</strong><small>已选 {records.length} 条</small></div>
          <button className="rv-icon-button" aria-label="关闭素材包导出" disabled={starting || running} onClick={close}><X size={18} /></button>
        </header>
        <div className="rv-analysis-options rv-bundle-options">
          {canStart && <p className="rv-analysis-disclosure">每包最多 40 条、64 MiB。导出音轨和关键帧，图文和无音轨作品会跳过。</p>}
          {(starting || running) && <p className="rv-analysis-disclosure" role="status">{starting ? "正在准备导出…" : finished === rows.length ? "正在保存 ZIP…" : `已处理 ${finished} / ${rows.length} 条`}</p>}
          {saved ? <>
            <p className="rv-analysis-disclosure" role="status">已保存 {saved.itemCount} 条（{(saved.bytes / (1024 * 1024)).toFixed(2)} MiB）</p>
            <p className="rv-analysis-disclosure rv-bundle-path">{saved.filePath}</p>
            <p className="rv-analysis-disclosure">把 .ddrpack.zip 拖进云端工作台，即可整理为带配图的口播笔记或逐字稿。</p>
          </> : job?.status === "done" ? <p className="rv-analysis-disclosure" role="status">没有可打包的作品。</p>
            : job?.status === "cancelled" && <p className="rv-analysis-disclosure" role="status">导出已取消。</p>}
          {saved && !workbench && <p className="rv-analysis-disclosure">此版本的工作台地址配置无效。</p>}
          <div className="rv-analysis-actions">
            {canStart && <button className="rv-button rv-analysis-start" onClick={() => void request()}>
              {job?.status === "failed" ? "重试导出" : `导出 ${records.length} 条`}
            </button>}
            {running && <button className="rv-text-button" disabled={cancelling} onClick={() => void request(true)}>{cancelling ? "正在取消…" : "取消导出"}</button>}
            {saved && <>
              <button className="rv-button rv-analysis-start" onClick={() => void reveal()}><Folder size={15} />打开所在文件夹</button>
              <button className="rv-text-button" disabled={!workbench} onClick={() => { if (workbench) window.open(workbench, "_blank", "noopener,noreferrer"); }}>
                前往云端工作台<ArrowUpRight size={14} />
              </button>
            </>}
          </div>
        </div>
        {(error || job?.message) && <p className="rv-analysis-error" role="alert">{error || job?.message}</p>}
        <div className="rv-analysis-result"><ol className="rv-analysis-entries rv-bundle-rows">{(job ? rows : records.map(record => ({ title: record.title, state: "waiting" as const, message: undefined }))).map((row, index) =>
          <li key={index}><span>{job?.status === "cancelled" && row.state !== "skipped" ? "已取消"
            : saved && row.state === "prepared" ? "已导出" : rowStatus[row.state]}</span>
            <div><strong>{row.title || `作品 ${index + 1}`}</strong>{row.message && (job?.status !== "cancelled" || row.state === "skipped") && <p>{row.message}</p>}</div>
          </li>)}</ol></div>
      </section>
    </div>
  </Modal>;
}
