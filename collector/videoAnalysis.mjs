import { createHash, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { copyFile, link, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { zipSync } from "fflate";
import { parseAssistantConfig } from "./assistant/chat.mjs";
import { transcribeAudio } from "./videoAnalysisAsr.mjs";
import { parseSubtitles } from "./videoSubtitles.mjs";
import { AUDIO_CHUNK_TARGET_MS, detectAudioSilences, extractAudio, extractAudioChunk, extractFrameAt, extractFrames, extractMovText, inspectVideo, MAX_VIDEO_BYTES, planAudioSplits, visitVideoChunks, VideoAnalysisMediaError } from "./videoAnalysisMedia.mjs";
import { describeCodexFrames, describeFrames, describeVideo, isMultiImageReject, makeStudyNotes, withOriginalDiagnostic } from "./videoAnalysisModel.mjs";
import { runtimeLabel } from "./localAi.mjs";
import { renameRetrying } from "./renameRetrying.mjs";

const titles = { transcript: "带时间戳的逐字稿", script: "原片分镜脚本", notes: "学习笔记" };
const engines = { bcut: "必剪", qwen: "Qwen3-ASR", local: "本机 SenseVoice" };
// ponytail: 一批最多 100 条；每条要几分钟，再多也是排到明天，真有人要再放开
const MAX_BATCH = 100;
const FRAME_BATCH_SIZE = 6;
const VISION_CONCURRENCY = 3;
const MAX_RATE_LIMIT_RETRIES = 3;
const DEFAULT_RATE_LIMIT_DELAY_MS = 1500;
const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
const imageAssetName = /^\d+\.(?:jpg|png|webp)$/u;
const resultKeyValid = value => typeof value === "string" && /^[\w-]{1,160}$/u.test(value);
const recoveryFileName = "batch.recovery.json";
const recoveryMessage = "批次文件已损坏，请恢复有效的 batch.json 或 batch.recovery.json 后重启采集器。";
const batchErrors = { download_failed: "没有取得原片。", provider_error: "模型接口请求失败，请检查 AI 设置。",
  invalid_config: "AI 配置无效，请检查设置。", no_speech: "未识别到可用口播。" };
const clock = ms => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.${String(Math.floor(ms % 1000 / 100))}`;
};

async function optional(operation, otherwise = null) {
  try { return await operation(); }
  catch (error) { if (error.code === "ENOENT") return otherwise; throw error; }
}
const readJson = file => optional(async () => JSON.parse(await readFile(file, "utf8")));
async function atomic(file, produce, signal) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = path.join(path.dirname(file), `.${randomUUID()}${path.extname(file)}`);
  try {
    await produce(temp);
    signal?.throwIfAborted();
    await renameRetrying(temp, file);
  } finally { await rm(temp, { force: true }).catch(() => {}); }
}
const save = (file, value, signal) => atomic(file, temp => writeFile(temp, JSON.stringify(value), { mode: 0o600 }), signal);

function saveSync(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

function addressDigest(baseUrl, legacy) {
  const url = new URL(baseUrl);
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/u, "");
  if (legacy) url.username = url.password = url.search = "";
  return createHash("sha256").update(url.href).digest("hex");
}

function storedConfig(config, credentialRef) {
  if (!config) return null;
  const { runtime, baseUrl, model } = config;
  if (runtime && runtime !== "api") return { runtime, model };
  const legacyAddress = config.legacyAddress ?? Boolean(config.credentialRef && !config.addressHash);
  if (!baseUrl && !(typeof config.addressHash === "string" && /^[a-f\d]{64}$/u.test(config.addressHash)
      && [config.modelHash, config.modelId].every(value => typeof value === "string" && /^[a-f\d]{24}$/u.test(value))))
    throw new SyntaxError("Invalid batch credential reference");
  return { credentialRef, legacyAddress, addressHash: config.addressHash ?? addressDigest(baseUrl, legacyAddress),
    modelHash: config.modelHash ?? hash(model),
    modelId: config.modelId ?? hash(credentialRef === "video" ? [baseUrl, model] : ["api", baseUrl, model]) };
}

function storedRequest({ kind, engine, withFrames, config, videoConfig }) {
  return { kind, engine, withFrames, config: storedConfig(config, "assistant"), videoConfig: storedConfig(videoConfig, "video") };
}

function batchFailure(code) {
  return Object.hasOwn(batchErrors, code) ? { errorCode: code, message: batchErrors[code] }
    : { errorCode: "analysis_failed", message: "解析失败，请重试。" };
}

function readBatchCopy(file) {
  try {
    const previous = JSON.parse(readFileSync(file, "utf8"));
    if (!previous || !resultKeyValid(previous.id) || !Array.isArray(previous.items) || !previous.items.length
        || !previous.items.every(item => resultKeyValid(item?.videoId) && ["waiting", "running", "completed", "failed", "cancelled", "awaiting_confirmation"].includes(item.status))
        || !["running", "paused", "done", "awaiting_confirmation"].includes(previous.status)) return null;
    const { id, kind, status, request, summary } = previous;
    // 已保存的旧结果仍可阅读和导出，旧服务任务不会恢复执行。
    const archived = previous.archived || !Object.hasOwn(engines, request?.engine) || !Object.hasOwn(titles, request?.kind) || request?.config?.runtime === "cloud";
    const batch = { id, kind, archived: archived || undefined, status: archived ? "done" : status === "awaiting_confirmation" ? "paused" : status,
      request: archived ? undefined : storedRequest(request), summary: typeof summary?.key === "string" ? { status: "completed", key: summary.key } : undefined,
      items: previous.items.map(({ videoId, title, status, resultKey, errorCode, skipped, mediaType }) => {
        const unsupported = archived || mediaType === "image";
        return { videoId, title: typeof title === "string" ? title : "", resultKey: resultKeyValid(resultKey) ? resultKey : undefined, skipped, mediaType,
          status: status === "completed" ? status : unsupported ? "cancelled" : status === "awaiting_confirmation" ? "waiting" : status,
          ...(status === "failed" && !unsupported ? batchFailure(errorCode) : { message: "" }) };
      }) };
    return { batch, changed: JSON.stringify(batch) !== JSON.stringify(previous) };
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    return null;
  }
}

export function loadAnalysisBatch(root) {
  let names;
  try { names = readdirSync(root); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const file = path.join(root, "batch.json");
  const recoveryFile = path.join(root, recoveryFileName);
  const temporary = names.filter(name => /^batch\.json\.[a-f\d-]+\.tmp$/u.test(name)).map(name => path.join(root, name));
  if (!names.includes("batch.json") && !names.includes(recoveryFileName) && !temporary.length) return null;
  const official = readBatchCopy(file);
  const recovered = official ?? readBatchCopy(recoveryFile) ?? temporary
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs).map(readBatchCopy).find(Boolean);
  if (!recovered) return { status: "recovery_required", message: recoveryMessage };
  if (!official || official.changed) {
    try {
      saveSync(recoveryFile, recovered.batch);
      renameSync(recoveryFile, file);
    } catch { return { status: "recovery_required", message: recoveryMessage }; }
  }
  rmSync(recoveryFile, { force: true });
  for (const copy of temporary) rmSync(copy, { force: true });
  return recovered.batch;
}

function options(body) {
  if (!Object.hasOwn(titles, body?.kind) || !Object.hasOwn(engines, body?.engine))
    throw fail("invalid_request", "请选择支持的结果类型和转写服务。");
  const { kind, engine } = body;
  if (engine === "local" && kind !== "transcript") throw fail("invalid_request", "本机转写只生成逐字稿。");
  const withFrames = kind === "script" || (kind === "notes" && body.withFrames === true);
  const config = kind === "transcript" ? null : parseAssistantConfig(body.config);
  const modelId = config ? hash([config.runtime || "api", config.baseUrl || "", config.model]) : "";
  const model = config?.model || config?.runtime || "";
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 320) : "";
  // 分镜脚本另配的视频模型（可选，只认接口）：整段视频交给它，收不了再退回上面的模型看关键帧
  const videoConfig = kind === "script" && body.videoConfig ? parseAssistantConfig({ ...body.videoConfig, runtime: undefined }) : null;
  const videoId = videoConfig ? hash([videoConfig.baseUrl, videoConfig.model]) : "";
  return { kind, engine, withFrames, config, model, modelId, title, videoConfig, videoId,
    key: kind === "transcript" ? `transcript-${engine}` : `${kind}-${engine}-${withFrames ? "frames" : "voice"}-${modelId}${videoId && `-${videoId}`}${kind === "notes" ? "-article" : ""}` };
}

function addArchiveFile(files, name, value) {
  const parts = name.split("/");
  let directory = files;
  for (const part of parts.slice(0, -1)) directory = directory[part] ||= {};
  directory[parts.at(-1)] = typeof value === "string" ? Buffer.from(value, "utf8") : value;
}

function result(request, entries, article) {
  const { key, kind, engine, withFrames, model, title } = request;
  // 视频标题一起存下，知识库里列出和引用时用
  const common = { key, kind, engine, withFrames, model, ...(title && { title }), createdAt: new Date().toISOString(), entries };
  if (article) {
    const chapters = [{ title: "视频核心观点", text: article.overview }, ...entries.map((entry, i) =>
      ({ title: `${i + 1}. ${entry.title}`, text: entry.text, figure: entry.figure })), { title: "AI 总结", text: article.summary }];
    const contents = chapters.map(({ title }) => {
      const slug = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, "").replace(/ /gu, "-");
      return `- [${title.replace(/[\\[\]]/gu, "\\$&")}](#${slug})`;
    });
    const markdown = [`# ${article.title}`, `> 来源链接：${article.sourceUrl}`, "## 目录", contents.join("\n"),
      ...chapters.flatMap(({ title, text, figure }) => [`## ${title}`, ...(figure ? [`![${title.replace(/[\\[\]]/gu, "\\$&")}](${figure})`] : []), text])].join("\n\n");
    return { ...common, article, figures: entries.filter(entry => entry.figure).length, markdown };
  }
  const markdown = [`# ${titles[kind]}`, ...entries.map(entry =>
    `[${clock(entry.startMs)}${entry.endMs == null ? "" : `–${clock(entry.endMs)}`}] ${entry.title ? `**${entry.title}**\n\n` : ""}${kind === "script" ? entry.text.replaceAll("\n", "  \n") : entry.text}`)];
  if (!entries.length) markdown.push("未识别到人声。");
  return { ...common, markdown: markdown.join("\n\n") };
}

function scriptEntries(frames, segments, durationMs) {
  let nextSegment = 0;
  return frames.map((frame, index) => {
    const startMs = index === 0 ? 0 : frame.timeMs;
    const endMs = frames[index + 1]?.timeMs ?? durationMs;
    const lines = [];
    while (nextSegment < segments.length && (segments[nextSegment].startMs < endMs || index === frames.length - 1))
      lines.push(segments[nextSegment++].text);
    return { startMs, endMs, title: `分镜 ${index + 1}`, text: [
      `画面：${frame.scene}`, `原声台词：${lines.join(" ")}`, `屏幕文字：${frame.screenText}`,
    ].join("\n") };
  });
}

export class VideoAnalysis {
  constructor({ directory, download, localAi, speech, downloadSpeech, readSubtitles = false, validId = /^\d{1,24}$/u,
    sourceUrl = id => `https://www.douyin.com/video/${id}`, media = { inspectVideo, extractAudio, extractAudioChunk, detectAudioSilences, planAudioSplits, extractFrames, extractFrameAt, visitVideoChunks }, transcribe = transcribeAudio, rateLimitDelayMs = DEFAULT_RATE_LIMIT_DELAY_MS }) {
    this.root = path.join(directory, "video-analysis");
    this.batchFile = path.join(this.root, "batch.json");
    this.download = download;
    this.speech = speech;
    this.downloadSpeech = downloadSpeech;
    this.validId = validId;
    this.sourceUrl = sourceUrl;
    this.localAi = localAi;
    this.media = media;
    this.transcribe = transcribe;
    this.readSubtitles = readSubtitles;
    this.rateLimitDelayMs = rateLimitDelayMs;
    this.jobs = new Map();
    // 这次运行里试过、收不了视频的模型：后面的作品直接走关键帧，不再白传一遍
    this.blind = new Set();
    this.batch = loadAnalysisBatch(this.root);
    this.batchRequest = null;
    if (this.batch?.status === "running") {
      const restored = this.batch;
      for (const item of restored.items) if (item.status === "running") item.status = "waiting";
      restored.status = "paused";
      this.persistBatch();
      if (!this.needsCredentials()) queueMicrotask(() => { if (this.batch === restored && restored.status === "paused") this.resumeBatch(); });
    }
  }

  directory(videoId) {
    if (!this.validId.test(videoId)) throw fail("invalid_video", "解析需要有效的作品编号。");
    return path.join(this.root, videoId);
  }

  async results(videoId) {
    const dir = path.join(this.directory(videoId), "results");
    const names = await optional(() => readdir(dir), []);
    const results = await Promise.all(names.filter(name => !name.startsWith(".") && name.endsWith(".json"))
      .map(name => readJson(path.join(dir, name))));
    return results.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async view(videoId) {
    const results = await this.results(videoId);
    return { job: this.jobs.get(videoId)?.view ?? null, results: results.filter(row => row.kind !== "subtitle") };
  }

  async importSubtitles(videoId, body) {
    const file = path.join(this.directory(videoId), "results", "subtitles.json");
    if (this.jobs.get(videoId)?.view.status === "running") throw fail("analysis_running", "请在该作品解析结束后再导入字幕。", 409);
    const entries = typeof body?.text === "string" ? parseSubtitles(body.text) : [];
    if (!entries.length) throw fail("invalid_subtitles", "没有读到有效时间码，请选择 UTF-8 编码的 SRT 或 VTT 字幕。");
    await save(file, { kind: "subtitle", createdAt: new Date().toISOString(), entries });
    return { count: entries.length };
  }

  async listNotes() {
    const notes = [];
    const videos = await optional(() => readdir(this.root, { withFileTypes: true }), []);
    for (const video of videos) {
      if (!video.isDirectory() || !this.validId.test(video.name)) continue;
      const resultsDirectory = path.join(this.root, video.name, "results");
      const files = await optional(() => readdir(resultsDirectory, { withFileTypes: true }), []);
      for (const file of files) {
        if (!file.isFile() || !file.name.startsWith("notes-") || !file.name.endsWith(".json")) continue;
        const result = await readJson(path.join(resultsDirectory, file.name));
        if (result?.kind !== "notes" || typeof result.key !== "string") continue;
        notes.push({
          videoId: video.name,
          key: result.key,
          title: typeof result.article?.title === "string" ? result.article.title : "",
          engine: typeof result.engine === "string" ? result.engine : "",
          withFrames: result.withFrames === true,
          model: typeof result.model === "string" ? result.model : "",
          createdAt: typeof result.createdAt === "string" ? result.createdAt : "",
        });
      }
    }
    return { notes: notes.sort((left, right) => {
      const time = (Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0);
      return time || left.videoId.localeCompare(right.videoId) || left.key.localeCompare(right.key);
    }) };
  }

  async cachedSource(videoId) {
    if (!this.validId.test(videoId ?? "")) return null;
    const file = path.join(this.directory(videoId), "source.mp4");
    return (await optional(() => stat(file)))?.isFile() ? file : null;
  }

  // track 是提前下好的音轨，只给本机转写用，用完即删
  start(videoId, body, track) {
    const dir = this.directory(videoId);
    const request = options(body);
    const existing = this.jobs.get(videoId);
    if (existing?.view.status === "running") {
      if (existing.view.resultKey !== request.key) throw fail("analysis_busy", "这条作品正在解析，可等待完成或先取消。", 409);
      return this.view(videoId);
    }
    for (const [key, item] of this.jobs) {
      if (this.jobs.size < 100) break;
      if (item.view.status !== "running") this.jobs.delete(key);
    }
    const controller = new AbortController();
    const view = { id: randomUUID(), kind: request.kind, engine: request.engine, withFrames: request.withFrames,
      resultKey: request.key, status: "running", stage: "prepare", message: "正在读取本机缓存" };
    const job = { controller, view };
    this.jobs.set(videoId, job);
    const signal = controller.signal;
    const notes = new Map();
    const update = (stage, message, patch) => {
      if (patch?.note) notes.set(stage, patch.note);
      Object.assign(view, { stage, message }, patch, notes.size ? { note: [...notes.values()].join(" ") } : null);
    };
    job.done = this.run(videoId, dir, request, signal, update, track).then(() => {
      Object.assign(view, { status: "completed", stage: "done", message: "解析完成" });
    }, error => {
      const message = error.message || "解析失败，请重试。";
      Object.assign(view, signal.aborted ? { status: "cancelled", message: "解析已取消" } :
        { status: "failed", errorCode: error.code || "analysis_failed",
          message: [request.config, request.videoConfig].filter(config => config?.apiKey)
            .reduce((text, config) => text.replaceAll(config.baseUrl, "[接口地址]").replaceAll(config.apiKey, "[已隐藏]"), message) });
    });
    return this.view(videoId);
  }

  async cancel(videoId) {
    const job = this.jobs.get(videoId);
    if (job?.view.status === "running") {
      job.controller.abort();
      await job.done;
    }
    return this.view(videoId);
  }

  async stop() {
    if (this.batch?.status === "running") await this.pauseBatch();
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.all([...jobs.map(job => job.done), this.batch?.done]);
  }

  /**
   * 批量解析：排成一队，一条做完再做下一条（公共转写服务和模型接口都经不起一起挤），页面关了也接着跑。
   * 同一时间只留一批；每条还是走 start()，结果存在各自视频名下，做过的会直接算完成。
   * body 带 retry 就是把这一批里没成的重新排上：true 是全部，视频编号是单独一条。
   */
  startBatch(body) {
    if (this.batch?.status === "recovery_required") throw fail("batch_recovery_required", this.batch.message, 409);
    if (body?.retry !== undefined) {
      if (!this.batch || this.batch.archived) throw fail("no_batch", "没有可以重试的批量解析。", 404);
      if (!this.batch.items.some(item => item.mediaType !== "image" && ["failed", "cancelled"].includes(item.status)
          && (body.retry === true || body.retry === item.videoId))) return this.batchView();
      this.restoreRequest(body.credentials);
      for (const item of this.batch.items)
        if (item.mediaType !== "image" && (item.status === "failed" || item.status === "cancelled") && (body.retry === true || body.retry === item.videoId))
          Object.assign(item, { status: "waiting", message: "" });
      if (this.batch.status !== "running") this.batch.done = this.drain(this.batch);
      return this.batchView();
    }
    if (this.batch && this.batch.status !== "done") throw fail("batch_busy", "上一批还没解析完，可以恢复或停止。", 409);
    const { items: rows, ...request } = body ?? {};
    const { kind } = options(request);
    const seen = new Set();
    const items = (Array.isArray(rows) ? rows : []).flatMap(row => {
      const videoId = typeof row?.videoId === "string" ? row.videoId : "";
      if (!this.validId.test(videoId) || seen.has(videoId)) return [];
      seen.add(videoId);
      return [{ videoId, title: typeof row.title === "string" ? row.title.trim().slice(0, 320) : "", status: "waiting", message: "" }];
    });
    if (!items.length || items.length > MAX_BATCH) throw fail("invalid_request", `一次选 1 到 ${MAX_BATCH} 条视频。`);
    if (this.batch?.summary?.key) {
      const previous = this.batch;
      saveSync(this.legacyCollectionRows(previous.id), { id: previous.id, items: previous.items.filter(item => item.status === "completed") });
    }
    this.batchRequest = request;
    this.batch = { id: randomUUID(), kind, items, request: storedRequest(request) };
    this.batch.done = this.drain(this.batch);
    return this.batchView();
  }

  async drain(batch) {
    Object.assign(batch, { status: "running", stopped: false, paused: false });
    this.persistBatch();
    for (let item; !batch.stopped && (item = batch.items.find(row => row.status === "waiting"));) {
      item.status = "running";
      this.persistBatch();
      try {
        await this.start(item.videoId, { ...this.batchRequest, title: item.title });
        const { done, view } = this.jobs.get(item.videoId);
        await done;
        Object.assign(item, { status: batch.paused && view.status === "cancelled" ? "waiting" : view.status,
          resultKey: view.resultKey, skipped: view.skipped, message: view.status === "completed" ? view.note ?? "" : view.message });
        if (view.errorCode) Object.assign(item, batchFailure(view.errorCode));
      } catch (error) {
        Object.assign(item, { status: "failed", ...batchFailure(error.code) });
      }
      this.persistBatch();
    }
    batch.status = batch.paused ? "paused" : "done";
    this.persistBatch();
  }

  persistBatch() {
    const { id, kind, status, items, request, archived, summary } = this.batch;
    saveSync(this.batchFile, { id, kind, archived, status, request, summary, items });
  }

  needsCredentials() {
    return !this.batchRequest && Boolean(this.batch?.request?.config?.credentialRef || this.batch?.request?.videoConfig?.credentialRef);
  }

  restoreRequest(credentials) {
    if (this.batchRequest) return;
    const saved = this.batch.request;
    const request = { ...saved };
    for (const field of ["config", "videoConfig"]) {
      const reference = saved[field];
      if (!reference?.credentialRef) continue;
      if (!credentials?.[field]?.apiKey) throw fail("batch_credentials_required", "请在 AI 设置中填写原队列使用的接口凭据，再继续解析。", 409);
      const config = parseAssistantConfig(reference.credentialRef === "video" ? { ...credentials[field], runtime: undefined } : credentials[field]);
      if (!config.baseUrl || addressDigest(config.baseUrl, reference.legacyAddress) !== reference.addressHash || hash(config.model) !== reference.modelHash)
        throw fail("batch_credentials_changed", "当前 AI 设置与队列使用的接口或模型不同。请恢复原配置后继续。", 409);
      request[field] = config;
    }
    this.batchRequest = request;
  }

  async pauseBatch() {
    const batch = this.batch;
    if (batch?.status === "running") {
      Object.assign(batch, { stopped: true, paused: true });
      const current = batch.items.find(item => item.status === "running");
      if (current) await this.cancel(current.videoId);
      await batch.done;
    }
    return this.batchView();
  }

  resumeBatch(credentials) {
    if (this.batch?.status === "paused") {
      this.restoreRequest(credentials);
      this.batch.done = this.drain(this.batch);
    }
    return this.batchView();
  }

  async cancelBatch() {
    const batch = this.batch;
    if (batch?.status === "running") {
      batch.stopped = true;
      batch.paused = false;
      for (const item of batch.items) if (item.status === "waiting") item.status = "cancelled";
      const current = batch.items.find(item => item.status === "running");
      if (current) await this.cancel(current.videoId);
      await batch.done;
    } else if (batch?.status === "paused") {
      for (const item of batch.items) if (item.status === "waiting") item.status = "cancelled";
      batch.status = "done";
      this.persistBatch();
    }
    return this.batchView();
  }

  batchView() {
    const batch = this.batch;
    if (batch?.status === "recovery_required") return { batch: null, recovery: batch.message };
    return { batch: batch ? { id: batch.id, kind: batch.kind, status: batch.status, archived: batch.archived,
      credentialsRequired: this.needsCredentials(), summary: batch.summary, items: batch.items.map(item => ({ ...item,
      message: item.status === "running" ? this.jobs.get(item.videoId)?.view.message ?? "" : item.message })) } : null };
  }

  async batchSummary() {
    if (!this.batch?.summary?.key) return null;
    return this.readCollection(this.batch.id, this.batch);
  }

  legacyCollectionRows(batchId) {
    return path.join(this.root, "collection-batches", `${batchId}.json`);
  }

  async readCollection(batchId, batch = this.batch) {
    if (!/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(batchId))
      throw fail("invalid_summary_id", "收藏夹主题综述编号无效。", 400);
    const file = path.join(this.root, "collections", `${batchId}.json`);
    const summary = await readJson(file);
    if (!summary || summary.batchId) return summary;
    const old = batch?.id === batchId ? batch : await readJson(this.legacyCollectionRows(batchId));
    if (old) {
      const exportItems = old.items.filter(item => item.status === "completed" && resultKeyValid(item.resultKey))
        .map(item => ({ recordId: item.videoId, title: item.title, resultKey: item.resultKey }));
      return { ...summary, batchId, exportItems };
    }
    return { ...summary, batchId };
  }

  async collectionSummary(batchId) {
    const summary = await this.readCollection(batchId);
    if (!summary) throw fail("summary_not_found", "没有找到这份收藏夹主题综述。", 404);
    return summary;
  }

  async exportBatchZip(batchId, signal) {
    const batch = this.batch?.status === "recovery_required" ? null : this.batch;
    if (!batch && !batchId) throw fail("no_batch", "没有可导出的批量解析结果。", 404);
    const summary = batchId ? await this.collectionSummary(batchId) : await this.batchSummary();
    const items = !batchId || batch?.id === batchId && !summary?.exportItems
      ? batch.items.filter(item => item.status === "completed").map(item => ({ recordId: item.videoId, title: item.title,
        resultKey: item.resultKey ?? this.jobs.get(item.videoId)?.view.resultKey }))
      : summary.exportItems;
    if (!items) throw fail("missing_collection_sources", "这份旧综述缺少对应的批次清单，无法导出整夹。", 409);
    const files = {};
    if (summary?.markdown) addArchiveFile(files, "00-收藏夹主题综述.md", summary.markdown);
    let index = 1;
    for (const { recordId, title: recordTitle, resultKey } of items) {
      if (!resultKeyValid(resultKey)) continue;
      const dir = this.directory(recordId);
      const result = await readJson(path.join(dir, "results", `${resultKey}.json`));
      if (!result?.markdown) continue;
      const title = String(result.article?.title || recordTitle || recordId).replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "_").trim().slice(0, 80) || recordId;
      const number = String(index++).padStart(2, "0");
      const stem = `notes/${number}-${title}`;
      let figureIndex = 0;
      let markdown = result.markdown.replace(/!\[([^\]]*)\]\(data:(image\/(?:png|jpeg|webp));base64,([^)]+)\)/gu,
        (_, alt, mime, encoded) => {
          const extension = mime === "image/jpeg" ? "jpg" : mime.slice("image/".length);
          const asset = `assets/${number}-${title}-${++figureIndex}.${extension}`;
          addArchiveFile(files, asset, Buffer.from(encoded, "base64"));
          return `![${alt}](../${asset})`;
        });
      if (result.kind === "ocr") {
        for (const [imageIndex, entry] of result.entries.entries()) {
          const filename = result.imageAssets?.[imageIndex];
          if (typeof filename !== "string" || !imageAssetName.test(filename)) continue;
          const extension = path.extname(filename).slice(1);
          const asset = `assets/${number}-${title}-ocr-${imageIndex + 1}.${extension}`;
          const bytes = await optional(() => readFile(path.join(dir, "images", filename)));
          if (!bytes) continue;
          addArchiveFile(files, asset, bytes);
          const heading = `## ${entry.title}\n\n`;
          markdown = markdown.replace(heading, `${heading}![${entry.title}](../${asset})\n\n`);
        }
      }
      if (result.kind === "script") {
        // The stored shot list determines the required images. Whole-video analysis has no keyframe manifest.
        const localFrames = result.source === "video" ? null : await readJson(path.join(dir, "frames.json"));
        const frames = new Map((Array.isArray(localFrames) ? localFrames : []).map(frame => [frame.timeMs, frame]));
        const openingFrame = localFrames?.[0];
        for (const [frameIndex, entry] of result.entries.entries()) {
          signal?.throwIfAborted();
          const frame = frameIndex === 0 && entry.startMs === 0 ? openingFrame : frames.get(entry.startMs);
          const shot = frameIndex + 1;
          const { bytes, extension } = await this.storyboardFrame(dir, entry.startMs, frame, recordTitle || result.title || recordId, shot, signal);
          const asset = `assets/${number}-frame-${shot}${extension}`;
          addArchiveFile(files, asset, bytes);
          const heading = `**${entry.title}**\n\n`;
          const image = `![分镜 ${shot}](../${asset})`;
          markdown = entry.title && markdown.includes(heading) ? markdown.replace(heading, () => `${heading}${image}\n\n`) : `${markdown}\n\n${image}`;
        }
      }
      addArchiveFile(files, `${stem}.md`, markdown);
    }
    if (!Object.keys(files).length) throw fail("empty_batch_export", "这一批还没有可导出的已解析内容。", 409);
    return zipSync(files, { level: 6 });
  }

  async storyboardFrame(dir, startMs, frame, title, shot, signal) {
    if (typeof frame?.file === "string" && /^[\w-]+\.(?:jpg|png|webp)$/u.test(frame.file)) {
      const bytes = await optional(() => readFile(path.join(dir, "frames", frame.file)));
      if (bytes?.length) return { bytes, extension: path.extname(frame.file) };
    }
    const missing = fail("missing_storyboard_frame", `「${title}」第 ${shot} 个镜头（${clock(startMs)}）缺少可用附图。请恢复本机关键帧或原片后重试。`, 409);
    const source = path.join(dir, "source.mp4");
    if (!(await optional(() => stat(source)))?.isFile()) throw missing;
    const output = path.join(dir, `.storyboard-${randomUUID()}.jpg`);
    try {
      await this.media.extractFrameAt(source, output, frame?.timeMs ?? startMs, signal);
      const bytes = await optional(() => readFile(output));
      if (bytes?.length) return { bytes, extension: ".jpg" };
    } catch (cause) {
      signal?.throwIfAborted();
      missing.cause = cause;
    } finally { await rm(output, { force: true }); }
    throw missing;
  }

  async runLocal(videoId, dir, request, signal, update, track) {
    if (!this.speech) throw fail("speech_unavailable", "当前平台不支持本机转写。");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    let source = await this.cachedSource(videoId) ?? track;
    let downloadedSource = track;
    try {
      if (!source) {
        update("download", "正在从抖音读取音轨");
        source = downloadedSource = await this.downloadSpeech(videoId, dir, signal);
      }
      const media = await this.media.inspectVideo(source, signal);
      await this.readCaptions(source, media, dir, signal, update);
      const entries = media.hasAudio ? await this.speech.transcribe(source, dir, media.durationMs, signal, update) : [];
      await save(path.join(dir, "results", `${request.key}.json`), result(request, entries), signal);
      await rm(path.join(dir, "local-speech.json"), { force: true });
    } finally {
      if (downloadedSource) await rm(downloadedSource, { force: true });
    }
  }

  async readCaptions(source, media, dir, signal, update) {
    const file = path.join(dir, "results", "subtitles.json");
    if (!this.readSubtitles || !Number.isInteger(media.subtitleStream) || await optional(() => stat(file))) return;
    try {
      const entries = await extractMovText(source, media.subtitleStream, signal);
      if (entries.length) await save(file, { kind: "subtitle", createdAt: new Date().toISOString(), entries }, signal);
    } catch {
      signal.throwIfAborted();
      update("subtitle", "继续解析音轨", { note: "内嵌字幕读取失败，可单独导入 SRT 或 VTT。" });
    }
  }

  // 在线转写仍复用已转换的 MP3，切换转写服务或断点续跑时无需重新拉取音轨。
  async prepareAudio(videoId, dir, source, media, signal, update) {
    const audio = path.join(dir, "audio.mp3");
    const info = path.join(dir, "audio.json");
    const cached = await readJson(info);
    if (cached && (media || cached.durationMs) && (cached.silent || await optional(() => stat(audio)))) {
      return { ...cached, audio };
    }
    let track;
    try {
      if (!source) {
        update("download", "正在从抖音读取音轨");
        track = await this.downloadSpeech(videoId, dir, signal);
        media = await this.media.inspectVideo(track, signal);
      }
      update("audio", "正在提取音轨");
      let data;
      await atomic(audio, async temp => {
        const { silent } = await this.media.extractAudio(source ?? track, temp, signal, media);
        data = { durationMs: media.durationMs, silent };
      }, signal);
      await save(info, data, signal);
      return { audio, ...data };
    } finally {
      if (track) await rm(track, { force: true });
    }
  }

  async run(videoId, dir, request, signal, update, track) {
    const output = key => path.join(dir, "results", `${key}.json`);
    const saved = await readJson(output(request.key));
    if (request.engine === "local") return saved ? undefined : this.runLocal(videoId, dir, request, signal, update, track);
    // 分镜脚本优先让模型看整段视频：另配了视频模型就用它，没配就试上面的模型（本机 Codex / Claude Code 收不了）；
    // 以前按关键帧拆的不拦着重拆
    const wantWatch = request.kind === "script" && (request.videoConfig || !request.config.runtime);
    const watch = wantWatch && !this.blind.has(request.videoId || request.modelId);
    // 加配图之前写的笔记没有 figures，同样可以重做一次
    const redo = watch ? saved?.source !== "video" : request.kind === "notes" && saved?.article && saved.figures === undefined;
    if (saved && !redo) {
      if (request.kind === "transcript" && saved.intermediate) {
        const { intermediate, ...transcript } = saved;
        await save(output(request.key), transcript, signal);
      }
      update("done", "已复用本机解析", { skipped: true });
      return;
    }
    signal.throwIfAborted();
    let source = await this.cachedSource(videoId);
    const audioOnly = request.kind === "transcript" && this.downloadSpeech;
    if (!source && !audioOnly) {
      source = path.join(dir, "source.mp4");
      update("download", "正在下载原片");
      const file = await this.download(videoId, signal);
      await atomic(source, async temp => {
        try { await link(file, temp); }
        catch (error) {
          if (!["EXDEV", "EPERM", "ENOTSUP", "EACCES"].includes(error.code)) throw error;
          await copyFile(file, temp);
        }
      }, signal);
    }
    const metadataFile = path.join(dir, "media.json");
    let media = source && await readJson(metadataFile);
    if (source && !media) {
      media = await this.media.inspectVideo(source, signal);
      await save(metadataFile, media, signal);
    }
    if (source) await this.readCaptions(source, media, dir, signal, update);
    const transcriptRequest = options({ kind: "transcript", engine: request.engine, title: request.title });
    let transcript = await readJson(output(transcriptRequest.key));
    if (!transcript) {
      let entries = [];
      if (!source || media.hasAudio) {
        const { audio, silent, durationMs } = await this.prepareAudio(videoId, dir, source, media, signal, update);
        media ??= { durationMs };
        if (!silent) {
          const longAudio = media.durationMs > AUDIO_CHUNK_TARGET_MS + 30_000 && typeof this.media.extractAudioChunk === "function";
          try {
            if (longAudio) {
              ({ entries } = await this.transcribeLongAudio(dir, audio, media, request, signal, update));
            } else {
              update("asr", `正在使用${engines[request.engine]}转写音轨`);
              entries = await this.transcribe({ engine: request.engine, audioPath: audio, signal, onProgress: message => update("asr", message) });
            }
          } catch (error) {
            // Qwen3-ASR 是首选，但它是公共服务，额度用完或连不上时改用必剪：
            // 按必剪重跑，复用本机音轨，结果记在必剪名下，面板按 resultKey 跟过去
            if (request.engine !== "qwen" || error.fallbackAttempted || signal.aborted) throw error;
            const fallback = { ...request, engine: "bcut", key: request.key.replace("-qwen", "-bcut") };
            update("asr", "Qwen3-ASR 这次没转写成功，改用必剪", { engine: "bcut", resultKey: fallback.key,
              note: `Qwen3-ASR 这次没转写成功，改用了必剪。原因：${error.message || "未知错误"}` });
            return this.run(videoId, dir, fallback, signal, update);
          }
          entries = entries.filter(row => row.text?.trim() && Number.isFinite(row.startMs) && Number.isFinite(row.endMs) && row.startMs < media.durationMs)
            .map(row => ({ startMs: Math.max(0, Math.round(row.startMs)), endMs: Math.min(media.durationMs, Math.max(0, Math.round(Math.max(row.startMs, row.endMs)))), text: row.text.trim() }))
            .sort((a, b) => a.startMs - b.startMs);
        }
      }
      transcript = { ...result(transcriptRequest, entries), ...(request.kind !== "transcript" && { intermediate: true }) };
      await save(output(transcript.key), transcript, signal);
    }
    if (request.kind === "transcript") return;
    let shots = null;
    if (watch) shots = await this.watch(source, media, request, signal, update);
    else if (wantWatch) {
      const videoModel = (request.videoConfig ?? request.config).model;
      update("video", `${videoModel} 不支持整段视频，改按关键帧识别`, { note: `${videoModel} 不支持直接读取整段视频，已改按关键帧识别。` });
    }
    if (watch && !shots && saved) return;
    let frames = shots ?? [];
    if (!shots && request.withFrames) frames = await this.describe(dir, source, media, request, signal, update);
    let entries, article;
    let condensedFile = null;
    if (request.kind === "script") entries = scriptEntries(frames, transcript.entries, media.durationMs);
    else {
      const evidence = [...transcript.entries, ...frames.map((frame, i) => ({
        startMs: frame.timeMs, endMs: frames[i + 1]?.timeMs ?? media.durationMs,
        text: `画面：${frame.scene}\n屏幕文字：${frame.screenText}`,
      }))].sort((a, b) => a.startMs - b.startMs);
      if (!evidence.length) throw fail("no_speech", "没有识别到口播，请勾选「结合画面」生成笔记。");
      condensedFile = path.join(dir, "notes-condensed", `${hash([request.modelId, evidence])}.json`);
      const doc = await makeStudyNotes({ config: request.config, localAi: this.localAi, evidence, title: request.title, signal,
        onProgress: message => update("notes", message),
        loadCondensed: () => readJson(condensedFile),
        saveCondensed: rows => save(condensedFile, rows, signal) });
      entries = [];
      for (const { figure, ...entry } of doc.entries) {
        if (figure) {
          update("figures", "正在截取配图");
          entry.figure = await this.figure(dir, source, entry, media.durationMs, signal);
        }
        entries.push(entry);
      }
      article = { title: doc.title, overview: doc.overview, summary: doc.summary, sourceUrl: this.sourceUrl(videoId) };
    }
    await save(output(request.key), { ...result(request, entries, article), ...(shots && { source: "video", model: (request.videoConfig ?? request.config).model }) }, signal);
    if (condensedFile) await rm(condensedFile, { force: true }).catch(() => {});
  }

  /** 长音频先按停顿切段再逐段转写并落盘断点，Qwen 中途耗尽额度时保留已完成段原地切到必剪。 */
  async transcribeLongAudio(dir, audio, media, request, signal, update) {
    const cacheFile = path.join(dir, "asr-chunks", `${request.engine}.json`);
    let state = await readJson(cacheFile);
    if (!state || state.durationMs !== media.durationMs || !Array.isArray(state.chunks) || !state.chunks.length) {
      update("asr", "正在分析音轨停顿以分段转写");
      let silences = [];
      if (typeof this.media.detectAudioSilences === "function") {
        try { silences = await this.media.detectAudioSilences(audio, signal); }
        catch (error) { if (signal.aborted) throw error; }
      }
      const planner = this.media.planAudioSplits ?? planAudioSplits;
      const ranges = planner(media.durationMs, silences);
      state = {
        durationMs: media.durationMs,
        engine: request.engine,
        chunks: ranges.map(({ startMs, endMs }) => ({ startMs, endMs, done: false, entries: [] })),
      };
      await save(cacheFile, state, signal);
    }

    let activeEngine = request.engine;
    const total = state.chunks.length;
    for (let i = 0; i < total; i++) {
      signal.throwIfAborted();
      const chunk = state.chunks[i];
      if (chunk.done) continue;
      const chunkFile = path.join(dir, `.asr-chunk-${randomUUID()}.mp3`);
      try {
        const chunkInfo = await this.media.extractAudioChunk(audio, chunkFile, { startMs: chunk.startMs, endMs: chunk.endMs }, signal);
        if (chunkInfo?.silent) {
          chunk.done = true;
          chunk.entries = [];
          await save(cacheFile, state, signal);
          continue;
        }
        const runChunkAsr = async (engineName) => {
          const label = `正在使用${engines[engineName]}转写音轨（第 ${i + 1}/${total} 段，${clock(chunk.startMs)}–${clock(chunk.endMs)}）`;
          update("asr", label);
          for (let attempt = 0; ; attempt++) {
            try {
              return await this.transcribe({
                engine: engineName,
                audioPath: chunkFile,
                signal,
                onProgress: message => update("asr", `${message}（第 ${i + 1}/${total} 段，${clock(chunk.startMs)}–${clock(chunk.endMs)}）`),
              });
            } catch (error) {
              if (signal.aborted) throw error;
              if (attempt === 0 && error?.retryable === true && error.code !== "qwen_quota") {
                await delay(this.rateLimitDelayMs, undefined, { signal });
                update("asr", `${label}，正在重试`);
                continue;
              }
              throw error;
            }
          }
        };

        let rawEntries;
        try {
          rawEntries = await runChunkAsr(activeEngine);
        } catch (error) {
          if (signal.aborted || activeEngine !== "qwen") {
            if (activeEngine !== request.engine && error && typeof error === "object") error.fallbackAttempted = true;
            throw error;
          }
          if (state.chunks.every(item => !item.done)) {
            await rm(cacheFile, { force: true }).catch(() => {});
            throw error;
          }
          activeEngine = "bcut";
          update("asr", `Qwen3-ASR 这次没转写成功，改用必剪（第 ${i + 1}/${total} 段）`, {
            note: `Qwen3-ASR 转写中途失败，已改用必剪继续后续分段。原因：${error.message || "未知错误"}`,
          });
          try {
            rawEntries = await runChunkAsr(activeEngine);
          } catch (fallbackError) {
            if (fallbackError && typeof fallbackError === "object") fallbackError.fallbackAttempted = true;
            throw fallbackError;
          }
        }
        const chunkEndCap = Math.min(chunk.endMs, media.durationMs);
        chunk.entries = (Array.isArray(rawEntries) ? rawEntries : [])
          .filter(row => row.text?.trim() && Number.isFinite(row.startMs) && Number.isFinite(row.endMs))
          .map(row => {
            const startMs = Math.max(chunk.startMs, Math.min(chunkEndCap, Math.round(chunk.startMs + row.startMs)));
            const endMs = Math.max(startMs, Math.min(chunkEndCap, Math.round(chunk.startMs + Math.max(row.startMs, row.endMs))));
            return { startMs, endMs, text: row.text.trim() };
          })
          .filter(row => row.startMs < chunkEndCap)
          .sort((a, b) => a.startMs - b.startMs);
        chunk.done = true;
        await save(cacheFile, state, signal);
      } finally {
        await rm(chunkFile, { force: true }).catch(() => {});
      }
    }
    const entries = state.chunks.flatMap(chunk => chunk.entries ?? []).sort((a, b) => a.startMs - b.startMs);
    await rm(cacheFile, { force: true }).catch(() => {});
    return { entries };
  }

  /**
   * 截这一章引用的那段原片中间的一帧当配图；截不到就不配，笔记照出。
   * ponytail: 图以 data URI 存在结果里，导出的 Markdown 自带图片，也不用另开带鉴权的图片接口；
   * 一篇配图很多时结果会到几 MB，嫌大再改成存文件 + 接口。
   */
  async figure(dir, source, { startMs, endMs }, durationMs, signal) {
    const file = path.join(dir, `.figure-${randomUUID()}.jpg`);
    try {
      // 片尾最后半秒可能已经没有画面帧
      await this.media.extractFrameAt(source, file, Math.max(0, Math.min(Math.round((startMs + endMs) / 2), durationMs - 500)), signal);
      return `data:image/jpeg;base64,${(await readFile(file)).toString("base64")}`;
    } catch (error) {
      if (signal.aborted) throw error;
      return undefined;
    } finally { await rm(file, { force: true }).catch(() => {}); }
  }

  /** 优先直传，只有视频或模型无法完成这条路径时才退回关键帧。 */
  async watch(source, media, request, signal, update) {
    const config = request.videoConfig ?? request.config;
    const size = (await stat(source)).size;
    try {
      if (size > MAX_VIDEO_BYTES) return await this.watchChunks(source, size, media.durationMs, request, signal, update);
      update("video", `正在把整段视频交给 ${config.model} 拆镜头`);
      return await describeVideo({ config, videoPath: source, durationMs: media.durationMs, signal });
    } catch (error) {
      signal.throwIfAborted();
      if (error.code === "video_unsupported") this.blind.add(request.videoId || request.modelId);
      else if (!(error instanceof VideoAnalysisMediaError) && !["invalid_model_output", "video_rejected", "video_too_large"].includes(error.code)) throw error;
      const reason = error.code === "tool_failed" ? `媒体工具无法无损切出 MP4。${error.message}` : error.message;
      const note = error.code === "video_unsupported" ? `${config.model} 不支持直接读取整段视频，已改按关键帧识别。` : `已改用关键帧。原因：${reason}`;
      update("video", note, { note });
      return null;
    }
  }

  async watchChunks(source, size, durationMs, request, signal, update) {
    const config = request.videoConfig ?? request.config;
    const file = path.join(path.dirname(source), "descriptions", request.videoId || request.modelId, "video-chunks.json");
    const completed = await readJson(file) ?? [];
    const resumeMs = completed.at(-1)?.endMs ?? 0;
    update("video", "正在按原片关键帧无损切分视频");
    await this.media.visitVideoChunks({ source, size, durationMs, resumeMs, signal }, async part => {
      const { startMs, endMs } = part;
      const index = completed.length + 1;
      const message = `正在把第 ${index}/${index + part.remaining} 段视频交给 ${config.model} 拆镜头（${clock(startMs)}–${clock(endMs)}）`;
      let firstFailure;
      let rateLimitRetries = 0;
      for (let invalidAttempts = 0; ; ) {
        update("video", invalidAttempts ? `${message}，正在重试镜头识别` : message);
        try {
          const relative = await describeVideo({ config, videoPath: part.filePath, durationMs: part.durationMs, signal });
          const shots = relative.map(shot => ({ ...shot, timeMs: Math.max(startMs, shot.timeMs + part.originMs) }))
            .filter((shot, i, all) => shot.timeMs < endMs && shot.timeMs !== all[i + 1]?.timeMs);
          if (!shots.length) throw fail("invalid_model_output", "本段没有有效镜头。", 502);
          completed.push({ startMs, endMs, shots });
          // 已返回的有效镜头先原子落盘，即使此时点了停止，也能从下一段继续。
          await save(file, completed);
          return;
        } catch (error) {
          signal.throwIfAborted();
          if (error.httpStatus === 429 && rateLimitRetries < MAX_RATE_LIMIT_RETRIES) {
            const waitMs = this.rateLimitDelayMs * (2 ** rateLimitRetries);
            rateLimitRetries += 1;
            update("video", `${message}（接口限流，稍后重试）`);
            await delay(waitMs, undefined, { signal });
            continue;
          }
          if (error.code !== "invalid_model_output") throw withOriginalDiagnostic(error, firstFailure);
          if (invalidAttempts) throw fail("invalid_model_output", `第 ${index} 段重试后仍未取得有效镜头。${withOriginalDiagnostic(error, firstFailure).message}`, 502);
          firstFailure = error;
          invalidAttempts += 1;
        }
      }
    });
    const frames = [];
    for (const { startMs, shots } of completed) {
      const last = frames.at(-1);
      // 一段中的重复画面仍可代表不同镜头，只合并接缝两侧相同的画面和屏幕文字。
      const same = shots[0].timeMs === startMs && last?.scene === shots[0].scene && last.screenText === shots[0].screenText;
      frames.push(...(same ? shots.slice(1) : shots));
    }
    return frames;
  }

  async describe(dir, source, media, request, signal, update) {
    if (request.config.runtime === "claude" || request.config.runtime === "workbuddy")
      throw fail("vision_unsupported", `当前 ${runtimeLabel(request.config.runtime, request.config.model)} 接入仅支持文本。可改做口播笔记，或选择 Codex 或支持图片的接口模型。`);
    const manifest = path.join(dir, "frames.json");
    const directory = path.join(dir, "frames");
    let frames = await readJson(manifest);
    if (!frames) {
      update("frames", "正在提取关键帧");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const extracted = await this.media.extractFrames(source, directory, signal, media, {
        onProgress: percent => update("frames", `正在提取关键帧（${percent}%）`),
      });
      if (!extracted.length) throw fail("no_frames", "没有从原片中提取到可读取的画面。");
      frames = extracted.map(({ timeMs, filePath }) => ({ timeMs, file: path.relative(directory, filePath) }));
      await save(manifest, frames, signal);
    }
    const entries = await Promise.all(frames.map(async (frame, index) => {
      const cached = path.join(dir, "descriptions", request.modelId, `${frame.timeMs}.json`);
      return { number: index + 1, timeMs: frame.timeMs, filePath: path.join(directory, frame.file), cached, description: await readJson(cached) };
    }));
    const missing = entries.filter(entry => !entry.description);
    if (!missing.length) return entries.map(entry => ({ ...entry.description, timeMs: entry.timeMs }));

    const codex = request.config.runtime === "codex";
    let completed = entries.length - missing.length;
    let batchLimit = FRAME_BATCH_SIZE;
    let activeLimit = codex ? 1 : VISION_CONCURRENCY;
    let rateLimitUntil = 0;
    let nextIndex = 0;
    let inFlight = 0;
    const slots = new EventEmitter();
    const poolAbort = new AbortController();
    const batchSignal = AbortSignal.any([signal, poolAbort.signal]);

    const progressMessage = (extra = "") => {
      const suffix = extra || (batchLimit < FRAME_BATCH_SIZE ? `每批 ${batchLimit} 张` : "");
      return `正在识别画面 ${completed}/${entries.length}${suffix ? `（${suffix}）` : ""}`;
    };
    const shrinkBatchLimit = (size, httpStatus) => {
      if (size >= batchLimit) return;
      batchLimit = size;
      const reason = httpStatus === 413 ? "单批图片体积超出接口限制" : "模型接口限制图片数量";
      update("vision", progressMessage(), { note: `${reason}，本次改为每批 ${size} 张。` });
    };

    // 每一次模型调用都在这里领名额，包括原批重试和拆出的小批。
    const callModel = async items => {
      for (let attempt = 0; ; attempt++) {
        for (;;) {
          batchSignal.throwIfAborted();
          const remaining = rateLimitUntil - Date.now();
          if (remaining > 0) await delay(remaining, undefined, { signal: batchSignal });
          else if (inFlight >= activeLimit) await once(slots, "release", { signal: batchSignal });
          else break;
        }
        inFlight++;
        try {
          const step = `识别画面（关键帧 ${items[0].number}–${items.at(-1).number}/${entries.length}）`;
          const options = { config: request.config, frames: items, signal: batchSignal, step };
          return codex ? await describeCodexFrames({ ...options, localAi: this.localAi }) : await describeFrames(options);
        } catch (error) {
          if (batchSignal.aborted || error.httpStatus !== 429 || attempt >= MAX_RATE_LIMIT_RETRIES) throw error;
          activeLimit = Math.max(1, activeLimit - 1);
          rateLimitUntil = Math.max(rateLimitUntil, Date.now() + this.rateLimitDelayMs * (2 ** attempt));
          update("vision", progressMessage("接口限流，稍后重试"));
        } finally {
          inFlight--;
          slots.emit("release");
        }
      }
    };

    const runChunk = async (items, firstFailure) => {
      let fresh;
      for (let attempt = 0; ; attempt++) {
        try {
          fresh = await callModel(items);
          break;
        } catch (error) {
          if (batchSignal.aborted) throw error;
          const invalid = error.code === "invalid_model_output";
          if (invalid && attempt === 0) {
            firstFailure ??= error;
            continue;
          }
          const rejected = isMultiImageReject(error);
          if (items.length === 1 || codex || (!invalid && !rejected)) throw withOriginalDiagnostic(error, firstFailure);

          const step = items.length > 3 ? 3 : 1;
          let largestSuccess = 0;
          for (let i = 0; i < items.length;) {
            const chunk = items.slice(i, i + Math.min(step, batchLimit));
            largestSuccess = Math.max(largestSuccess, await runChunk(chunk, firstFailure));
            i += chunk.length;
          }
          if (rejected) shrinkBatchLimit(largestSuccess, error.httpStatus);
          return largestSuccess;
        }
      }
      for (const [i, entry] of items.entries()) {
        entry.description = fresh[i];
        await save(entry.cached, entry.description, batchSignal);
      }
      completed += items.length;
      update("vision", progressMessage());
      return items.length;
    };

    update("vision", progressMessage());
    const worker = async () => {
      try {
        while (!batchSignal.aborted && nextIndex < missing.length) {
          const batch = missing.slice(nextIndex, nextIndex + batchLimit);
          nextIndex += batch.length;
          await runChunk(batch);
        }
      } catch (error) {
        poolAbort.abort(error);
      }
    };
    await Promise.all(Array.from({ length: Math.min(activeLimit, Math.ceil(missing.length / FRAME_BATCH_SIZE)) }, worker));
    batchSignal.throwIfAborted();
    return entries.map(entry => ({ ...entry.description, timeMs: entry.timeMs }));
  }
}
