import { MAX_TIMELINE, WINDOW_MS, member, stages, validFact, type Diagnostics, type Facts, type Step } from "./feedbackSchema";
import type { CollectorStatus, VideoDownloadJob } from "./localCollector";

export type FactInput = Partial<Record<keyof Facts, unknown>>;

// 每个任务持有自己的轨迹，成功或取消即释放。设备标识、文件名、任务 ID 和原始异常都不在轨迹里。
export class FeedbackTrace {
  private readonly events: { step: Step; time: number }[] = [];
  private readonly fields: Facts = {};
  private readonly start: number;

  constructor(step?: Step, now = Date.now()) {
    this.start = now;
    if (step) this.mark(step, now);
  }

  get stage() { return this.events.at(-1)?.step; }

  mark(step?: string | null, time = Date.now()) {
    if (!member(stages, step) || this.stage === step || !Number.isSafeInteger(time)) return;
    this.events.push({ step, time: Math.max(time, this.events.at(-1)?.time ?? this.start) });
    while (this.events.length > MAX_TIMELINE || this.events[0]!.time < time - WINDOW_MS) this.events.shift();
  }

  set(input: FactInput) {
    for (const [key, value] of Object.entries(input)) {
      if (validFact(key, value)) Object.assign(this.fields, { [key]: value });
    }
    return this;
  }

  snapshot(now = Date.now()): Diagnostics {
    const facts = { ...this.fields };
    if (validFact("elapsedMs", now - this.start)) facts.elapsedMs = now - this.start;
    const timeline = this.events.filter(event => event.time >= now - WINDOW_MS && event.time <= now)
      .slice(1 - MAX_TIMELINE).map(({ step, time }) => ({ step, agoMs: now - time }));
    timeline.push({ step: "failed", agoMs: 0 });
    return { schema: 2, facts, timeline };
  }
}

export function kibibytes(bytes?: number | null) {
  return typeof bytes === "number" && bytes >= 0 && Number.isFinite(bytes) ? Math.ceil(bytes / 1024) : undefined;
}

export function collectorFacts(status: CollectorStatus, chat: boolean): FactInput {
  const progress = chat ? status.chat.progress : status.progress;
  return {
    login: status.browserSource?.browser, credentials: status.browserSource?.credentials,
    completed: progress?.current, total: progress?.total,
  };
}

// 只从本次任务挑选数字和枚举。不能传 job/evidence 原文（含媒体来源、请求头和文件名）。
export function downloadTrace(trace: FeedbackTrace, job: VideoDownloadJob) {
  const media = job.evidence?.filter(event => event.kind === "media") ?? [];
  const last = media.at(-1);
  const detail = job.evidence?.find(event => event.kind === "detail");
  if (detail) trace.mark("detail", Date.parse(detail.observedAt) || Date.now());
  for (const [index, item] of media.entries()) {
    const at = Date.parse(item.requestStartedAt ?? item.observedAt) || Date.now();
    trace.mark(index && (!job.mode || job.mode === "combined") ? "fallback" : "media", at);
    if (item.status && item.status >= 200 && item.status < 300) {
      trace.mark("size_check", Date.parse(item.responseReceivedAt ?? "") || at);
      if (item.bytes) trace.mark("transfer", Date.parse(item.observedAt) || at);
    }
  }
  trace.set({
    http: last ? last.status : detail?.status, actualHeight: last?.resolution, tracks: job.mode,
    declaredKiB: kibibytes(last?.declaredBytes ?? job.totalBytes),
    receivedKiB: kibibytes(last?.bytes ?? job.bytes), limitKiB: kibibytes(last?.limitBytes ?? job.limitBytes),
    mediaRequests: media.length || undefined,
  });
  if (job.errorCode === "media_too_large") {
    if (last?.declaredBytes && last.limitBytes && last.declaredBytes > last.limitBytes) {
      trace.set({ trigger: "declared" });
      trace.mark("size_check");
    } else if (last?.bytes && last.limitBytes && last.bytes > last.limitBytes) {
      trace.set({ trigger: "received" });
      trace.mark("transfer");
    } else if (!last) trace.mark("media");
  } else if (job.errorCode === "save_failed") trace.mark("save");
  else if (job.errorCode === "tool_failed") trace.mark("convert");
  else if (job.bytes && !last) trace.mark("transfer");
  return trace;
}
