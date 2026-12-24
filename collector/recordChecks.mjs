import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { renameRetrying } from "./renameRetrying.mjs";
import { videoIdFromUrl } from "./videoDownloader.mjs";

const TYPES = ["liked_videos", "favorite_videos"];
const INTERVAL_MS = 2_000;
// 这几种只是这一次没请求成，换下一条接着试；别的错误（登录、限流、验证）立刻停
const transientCodes = new Set(["request_failed", "http_error", "invalid_json"]);
const MAX_ERRORS = 3;
const MAX_UNKNOWN = 5;

const failure = (code, message, status) => Object.assign(new Error(message), { code, status });
const workId = (record) => {
  const id = String(record.videoId || videoIdFromUrl(record.url) || "");
  return record.mediaType !== "live" && /^\d{5,30}$/u.test(id) ? id : null;
};

/** 抖音明说了作品自己的状态才算失效；空详情没给原因可能只是这次没读到，记成 unknown，不标 */
export function detailState(payload, id) {
  const detail = payload?.aweme_detail;
  if (detail && String(detail.aweme_id ?? "") === id) return "ok";
  const reason = payload?.filter_detail?.filter_reason ?? "";
  if (reason === "status_deleted") return "deleted";
  return /^status_/u.test(reason) ? "hidden" : "unknown";
}

// 每个账号一份：逐条问抖音喜欢、收藏里的作品还在不在。结果只存本机，不动抖音上的喜欢和收藏。
// 重开应用不会自己接着跑，由用户点「继续」。
export class RecordChecks {
  constructor(collector, { interval = INTERVAL_MS } = {}) {
    this.collector = collector;
    this.interval = interval;
    this.file = path.join(collector.dataDirectory, "record-checks.json");
    this.results = new Map();
    // 点「重新检查」的时间：早于它的结果要重查，重查到之前旧标记先留着
    this.since = {};
    // 上次没查成的放到最后，免得同一条每次都把后面的挡住
    this.deferred = new Set();
    this.type = null;
    this.message = "";
    this.task = null;
    this.writes = Promise.resolve();
  }

  async restore() {
    try {
      const saved = JSON.parse(await readFile(this.file, "utf8"));
      this.results = new Map(saved.results);
      this.since = saved.since ?? {};
    } catch (error) {
      // 只是检查结果，坏了重查就行，不能挡住采集器启动
      if (error.code !== "ENOENT") this.message = "上次的检查结果读不出来，需要重新检查。";
    }
  }

  ids(type) {
    return [...new Set(this.collector.snapshot.records[type].map(workId).filter(Boolean))];
  }

  checked(type, id) {
    return (this.results.get(id)?.at ?? -1) >= (this.since[type] ?? 0);
  }

  view() {
    const lists = {}, removed = {};
    for (const type of TYPES) {
      const ids = this.ids(type);
      lists[type] = { total: ids.length, done: ids.filter((id) => this.checked(type, id)).length,
        unknown: ids.filter((id) => this.results.get(id)?.state === "unknown").length };
    }
    for (const [id, { state }] of this.results) if (state === "deleted" || state === "hidden") removed[id] = state;
    return { running: this.task !== null, type: this.type, message: this.message, lists, removed };
  }

  save() {
    const json = JSON.stringify({ since: this.since, results: [...this.results] });
    this.writes = this.writes.catch(() => {}).then(async () => {
      await writeFile(`${this.file}.tmp`, json, { mode: 0o600 });
      await renameRetrying(`${this.file}.tmp`, this.file);
    });
    return this.writes;
  }

  async action({ action, type } = {}) {
    if (action === "pause") {
      await this.suspend();
      return this.view();
    }
    if (!["start", "recheck"].includes(action) || !TYPES.includes(type)) throw failure("invalid_request", "请选择要检查喜欢还是收藏。", 400);
    if (this.task) throw failure("check_busy", "正在检查，请先暂停。", 409);
    this.collector.assertReadPermission("videos");
    if (action === "recheck") this.since[type] = Date.now();
    this.type = type;
    this.message = "";
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.task = this.run(type, signal)
      .catch((error) => { if (!signal.aborted) this.message = error.message || "检查已暂停，请稍后继续。"; })
      .then(() => this.save())
      .catch(() => { this.message = "检查结果没存下来，请检查磁盘空间。"; })
      .finally(() => { this.task = null; });
    return this.view();
  }

  async suspend() {
    this.controller?.abort();
    await this.task;
  }

  async run(type, signal) {
    const { collector } = this;
    const todo = this.ids(type).filter((id) => !this.checked(type, id))
      .sort((a, b) => this.deferred.has(a) - this.deferred.has(b));
    let errors = 0, unknown = 0, count = 0;
    for (const id of todo) {
      if (count++) await delay(this.interval, undefined, { signal });
      await collector.yieldToForeground(() => signal.aborted);
      while (collector.syncPromise || collector.visibleBrowserWorkRunning()) await delay(1_000, undefined, { signal });
      signal.throwIfAborted();
      collector.assertReadPermission("videos");
      let state;
      try {
        const api = await collector.ensureDirectApi({ recent: true, signal });
        state = detailState(await api.request("/aweme/v1/web/aweme/detail/",
          { query: { aweme_id: id }, referer: `https://www.douyin.com/video/${id}`, signal }), id);
      } catch (error) {
        signal.throwIfAborted();
        this.deferred.add(id);
        if (!transientCodes.has(error.code) || ++errors >= MAX_ERRORS) throw error;
        continue;
      }
      errors = 0;
      this.deferred.delete(id);
      this.results.set(id, { state, at: Date.now() });
      if (count % 10 === 0) await this.save();
      unknown = state === "unknown" ? unknown + 1 : 0;
      if (unknown >= MAX_UNKNOWN) throw failure("content_unavailable", `连续 ${MAX_UNKNOWN} 条抖音都没说明状态，先停下了，请过一阵再继续。`);
    }
  }
}
