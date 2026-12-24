import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AssistantError } from "./assistant/chat.mjs";
import { resultTrack } from "./knowledgeBase.mjs";
import { videoIdFromUrl } from "./videoDownloader.mjs";
import { VideoIndexEncoder } from "./videoIndexEncoder.mjs";
import indexText from "./videoIndexText.js";
import { renameRetrying } from "./renameRetrying.mjs";

const { videoDescription, videoSegments } = indexText;
const stopCodes = new Set(["login_required", "browser_reconnect_required", "direct_session_missing", "session_rejected", "account_mismatch", "verification_required",
  "platform_rejected", "rate_limited", "videos_read_disabled", "model_download_failed", "speech_unavailable", "ENOSPC"]);
// 重试也不会有结果，跳过后不再碰
const skipCodes = new Set(["track_missing", "content_removed"]);
// 长视频条数少，却占了大半的转写时间，放最后，其余的能早点搜到
const LONG_SECONDS = 300;

export function recentVideos(records, limit) {
  const videos = new Map();
  for (const record of records) {
    if (record.mediaType !== "video") continue;
    const videoId = videoIdFromUrl(record.url) || record.videoId;
    if (!/^\d{1,24}$/u.test(videoId)) continue;
    const previous = videos.get(videoId);
    if (!previous || record.occurredAt > previous.occurredAt) videos.set(videoId, { ...record, videoId });
  }
  return [...videos.values()].sort((a, b) => (b.occurredAt ?? "").localeCompare(a.occurredAt ?? "")).slice(0, limit || undefined)
    .sort((a, b) => (a.durationSeconds >= LONG_SECONDS) - (b.durationSeconds >= LONG_SECONDS));
}

// 每个账号一条队列。任务只记录范围和已完成的编号，原文和可复用的向量仍由解析库、搜索缓存保存。
export class VideoAutoIndex {
  constructor(collector, model, encoder = new VideoIndexEncoder(collector.knowledge, model)) {
    this.collector = collector;
    this.analysis = collector.videoAnalysis;
    this.encoder = encoder;
    this.file = path.join(collector.dataDirectory, "knowledge", "auto-index.json");
    this.status = "off";
    this.limit = 100;
    this.total = 0;
    this.finished = new Map();
    this.retrying = new Set();
    this.message = "";
    this.writes = Promise.resolve();
  }

  async restore() {
    const state = await readFile(this.file, "utf8").then(JSON.parse, e => { if (e.code !== "ENOENT") throw e; });
    if (!state) return;
    this.finished = new Map(state.finished);
    this.limit = state.limit;
    this.total = state.total;
    this.status = state.paused ? "paused" : "ready";
    this.message = state.message || "";
    this.wake();
  }

  view() {
    const counts = { indexed: 0, empty: 0, skipped: 0, failed: 0 };
    for (const value of this.finished.values()) counts[value]++;
    const model = [this.analysis.speech?.model, this.encoder.model].find(entry => entry?.state.status === "downloading");
    const message = this.status === "running" && model ? `下载${model.label} ${Math.floor(model.state.received * 100 / model.state.total)}%` : this.message;
    return { status: this.status, limit: this.limit, total: this.total, done: this.finished.size, ...counts, message };
  }

  save() {
    const json = JSON.stringify({ limit: this.limit, paused: this.status === "paused", finished: [...this.finished], total: this.total,
      message: this.status === "paused" ? this.message : "" });
    this.writes = this.writes.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      await writeFile(`${this.file}.tmp`, json, { mode: 0o600 });
      await renameRetrying(`${this.file}.tmp`, this.file);
    });
    return this.writes;
  }

  async action({ action, limit }) {
    if (action === "pause" || action === "stop") {
      this.status = action === "stop" ? "off" : "paused";
      this.message = "";
      await this.suspend();
      if (action === "stop") {
        this.finished.clear();
        this.total = 0;
        await rm(this.file, { force: true });
      } else await this.save();
    } else {
      if (this.task) throw new AssistantError("index_busy", "正在建索引，请先暂停。", 409);
      // 以前失败过的会连着重试，再失败不算连续失败，否则攒够三条就每次都停在同一处
      this.retrying = new Set([...this.finished.keys()].filter(id => this.finished.get(id) === "failed"));
      if (action === "start" && [100, 500, 0].includes(limit)) {
        this.limit = limit;
        this.finished.clear();
      } else if (action === "resume" && this.status === "paused" || action === "retry" && this.status === "ready") {
        for (const id of this.retrying) this.finished.delete(id);
      } else throw new AssistantError("invalid_request", "请选择索引范围或有效的任务操作。");
      this.status = "ready";
      this.message = "";
      await this.save();
      this.wake();
    }
    return this.view();
  }

  async suspend() {
    this.controller?.abort();
    await this.task;
    await this.writes;
  }

  wake() {
    if (this.task || this.status !== "ready" || !this.collector.getReadPermissions().videos) return;
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.status = "running";
    this.task = this.run(signal).catch(error => {
      if (signal.aborted) return;
      this.status = "paused";
      this.message = error.message || "后台索引已暂停，请检查本机存储和账号状态。";
    }).finally(async () => {
      await this.encoder.close();
      if (this.status === "running") this.status = "ready";
      if (this.status !== "paused") this.message = "";
      await this.save().catch(() => { this.status = "paused"; this.message = "保存进度失败，请检查本机存储。"; });
      this.task = null;
      if (!signal.aborted && this.revision !== this.collector.store.recordsRevision) this.wake();
    });
  }

  // 已有逐字稿或原片的不用下，返回 null
  async fetchTrack(id, signal) {
    if ((await this.analysis.results(id)).some(r => r.kind === "transcript") || await this.analysis.cachedSource(id)) return null;
    while (this.collector.visibleBrowserWorkRunning()) await delay(1000, undefined, { signal });
    return this.analysis.downloadSpeech(id, null, signal);
  }

  async run(signal) {
    const { collector } = this;
    this.revision = collector.store.recordsRevision;
    const rows = recentVideos(collector.snapshot.records.watch_history, this.limit);
    this.total = rows.length;
    const ids = new Set(rows.map(r => r.videoId));
    for (const id of this.finished.keys()) if (!ids.has(id)) this.finished.delete(id);
    const todo = rows.filter(r => !this.finished.has(r.videoId));
    let errors = 0;
    let ahead;
    for (const [i, record] of todo.entries()) {
      const id = record.videoId;
      signal.throwIfAborted();
      collector.assertReadPermission("videos");
      let results = await this.analysis.results(id);
      if (!results.some(r => r.kind === "transcript")) {
        this.message = "正在本机转写";
        try {
          const track = await (ahead?.id === id ? ahead.track : this.fetchTrack(id, signal));
          // 转写时先把下一条的音轨下好。只提前一条，播放视频时不用多等；没用上的由下载任务到期清理
          const next = todo[i + 1]?.videoId;
          ahead = next && { id: next, track: this.fetchTrack(next, signal) };
          ahead?.track.catch(() => {});
          while (this.analysis.jobs.get(id)?.view.status === "running" || collector.visibleBrowserWorkRunning()) await delay(1000, undefined, { signal });
          signal.throwIfAborted();
          const pending = this.analysis.start(id, { kind: "transcript", engine: "local", title: record.title }, track);
          const job = this.analysis.jobs.get(id);
          const cancel = () => job.controller.abort();
          signal.addEventListener("abort", cancel, { once: true });
          try { await pending; await job.done; } finally { signal.removeEventListener("abort", cancel); }
          signal.throwIfAborted();
          if (job.view.status !== "completed") throw new AssistantError(job.view.errorCode, job.view.message);
          results = await this.analysis.results(id);
          errors = 0;
        } catch (error) {
          signal.throwIfAborted();
          if (skipCodes.has(error.code)) {
            errors = 0;
            this.finished.set(id, "skipped");
            if (this.finished.size % 10 === 0) await this.save();
            continue;
          }
          if (stopCodes.has(error.code) || !this.retrying.has(id) && ++errors >= 3) throw error;
          this.finished.set(id, "failed");
          await this.save();
          continue;
        }
      }
      signal.throwIfAborted();
      collector.assertReadPermission("videos");
      const passages = [];
      for (const kind of ["transcript", "subtitle", "script"]) {
        const result = results.find(row => row.kind === kind);
        const track = result && resultTrack(id, result);
        if (track) for (const clip of videoSegments(kind, track.lines)) passages.push(clip.text);
      }
      this.message = "正在建立语义索引";
      await this.encoder.index([videoDescription(record), ...passages], signal);
      this.finished.set(id, passages.length ? "indexed" : "empty");
      if (this.finished.size % 10 === 0) await this.save();
    }
  }
}
