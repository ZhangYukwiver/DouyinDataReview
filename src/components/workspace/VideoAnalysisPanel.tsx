import React, { useEffect, useRef, useState } from "react";
import { FeedbackLink } from "./Feedback";
import { failureCode } from "../../services/feedback";
import { FeedbackTrace, kibibytes } from "../../services/feedbackTrace";
import { Modal } from "react-native";
import { Clipboard, Download, Square, X } from "lucide-react-native";
import { isLocalAiRuntime, loadAssistantConfig, loadVideoModelConfig, resolveVideoModel, type AssistantConfig, type VideoModelConfig } from "../../services/assistant";
import { RUNTIME_LABELS } from "./AiRuntimeField";
import { CollectionSummaryReader, type CollectionSummarySource } from "./CollectionSummaryReader";
import { Markdown } from "./markdownView";
import type { ExploreConnection } from "../../services/explorer";
import { importVideoSubtitles } from "../../services/knowledge";
import {
  cancelVideoAnalysis, downloadAnalysisFile, exportVideoAnalysisBatch, getVideoAnalysis, startVideoAnalysis, videoAnalysisBatch,
  type StartVideoAnalysisInput, type VideoAnalysisBatch, type VideoAnalysisBatchItem,
  type VideoAnalysisEngine, type VideoAnalysisJob, type VideoAnalysisKind, type VideoAnalysisResponse, type VideoAnalysisResult,
} from "../../services/videoAnalysis";

type RunnableKind = StartVideoAnalysisInput["kind"];
const kinds = { script: "原片分镜脚本", notes: "学习笔记", transcript: "带时间戳的逐字稿" };
const savedKindLabel = (kind: VideoAnalysisKind) => kind === "ocr" ? "图文 OCR" : kinds[kind];
// 排在前面的是首选：Qwen3-ASR 用不了时采集器自己改用必剪
const engines = { qwen: "Qwen3-ASR", bcut: "必剪", local: "本机 SenseVoice" };
const modelName = (config: AssistantConfig) => config.model || (isLocalAiRuntime(config.runtime) ? RUNTIME_LABELS[config.runtime] : "尚未设置");
/** 每种输出各自用到什么，单条和批量说的是同一句 */
const needs = (kind: VideoAnalysisKind, withFrames: boolean, model: string, videoModel?: string, engine: VideoAnalysisEngine = "qwen") =>
  engine === "local" ? "只在本机转写音轨，不上传音频；支持暂停和下次继续。" : kind === "script" ? `优先把整段视频交给 ${videoModel ?? model} 拆镜头；它收不了视频时，改${videoModel ? `由 ${model} ` : "为"}逐张识别关键帧。台词取自语音转文字。`
    : kind === "notes" ? `语音转文字后，${withFrames ? "连同关键帧一起" : ""}交给 ${model} 整理；讲到要看画面的地方会配上原片截图。` : "只用语音转文字，不需要 AI 模型。";
/** 发给采集器的一次解析：逐字稿不带模型，本机 AI 只带运行时和模型名，分镜另带视频模型 */
const analysisRequest = (kind: RunnableKind, engine: VideoAnalysisEngine, includeFrames: boolean, config: AssistantConfig, videoModel?: VideoModelConfig): StartVideoAnalysisInput => ({
  kind, engine, withFrames: kind === "script" || (kind === "notes" && includeFrames),
  config: kind === "transcript" || engine === "local" ? undefined : isLocalAiRuntime(config.runtime) ? { runtime: config.runtime, model: config.model } : config,
  videoConfig: kind === "script" ? videoModel : undefined,
});
const timestamp = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${Math.floor(ms / 100) % 10}`;
type Props = {
  connection: ExploreConnection; accountId?: string | null; videoId: string; title: string;
  mediaType?: "video" | "image";
  onSeek?: (ms: number) => void; onClose: () => void; notify: (message: string) => void;
  initialNotes?: { key?: string }; initialResultKey?: string;
  prepareSource?: (signal: AbortSignal) => Promise<void>;
  /** 页面里单独弹出来的窗口（不是叠在播放器画面上）：跟着工作台风格走，带上各风格给弹窗的那套样式 */
  dialog?: boolean;
};

function StudyArticle({ result, onSeek }: { result: VideoAnalysisResult; onSeek?: Props["onSeek"] }) {
  const root = useRef<HTMLElement>(null);
  const article = result.article!;
  const sections: { title: string; text: string; startMs?: number; figure?: string }[] = [{ title: "视频核心观点", text: article.overview },
    ...result.entries.map((entry, i) => ({ title: `${i + 1}. ${entry.title}`, text: entry.text, startMs: entry.startMs, figure: entry.figure })),
    { title: "AI 总结", text: article.summary }];
  return <article className="rv-study-article" ref={root}>
    <h1>{article.title}</h1>
    <details><summary>目录</summary><nav aria-label="笔记目录">{sections.map((section, i) =>
      <button key={i} onClick={() => root.current?.querySelector(`[data-chapter="${i}"]`)?.scrollIntoView({ block: "start" })}>{section.title}</button>)}</nav></details>
    {sections.map((section, i) => <section key={i} data-chapter={i}>
      <h2>{section.title}</h2>
      {onSeek && section.startMs != null && <button className="rv-analysis-time" onClick={() => onSeek(section.startMs!)}>查看原片 {timestamp(section.startMs)}</button>}
      {section.figure && <img className="rv-study-figure" src={section.figure} alt={`「${section.title}」的原片截图`} />}
      <Markdown compact text={section.text} />
    </section>)}
  </article>;
}

export function VideoAnalysisDialog(props: Omit<Props, "notify">) {
  const [message, setMessage] = useState("");
  return <Modal transparent animationType="fade" visible onRequestClose={props.onClose}>
    <div className="rv-backdrop rv-library-analysis" role="dialog" aria-modal="true" aria-label="视频解析"
      onClick={event => { if (event.target === event.currentTarget) props.onClose(); }}>
      <VideoAnalysisPanel {...props} dialog notify={setMessage} />
      {message && <p className="rv-toast" role="status">{message}</p>}
    </div>
  </Modal>;
}

const batchStatus: Record<VideoAnalysisBatchItem["status"], string> = { waiting: "排队中", running: "解析中", completed: "已完成", failed: "没成功", cancelled: "已停止" };

/**
 * 批量解析：勾选的视频交给采集器排队，一条做完再做下一条；这个窗口只是看进度的，关掉也接着跑。
 * items 是刚勾选的视频；空的就是回来看正在跑（或刚跑完）的那一批。
 */
export function VideoAnalysisBatchDialog({ connection, accountId, items, onClose, onRunning, onStarted }: {
  connection: ExploreConnection; accountId?: string | null; items: Pick<VideoAnalysisBatchItem, "videoId" | "title">[];
  onClose: () => void; onRunning: (running: boolean) => void; onStarted: () => void;
}) {
  const [kind, setKind] = useState<RunnableKind>("notes");
  const [engine, setEngine] = useState<VideoAnalysisEngine>("qwen");
  const [includeFrames, setIncludeFrames] = useState(false);
  const [config] = useState(() => loadAssistantConfig());
  const [videoModel] = useState(() => resolveVideoModel(loadVideoModelConfig(), config));
  // undefined 是还没读到
  const [batch, setBatch] = useState<VideoAnalysisBatch | null>();
  const [started, setStarted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const failure = useRef({ stage: "status", code: "unknown" });
  const batchTrace = useRef<FeedbackTrace | undefined>(undefined);
  const [revision, refresh] = useState(0);
  const [viewing, view] = useState<VideoAnalysisBatchItem | null>(null);
  const [summaryOpen, openSummary] = useState(false);
  const [citation, setCitation] = useState<CollectionSummarySource | null>(null);
  const running = batch?.status === "running";
  // 有一批在跑就先看它；没在跑、手里又有刚勾选的，才是开新的一批
  const setup = batch !== undefined && (!batch || batch.status === "done") && !started && items.length > 0;
  const rows = batch?.items ?? [];
  const count = (status: VideoAnalysisBatchItem["status"]) => rows.filter(item => item.status === status).length;
  const unfinished = count("failed") + count("cancelled");

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await videoAnalysisBatch(connection, null, controller.signal, accountId);
        if (controller.signal.aborted) return;
        setBatch(next); onRunning(Boolean(next && next.status !== "done"));
        batchTrace.current?.mark("status");
        if (next?.status === "running") timer = setTimeout(poll, 1000);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setBatch(current => current ?? null);
        failure.current = { stage: "status", code: failureCode(cause) };
        setError(cause instanceof Error ? cause.message : "读取批量解析的进度失败。");
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [connection.baseUrl, connection.token, accountId, revision]);

  async function act(action: Parameters<typeof videoAnalysisBatch>[1]) {
    batchTrace.current = new FeedbackTrace("request").set({ engine, frames: includeFrames ? "on" : "off", runtime: config.runtime });
    setBusy(true); setError("");
    try {
      setBatch(await videoAnalysisBatch(connection, action, undefined, accountId, batch?.credentialsRequired));
      if (!started) onStarted();
      setStarted(true);
      refresh(v => v + 1);
    } catch (cause) {
      failure.current = { stage: "request", code: failureCode(cause) };
      setError(cause instanceof Error ? cause.message : "批量解析请求失败，请重试。");
    } finally { setBusy(false); }
  }

  async function exportZip() {
    batchTrace.current = new FeedbackTrace("archive");
    setBusy(true); setError("");
    try { downloadAnalysisFile(await exportVideoAnalysisBatch(connection, undefined, accountId), "收藏夹解析结果.zip"); }
    catch (cause) {
      failure.current = { stage: "archive", code: failureCode(cause) };
      setError(cause instanceof Error ? cause.message : "无法导出收藏夹解析结果。");
    }
    finally { setBusy(false); }
  }

  if (citation) return <VideoAnalysisDialog connection={connection} accountId={accountId} videoId={citation.recordId}
    title={citation.title} mediaType={citation.mediaType} initialResultKey={citation.resultKey} onClose={() => setCitation(null)} />;
  if (viewing) return <VideoAnalysisDialog connection={connection} accountId={accountId} videoId={viewing.videoId}
    title={viewing.title || `视频 ${viewing.videoId}`} mediaType={viewing.mediaType} initialResultKey={viewing.resultKey} onClose={() => view(null)} />;
  return <Modal transparent animationType="fade" visible onRequestClose={onClose}>
    <div className="rv-backdrop rv-library-analysis" role="dialog" aria-modal="true" aria-label="批量解析"
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="rv-analysis" data-analysis-batch data-ws="w-dialog" aria-label="批量解析" onKeyDown={event => {
        event.stopPropagation(); if (event.key === "Escape") onClose();
      }}>
        <header className="rv-analysis-header"><div><strong>批量解析</strong>
          <small>{setup ? `已选 ${items.length} 条视频` : rows.length ? `${savedKindLabel(batch!.kind)} · 已完成 ${count("completed")} / ${rows.length}${count("failed") ? `，${count("failed")} 条没成功` : ""}` : ""}</small></div>
          <button className="rv-icon-button" aria-label="关闭批量解析" onClick={onClose}><X size={18} /></button>
        </header>
        {summaryOpen && batch ? <div className="rv-analysis-result">
          <button className="rv-text-button" onClick={() => openSummary(false)}>返回队列</button>
          <CollectionSummaryReader connection={connection} accountId={accountId} batchId={batch.id} onOpenSource={setCitation} inset />
        </div> : setup ? <div className="rv-analysis-options">
          <label><span>输出</span><select value={kind} disabled={busy} onChange={e => setKind(e.target.value as RunnableKind)}>
            {Object.entries(kinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label><span>转写</span><select value={engine} disabled={busy} onChange={e => setEngine(e.target.value as VideoAnalysisEngine)}>
            {Object.entries(engines).filter(([id]) => id !== "local" || kind === "transcript").map(([id, label]) => <option key={id} value={id}>{label}{id === "local" ? "（本机）" : "在线（免登录）"}</option>)}</select></label>
          {kind === "notes" && <label className="rv-analysis-check"><input type="checkbox" checked={includeFrames} disabled={busy}
            onChange={e => setIncludeFrames(e.target.checked)} /><span>结合画面</span></label>}
          <p className="rv-analysis-disclosure">{needs(kind, kind === "script" || (kind === "notes" && includeFrames), modelName(config), videoModel?.model, engine)}
            整批都按这一种做，排队一条一条来，做过的直接算完成。开始后可以关掉这个窗口接着用，回来点「解析进度」看。</p>
          <div className="rv-analysis-actions">
            <button className="rv-button rv-analysis-start" disabled={busy} onClick={() => void act({ ...analysisRequest(kind, engine, includeFrames, config, videoModel), items })}>开始解析（{items.length} 条）</button>
          </div>
        </div> : batch === undefined ? <p className="rv-analysis-status" role="status"><span className="rv-spinner-small" />正在读取进度</p>
          : !rows.length ? <p className="rv-analysis-status" role="status">现在没有在跑的批量解析。在内容库点「批量解析」勾选视频就能开一批。</p>
          : <>
            <div className="rv-analysis-options">
              <p className="rv-analysis-disclosure rv-analysis-batch-note">{running ? "队列正在解析，关掉窗口后继续。" : batch?.status === "paused"
                ? "批量解析已暂停。" : "已完成的结果存在各条视频自己名下。"}</p>
              <div className="rv-analysis-actions">
                {running ? <button className="rv-button rv-analysis-stop" disabled={busy} onClick={() => void act("pause")}><Square size={13} />暂停队列</button>
                  : batch?.status === "paused" ? <button className="rv-button rv-analysis-start" disabled={busy} onClick={() => void act("resume")}>继续解析</button>
                    : unfinished > 0 && !batch?.archived && <button className="rv-button rv-analysis-start" disabled={busy} onClick={() => void act({ retry: true })}>重试未完成项</button>}
                {(running || batch?.status === "paused") && <button className="rv-text-button" disabled={busy} onClick={() => void act("stop")}>取消整批</button>}
                {batch?.summary?.key && <button className="rv-text-button" onClick={() => openSummary(true)}>查看主题综述</button>}
                {batch?.status === "done" && count("completed") > 0 && <button className="rv-text-button" disabled={busy} onClick={() => void exportZip()}><Download size={13} />导出 Markdown ZIP</button>}
              </div>
            </div>
            <div className="rv-analysis-result"><ol className="rv-analysis-entries rv-analysis-batch">{rows.map(item =>
              <li key={item.videoId} data-status={item.status}><span>{batchStatus[item.status]}</span>
                <div><strong>{item.title || `视频 ${item.videoId}`}</strong>{item.message && <p>{item.message}</p>}</div>
                {item.status === "completed" ? <button className="rv-text-button" onClick={() => view(item)}>查看</button>
                  : !batch?.archived && item.mediaType !== "image" && (item.status === "failed" || item.status === "cancelled") &&
                    <button className="rv-text-button" disabled={busy} onClick={() => void act({ retry: item.videoId })}>重试</button>}
              </li>)}</ol></div>
          </>}
        {error && <p className="rv-analysis-error" role="alert">{error}</p>}
        {(error || (!setup && !running && count("failed") > 0)) && <FeedbackLink operation="batchAnalysis" mode={batch?.kind}
          trace={batchTrace.current} facts={{ total: rows.length, completed: count("completed"), failedCount: count("failed") }}
          {...(error && failure.current)} cause={error || rows.find(item => item.status === "failed")?.message} />}
      </section>
    </div>
  </Modal>;
}

export function bcutFallbackKey(previous: VideoAnalysisJob | null, job: VideoAnalysisJob | null) {
  if (previous?.engine === "qwen" && job?.engine === "bcut" && previous.id === job.id && previous.resultKey !== job.resultKey) {
    return job.resultKey;
  }
}

export function jobForOptions(job: VideoAnalysisJob | null, kind: VideoAnalysisKind, engine: VideoAnalysisEngine, withFrames: boolean) {
  return job?.kind === kind && job.engine === engine && job.withFrames === withFrames ? job : null;
}

export function VideoAnalysisPanel({ connection, accountId, videoId, title, mediaType, onSeek, onClose, notify, initialNotes, initialResultKey, dialog, prepareSource }: Props) {
  const assistantNotes = Boolean(initialNotes);
  const [kind, setKind] = useState<RunnableKind>(assistantNotes ? "notes" : "script");
  const [engine, setEngine] = useState<VideoAnalysisEngine>("qwen");
  const [includeFrames, setIncludeFrames] = useState(false);
  const [config] = useState(() => loadAssistantConfig());
  const [videoModel] = useState(() => resolveVideoModel(loadVideoModelConfig(), config));
  const [state, setState] = useState<VideoAnalysisResponse>({ job: null, results: [] });
  const [selectedKey, selectKey] = useState(initialResultKey ?? initialNotes?.key ?? "");
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const failure = useRef({ stage: "status", code: "unknown" });
  const analysisTrace = useRef<FeedbackTrace | undefined>(undefined);
  const [revision, refresh] = useState(0);
  const firstRead = useRef(true);
  const previousJob = useRef<VideoAnalysisJob | null>(null);
  const read = useRef<AbortController | null>(null);
  const action = useRef<AbortController | null>(null);
  const job = state.job;
  const withFrames = kind === "script" || (kind === "notes" && includeFrames);
  const running = job?.status === "running";
  const historical = state.results.find(r => r.key === selectedKey && (r.engine === "cloud" || r.kind === "ocr"));
  const matches = historical || mediaType === "image" ? state.results.filter(r => r.kind === (historical?.kind ?? "ocr"))
    : state.results.filter(r => r.kind === kind && r.engine === engine && r.withFrames === withFrames);
  const result = selectedKey
    ? matches.find(r => r.key === selectedKey) ?? (assistantNotes ? undefined : matches[0])
    : matches[0];
  const selectedJob = jobForOptions(job, kind, engine, withFrames);
  const failed = selectedJob?.status === "failed";
  const model = modelName(config);
  const transcriptCached = state.results.some(r => r.kind === "transcript" && r.engine === engine);
  const audioNotice = transcriptCached ? "复用已保存的逐字稿。" : engine === "qwen" ? "有声时将音轨发给 Qwen3-ASR，它用不了时改发必剪。" : "有声时将音轨发给必剪。";

  useEffect(() => {
    const controller = new AbortController();
    read.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await getVideoAnalysis(connection, videoId, controller.signal, accountId);
        if (controller.signal.aborted) return;
        if (firstRead.current) {
          let last: typeof next.job | VideoAnalysisResult | undefined = next.job ?? next.results[0];
          if (initialResultKey) last = next.results.find(r => r.key === initialResultKey);
          else if (initialNotes?.key) last = next.results.find(r => r.kind === "notes" && r.key === initialNotes.key);
          else if (mediaType === "image") last = next.results.find(r => r.kind === "ocr");
          else if (assistantNotes) {
            last = next.job?.kind === "notes" && next.job.status === "running" ? next.job : next.results.find(r => r.kind === "notes");
          }
          if (last) {
            if (last.kind !== "ocr") setKind(last.kind);
            if (last.engine !== "cloud") setEngine(last.engine);
            setIncludeFrames(last.kind === "notes" && last.withFrames);
            selectKey("key" in last ? last.key : last.resultKey ?? "");
          }
          firstRead.current = false;
        }
        if (next.job) analysisTrace.current?.mark(next.job.stage);
        setState(next); setPending(false); setError("");
        if (next.job?.status === "running") timer = setTimeout(poll, 1000);
      } catch (cause) {
        if (!controller.signal.aborted) {
          setPending(false);
          failure.current = { stage: "status", code: failureCode(cause) };
          setError(cause instanceof Error ? cause.message : "读取解析状态失败。");
        }
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [connection.baseUrl, connection.token, accountId, videoId, revision, assistantNotes, initialNotes?.key, initialResultKey, mediaType]);
  useEffect(() => {
    const fallbackKey = bcutFallbackKey(previousJob.current, job);
    previousJob.current = job;
    if (fallbackKey) {
      setEngine("bcut");
      selectKey(fallbackKey);
    }
  }, [job]);
  useEffect(() => () => action.current?.abort(), []);

  async function importCaptions(file: File) {
    if (!accountId || action.current) return;
    analysisTrace.current = new FeedbackTrace("subtitle").set({ fileKiB: kibibytes(file.size), limitKiB: 3072 });
    const controller = new AbortController();
    action.current = controller;
    setPending(true); setError("");
    try {
      if (file.size > 3 * 1024 * 1024) throw new Error("请使用 3 MB 以内的字幕文件。");
      const { count } = await importVideoSubtitles(connection, accountId, videoId, await file.text(), controller.signal);
      notify(`已导入 ${count} 条字幕，在搜索页刷新内容索引后可按大意查找。`);
    } catch (cause) {
      if (!controller.signal.aborted) {
        failure.current = { stage: "subtitle", code: failureCode(cause) };
        setError(cause instanceof Error ? cause.message : "字幕导入失败。");
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
      action.current = null;
    }
  }

  async function submit(operation: "start" | "cancel" | "voice") {
    if (action.current) return;
    read.current?.abort();
    const controller = new AbortController();
    action.current = controller;
    setPending(true); setError("");
    const voice = operation === "voice";
    analysisTrace.current = new FeedbackTrace(operation === "cancel" ? "stop" : "prepare");
    if (voice) { setKind("notes"); setIncludeFrames(false); }
    try {
      if (operation !== "cancel") await prepareSource?.(controller.signal);
      if (operation !== "cancel") analysisTrace.current.mark("request");
      const next = operation === "cancel" ? await cancelVideoAnalysis(connection, videoId, controller.signal, accountId) :
        await startVideoAnalysis(connection, videoId, { ...analysisRequest(voice ? "notes" : kind, engine, !voice && includeFrames, config, videoModel), title }, controller.signal, accountId);
      if (controller.signal.aborted) return;
      setState(next);
      if (next.job) analysisTrace.current.mark(next.job.stage);
      if (operation !== "cancel" && next.job) setEngine(next.job.engine);
      selectKey(next.job?.resultKey ?? "");
      refresh(v => v + 1);
    } catch (cause) {
      if (!controller.signal.aborted) {
        failure.current = { stage: analysisTrace.current.stage ?? "request", code: failureCode(cause) };
        setError(cause instanceof Error ? cause.message : "解析请求失败，请重试。");
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
      action.current = null;
    }
  }
  async function copy() {
    if (!result) return;
    // 配图是整张图片的编码，贴进文字里没法看；要带图用「导出 Markdown」
    try { await navigator.clipboard.writeText(result.markdown.replace(/!\[[^\n]*\]\(data:image\/[^)\s]+\)\n\n/gu, "")); notify("解析结果已复制"); }
    catch { notify("复制失败，请手动选择文本"); }
  }
  function download() {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([result.markdown], { type: "text/markdown;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${(result.article?.title || title || videoId).replace(/[\\/:*?"<>|]/gu, "_").slice(0, 80)}-${savedKindLabel(result.kind)}.md`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  return <section className="rv-analysis" data-analysis-panel data-ws={dialog ? "w-dialog" : undefined} aria-label="视频解析" onKeyDown={event => {
    event.stopPropagation(); if (event.key === "Escape") onClose();
  }}>
    <header className="rv-analysis-header"><div><strong>解析视频</strong><small>{title}</small></div>
      <button className="rv-icon-button" aria-label="关闭视频解析" onClick={onClose}><X size={18} /></button>
    </header>
    {mediaType !== "image" && historical?.kind !== "ocr" && <div className="rv-analysis-options">
      <label><span>输出</span><select value={kind} disabled={pending || running} onChange={e => { setKind(e.target.value as RunnableKind); selectKey(""); setError(""); }}>
        {Object.entries(kinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label><span>转写</span><select value={engine} disabled={pending || running} onChange={e => { setEngine(e.target.value as VideoAnalysisEngine); selectKey(""); setError(""); }}>
        {Object.entries(engines).filter(([id]) => id !== "local" || kind === "transcript").map(([id, label]) => <option key={id} value={id}>{label}{id === "local" ? "（本机）" : "在线（免登录）"}</option>)}</select></label>
      {kind === "notes" && <label className="rv-analysis-check"><input type="checkbox" checked={includeFrames} disabled={pending || running}
        onChange={e => { setIncludeFrames(e.target.checked); if (assistantNotes) selectKey(""); }} /><span>结合画面</span></label>}
      <p className="rv-analysis-disclosure">{needs(kind, withFrames, model, videoModel?.model, engine)}{engine === "local" ? "" : audioNotice}</p>
      {accountId && /^\d+$/u.test(videoId) && !prepareSource && !assistantNotes && <details className="rv-analysis-disclosure">
        <summary>导入本机字幕供搜索</summary>
        <p>选择这条作品的 UTF-8 字幕，重新导入会替换原字幕，保留语音逐字稿。无需开始在线解析。</p>
        <input aria-label="导入 SRT 或 VTT 字幕" type="file" accept=".srt,.vtt" disabled={pending || running} onChange={e => {
          const file = e.target.files?.[0]; e.target.value = "";
          if (file) void importCaptions(file);
        }} />
      </details>}
      <div className="rv-analysis-actions">{running ?
        <button className="rv-button rv-analysis-stop" disabled={pending} onClick={() => void submit("cancel")}><Square size={13} />取消解析</button> :
        <button className="rv-button rv-analysis-start" disabled={pending || (kind === "transcript" && Boolean(result) && !historical)}
          onClick={() => void submit("start")}>{failed ? "重试" : historical ? "按当前设置解析" : result?.kind === "notes" && !result.article ? "生成成篇笔记" : result ? kind === "transcript" ? "已保存逐字稿" : "按当前模型解析" : "开始解析"}</button>}
        {error && <button className="rv-text-button" onClick={() => refresh(v => v + 1)}>刷新状态</button>}
      </div>
    </div>}
    {(running || job?.status === "cancelled") && <p className="rv-analysis-status" role="status">{running && <span className="rv-spinner-small" />}{job?.message}</p>}
    {selectedJob?.note && <p className="rv-analysis-status" role="status">{selectedJob.note}</p>}
    {(error || failed) && <p className="rv-analysis-error" role="alert">{error || job?.message}
      {failed && job?.errorCode === "vision_unsupported" && <button className="rv-text-button" onClick={() => void submit("voice")}>仅按口播生成笔记</button>}</p>}
    {(error || failed) && <FeedbackLink operation="analysis" platform={videoId.startsWith("bilibili:") ? "bilibili" : videoId.startsWith("kuaishou:") ? "kuaishou" : "douyin"}
      trace={analysisTrace.current} facts={{ engine: selectedJob?.engine ?? engine, frames: withFrames ? "on" : "off", runtime: config.runtime, media: mediaType ?? "video" }}
      mode={kind} code={error ? failure.current.code : selectedJob?.errorCode} stage={error ? failure.current.stage : selectedJob?.stage} cause={error || selectedJob?.message} />}
    {initialNotes?.key && selectedKey === initialNotes.key && !pending && !error && !result &&
      <p className="rv-analysis-error" role="alert">找不到这版笔记，请返回后刷新已生成笔记。</p>}
    {result && <div className="rv-analysis-result">
      {matches.length > 1 && <select aria-label="已保存的版本" value={result.key} onChange={e => selectKey(e.target.value)}>
        {matches.map(r => <option key={r.key} value={r.key}>{r.model} · {new Date(r.createdAt).toLocaleString("zh-CN")}</option>)}</select>}
      <div className="rv-analysis-result-head"><span>{savedKindLabel(result.kind)} · {result.model || (result.engine === "cloud" ? "已保存" : engines[result.engine])}{result.kind === "script" && (result.source === "video" ? " · 看整段视频" : " · 看关键帧")}</span>
        <div><button className="rv-text-button" onClick={() => void copy()}><Clipboard size={13} />复制</button><button className="rv-text-button" onClick={download}><Download size={13} />导出 Markdown</button></div></div>
      {result.article ? <StudyArticle result={result} onSeek={onSeek} /> : result.entries.length ? <ol className="rv-analysis-entries">{result.entries.map((entry, i) =>
        <li key={i}>{result.kind !== "ocr" && <button className="rv-analysis-time" disabled={!onSeek} onClick={() => onSeek?.(entry.startMs)}>{timestamp(entry.startMs)}</button>}
          <div>{entry.title && <strong>{entry.title}</strong>}<p>{entry.text}</p></div></li>)}</ol> : <p>未识别到人声。</p>}
    </div>}
  </section>;
}
