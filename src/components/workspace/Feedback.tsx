import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { clearFeedback, endpoint, recentFeedback, rememberFailure, submitFeedback, subscribeFeedback, type Failure, type FeedbackEntry } from "../../services/feedback";
import { frequencies, impacts, noteLimit, noteProblem, operations, platforms, reportRows, timelineRows, type UserFeedback } from "../../services/feedbackSchema";
import { diagnose } from "../../services/feedbackDiagnosis";
import { collectorFacts, type FeedbackTrace } from "../../services/feedbackTrace";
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
export function FeedbackLink({ operation, platform, stage, mode, code, symptom, cause, trace, facts }: Failure) {
  const [entry, setEntry] = useState<FeedbackEntry>();
  const previous = useRef<Failure | null>(null);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const next = { operation, platform, stage, mode, code, symptom, cause, trace };
    const last = previous.current;
    if (last && Object.entries(next).every(([key, value]) => last[key as keyof Failure] === value)) return;
    previous.current = next;
    setEntry(rememberFailure({ ...next, facts }));
  }, [operation, platform, stage, mode, code, symptom, cause, trace, facts]);
  return entry ? <FeedbackButton entry={entry} /> : null;
}

// 轮询终态可能在其它页面、窗口隐藏时到达，不抢焦点。只在状态变化时记录。
export function CollectorFailure({ status, connection, syncTrace, chatTrace }: {
  status: CollectorStatus | null; connection?: FeedbackEntry; syncTrace?: FeedbackTrace; chatTrace?: FeedbackTrace;
}) {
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
        trace={chat ? chatTrace : syncTrace} facts={status ? collectorFacts(status, chat) : undefined}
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
  const current = reports.find(item => item.key === entry.key) ?? entry;
  const ticket = current.ticket ?? receipt;
  const { report } = current;
  const [note, setNote] = useState(report.diagnostics?.note ?? "");
  const [frequency, setFrequency] = useState<UserFeedback["frequency"]>(report.diagnostics?.frequency);
  const [impact, setImpact] = useState<UserFeedback["impact"]>(report.diagnostics?.impact);
  const problem = noteProblem(note);
  const editable = !ticket && !current.submitted;
  const rows = reportRows(report);
  const timeline = timelineRows(report);
  const { reason } = diagnose(report);
  const send = async () => {
    if (problem || busy) return;
    setBusy(true); setError(""); setCopy("");
    try {
      setReceipt(await submitFeedback(current, {
        ...(note.trim() && { note: note.trim() }), ...(frequency && { frequency }), ...(impact && { impact }),
      }));
    }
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
      <div className="fb-reason">{operations[report.operation]} · {reason}</div>
      <p className="fb-small">{endpoint ? "点击发送后，开发者会收到这份报告并保留 30 天。本机保留 7 天。" : "当前只能复制诊断摘要。"}
        自动诊断不包含账号、文件名、原文和登录凭据。</p>
    </>}
    {endpoint && editable && <div className="fb-extra">
      <label>补充说明（选填）
        <textarea value={note} disabled={busy} maxLength={noteLimit} rows={2} onChange={event => setNote(event.target.value)}
          placeholder="刚才做了什么？实际发生了什么？" aria-invalid={!!problem} aria-describedby="feedback-note-tip" />
      </label>
      <small id="feedback-note-tip" role={problem ? "alert" : undefined} className={problem ? "fb-local" : undefined}>
        {problem || "请勿填写个人信息或粘贴日志。说明会保存在本机和后台，不进入邮件。"}　{note.length}/{noteLimit}
      </small>
      <div className="fb-choices">
        <label>出现频率<select value={frequency ?? ""} onChange={e => setFrequency(e.target.value as UserFeedback["frequency"])} disabled={busy}>
          <option value="">选填</option>
          {Object.entries(frequencies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>使用影响<select value={impact ?? ""} onChange={e => setImpact(e.target.value as UserFeedback["impact"])} disabled={busy}>
          <option value="">选填</option>
          {Object.entries(impacts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
    </div>}
    {!editable && (note || frequency || impact) && <div className="fb-extra">
      <b>用户补充</b>
      {note && <p>{note}</p>}
      <small>{[frequency && frequencies[frequency], impact && impacts[impact]].filter(Boolean).join(" · ")}</small>
    </div>}
    <details className="fb-preview" open={!!ticket || !endpoint}>
      <summary>诊断摘要{timeline.length ? "与操作时间线" : ""}</summary>
      <dl>{rows.map(([key, text]) => <React.Fragment key={key}><dt>{key}</dt><dd>{text}</dd></React.Fragment>)}</dl>
      {!!timeline.length && <ol>{timeline.map(([when, step], i) => <li key={i}><time>{when}</time>{step}</li>)}</ol>}
    </details>
    {current.submitted && !ticket && !busy && <small>重试会发送首次确认的同一份内容，避免重复提交。</small>}
    {error && <p role="alert" className="fb-local">{error}</p>}
    <div className="fb-row">
      {!ticket && endpoint && <button type="button" data-testid="feedback-send" className="fb-primary" disabled={busy || !!problem} onClick={() => void send()}>
        {busy ? "正在发送…" : current.submitted ? "重新发送" : "发送脱敏报告"}</button>}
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
      <span>{platforms[entry.report.platform]} · {operations[entry.report.operation]} · {diagnose(entry.report).reason}</span>
      <small>{new Date(entry.report.occurred).toLocaleString()}　{entry.ticket || (entry.submitted ? "等待回执" : "待提交")}</small>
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
  "#feedback-dialog .fb-reason{font-size:15px;font-weight:600}#feedback-dialog .fb-small{font-size:13px;margin:6px 0 14px}",
  "#feedback-dialog .fb-extra{display:grid;gap:5px;margin:12px 0}#feedback-dialog .fb-extra p{margin:0}",
  "#feedback-dialog .fb-extra label{font-size:13px;display:grid;gap:4px;min-width:0}",
  "#feedback-dialog .fb-extra textarea,#feedback-dialog .fb-extra select{background:" + c.surface + ";border:1px solid " + c.border + ";color:" + c.text + ";padding:8px 10px;border-radius:8px;font:inherit;box-sizing:border-box;width:100%;resize:vertical}",
  "#feedback-dialog .fb-choices{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:6px}",
  "#feedback-dialog .fb-preview{font-size:13px;margin:16px 0}#feedback-dialog summary{cursor:pointer;color:" + c.accent + "}",
  "#feedback-dialog ol{list-style:none;margin:0;padding:0}#feedback-dialog li{display:flex;gap:12px;padding:3px 0}#feedback-dialog time{min-width:104px;color:" + c.textSecondary + "}",
  "#feedback-dialog dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px 16px;background:" + c.surfaceMuted +
    ";padding:14px;border-radius:10px;font-size:13px;margin:14px 0 20px}",
  "#feedback-dialog dd{margin:0}#feedback-dialog .fb-row{display:flex;flex-wrap:wrap;gap:8px;position:sticky;bottom:-24px;background:" + c.canvas + ";padding:12px 0 18px;margin-bottom:-18px}",
  "#feedback-dialog button{background:" + c.surface + ";color:" + c.text + ";border:1px solid " + c.border +
    ";padding:8px 12px;border-radius:9px;cursor:pointer;font:500 13px/1.5 " + font.body + "}",
  "#feedback-dialog .fb-close{position:absolute;right:14px;top:14px;border:none;background:none;font-size:22px;padding:4px 11px}",
  "#feedback-dialog .fb-primary{color:" + c.buttonText + ";background:" + c.button + "}",
  "#feedback-dialog button:hover{opacity:.8}#feedback-dialog button:disabled{opacity:.6;cursor:wait}",
  "#feedback-dialog .fb-item{display:grid;width:100%;text-align:left;margin-bottom:9px;gap:4px}#feedback-dialog small{font-size:12px}",
  "@media(max-width:450px){#feedback-dialog{padding:18px}#feedback-dialog dl{grid-template-columns:1fr;gap:2px}#feedback-dialog dd+dt{margin-top:5px}}",
  "@media(max-width:390px){#feedback-dialog .fb-choices{grid-template-columns:1fr}#feedback-dialog .fb-row{bottom:-18px}}",
].join("");
