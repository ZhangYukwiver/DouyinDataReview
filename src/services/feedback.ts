import { isDesktopApp } from "../desktopRuntime";
import { appFeedbackEndpoint, postFeedback } from "../../desktop/feedbackEndpoint.mjs";
import { RELEASE_NOTES } from "../components/workspace/releaseNotes";
import {
  member, modes, platforms, safeCode, stages, validKey, validReport, validTicket, validVersion,
  type FeedbackReport, type Operation, type Symptom,
} from "./feedbackSchema";

export interface Failure {
  operation: Operation;
  platform?: string;
  stage?: string | null;
  mode?: string;
  code?: string | null;
  symptom?: Symptom;
  cause?: unknown;
}
export interface FeedbackEntry { key: string; report: FeedbackReport; ticket?: string }
const storageKey = "content-insights.feedback.v1";
const week = 7 * 86400000;

export const endpoint = process.env.EXPO_PUBLIC_DEMO === "1" ? null : appFeedbackEndpoint(process.env.EXPO_PUBLIC_FEEDBACK_URL);

export function system(ua = globalThis.navigator?.userAgent ?? "") {
  if (/Windows/i.test(ua)) return "Windows";
  if (/Android/i.test(ua)) return "Android";
  if (/iPhone|iPad/i.test(ua)) return "iOS";
  if (/Macintosh|Mac OS/i.test(ua)) return "macOS";
  if (/Linux/i.test(ua)) return "Linux";
  return "其他";
}

export function failureCode(cause: unknown, supplied?: string | null) {
  const code = safeCode(supplied ?? (cause && typeof cause === "object" && "code" in cause ? cause.code : null));
  if (code === "unknown" && cause && typeof cause === "object" && "httpStatus" in cause && typeof cause.httpStatus === "number") {
    return safeCode("http_" + cause.httpStatus);
  }
  return code;
}

// 只在内存中辨别症状。原始 message 可能带路径、签名参数、私信甚至模型的响应。
function classify(code: string, message: string): Symptom {
  if (code === "ENOSPC" || /磁盘空间|空间不足/.test(message)) return "space";
  if (/rate_limit|too_many|http_429/.test(code) || /请求过于频繁|限流/.test(message)) return "rate";
  if (/^http_5/.test(code)) return "unavailable";
  if (/timeout|unreachable|ECONN|ENOTFOUND|ETIMEDOUT/.test(code) || /超时|网络连接/.test(message)) return "network";
  if (/required|expired|forbidden|EACCES|EPERM|http_40[13]/.test(code) || /凭据失效|重新登录|权限不足/.test(message)) return "access";
  if (/分页重复/.test(message)) return "repeated";
  if (/incomplete/.test(code) || /不完整/.test(message)) return "incomplete";
  if (/invalid/.test(code) || /格式错误/.test(message)) return "invalid";
  if (/未配置|配置无效/.test(message)) return "config";
  return "error";
}

export function makeReport(input: Failure, version: string, now: number): FeedbackReport {
  const cause = input.cause;
  const code = failureCode(cause, input.code);
  const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const syncStage = input.operation === "sync" && /收藏夹/.test(message) ? "favorites" :
    input.operation === "sync" && /观看历史/.test(message) ? "history" : undefined;
  return {
    version: validVersion(version) ? version : "unknown", os: system(), client: isDesktopApp() ? "桌面端" : "网页端",
    operation: input.operation, platform: member(platforms, input.platform) ? input.platform : "app",
    stage: member(stages, input.stage) ? input.stage : syncStage ?? (code.includes("pagination") ? "pagination" : "task"),
    mode: member(modes, input.mode) ? input.mode : "normal", code,
    symptom: input.symptom ?? classify(code, message), occurred: now, occurrences: 1,
  };
}

function history(): FeedbackEntry[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(value)) {
      const clean = value.filter(item => item && validKey(item.key) && validReport(item.report)
        && item.report.occurred >= Date.now() - week && (item.ticket === undefined || validTicket(item.ticket)))
        .slice(0, 30).map(({ key, report, ticket }) => ({ key, report, ticket }));
      if (clean.length !== value.length) persist(clean);
      return clean;
    }
  } catch { /* 禁用本地存储时只留在内存。 */ }
  return [];
}
let entries = history();
const listeners = new Set<() => void>();
export const subscribeFeedback = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const recentFeedback = () => entries;
function persist(items: FeedbackEntry[]) {
  try { localStorage.setItem(storageKey, JSON.stringify(items)); } catch { /* 存储不足时仍可在本次打开期间反馈。 */ }
}
function commit(next: FeedbackEntry[]) {
  entries = next.filter(e => e.report.occurred >= Date.now() - week).slice(0, 30);
  persist(entries);
  for (const fn of listeners) fn();
}
export const clearFeedback = () => commit([]);

export function rememberFailure(input: Failure) {
  const report = makeReport(input, RELEASE_NOTES[0]?.version ?? "unknown", Date.now());
  const matching = entries.filter(({ report: prev }) => prev.operation === report.operation && prev.stage === report.stage &&
    prev.platform === report.platform && prev.mode === report.mode && prev.code === report.code && prev.symptom === report.symptom
    && prev.occurred >= report.occurred - 300000);
  report.occurrences += matching.length;
  // 每次失败一个随机请求键，和用户、设备、采集任务编号无关。网络中断后重投同一份。
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  const entry: FeedbackEntry = { key, report };
  commit([entry, ...entries]);
  return entry;
}

export async function uploadReport(entry: FeedbackEntry, url = endpoint, send = fetch) {
  if (!validKey(entry.key) || !validReport(entry.report)) throw new Error("报告未通过脱敏检查，未发送。");
  return postFeedback(url, entry.key, entry.report, send) as Promise<string>;
}

const sending = new Map<string, Promise<string>>();
export function submitFeedback(entry: FeedbackEntry) {
  const ticket = entries.find(item => item.key === entry.key)?.ticket ?? entry.ticket;
  if (ticket) return Promise.resolve(ticket);
  const pending = sending.get(entry.key);
  if (pending) return pending;
  const request = uploadReport(entry).then(ticket => {
    commit(entries.map(e => e.key === entry.key ? { ...e, ticket } : e));
    return ticket;
  }).finally(() => sending.delete(entry.key));
  sending.set(entry.key, request);
  return request;
}
