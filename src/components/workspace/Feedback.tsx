import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { clearFeedback, endpoint, recentFeedback, rememberFailure, submitFeedback, subscribeFeedback, type Failure, type FeedbackEntry } from "../../services/feedback";
import { operations, platforms, reportRows, symptoms } from "../../services/feedbackSchema";
import { workspaceColors as c, workspaceFonts as font } from "./workspaceTheme";
import type { CollectorStatus } from "../../services/localCollector";

// 只给当前窗口展示原有的提示。报告、剪贴板和本地历史只使用白名单字段。
type Selection = { entry: FeedbackEntry; title?: string; localMessage?: string };
let show: ((selection: Selection | "history") => void) | undefined;
export const openFeedbackHistory = () => show?.("history");
export function reportableAlert(title: string, localMessage: string, failure: Failure, hidden = false) {
  const entry = rememberFailure(failure);
  if (!hidden) show?.({ entry, title, localMessage });
}

export function FeedbackButton({ entry, label = "反馈这次问题" }: { entry: FeedbackEntry; label?: string }) {
  if (typeof document === "undefined") return null;
  return <button type="button" data-testid="feedback-open" style={{ color: c.accent, background: "transparent", border: 0,
    padding: "3px 0", fontFamily: font.body, fontSize: 13, cursor: "pointer", alignSelf: "flex-start", textAlign: "left",
    lineHeight: "19px", whiteSpace: "nowrap", textDecoration: "underline", textUnderlineOffset: 3 }}
    onClick={event => { event.stopPropagation(); show?.({ entry }); }}>{label}</button>;
}

// 只放在错误分支，任务状态多次刷新时不重复记录同一次失败。
export function FeedbackLink({ operation, platform, stage, mode, code, symptom, cause }: Failure) {
  const [entry, setEntry] = useState<FeedbackEntry>();
  const previous = useRef<Failure | null>(null);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const next = { operation, platform, stage, mode, code, symptom, cause };
    const last = previous.current;
    if (last && Object.entries(next).every(([key, value]) => last[key as keyof Failure] === value)) return;
    previous.current = next;
    setEntry(rememberFailure(next));
  }, [operation, platform, stage, mode, code, symptom, cause]);
  return entry ? <FeedbackButton entry={entry} /> : null;
}

// 轮询终态可能在其它页面、窗口隐藏时到达，不抢焦点。只在状态变化时记录。
export function CollectorFailure({ status, connection }: { status: CollectorStatus | null; connection?: FeedbackEntry }) {
  const [dismissed, setDismissed] = useState(false);
  const failed = status?.state === "error" || (status?.state === "partial" && !!status.code);
  const chat = !failed && status?.chat.state === "error";
  const code = chat ? status?.chat.code : status?.code;
  const phase = chat ? "chat_messages" : status?.phase;
  useEffect(() => setDismissed(false), [connection, failed, chat, phase, code]);
  if ((!failed && !chat && !connection) || dismissed) return null;
  return <div role="status" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", padding: "5px 16px",
    color: c.text, background: c.dangerSoft, font: "13px/1.5 " + font.body }}>
    <span>{connection ? "采集器连接失败，请检查连接后重试。" : chat ? "聊天读取中断。" :
      status?.state === "partial" ? "本次记录只读取了一部分。" : "记录读取失败，可在「账号与采集」查看并重试。"}</span>
    {connection ? <FeedbackButton entry={connection} /> :
      <FeedbackLink operation={chat ? "chat" : "sync"} platform="douyin" stage={phase} code={code}
        mode={chat || status?.syncFull == null ? "normal" : status.syncFull ? "full" : "incremental"}
        symptom={status?.state === "partial" ? "partial" : undefined} />}
    <button type="button" onClick={() => setDismissed(true)} aria-label="收起反馈提示" style={{ marginLeft: "auto", color: c.textSecondary, background: "none", cursor: "pointer", border: 0, fontSize: 18 }}>×</button>
  </div>;
}

function Report({ selection }: { selection: Selection }) {
  const { entry, title, localMessage } = selection;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copy, setCopy] = useState("");
  const reports = useSyncExternalStore(subscribeFeedback, recentFeedback);
  const [receipt, setReceipt] = useState("");
  const ticket = reports.find(item => item.key === entry.key)?.ticket ?? entry.ticket ?? receipt;
  const rows = reportRows(entry.report);
  const send = async () => {
    setBusy(true); setError(""); setCopy("");
    try { setReceipt(await submitFeedback(entry)); }
    catch (e) { setError(e instanceof Error ? e.message : "未收到回执，请重试。"); }
    finally { setBusy(false); }
  };
  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(ticket || rows.map(([name, value]) => name + "　" + value).join("\n"));
      setCopy(ticket ? "编号已复制" : "摘要已复制");
    } catch { setCopy("请选中文字手动复制"); }
  };
  return <>
    <h2 id="feedback-heading">{ticket ? "反馈已收到" : title || "反馈这次问题"}</h2>
    {ticket ? <>
      <strong data-testid="feedback-ticket">{ticket}</strong>
      <p>联系开发者时只需提供编号。之后可以在「设置 → 关于 → 最近的问题」里查看。</p>
    </> : <>
      {localMessage && <p className="fb-local">{localMessage}</p>}
      <p>{endpoint ? "以下是要发给开发者的诊断摘要，保留 30 天。" : "此版本暂未连接反馈服务，可复制摘要发给开发者。"}不含账号、登录凭据、聊天记录和原始报错。</p>
    </>}
    <dl>{rows.map(([key, text]) => <React.Fragment key={key}><dt>{key}</dt><dd>{text}</dd></React.Fragment>)}</dl>
    {error && <p role="alert" className="fb-local">{error}</p>}
    <div className="fb-row">
      {!ticket && endpoint && <button type="button" data-testid="feedback-send" className="fb-primary" disabled={busy} onClick={() => void send()}>
        {busy ? "正在发送…" : error ? "重新发送" : "发送脱敏报告"}</button>}
      <button type="button" onClick={() => void copyText()}>{copy || (ticket ? "复制编号" : "复制摘要")}</button>
      <button type="button" onClick={openFeedbackHistory}>最近的问题</button>
    </div>
  </>;
}

function FeedbackHistory() {
  const entries = useSyncExternalStore(subscribeFeedback, recentFeedback);
  return <>
    <h2 id="feedback-heading">最近的问题</h2>
    <p>本机最多保留近 7 天的 30 条摘要。只有点击发送的报告才会上传。</p>
    {!entries.length && <p>暂无问题记录。</p>}
    {entries.map(entry => <button key={entry.key} className="fb-item" onClick={() => show?.({ entry })}>
      <span>{platforms[entry.report.platform]} · {operations[entry.report.operation]} · {symptoms[entry.report.symptom]}</span>
      <small>{new Date(entry.report.occurred).toLocaleString()}　{entry.ticket || "待提交"}</small>
    </button>)}
    {!!entries.length && <button onClick={() => {
      if (window.confirm("清除本机诊断摘要和反馈编号？已提交的报告不受影响。")) clearFeedback();
    }}>清除本机记录</button>}
  </>;
}

export function FeedbackHost() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selection, select] = useState<Selection | "history" | null>(null);
  useEffect(() => {
    show = next => select(current => current && next !== "history" && next.localMessage ? current : next);
    return () => { show = undefined; };
  }, []);
  useEffect(() => {
    if (selection && dialog.current) {
      if (!dialog.current.open) dialog.current.showModal();
      dialog.current.scrollTop = 0;
    }
  }, [selection]);
  if (!selection || typeof document === "undefined") return null;
  return createPortal(<dialog ref={dialog} id="feedback-dialog" aria-labelledby="feedback-heading" onClose={() => select(null)}
    onKeyDown={e => e.stopPropagation()} onKeyUp={e => e.stopPropagation()}>
    <style>{feedbackCss}</style>
    <button className="fb-close" aria-label="关闭反馈" onClick={() => dialog.current?.close()}>×</button>
    {selection === "history" ? <FeedbackHistory /> : <Report key={selection.entry.key} selection={selection} />}
  </dialog>, document.body);
}

const feedbackCss = [
  "#feedback-dialog{color:" + c.text + ";background:" + c.canvas + ";border:1px solid " + c.border +
    ";border-radius:16px;padding:24px;width:min(470px,calc(100vw - 32px));max-height:85vh;box-sizing:border-box;overflow:auto;box-shadow:0 18px 70px #0003;font:14px/1.6 " + font.body + ";overflow-wrap:anywhere;user-select:text}",
  "#feedback-dialog::backdrop{background:rgba(10,14,21,.42)}",
  "#feedback-dialog h2{font:600 19px/1.45 " + font.body + ";margin:0 36px 14px 0}",
  "#feedback-dialog strong{font:600 20px/1.6 monospace;user-select:all;color:" + c.accent + "}",
  "#feedback-dialog p,#feedback-dialog dt,#feedback-dialog small{color:" + c.textSecondary + "}",
  "#feedback-dialog .fb-local{color:" + c.danger + "}",
  "#feedback-dialog dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px 16px;background:" + c.surfaceMuted +
    ";padding:14px;border-radius:10px;font-size:13px;margin:14px 0 20px}",
  "#feedback-dialog dd{margin:0}#feedback-dialog .fb-row{display:flex;flex-wrap:wrap;gap:8px}",
  "#feedback-dialog button{background:" + c.surface + ";color:" + c.text + ";border:1px solid " + c.border +
    ";padding:8px 12px;border-radius:9px;cursor:pointer;font:500 13px/1.5 " + font.body + "}",
  "#feedback-dialog .fb-close{position:absolute;right:14px;top:14px;border:none;background:none;font-size:22px;padding:4px 11px}",
  "#feedback-dialog .fb-primary{color:" + c.buttonText + ";background:" + c.button + "}",
  "#feedback-dialog button:hover{opacity:.8}#feedback-dialog button:disabled{opacity:.6;cursor:wait}",
  "#feedback-dialog .fb-item{display:grid;width:100%;text-align:left;margin-bottom:9px;gap:4px}#feedback-dialog small{font-size:12px}",
  "@media(max-width:450px){#feedback-dialog{padding:18px}#feedback-dialog dl{grid-template-columns:1fr;gap:2px}#feedback-dialog dd+dt{margin-top:5px}}",
].join("");
