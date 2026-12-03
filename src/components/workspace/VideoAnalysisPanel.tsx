import React, { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "react-native";
import { Clipboard, Download, Square, X } from "lucide-react-native";
import { isLocalAiRuntime, loadAssistantConfig, loadVideoModelConfig, resolveVideoModel, type AiRuntime, type AssistantConfig, type VideoModelConfig } from "../../services/assistant";
import { RUNTIME_LABELS } from "./AiRuntimeField";
import { useCloudCredits } from "./CloudCreditsDialog";
import { CollectionSummaryReader, type CollectionSummarySource } from "./CollectionSummaryReader";
import { Markdown } from "./markdownView";
import type { ExploreConnection } from "../../services/explorer";
import { LocalCollectorError } from "../../services/localCollector";
import {
  cancelVideoAnalysis, downloadAnalysisFile, estimateVideoAnalysis, estimateVideoAnalysisBatch, exportVideoAnalysisBatch, getVideoAnalysis, startVideoAnalysis, videoAnalysisBatch,
  type StartVideoAnalysisInput, type VideoAnalysisBatch, type VideoAnalysisBatchItem, type VideoAnalysisBatchInputItem,
  type VideoAnalysisEngine, type VideoAnalysisKind, type VideoAnalysisResponse, type VideoAnalysisResult,
} from "../../services/videoAnalysis";

const kinds = { script: "原片分镜脚本", notes: "学习笔记", transcript: "带时间戳的逐字稿", ocr: "图文九宫格 OCR" };
// 排在前面的是首选：Qwen3-ASR 用不了时采集器自己改用必剪
const engines = { qwen: "Qwen3-ASR", bcut: "必剪", cloud: "云端 ASR" };
const runtimeOptions: Array<{ value: AiRuntime; label: string }> = [
  { value: "cloud", label: "云端精析" }, { value: "api", label: "自配接口" },
  { value: "codex", label: "Codex" }, { value: "claude", label: "Claude" }, { value: "workbuddy", label: "WorkBuddy" },
];
const modelName = (config: AssistantConfig) => config.runtime === "cloud" ? RUNTIME_LABELS.cloud
  : config.model || (isLocalAiRuntime(config.runtime) ? RUNTIME_LABELS[config.runtime] : "尚未设置");
/** 每种输出各自用到什么，单条和批量说的是同一句 */
const needs = (kind: VideoAnalysisKind, withFrames: boolean, model: string, videoModel?: string) =>
  kind === "script" ? model === RUNTIME_LABELS.cloud ? "本机提取关键帧后交给云端视觉模板识别，台词取自语音转文字。"
    : `优先把整段视频交给 ${videoModel ?? model} 拆镜头；它收不了视频时，改${videoModel ? `由 ${model} ` : "为"}逐张识别关键帧。台词取自语音转文字。`
    : kind === "notes" ? `语音转文字后，${withFrames ? "连同关键帧一起" : ""}交给 ${model} 整理；讲到要看画面的地方会配上原片截图。`
      : kind === "ocr" ? "作品链接和抖音登录态留在本机；图文图片在本机下载后只发送给固定 OCR 模板。"
        : "只用语音转文字，不需要 AI 模型。";
/** 发给采集器的一次解析：本机 AI 只带运行时和模型名，分镜另带视频模型 */
const analysisRequest = (kind: VideoAnalysisKind, engine: VideoAnalysisEngine, includeFrames: boolean, config: AssistantConfig,
  videoModel?: VideoModelConfig, source?: Pick<Props, "mediaType" | "platform" | "sourceUrl">): StartVideoAnalysisInput => ({
  kind, engine, withFrames: kind === "script" || (kind === "notes" && includeFrames),
  config: kind === "ocr" ? undefined : config.runtime === "cloud" ? { runtime: "cloud", model: "" }
    : isLocalAiRuntime(config.runtime) ? { runtime: config.runtime, model: config.model } : config,
  ...(source?.mediaType ? { mediaType: source.mediaType } : {}),
  ...(source?.platform ? { platform: source.platform } : {}),
  ...(source?.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
  videoConfig: kind === "script" ? videoModel : undefined,
});
const timestamp = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${Math.floor(ms / 100) % 10}`;
type CreditQuote = Awaited<ReturnType<typeof estimateVideoAnalysis>>;
type QuoteState<T> = { request: T; value?: CreditQuote; error?: string };
type Props = {
  connection: ExploreConnection; accountId?: string | null; videoId: string; title: string; durationSeconds?: number | null;
  mediaType?: "video" | "image"; platform?: "douyin"; sourceUrl?: string;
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

const batchStatus: Record<VideoAnalysisBatchItem["status"], string> = { waiting: "排队中", running: "解析中", completed: "已完成", failed: "没成功", cancelled: "已停止", awaiting_confirmation: "待确认扣点" };
const points = (value: number) => `${value.toFixed(1)} 点`;

function CreditQuoteLine({ quote }: { quote: CreditQuote }) {
  const { open, acceptQuote } = useCloudCredits();
  const balance = quote.balance;
  const trialAvailable = quote.trialAvailable === true;
  useEffect(() => {
    if (balance !== null) acceptQuote({ balance, membership: quote.membership, trialAvailable });
  }, [quote, balance, trialAvailable, acceptQuote]);
  const shortfall = balance == null ? 0 : Math.max(0, quote.totalPoints - balance);
  return <div className="rv-analysis-disclosure rv-analysis-credit-quote" data-shortfall={shortfall > 0}>
    <span>预估 {points(quote.totalPoints)}{balance == null ? "" : ` · 余额 ${points(balance)}`}
      {balance == null ? "" : shortfall ? ` · 还差 ${points(shortfall)}` : ` · 完成后预计剩余 ${points(balance - quote.totalPoints)}`}</span>
    {shortfall > 0 && <button className="rv-text-button" onClick={() => open({ needed: quote.totalPoints, balance: balance!, returnLabel: "返回继续解析" })}>
      {trialAvailable ? "免费领取 20 点" : "补充额度 / 兑换卡密"}
    </button>}
  </div>;
}

/**
 * 批量解析由采集器执行，关闭窗口后仍会继续。
 * items 是刚勾选的视频；空的就是回来看正在跑（或刚跑完）的那一批。
 */
export function VideoAnalysisBatchDialog({ connection, accountId, items, pendingCount, onClose, onRunning, onStarted }: {
  connection: ExploreConnection; accountId?: string | null; items: VideoAnalysisBatchInputItem[]; pendingCount?: number;
  onClose: () => void; onRunning: (running: boolean) => void; onStarted: () => void;
}) {
  const [kind, setKind] = useState<VideoAnalysisKind>("notes");
  const [engine, setEngine] = useState<VideoAnalysisEngine>("qwen");
  const [includeFrames, setIncludeFrames] = useState(false);
  const [includeSummary, setIncludeSummary] = useState(false);
  const [baseConfig] = useState(() => loadAssistantConfig());
  const [runtime, setRuntime] = useState<AiRuntime>(baseConfig.runtime ?? "api");
  const [savedVideoModel] = useState(() => loadVideoModelConfig());
  const config = useMemo(() => ({ ...baseConfig, runtime }), [baseConfig, runtime]);
  const videoModel = resolveVideoModel(savedVideoModel, config);
  // undefined 是还没读到
  const [batch, setBatch] = useState<VideoAnalysisBatch | null>();
  const [started, setStarted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recoveryRequired, setRecoveryRequired] = useState(false);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [viewing, view] = useState<VideoAnalysisBatchItem | null>(null);
  const [summaryId, openSummary] = useState<string | null>(null);
  const [citation, setCitation] = useState<CollectionSummarySource | null>(null);
  const { revision: creditRevision, refresh: refreshBalance } = useCloudCredits();
  const running = batch?.status === "running";
  const currentBatchId = batch?.id;
  // 有一批在跑就先看它；没在跑、手里又有刚勾选的，才是开新的一批
  const setup = !recoveryRequired && batch !== undefined && (!batch || batch.status === "done") && !started && items.length > 0;
  const rows = batch?.items ?? [];
  const imageOnly = items.length > 0 && items.every(item => item.mediaType === "image");
  const usesCloud = includeSummary || engine === "cloud" || (runtime === "cloud" && kind !== "transcript") || items.some(item => item.mediaType === "image");
  const batchRequest = useMemo(() => {
    const request = imageOnly ? { kind: "transcript" as const, engine: "bcut" as const, withFrames: false }
      : analysisRequest(kind, engine, includeFrames, config, resolveVideoModel(savedVideoModel, config));
    return { ...request, items, includeSummary };
  }, [kind, engine, includeFrames, config, savedVideoModel, items, includeSummary, imageOnly, connection.baseUrl, connection.token, accountId, revision, creditRevision]);
  const [quoted, setQuoted] = useState<QuoteState<typeof batchRequest> | null>(null);
  const creditEstimate = quoted?.request === batchRequest ? quoted.value : undefined;
  const creditError = quoted?.request === batchRequest ? quoted.error : undefined;
  const count = (status: VideoAnalysisBatchItem["status"]) => rows.filter(item => item.status === status).length;
  const unfinished = count("failed") + count("cancelled");
  const partialSummary = unfinished > 0 || batch?.summary?.status === "waiting";

  useEffect(() => {
    if (!setup || !usesCloud) return;
    const controller = new AbortController();
    void estimateVideoAnalysisBatch(connection, batchRequest, controller.signal, accountId)
      .then(value => { if (!controller.signal.aborted) setQuoted({ request: batchRequest, value }); })
      .catch(error => { if (!controller.signal.aborted) setQuoted({ request: batchRequest, error: error instanceof Error ? error.message : "无法估算本批积分。" }); });
    return () => controller.abort();
  }, [setup, usesCloud, connection.baseUrl, connection.token, accountId, batchRequest]);

  const cannotCoverBatch = creditEstimate?.balance != null && creditEstimate.totalPoints > creditEstimate.balance;
  const partialBatchCount = creditEstimate?.affordableCount ?? 0;
  const revisedQuote = batch?.status === "awaiting_confirmation" ? batch.quote : null;
  const lastCreditRevision = useRef(creditRevision);

  useEffect(() => {
    if (lastCreditRevision.current === creditRevision) return;
    lastCreditRevision.current = creditRevision;
    if (batch?.status === "awaiting_confirmation") void act("resume");
  }, [creditRevision, batch?.status]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await videoAnalysisBatch(connection, null, controller.signal, accountId);
        if (controller.signal.aborted) return;
        setRecoveryRequired(false); setBatch(next); onRunning(Boolean(next && next.status !== "done"));
        if (next?.status === "running") timer = setTimeout(poll, 1000);
        else if (next && (next.chargedPoints || next.refundedPoints)) void refreshBalance();
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof LocalCollectorError && cause.code === "batch_recovery_required") setRecoveryRequired(true);
        setBatch(current => current ?? null);
        setError(cause instanceof Error ? cause.message : "读取批量解析的进度失败。");
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [connection.baseUrl, connection.token, accountId, revision]);

  async function act(action: Parameters<typeof videoAnalysisBatch>[1]) {
    setBusy(true); setError("");
    try {
      const next = await videoAnalysisBatch(connection, action, undefined, accountId, batch?.credentialsRequired);
      setBatch(next);
      onRunning(Boolean(next && next.status !== "done"));
      if (!started) onStarted();
      setStarted(true);
      refresh(v => v + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "批量解析请求失败，请重试。");
    } finally { setBusy(false); }
  }

  function confirmBatchQuote(quote: CreditQuote, count: number) {
    void act({ resume: true, confirmedPoints: { items: quote.items, summaryPoints: quote.summaryPoints, count } });
  }

  async function exportZip() {
    setBusy(true); setError("");
    try {
      const blob = await exportVideoAnalysisBatch(connection, undefined, accountId, batch?.summary?.status === "completed" ? currentBatchId : undefined);
      downloadAnalysisFile(blob, "收藏夹解析结果.zip");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法导出收藏夹解析结果。");
    } finally { setBusy(false); }
  }

  if (viewing) return <VideoAnalysisDialog connection={connection} accountId={accountId} videoId={viewing.videoId} title={viewing.title || `视频 ${viewing.videoId}`}
    durationSeconds={viewing.durationSeconds} mediaType={viewing.mediaType} platform={viewing.platform} sourceUrl={viewing.sourceUrl} onClose={() => view(null)} />;
  return <><Modal transparent animationType="fade" visible onRequestClose={onClose}>
    <div className="rv-backdrop rv-library-analysis" role="dialog" aria-modal="true" aria-label="批量解析"
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="rv-analysis" data-analysis-batch data-ws="w-dialog" aria-label="批量解析" onKeyDown={event => {
        event.stopPropagation(); if (event.key === "Escape") onClose();
      }}>
        <header className="rv-analysis-header"><div><strong>批量解析</strong>
          <small>{setup ? pendingCount == null ? `已选 ${items.length} 条内容`
            : `共待消化 ${pendingCount} 条 · 本批 ${items.length} 条 · 本批后剩余 ${pendingCount - items.length} 条`
            : rows.length ? `${kinds[batch!.kind]} · 已完成 ${count("completed")} / ${rows.length}${count("failed") ? `，${count("failed")} 条没成功` : ""}` : ""}</small></div>
          <button className="rv-icon-button" aria-label="关闭批量解析" onClick={onClose}><X size={18} /></button>
        </header>
        {summaryId ? <div className="rv-analysis-result">
          <div className="rv-analysis-result-head"><span>收藏夹主题综述</span>
            <button className="rv-text-button" onClick={() => openSummary(null)}>返回队列</button></div>
          <CollectionSummaryReader connection={connection} accountId={accountId} batchId={summaryId} onOpenSource={setCitation} inset />
        </div> : setup ? <div className="rv-analysis-options">
          <label><span>运行时</span><select value={runtime} disabled={busy || imageOnly} onChange={e => setRuntime(e.target.value as AiRuntime)}>
            {runtimeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          {imageOnly ? <p className="rv-analysis-disclosure">输出 图文九宫格 OCR · 云端固定模板</p> : <>
            <label><span>输出</span><select value={kind} disabled={busy} onChange={e => setKind(e.target.value as VideoAnalysisKind)}>
              {Object.entries(kinds).filter(([id]) => id !== "ocr").map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            <label><span>转写</span><select value={engine} disabled={busy} onChange={e => setEngine(e.target.value as VideoAnalysisEngine)}>
              {Object.entries(engines).map(([id, label]) => <option key={id} value={id}>{label}在线（免登录）</option>)}</select></label>
          </>}
          {!imageOnly && kind === "notes" && <label className="rv-analysis-check"><input type="checkbox" checked={includeFrames} disabled={busy}
            onChange={e => setIncludeFrames(e.target.checked)} /><span>结合画面</span></label>}
          {usesCloud ? creditEstimate ? <CreditQuoteLine quote={creditEstimate} />
            : <p className="rv-analysis-disclosure">{creditError || "正在估算扣点。"}</p> : null}
          <label className="rv-analysis-check"><input type="checkbox" checked={includeSummary} disabled={busy}
            onChange={e => setIncludeSummary(e.target.checked)} /><span>{creditEstimate?.membership ? "生成收藏夹主题综述（会员包含）" : "生成收藏夹主题综述（积分用户 2.0 点/夹）"}</span></label>
          <p className="rv-analysis-disclosure">{imageOnly ? "图文图片在本机下载后只发送给固定 OCR 模板。" : needs(kind, kind === "script" || (kind === "notes" && includeFrames), modelName(config), videoModel?.model)}
            做过的作品会跳过。关掉窗口后队列继续运行，可通过「解析进度」查看。</p>
          <div className="rv-analysis-actions">
            <button className="rv-button rv-analysis-start" disabled={busy || cannotCoverBatch || (usesCloud && !creditEstimate)}
              onClick={() => void act({ ...batchRequest, confirmedPoints: creditEstimate })}>开始解析（{items.length} 条）</button>
            {cannotCoverBatch && partialBatchCount > 0 ? <button className="rv-text-button" disabled={busy}
              onClick={() => {
                const coveredIds = new Set(creditEstimate?.items.slice(0, partialBatchCount).map(item => item.videoId));
                void act({ ...batchRequest, confirmedPoints: creditEstimate, items: items.filter(item => coveredIds.has(item.videoId)) });
              }}>
              仅消化余额可覆盖的前 {partialBatchCount} 条
            </button> : null}
            {cannotCoverBatch && !items.some(item => item.mediaType === "image") ? <button className="rv-text-button" disabled={busy}
              onClick={() => { setRuntime("api"); setEngine("qwen"); setIncludeSummary(false); }}>切回自配接口免费解析</button> : null}
          </div>
        </div> : batch === undefined ? <p className="rv-analysis-status" role="status"><span className="rv-spinner-small" />正在读取进度</p>
          : !rows.length ? <p className="rv-analysis-status" role="status">现在没有在跑的批量解析。在内容库点「批量解析」勾选视频就能开一批。</p>
          : <>
            <div className="rv-analysis-options">
              <p className="rv-analysis-disclosure rv-analysis-batch-note">{running ? "队列正在解析，关掉窗口后继续运行。"
                : batch?.status === "awaiting_confirmation" ? "本机报价已更新，请确认剩余费用后继续。"
                  : batch?.status === "paused" ? "队列已暂停，已完成项会跳过，可随时继续。" : "这一批做完了，结果存在各条视频自己名下。"}</p>
              <div className="rv-analysis-batch-progress">
                <progress aria-label="批量解析进度" max={rows.length} value={rows.length - count("waiting") - count("running") - count("awaiting_confirmation")} />
                <span>{batch?.concurrency === 3 && batch.membership ? `${batch.membership === "monthly" ? "月卡" : "年卡"}并发提速 3×` : "标准逐条排队"}</span>
              </div>
              {batch?.chargedPoints !== undefined && <p className="rv-analysis-disclosure rv-analysis-ledger" aria-label="批次对账">
                实扣 {points(batch.chargedPoints)} · 已退 {points(batch.refundedPoints ?? 0)} · 缓存跳过 {batch.skippedCount ?? 0} 条
              </p>}
              {revisedQuote ? <CreditQuoteLine quote={revisedQuote} /> : null}
              {batch?.summary?.status === "running" ? <p className="rv-analysis-status" role="status">正在生成收藏夹主题综述…</p> : null}
              {batch?.summary?.status === "waiting" ? <p className="rv-analysis-status" role="status">{batch.summary.message}</p> : null}
              {batch?.summary?.status === "failed" ? <p className="rv-analysis-error" role="alert">主题综述没生成：{batch.summary.message}</p> : null}
              {batch?.status === "done" && (batch.summary?.status === "waiting" || batch.summary?.status === "failed") ?
                <button className="rv-text-button" disabled={busy} onClick={() => void act({ retrySummary: true, allowPartialSummary: partialSummary })}>
                  {partialSummary ? "仅汇总已有内容" : "重试主题综述"}
                </button> : null}
              <div className="rv-analysis-actions">
                {batch?.status === "awaiting_confirmation" ? (revisedQuote && revisedQuote.totalPoints <= (revisedQuote.balance ?? Infinity)
                  ? <button className="rv-button rv-analysis-start" disabled={busy} onClick={() => confirmBatchQuote(revisedQuote, revisedQuote.items.length)}>确认新报价并继续</button>
                  : <>
                    {revisedQuote && revisedQuote.affordableCount > 0 ? <button className="rv-button rv-analysis-start" disabled={busy} onClick={() => confirmBatchQuote(revisedQuote, revisedQuote.affordableCount)}>
                      仅消化余额可覆盖的前 {revisedQuote.affordableCount} 条
                    </button> : null}
                    <button className="rv-text-button" disabled={busy} onClick={() => void act("resume")}>刷新剩余报价</button>
                  </>) : running ? <button className="rv-button rv-analysis-stop" disabled={busy} onClick={() => void act("pause")}><Square size={13} />暂停队列</button>
                  : batch?.status === "paused" ? <button className="rv-button rv-analysis-start" disabled={busy} onClick={() => void act("resume")}>恢复继续消化</button>
                    : unfinished > 0 && <button className="rv-button rv-analysis-start" disabled={busy} onClick={() => void act({ retry: true })}>重试没成的（{unfinished} 条）</button>}
                {(running || batch?.status === "paused" || batch?.status === "awaiting_confirmation") ? <button className="rv-text-button" disabled={busy} onClick={() => void act("stop")}>取消整批</button> : null}
                {batch?.status === "done" && batch.summary?.status === "completed" ? <button className="rv-text-button" disabled={busy} onClick={() => openSummary(batch.id)}>查看主题综述</button> : null}
                {batch?.status === "done" ? <button className="rv-text-button" disabled={busy} onClick={() => void exportZip()}><Download size={13} />整夹 Markdown ZIP 导出</button> : null}
              </div>
            </div>
            <div className="rv-analysis-result"><ol className="rv-analysis-entries rv-analysis-batch">{rows.map(item =>
              <li key={item.videoId} data-status={item.status}><span>{batchStatus[item.status]}</span>
                <div><strong>{item.title || `视频 ${item.videoId}`}</strong>{item.message && <p>{item.message}</p>}
                  {item.skipped && <p>已复用本机解析</p>}
                  {item.status === "failed" && <p>{item.billingPending ? "积分仍在对账" : item.refundedPoints !== undefined && `已自动退回 ${points(item.refundedPoints)}`}</p>}
                </div>
                {item.status === "completed" ? <button className="rv-text-button" onClick={() => view(item)}>查看</button>
                  : (item.status === "failed" || item.status === "cancelled") && <button className="rv-text-button" disabled={busy} onClick={() => void act({ retry: item.videoId })}>重试</button>}
              </li>)}</ol></div>
          </>}
        {error && <p className="rv-analysis-error" role="alert">{error}</p>}
      </section>
    </div>
  </Modal>
    {citation && <VideoAnalysisDialog key={`${citation.recordId}-${citation.resultKey}`} connection={connection} accountId={accountId}
      videoId={citation.recordId} title={citation.title} mediaType={citation.mediaType} platform={citation.platform} sourceUrl={citation.sourceUrl}
      initialResultKey={citation.resultKey} onClose={() => setCitation(null)} />}
  </>;
}

export function VideoAnalysisPanel({ connection, accountId, videoId, title, durationSeconds, mediaType, platform, sourceUrl, onSeek, onClose, notify, initialNotes, initialResultKey, dialog, prepareSource }: Props) {
  const assistantNotes = Boolean(initialNotes);
  const imageOnly = mediaType === "image";
  const [kind, setKind] = useState<VideoAnalysisKind>(mediaType === "image" ? "ocr" : assistantNotes ? "notes" : "script");
  const [engine, setEngine] = useState<VideoAnalysisEngine>(mediaType === "image" ? "cloud" : "qwen");
  const [includeFrames, setIncludeFrames] = useState(false);
  const [baseConfig] = useState(() => loadAssistantConfig());
  const [runtime, setRuntime] = useState<AiRuntime>(baseConfig.runtime ?? "api");
  const config = runtime === baseConfig.runtime ? baseConfig : { ...baseConfig, runtime };
  const [savedVideoModel] = useState(() => loadVideoModelConfig());
  const videoModel = resolveVideoModel(savedVideoModel, config);
  const [state, setState] = useState<VideoAnalysisResponse>({ job: null, results: [] });
  const [selectedKey, selectKey] = useState(initialNotes?.key ?? "");
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [quoted, setQuoted] = useState<QuoteState<StartVideoAnalysisInput> | null>(null);
  const { revision: creditRevision, refresh: refreshBalance } = useCloudCredits();
  const firstRead = useRef(true);
  const read = useRef<AbortController | null>(null);
  const action = useRef<AbortController | null>(null);
  const job = state.job;
  const withFrames = kind === "script" || (kind === "notes" && includeFrames);
  const running = job?.status === "running";
  const matches = state.results.filter(r => r.kind === kind && r.engine === engine && r.withFrames === withFrames);
  const result = selectedKey
    ? matches.find(r => r.key === selectedKey) ?? (assistantNotes ? undefined : matches[0])
    : matches[0];
  const failed = job?.status === "failed" && job.kind === kind && job.engine === engine && job.withFrames === withFrames;
  const needsConfirmation = job?.status === "awaiting_confirmation" && job.kind === kind && job.engine === engine && job.withFrames === withFrames;
  const model = modelName(config);
  const transcriptCached = state.results.some(r => r.kind === "transcript" && r.engine === engine);
  const audioNotice = kind === "ocr" ? "" : transcriptCached ? "复用已保存的逐字稿。" : engine === "cloud" ? "有声时将本地音轨发给云端 ASR。"
    : engine === "qwen" ? "有声时将音轨发给 Qwen3-ASR，它用不了时改发必剪。" : "有声时将音轨发给必剪。";
  const mayUseCloud = kind === "ocr" || engine === "cloud" || (kind !== "transcript" && runtime === "cloud");
  const request = useMemo(() => {
    const selectedConfig = runtime === baseConfig.runtime ? baseConfig : { ...baseConfig, runtime };
    return { ...analysisRequest(kind, engine, includeFrames, selectedConfig, resolveVideoModel(savedVideoModel, selectedConfig),
      { mediaType, platform, sourceUrl }), title, durationSeconds: state.durationSeconds ?? durationSeconds };
  }, [kind, engine, includeFrames, runtime, baseConfig, savedVideoModel, mediaType, platform, sourceUrl, title,
    state.durationSeconds, durationSeconds, job?.status, revision, creditRevision, connection.baseUrl, connection.token, videoId, accountId]);
  const creditEstimate = quoted?.request === request ? quoted.value : undefined;
  const creditError = quoted?.request === request ? quoted.error : undefined;
  const cannotCoverSingle = creditEstimate?.affordableCount === 0;
  const needsQuote = mayUseCloud && !creditEstimate;

  useEffect(() => {
    if (!mayUseCloud || running) return;
    const controller = new AbortController();
    void estimateVideoAnalysis(connection, videoId, request, controller.signal, accountId)
      .then(value => { if (!controller.signal.aborted) setQuoted({ request, value }); })
      .catch(cause => { if (!controller.signal.aborted) setQuoted({ request, error: cause instanceof Error ? cause.message : "无法预估云端积分。" }); });
    return () => controller.abort();
  }, [connection.baseUrl, connection.token, accountId, videoId, request, mayUseCloud, running]);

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
          if (initialResultKey) last = next.results.find(r => r.key === initialResultKey) ?? last;
          else if (initialNotes?.key) last = next.results.find(r => r.kind === "notes" && r.key === initialNotes.key);
          else if (assistantNotes) {
            last = next.job?.kind === "notes" && next.job.status === "running" ? next.job : next.results.find(r => r.kind === "notes");
          }
          if (last) {
            setKind(last.kind); setEngine(last.engine); setIncludeFrames(last.kind === "notes" && last.withFrames);
            selectKey("key" in last ? last.key : last.resultKey ?? "");
          }
          firstRead.current = false;
        } else if (next.job?.note) {
          // 采集器把 Qwen3-ASR 换成了必剪：面板跟着切过去，才对得上它存下的结果
          setEngine(next.job.engine); selectKey(next.job.resultKey ?? "");
        }
        setState(next); setPending(false); setError("");
        if (next.job?.status === "running") timer = setTimeout(poll, 1000);
        else if (next.job?.chargedPoints || next.job?.refundedPoints) void refreshBalance();
      } catch (cause) {
        if (!controller.signal.aborted) {
          setPending(false);
          setError(cause instanceof Error ? cause.message : "读取解析状态失败。");
        }
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [connection.baseUrl, connection.token, accountId, videoId, revision, assistantNotes, initialNotes?.key, initialResultKey]);
  useEffect(() => () => action.current?.abort(), []);

  async function submit(operation: "start" | "cancel" | "voice") {
    if (action.current || (operation !== "cancel" && (needsQuote || cannotCoverSingle))) return;
    read.current?.abort();
    const controller = new AbortController();
    action.current = controller;
    setPending(true); setError("");
    const voice = operation === "voice";
    if (voice) { setKind("notes"); setIncludeFrames(false); }
    try {
      if (operation !== "cancel") await prepareSource?.(controller.signal);
      const next = operation === "cancel" ? await cancelVideoAnalysis(connection, videoId, controller.signal, accountId) :
        await startVideoAnalysis(connection, videoId, { ...request, confirmedPoints: creditEstimate?.totalPoints,
          ...(voice ? { kind: "notes", withFrames: false } : {}) }, controller.signal, accountId);
      if (controller.signal.aborted) return;
      setState(next); selectKey(next.job?.resultKey ?? "");
      refresh(v => v + 1);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "解析请求失败，请重试。");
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
    downloadAnalysisFile(new Blob([result.markdown], { type: "text/markdown;charset=utf-8" }),
      `${(result.article?.title || title || videoId).replace(/[\\/:*?"<>|]/gu, "_").slice(0, 80)}-${kinds[kind]}.md`);
  }
  return <section className="rv-analysis" data-analysis-panel data-ws={dialog ? "w-dialog" : undefined} aria-label="视频解析" onKeyDown={event => {
    event.stopPropagation(); if (event.key === "Escape") onClose();
  }}>
    <header className="rv-analysis-header"><div><strong>{imageOnly ? "解析图文" : "解析视频"}</strong><small>{title}</small></div>
      <button className="rv-icon-button" aria-label="关闭视频解析" onClick={onClose}><X size={18} /></button>
    </header>
    <div className="rv-analysis-options">
      {imageOnly ? <p className="rv-analysis-disclosure">云端精析 · 图文九宫格 OCR</p> : <>
        <label><span>运行时</span><select value={runtime} disabled={pending || running} onChange={e => { setRuntime(e.target.value as AiRuntime); setError(""); }}>
          {runtimeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <label><span>输出</span><select value={kind} disabled={pending || running} onChange={e => { setKind(e.target.value as VideoAnalysisKind); if (assistantNotes) selectKey(""); setError(""); }}>
          {Object.entries(kinds).filter(([id]) => id !== "ocr").map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label><span>转写</span><select value={engine} disabled={pending || running} onChange={e => { setEngine(e.target.value as VideoAnalysisEngine); if (assistantNotes) selectKey(""); setError(""); }}>
          {Object.entries(engines).map(([id, label]) => <option key={id} value={id}>{label}在线（免登录）</option>)}</select></label>
      </>}
      {!imageOnly && kind === "notes" && <label className="rv-analysis-check"><input type="checkbox" checked={includeFrames} disabled={pending || running}
        onChange={e => { setIncludeFrames(e.target.checked); if (assistantNotes) selectKey(""); }} /><span>结合画面</span></label>}
      {mayUseCloud && !running ? creditEstimate ? <CreditQuoteLine quote={creditEstimate} />
        : <p className="rv-analysis-disclosure">{creditError || "正在估算扣点。"}</p> : null}
      <p className="rv-analysis-disclosure">{imageOnly ? "作品链接和抖音登录态留在本机；图片在本机下载后只发送给固定 OCR 模板。" : `${needs(kind, withFrames, model, videoModel?.model)}${audioNotice}`}</p>
      <div className="rv-analysis-actions">{running ?
        <button className="rv-button rv-analysis-stop" disabled={pending} onClick={() => void submit("cancel")}><Square size={13} />取消解析</button> :
        <button className="rv-button rv-analysis-start" disabled={pending || needsQuote || cannotCoverSingle}
          onClick={() => void submit("start")}>{needsConfirmation ? "确认新报价并开始" : failed ? "重试" : result?.kind === "notes" && !result.article ? "生成成篇笔记" : result ? kind === "transcript" ? "已保存逐字稿" : kind === "ocr" ? "已保存图文 OCR" : "按当前模型解析" : "开始解析"}</button>}
        {cannotCoverSingle && !imageOnly && <button className="rv-text-button" onClick={() => { setRuntime("api"); setEngine("qwen"); }}>切回自配接口免费解析</button>}
        {(error || creditError) && <button className="rv-text-button" onClick={() => refresh(v => v + 1)}>刷新状态</button>}
      </div>
    </div>
    {(running || job?.status === "cancelled" || needsConfirmation) && <p className="rv-analysis-status" role="status">{running && <span className="rv-spinner-small" />}{job?.message}</p>}
    {!running && job?.note && job.kind === kind && job.engine === engine && <p className="rv-analysis-status" role="status">{job.note}</p>}
    {(error || failed) && <p className="rv-analysis-error" role="alert">{error || job?.message}
      {failed && !job.billingPending && (job.refundedPoints ?? 0) > 0 && ` 已自动退回 ${points(job.refundedPoints!)}，本次实扣 ${points(job.chargedPoints ?? 0)}。`}
      {failed && job?.errorCode === "vision_unsupported" && <button className="rv-text-button" onClick={() => {
        if (mayUseCloud) { setKind("notes"); setIncludeFrames(false); }
        else void submit("voice");
      }}>仅按口播生成笔记</button>}</p>}
    {initialNotes?.key && selectedKey === initialNotes.key && !pending && !error && !result &&
      <p className="rv-analysis-error" role="alert">找不到这版笔记，请返回后刷新已生成笔记。</p>}
      {result && <div className="rv-analysis-result">
      {matches.length > 1 && <select aria-label="已保存的版本" value={result.key} onChange={e => selectKey(e.target.value)}>
        {matches.map(r => <option key={r.key} value={r.key}>{r.model} · {new Date(r.createdAt).toLocaleString("zh-CN")}</option>)}</select>}
      <div className="rv-analysis-result-head"><span>{kinds[kind]} · {result.model || engines[engine]}{kind === "script" && (result.source === "video" ? " · 看整段视频" : " · 看关键帧")}</span>
        <div><button className="rv-text-button" onClick={() => void copy()}><Clipboard size={13} />复制</button><button className="rv-text-button" onClick={download}><Download size={13} />导出 Markdown</button></div></div>
      {result.article ? <StudyArticle result={result} onSeek={onSeek} /> : result.entries.length ? <ol className="rv-analysis-entries">{result.entries.map((entry, i) =>
        <li key={i}>{kind === "ocr" ? <div>{entry.title && <strong>{entry.title}</strong>}<p>{entry.text}</p></div> : <><button className="rv-analysis-time" disabled={!onSeek} onClick={() => onSeek?.(entry.startMs)}>{timestamp(entry.startMs)}</button>
          <div>{entry.title && <strong>{entry.title}</strong>}<p>{entry.text}</p></div></>}</li>)}</ol> : <p>未识别到人声。</p>}
    </div>}
  </section>;
}
