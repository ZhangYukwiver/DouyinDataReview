import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { copyFile, link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { zipSync } from "fflate";
import { parseAssistantConfig } from "./assistant/chat.mjs";
import { transcribeAudio } from "./videoAnalysisAsr.mjs";
import { extractAudio, extractFrameAt, extractFrames, inspectVideo } from "./videoAnalysisMedia.mjs";
import { describeCodexFrames, describeFrames, describeVideo, makeCollectionSummary, makeStudyNotes } from "./videoAnalysisModel.mjs";
import { runtimeLabel } from "./localAi.mjs";

const titles = { transcript: "带时间戳的逐字稿", script: "原片分镜脚本", notes: "学习笔记", ocr: "图文 OCR" };
const engines = { bcut: "必剪", qwen: "Qwen3-ASR", cloud: "云端 ASR" };
// ponytail: 一批最多 100 条；每条要几分钟，再多也是排到明天，真有人要再放开
const MAX_BATCH = 100;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const allowedImageHosts = ["douyinpic.com", "douyinvod.com"];
const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const reconciliationMessage = "云端积分对账接口无法使用。请检查网关地址、版本及会话后继续，原扣点记录已保留。";
const reconciliationPendingMessage = "积分对账尚未确认，请稍后重试。";
const retryableReconciliation = error => ["operation_in_progress", "cloud_gateway_unreachable"].includes(error?.code)
  || error?.name === "TimeoutError";
const pendingBilling = error => retryableReconciliation(error) || ["reconciliation_pending", "reconciliation_unavailable"].includes(error?.code);
const taskStatuses = ["missing", "active", "settled", "refunded"];
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
const confirmation = points => Number.isFinite(points) && points >= 0 ? points : undefined;
const membershipOf = account => ["monthly", "annual"].includes(account?.membership) ? account.membership : null;
const confirmedBilling = value => ({ chargedPoints: confirmation(value?.chargedPoints) ?? 0, refundedPoints: confirmation(value?.refundedPoints) ?? 0 });
const operationIdValid = value => typeof value === "string" && /^[\w-]{8,100}$/u.test(value);
const resultKeyValid = value => typeof value === "string" && /^[\w-]{1,160}$/u.test(value);
const imageAssetName = /^\d+\.(?:jpg|png|webp)$/u;
const receiptFile = (dir, key) => path.join(dir, "pending", `${key}.json`);
const attemptDir = (dir, state) => path.join(dir, "pending", state.operationId, state.attemptId);
const recoveryMessage = "批次文件已损坏，无法从临时副本恢复。请恢复有效的 batch.json 备份后重启采集器。";
const recoveryFileName = "batch.recovery.json";
const blockedRecoveryMessage = "批次文件暂时无法写入，脱敏副本已保存在 batch.recovery.json。请解除文件占用或检查目录权限后重启采集器。";
const unwritableRecoveryMessage = "无法保存脱敏批次副本，已保留现有恢复文件。请检查 video-analysis 目录权限后重启采集器。";
const batchErrors = {
  download_failed: "没有取得原片。", provider_error: "模型接口请求失败，请检查 AI 设置。",
  invalid_config: "AI 配置无效，请检查设置。", no_speech: "未识别到可用口播。",
  insufficient_credits: "积分余额不足。", delivery_pending: "积分已结算，结果还未发布。恢复本机结果后可重试。",
  reconciliation_pending: "正在核对上次的积分记录。", reconciliation_unavailable: reconciliationMessage,
  quote_changed: "本机报价有变化，请确认后继续。",
};
const clock = ms => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.${String(Math.floor(ms % 1000 / 100))}`;
};

async function optional(operation, otherwise = null) {
  try { return await operation(); }
  catch (error) { if (error.code === "ENOENT") return otherwise; throw error; }
}
function allowedImageUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw fail("invalid_image_url", "图文作品返回的图片地址无效。", 400); }
  if (url.protocol !== "https:" || !allowedImageHosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`)))
    throw fail("invalid_image_url", "图片地址不属于支持的平台 CDN。", 400);
  return url;
}

function sourceLink(value) {
  if (!value) return "";
  const url = new URL(value);
  url.username = url.password = "";
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/$/u, "");
  return url.href;
}

async function fetchImage(urlValue, signal) {
  let imageUrl = allowedImageUrl(urlValue);
  let response;
  for (let redirect = 0; redirect < 4; redirect += 1) {
    response = await fetch(imageUrl.href, { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get("location");
    if (!location) throw fail("image_redirect_invalid", "图文图片地址跳转无效。", 502);
    imageUrl = allowedImageUrl(new URL(location, imageUrl).href);
  }
  if (!response.ok || !response.body) throw fail("image_download_failed", `图片下载失败（HTTP ${response.status}）。`, 502);
  const mimeType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!new Set(["image/jpeg", "image/png", "image/webp"]).has(mimeType)) throw fail("invalid_image_type", "图文作品包含不支持的图片格式。", 400);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_IMAGE_BYTES) throw fail("image_too_large", "单张图片超过 5 MB。", 413);
    chunks.push(chunk);
  }
  return { url: imageUrl.href, mimeType, bytes: Buffer.concat(chunks) };
}
const readJson = file => optional(async () => JSON.parse(await readFile(file, "utf8")));
async function readDelivery(dir, key) {
  const bytes = await optional(() => readFile(path.join(dir, "results", `${key}.json`)));
  if (!bytes) return null;
  const result = JSON.parse(bytes);
  if (result?.key !== key || !Array.isArray(result.entries) || typeof result.markdown !== "string")
    throw new Error(`本机解析结果无效 ${key}`);
  const images = result.kind === "ocr" ? result.imageAssets : [];
  if (!Array.isArray(images) || (result.kind === "ocr" && images.length !== result.entries.length)
      || images.some(name => typeof name !== "string" || !imageAssetName.test(name)))
    throw new Error(`本机 OCR 附图清单无效 ${key}`);
  return { digest: createHash("sha256").update(bytes).digest("hex"), images };
}
async function imageStamp(dir, name) {
  const bytes = await optional(() => readFile(path.join(dir, "images", name)));
  return bytes ? { size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") } : null;
}
function assertDeliveryImage(actual, expected, name) {
  if (!actual?.size || actual.size !== expected?.size || actual.digest !== expected.digest)
    throw new Error(`OCR 附图缺失或与本次结果不符 ${name}`);
}
async function deliveryImages(dir, names) {
  const stamps = {};
  for (const name of names) {
    const stamp = await imageStamp(dir, name);
    if (!stamp?.size) throw new Error(`本机缺少可读取的暂存 OCR 附图 ${name}`);
    stamps[name] = stamp;
  }
  return stamps;
}
function addArchiveFile(files, name, value) {
  const parts = name.split("/");
  let directory = files;
  for (const part of parts.slice(0, -1)) directory = directory[part] ||= {};
  directory[parts.at(-1)] = typeof value === "string" ? Buffer.from(value, "utf8") : value;
}
async function atomic(file, produce, signal) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = path.join(path.dirname(file), `.${randomUUID()}${path.extname(file)}`);
  try {
    await produce(temp);
    signal.throwIfAborted();
    await rename(temp, file);
  } finally { await rm(temp, { force: true }).catch(() => {}); }
}
const save = (file, value, signal) => atomic(file, temp => writeFile(temp, JSON.stringify(value), { mode: 0o600 }), signal);

function saveSync(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

function readTask(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

export function loadAnalysisBatch(root) {
  const file = path.join(root, "batch.json");
  const recoveryFile = path.join(root, recoveryFileName);
  let names;
  try { names = readdirSync(root); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const temporary = names.filter(name => /^batch\.json\.[a-f\d-]+\.tmp$/u.test(name)).map(name => path.join(root, name));
  if (!names.includes("batch.json") && !names.includes(recoveryFileName) && !temporary.length) return null;
  const official = readBatchCopy(file);
  let recovered = official ?? readBatchCopy(recoveryFile);
  if (!recovered) {
    for (const copy of temporary.sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)) {
      recovered = readBatchCopy(copy);
      if (recovered) break;
    }
  }
  if (!recovered) {
    console.warn(`[video-analysis] 无法恢复批次 ${file}`);
    const recovery = { status: "recovery_required" };
    if (!names.includes("batch.json")) saveSync(file, recovery);
    return finish(recovery);
  }
  if (!official || official.changed) {
    try {
      saveSync(recoveryFile, recovered.batch);
      if (JSON.stringify(readTask(recoveryFile)) !== JSON.stringify(recovered.batch))
        throw new Error("无法验证脱敏副本");
    } catch (error) {
      console.warn(`[video-analysis] 无法保存批次恢复副本 ${recoveryFile}`, error.code ?? error.message);
      return { status: "recovery_required", message: unwritableRecoveryMessage };
    }
    try { renameSync(recoveryFile, file); }
    catch (error) {
      console.warn(`[video-analysis] 无法替换批次 ${file}（${error.code}），已保留 ${recoveryFile}`);
      return finish({ status: "recovery_required", message: blockedRecoveryMessage });
    }
  }
  if (names.includes(recoveryFileName)) rmSync(recoveryFile, { force: true });
  return finish(recovered.batch);

  function finish(batch) {
    for (const copy of temporary) rmSync(copy, { force: true });
    return batch;
  }
}

function readBatchCopy(file) {
  try {
    const batch = readTask(file);
    if (!batch || !operationIdValid(batch.id) || !Array.isArray(batch.items) || !batch.items.length
        || !batch.items.every(item => typeof item?.videoId === "string" && resultKeyValid(item.videoId))
        || !Object.hasOwn(titles, batch.kind) || !Object.hasOwn(titles, batch.request?.kind) || !Object.hasOwn(engines, batch.request?.engine)
        || !["running", "paused", "done", "awaiting_confirmation"].includes(batch.status)) return null;
    const safe = storedBatch(batch);
    return { batch: safe, changed: JSON.stringify(safe) !== JSON.stringify(batch) };
  } catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}

function options(body, stored = false) {
  if (!Object.hasOwn(titles, body?.kind) || !Object.hasOwn(engines, body?.engine))
    throw fail("invalid_request", "请选择支持的结果类型和转写服务。");
  const { kind, engine } = body;
  if (kind === "ocr" && engine !== "cloud") throw fail("invalid_request", "图文 OCR 需要使用云端模板。", 400);
  const withFrames = kind === "script" || (kind === "notes" && body.withFrames === true);
  const parse = config => stored ? config : parseAssistantConfig(config);
  const config = kind === "transcript" || kind === "ocr" ? null : parse(body.config);
  const modelId = config ? (stored && config.modelId) || hash([config.runtime || "api", config.baseUrl || "", config.model]) : "";
  const model = config?.model || config?.runtime || (kind === "ocr" ? "云端精析" : "");
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 320) : "";
  const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl.trim().slice(0, 2_048) : "";
  // 分镜脚本另配的视频模型（可选，只认接口）：整段视频交给它，收不了再退回上面的模型看关键帧
  const videoConfig = kind === "script" && body.videoConfig ? parse({ ...body.videoConfig, runtime: undefined }) : null;
  const videoId = videoConfig ? (stored && videoConfig.modelId) || hash([videoConfig.baseUrl, videoConfig.model]) : "";
  let imageKey;
  if (kind === "ocr") {
    let url;
    try { url = new URL(sourceUrl); } catch { throw fail("invalid_image_source", "图文作品链接无效。", 400); }
    const validDouyin = ["www.douyin.com", "douyin.com"].includes(url.hostname) && /^\/(?:note|video)\/\d{5,30}\/?$/u.test(url.pathname);
    if (url.protocol !== "https:" || url.username || url.password || !validDouyin)
      throw fail("invalid_image_source", "只支持抖音的作品链接。", 400);
    imageKey = `ocr-cloud-${hash(imageIdentity(url))}`;
  }
  return { kind, engine, withFrames, config, model, modelId, title, videoConfig, videoId,
    sourceUrl,
    key: kind === "transcript" ? `transcript-${engine}` : kind === "ocr" ? imageKey
      : `${kind}-${engine}-${withFrames ? "frames" : "voice"}-${modelId}${videoId && `-${videoId}`}${kind === "notes" ? "-article" : ""}` };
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
  if (runtime && runtime !== "api") {
    if (!["cloud", "codex", "claude", "workbuddy"].includes(runtime)) throw new SyntaxError("Unknown batch runtime");
    return { runtime, model };
  }
  const legacyAddress = config.legacyAddress ?? Boolean(config.credentialRef && !config.addressHash);
  if (!baseUrl && !(typeof config.addressHash === "string" && /^[a-f\d]{64}$/u.test(config.addressHash)
      && [config.modelHash, config.modelId].every(value => typeof value === "string" && /^[a-f\d]{24}$/u.test(value))))
    throw new SyntaxError("Invalid batch credential reference");
  try {
    return { credentialRef, legacyAddress, addressHash: config.addressHash ?? addressDigest(baseUrl, legacyAddress),
      modelHash: config.modelHash ?? hash(model),
      modelId: config.modelId ?? hash(credentialRef === "video" ? [baseUrl, model] : ["api", baseUrl, model]) };
  } catch (error) { throw new SyntaxError("Invalid batch model address", { cause: error }); }
}

function storedRequest({ kind, engine, withFrames, config, videoConfig }) {
  return { kind, engine, withFrames, config: storedConfig(config, "assistant"), videoConfig: storedConfig(videoConfig, "video") };
}

function storedBatch(batch) {
  const { id, kind, status, items, request, includeSummary, summaryAttempt, summaryVersion, summaryOperationId, previousSummaryKey,
    allowPartialSummary, confirmedSummaryPoints, quote, summary, summaryBilling, membership, pauseRequested, cancelRequested } = batch;
  return { id, kind, status, request: storedRequest(request), includeSummary, summaryAttempt, summaryVersion, summaryOperationId, previousSummaryKey,
    allowPartialSummary, confirmedSummaryPoints, quote, membership, pauseRequested, cancelRequested, summaryBilling: storedBilling(summaryBilling), summary: summary && { ...summary,
      message: summary.status === "failed" ? (summary.message === reconciliationMessage ? reconciliationMessage : "主题综述生成失败，请重试。")
        : summary.message }, items: items.map(item => {
      const { videoId, title, operationId, attemptId, legacyOperationId, requestKey, resultKey, submitted, mediaType,
        platform, sourceUrl, durationSeconds, status, chargedPoints, refundedPoints, billingPending, confirmedPoints, fallback, skipped } = item;
      const failure = item.errorCode || status === "failed" ? batchFailure(item.errorCode) : null;
      return { videoId, title, operationId: operationIdValid(operationId) ? operationId : undefined,
        attemptId: operationIdValid(attemptId) ? attemptId : undefined, legacyOperationId: operationIdValid(legacyOperationId) ? legacyOperationId : undefined,
        requestKey: resultKeyValid(requestKey) ? requestKey : undefined, resultKey: resultKeyValid(resultKey) ? resultKey : undefined, submitted, mediaType,
        platform, sourceUrl, durationSeconds, status, chargedPoints, refundedPoints, billingPending, confirmedPoints, fallback, skipped,
        billing: storedBilling(item.billing),
        ...failure, message: failure?.message ?? (fallback ? "Qwen3-ASR 这次没转写成功，已改用必剪。" : "") };
    }) };
}

function storedBilling(history) {
  return history && Object.fromEntries(Object.entries(history).filter(([id]) => operationIdValid(id))
    .map(([id, amounts]) => [id, confirmedBilling(amounts)]));
}

function rememberBilling(history, attemptId, outcome) {
  const amounts = confirmedBilling(outcome);
  if (!amounts.chargedPoints && !amounts.refundedPoints) return history;
  return { ...history, [attemptId]: amounts };
}

function diagnostic(error, request) {
  let message = error.message || "解析失败，请重试。";
  for (const config of [request.config, request.videoConfig]) {
    if (!config?.apiKey) continue;
    // Provider errors can truncate the response, including part of a credential.
    if (error.code === "provider_error") return batchErrors.provider_error;
    message = message.replaceAll(config.baseUrl, "[接口地址]").replaceAll(config.apiKey, "[已隐藏]");
  }
  return message.replace(/https?:\/\/[^\s<>"]+/gu, "[接口地址]");
}

function batchFailure(code) {
  return Object.hasOwn(batchErrors, code) ? { errorCode: code, message: batchErrors[code] }
    : { errorCode: "analysis_failed", message: "解析失败，请重试。" };
}

function needsCredentials(batch) {
  return batch.items.some(item => item.mediaType !== "image" && item.status !== "completed")
    && Boolean(batch.request?.config?.credentialRef || batch.request?.videoConfig?.credentialRef);
}

function resolveBatchRequest(saved, supplied) {
  const request = { ...saved };
  for (const field of ["config", "videoConfig"]) {
    const reference = saved[field];
    if (!reference?.credentialRef) continue;
    if (!supplied?.[field]?.apiKey) throw fail("batch_credentials_required", "请在 AI 设置中填写原队列使用的接口凭据，再继续解析。", 409);
    const config = parseAssistantConfig(reference.credentialRef === "video" ? { ...supplied[field], runtime: undefined } : supplied[field]);
    if (addressDigest(config.baseUrl, reference.legacyAddress) !== reference.addressHash || hash(config.model) !== reference.modelHash)
      throw fail("batch_credentials_changed", "当前 AI 设置与队列使用的接口或模型不同。请恢复原配置后继续。", 409);
    request[field] = config;
  }
  return request;
}

function usesCloud(request) {
  return request.engine === "cloud" || request.config?.runtime === "cloud";
}

function imageIdentity(value) {
  const url = new URL(value);
  if (!["www.douyin.com", "douyin.com"].includes(url.hostname)) return null;
  return ["douyin", url.pathname.replace(/\/$/u, "").split("/").at(-1).toLowerCase()];
}

async function savedResult(dir, request) {
  const output = key => path.join(dir, "results", `${key}.json`);
  const saved = await readJson(output(request.key));
  if (saved || request.kind !== "ocr") return saved;
  const names = await optional(() => readdir(path.join(dir, "results")), []);
  const legacy = await Promise.all(names.filter(name => /^ocr-cloud-[a-f\d]{24}\.json$/u.test(name))
    .map(name => readJson(output(path.basename(name, ".json")))));
  return legacy.find(value => value?.kind === "ocr" && URL.canParse(value.sourceUrl)
    && `ocr-cloud-${hash(imageIdentity(value.sourceUrl))}` === request.key) ?? null;
}

function distinctBatchRows(rows, validId) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).filter(row => {
    if (typeof row?.videoId !== "string" || !validId.test(row.videoId) || seen.has(row.videoId)) return false;
    seen.add(row.videoId);
    return true;
  });
}

function batchRows(rows, validId) {
  const items = distinctBatchRows(rows, validId);
  if (!items.length || items.length > MAX_BATCH) throw fail("invalid_request", `一次选 1 到 ${MAX_BATCH} 条内容。`);
  return items;
}

function result(request, entries, article) {
  const { key, kind, engine, withFrames, model, title } = request;
  // 视频标题一起存下，知识库里列出和引用时用
  const common = { key, kind, engine, withFrames, model, ...(title && { title }),
    ...(kind === "ocr" && request.sourceUrl ? { sourceUrl: sourceLink(request.sourceUrl) } : {}), createdAt: new Date().toISOString(), entries };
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
  const markdown = kind === "ocr" ? [`# ${titles[kind]}`, ...entries.map(entry => `## ${entry.title}\n\n${entry.text}`)]
    : [`# ${titles[kind]}`, ...entries.map(entry =>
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
  constructor({ directory, download, localAi, cloudGateway = null, resolveImages = null, validId = /^\d{1,24}$/u,
    sourceUrl = id => `https://www.douyin.com/video/${id}`, media = { inspectVideo, extractAudio, extractFrames, extractFrameAt }, transcribe = transcribeAudio }) {
    this.root = path.join(directory, "video-analysis");
    this.batchFile = path.join(this.root, "batch.json");
    this.download = download;
    this.validId = validId;
    this.sourceUrl = sourceUrl;
    this.localAi = localAi;
    this.cloudGateway = cloudGateway;
    this.resolveImages = resolveImages;
    this.media = media;
    this.transcribe = transcribe;
    this.jobs = new Map();
    this.batchCredentials = null;
    this.batch = loadAnalysisBatch(this.root);
    if (this.batch && this.batch.status !== "recovery_required") {
      let importedReceipt = false;
      this.batch.includeSummary ??= Boolean(this.batch.request?.config);
      if (this.batch.includeSummary && !this.batch.summaryAttempt)
        this.batch.previousSummaryKey ??= this.batch.summaryOperationId ?? `favorite-summary-${this.batch.id}`;
      this.batch.summaryAttempt ??= randomUUID();
      this.batch.summaryBilling ??= rememberBilling(undefined, this.batch.summaryAttempt, this.batch.summary);
      for (const item of this.batch.items) {
        if (!item.attemptId) item.legacyOperationId = item.operationId;
        item.operationId ??= randomUUID();
        item.attemptId ??= randomUUID();
        item.billing ??= rememberBilling(undefined, item.attemptId, item);
        if (item.submitted && item.status !== "completed") {
          const request = this.batchItemRequest(this.batch, item, true);
          const file = receiptFile(this.directory(item.videoId), item.requestKey ?? request.key);
          if (!readTask(file)) saveSync(file, { operationId: item.operationId, attemptId: item.attemptId, batchId: this.batch.id, submitted: true,
            legacyOperationId: item.legacyOperationId, resultKey: item.resultKey });
          delete item.submitted;
          importedReceipt = true;
        }
      }
      if (this.batch.status === "running") {
        for (const item of this.batch.items) {
          if (item.status === "running") Object.assign(item, { status: "waiting", message: "应用已重启，等待断点续跑。",
            ...(this.batch.cancelRequested && { billingPending: true }) });
        }
        if (this.batch.summary?.status === "running") this.batch.summary = this.batch.cancelRequested
          ? { ...this.batch.summary, status: "paused", billingPending: true } : null;
        this.batch.status = "paused";
        if (!this.batch.pauseRequested && !this.batch.cancelRequested && !needsCredentials(this.batch) && !this.batch.items.some(item => item.status === "awaiting_confirmation")) {
          const restored = this.batch;
          queueMicrotask(() => { if (this.batch === restored && restored.status === "paused") this.resumeBatch(); });
        }
      }
      if (importedReceipt || this.batch.status === "paused") this.persistBatch();
    }
    // 这次运行里试过、收不了视频的模型：后面的作品直接走关键帧，不再白传一遍
    this.blind = new Set();
    // 一次收不了多张关键帧（拒收或数不对）的模型：本次运行改回一张一问
    this.oneImage = new Set();
  }

  directory(videoId) {
    if (!this.validId.test(videoId)) throw fail("invalid_video", "解析需要有效的作品编号。");
    return path.join(this.root, videoId);
  }

  async view(videoId) {
    const directory = this.directory(videoId);
    const dir = path.join(directory, "results");
    const media = await readJson(path.join(directory, "media.json"));
    const names = await optional(() => readdir(dir), []);
    const results = await Promise.all(names.filter(name => !name.startsWith(".") && name.endsWith(".json"))
      .map(name => readJson(path.join(dir, name))));
    return { job: this.jobs.get(videoId)?.view ?? null,
      ...(Number.isFinite(media?.durationMs) ? { durationSeconds: media.durationMs / 1_000 } : {}),
      results: results.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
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

  start(videoId, body) {
    const dir = this.directory(videoId);
    const request = options(body);
    const operationId = body?.operationId === undefined ? randomUUID() : body.operationId;
    if (!operationIdValid(operationId)) throw fail("invalid_operation_id", "作品任务编号无效。");
    const durationSeconds = confirmation(body.durationSeconds);
    this.startJob(videoId, dir, request, { operationId, attemptId: operationId, durationSeconds, confirmedPoints: confirmation(body.confirmedPoints) });
    return this.view(videoId);
  }

  startJob(videoId, dir, request, item, summaryPoints = 0) {
    const existing = this.jobs.get(videoId);
    if (existing?.view.status === "running") {
      if (existing.requestKey !== request.key) throw fail("analysis_busy", "这条作品正在解析，可等待完成或先取消。", 409);
      return existing;
    }
    for (const [key, item] of this.jobs) {
      if (this.jobs.size < 100) break;
      if (item.view.status !== "running") this.jobs.delete(key);
    }
    const controller = new AbortController();
    const receipt = receiptFile(dir, request.key);
    const batchId = this.batch?.items?.includes(item) ? this.batch.id : null;
    const state = (usesCloud(request) && readTask(receipt)) || { operationId: item.operationId, attemptId: item.attemptId,
      legacyOperationId: item.legacyOperationId, batchId };
    const persist = () => saveSync(receipt, state);
    if (state.batchId === undefined) {
      // An old receipt can be attributed only while its original queue entry still matches both IDs.
      state.batchId = this.receiptBatchId(state, videoId);
      persist();
    }
    Object.assign(item, { operationId: state.operationId, attemptId: state.attemptId, requestKey: request.key });
    const view = { id: randomUUID(), kind: request.kind, engine: request.engine, withFrames: request.withFrames,
      resultKey: request.key, status: "running", stage: "prepare", message: "正在读取本机缓存" };
    const job = { controller, view, requestKey: request.key, state };
    this.jobs.set(videoId, job);
    const signal = controller.signal;
    const update = (stage, message, patch) => {
      Object.assign(view, { stage, message }, patch);
      if (patch?.resultKey) state.resultKey = patch.resultKey;
    };
    job.done = this.runTask(videoId, dir, request, state, item, batchId, summaryPoints, signal, update, persist).then(credits => {
      if (usesCloud(request)) rmSync(receipt, { force: true });
      Object.assign(view, credits, { billingPending: false, status: "completed", stage: "done", message: "解析完成" });
    }).catch(error => {
      Object.assign(view, error.credits ?? (!pendingBilling(error) ? { chargedPoints: 0, refundedPoints: 0 } : { billingPending: true }),
        signal.aborted && !pendingBilling(error) ? { status: "cancelled", message: "解析已取消" } :
        { status: error.code === "quote_changed" ? "awaiting_confirmation" : "failed", errorCode: error.code || "analysis_failed",
          message: diagnostic(error, request) });
    }).finally(() => { item.attemptId = state.attemptId; });
    return job;
  }

  async runTask(videoId, dir, request, state, item, batchId, summaryPoints, signal, update, persist) {
    if (!usesCloud(request)) {
      await this.run(videoId, dir, { ...request, operationId: state.attemptId }, signal, update);
      return { chargedPoints: 0, refundedPoints: 0 };
    }
    let task;
    let pendingDir = attemptDir(dir, state);
    const recordRefund = async () => {
      state.refunded = true;
      persist();
      await this.removeAttempt(pendingDir);
    };
    try {
      task = state.submitted ? await this.waitForStage(state.attemptId, signal, update) : null;
      if (task?.status === "settled" || task?.status === "refunded") this.recordItemBilling(videoId, state, task);
      if (task?.status === "refunded" || state.refunded) {
        await this.removeAttempt(pendingDir);
        state.attemptId = randomUUID();
        state.batchId = batchId;
        state.submitted = false;
        state.confirmedPoints = undefined;
        state.resultDigest = undefined;
        state.resultKey = undefined;
        state.imageStamps = undefined;
        state.refunded = undefined;
        persist();
        pendingDir = attemptDir(dir, state);
        task = null;
      }
      if (task?.status === "settled") {
        if (state.resultKey) update("done", "解析完成", { resultKey: state.resultKey });
        return this.publishTask(pendingDir, dir, state.resultKey ?? request.key, task, state, persist);
      }
      if (item.confirmedPoints === undefined && item.durationSeconds && !task) {
        const listedQuote = await this.quotePlans([await this.quoteItem(videoId, request, item.durationSeconds, { listedOnly: true })], false);
        item.confirmedPoints = listedQuote.totalPoints;
      }
      const reservedPoints = task?.reservedPoints ?? 0;
      const price = item.confirmedPoints ?? (task?.status === "active" && state.confirmedPoints !== undefined
        ? Math.max(0, state.confirmedPoints - reservedPoints) : undefined);
      if (price !== undefined) {
        const saved = await savedResult(dir, request);
        if (request.kind !== "ocr" && (!saved || this.redoResult(request, saved))) {
          const { media } = await this.prepareMedia(videoId, dir, signal, update);
          item.durationSeconds = media.durationMs / 1_000;
        }
        const plan = await this.quoteItem(videoId, request, undefined, { checkPending: false });
        const quote = await this.quotePlans([{ ...plan, alreadyReserved: reservedPoints }], false);
        if (quote.totalPoints > price) throw fail("quote_changed",
          `剩余报价为 ${quote.totalPoints} 点，本次确认价为 ${price} 点。请确认新报价后继续。`, 409);
        if (quote.balance !== null && quote.totalPoints + summaryPoints > quote.balance)
          throw fail("quote_changed", "当前余额不足以支付本机报价，请确认可处理范围后继续。", 409);
        if (state.confirmedPoints !== price + reservedPoints) {
          state.confirmedPoints = price + reservedPoints;
          if (state.submitted) persist();
        }
      }
      const executeStage = async (stage, operation) => {
        signal.throwIfAborted();
        if (!this.cloudGateway) throw fail("cloud_gateway_unavailable", "云端精析服务尚未配置。", 503);
        const legacyKey = state.legacyOperationId && `${state.legacyOperationId}-${stage}`;
        if (legacyKey) {
          const previous = await this.waitForStage(legacyKey, signal, update, true);
          if (previous.status === "settled") return operation(legacyKey);
        }
        if (!state.submitted) {
          state.batchId = batchId;
          state.submitted = true;
          persist();
        }
        return operation(`${state.attemptId}-${stage}`, state.attemptId);
      };
      signal.throwIfAborted();
      await this.run(videoId, dir, { ...request, pendingDir, executeStage }, signal, update);
      signal.throwIfAborted();
      state.resultKey ??= request.key;
      if (state.submitted) {
        const delivery = await readDelivery(pendingDir, state.resultKey);
        if (!delivery) throw fail("analysis_failed", "暂存结果缺失，无法结算。", 503);
        if (delivery.images.length) state.imageStamps = await deliveryImages(pendingDir, delivery.images);
        state.resultDigest = delivery.digest;
        persist();
      }
    } catch (cause) {
      if (task?.status === "settled") throw cause;
      if (!state.submitted || cause.code === "reconciliation_unavailable"
          || (!signal.aborted && (pendingBilling(cause) || cause.code === "quote_changed"))) throw cause;
      const credits = await this.reconcile(state.attemptId, "refund");
      this.recordItemBilling(videoId, state, credits);
      if (credits.status === "settled") return this.publishTask(pendingDir, dir, state.resultKey ?? request.key, credits, state, persist);
      if (credits.status === "refunded") await recordRefund();
      throw Object.assign(cause, { credits });
    }
    const credits = state.submitted ? await this.reconcile(state.attemptId, "settle") : { chargedPoints: 0, refundedPoints: 0 };
    this.recordItemBilling(videoId, state, credits);
    if (credits.status === "refunded") {
      await recordRefund();
      throw Object.assign(fail("task_refunded", "云端任务已退款，请重试。", 409), { credits });
    }
    return this.publishTask(pendingDir, dir, state.resultKey, credits, state, persist);
  }

  async waitForStage(key, signal, update, legacy = false) {
    for (let interval = 250; ; interval = Math.min(interval * 2, 4_000)) {
      const task = await this.reconcile(key, legacy ? "stage" : "status", signal)
        .catch(error => { if (signal.aborted || !retryableReconciliation(error.cause)) throw error; return null; });
      if (task && (legacy ? task.status !== "reserved" : !task.inFlight)) return task;
      update("reconciliation", "正在核对上次的积分记录，关闭窗口后仍会继续。", { billingPending: true });
      await delay(interval, undefined, { signal });
    }
  }

  async reconcile(taskId, action, signal) {
    try {
      const task = action === "stage" ? await this.cloudGateway.stageStatus(taskId, signal) : await this.cloudGateway.task(taskId, action, signal);
      const valid = action === "stage" ? ["missing", "reserved", "settled", "refunded"].includes(task?.status)
        : action === "status" ? taskStatuses.includes(task?.status) && confirmation(task.reservedPoints) !== undefined
          && (task.inFlight === false || (task.status === "active" && task.inFlight === true))
          : ["settled", "refunded", "missing"].includes(task?.status);
      if (!valid) throw fail("reconciliation_unavailable", "Unknown reconciliation status", 502);
      return task;
    } catch (cause) {
      signal?.throwIfAborted();
      const unavailable = cause.code === "reconciliation_unavailable" || (Number.isInteger(cause.status)
        && !retryableReconciliation(cause) && cause.code !== "reconciliation_pending");
      throw Object.assign(fail(unavailable ? "reconciliation_unavailable" : "reconciliation_pending",
        unavailable ? reconciliationMessage : reconciliationPendingMessage, 503),
        { cause, credits: { billingPending: true } });
    }
  }

  async publishTask(attemptDir, dir, key, { status, chargedPoints, refundedPoints }, state, persist) {
    try {
      const expectedDigest = state.resultDigest;
      const mayUsePublished = !["settled", "missing"].includes(status) || Boolean(expectedDigest);
      const stagedResult = await readDelivery(attemptDir, key);
      const delivery = stagedResult ?? (mayUsePublished ? await readDelivery(dir, key) : null);
      if (!delivery || (expectedDigest && expectedDigest !== delivery.digest)) throw new Error(`本机缺少本次结果 ${key}`);
      if (delivery.images.length) {
        if (!state.imageStamps && stagedResult) {
          state.imageStamps = await deliveryImages(attemptDir, delivery.images);
          state.resultDigest = delivery.digest;
          persist();
        }
        for (const name of delivery.images) {
          const actual = await imageStamp(attemptDir, name) ?? await imageStamp(dir, name);
          const expected = state.imageStamps?.[name] ?? (status === undefined ? actual : null);
          assertDeliveryImage(actual, expected, name);
        }
      }
      if (status === "settled" && !expectedDigest) {
        state.resultDigest = delivery.digest;
        persist();
      }
      for (const subdirectory of ["images", "descriptions", "results"]) {
        const staged = path.join(attemptDir, subdirectory);
        for (const name of await optional(() => readdir(staged, { recursive: true }), [])) {
          if (subdirectory === "images" ? !imageAssetName.test(name) : !name.endsWith(".json")) continue;
          const destination = path.join(dir, subdirectory, name);
          await mkdir(path.dirname(destination), { recursive: true });
          await rename(path.join(staged, name), destination);
        }
      }
      if ((await readDelivery(dir, key))?.digest !== delivery.digest) throw new Error(`本机无法读取已发布结果 ${key}`);
      if (state.imageStamps) {
        for (const name of delivery.images) assertDeliveryImage(await imageStamp(dir, name), state.imageStamps[name], name);
      }
    } catch (cause) {
      throw Object.assign(fail("delivery_pending", "结果尚未发布。请检查本机结果文件，恢复后可重试，原费用不会重复扣除。", 503),
        { cause, credits: { chargedPoints, refundedPoints, billingPending: true } });
    }
    await this.removeAttempt(attemptDir);
    return { chargedPoints, refundedPoints };
  }

  async removeAttempt(attemptDir) {
    try { await rm(attemptDir, { recursive: true, force: true }); }
    catch (error) { console.warn("[video-analysis] 清理任务临时结果失败", error); }
  }

  async cancel(videoId) {
    const job = this.jobs.get(videoId);
    if (job?.view.status === "running") {
      job.controller.abort();
      await job.done;
    }
    return this.view(videoId);
  }

  async discardAttempt(item) {
    const directory = this.directory(item.videoId);
    const key = item.requestKey ?? item.resultKey;
    if (!key) return;
    const file = receiptFile(directory, key);
    const state = readTask(file);
    if (!state?.submitted) return;
    state.batchId = this.receiptBatchId(state, item.videoId);
    const credits = await this.reconcile(state.attemptId, "refund");
    this.recordItemBilling(item.videoId, state, credits);
    const attemptDirectory = attemptDir(directory, state);
    if (credits.status === "settled") {
      item.resultKey = state.resultKey ?? key;
      await this.publishTask(attemptDirectory, directory, item.resultKey, credits, state, () => saveSync(file, state));
      item.status = "completed";
    } else {
      await this.removeAttempt(attemptDirectory);
      item.attemptId = randomUUID();
    }
    rmSync(file, { force: true });
    Object.assign(item, confirmedBilling(state.batchId === this.batch.id ? credits : null), { billingPending: false });
    this.persistBatch();
  }

  async stop() {
    if (this.batch?.cancelDone) await this.batch.cancelDone;
    else if (this.batch?.status === "running") await this.pauseBatch();
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.all([...jobs.map(job => job.done), this.batch?.done]);
  }

  persistBatch() {
    if (this.batch && this.batch.status !== "recovery_required") saveSync(this.batchFile, storedBatch(this.batch));
  }

  receiptBatchId(state, videoId) {
    if (state.batchId !== undefined) return state.batchId;
    const batch = this.batch;
    return batch?.items?.some(item => item.videoId === videoId && item.operationId === state.operationId
      && item.attemptId === state.attemptId) ? batch.id : null;
  }

  recordItemBilling(videoId, state, credits) {
    if (!state.batchId || state.batchId !== this.batch?.id) return;
    const item = this.batch.items.find(row => row.videoId === videoId);
    if (!item) return;
    const billing = rememberBilling(item.billing, state.attemptId, credits);
    if (billing !== item.billing) {
      item.billing = billing;
      this.persistBatch();
    }
  }

  /**
   * 批量解析：云端会员可同时消化三条，其他队列逐条执行，页面关闭后继续处理。
   * 同一时间只留一批；每条还是走 start()，结果存在各自视频名下，做过的会直接算完成。
   * body 带 retry 就是把这一批里没成的重新排上：true 是全部，视频编号是单独一条。
   */
  startBatch(body) {
    if (this.batch?.status === "recovery_required") throw fail("batch_recovery_required", this.batch.message ?? recoveryMessage, 409);
    if (this.batch?.cancelDone) throw fail("batch_busy", "正在核对已取消队列的积分，请稍后再试。", 409);
    if (body?.retrySummary === true) {
      if (!this.batch?.includeSummary) throw fail("no_summary", "这批没有选择生成主题综述。", 404);
      if (this.batch.status !== "done") throw fail("batch_busy", "请等待本批解析结束。", 409);
      if (!this.batch.items.some(item => item.status === "completed")) throw fail("no_summary_material", "还没有可汇总的作品。", 409);
      if (!this.batch.items.every(item => item.status === "completed") && !body.allowPartialSummary)
        throw fail("summary_incomplete", "还有作品未完成。可以补跑作品，或选择仅汇总已完成内容。", 409);
      if (body.allowPartialSummary === true) this.batch.allowPartialSummary = true;
      this.persistBatch();
      this.batch.done = this.drain(this.batch);
      return this.batchView();
    }
    if (body?.retry !== undefined) {
      if (!this.batch) throw fail("no_batch", "没有可以重试的批量解析。", 404);
      if (!this.batch.items.some(item => (item.status === "failed" || item.status === "cancelled") && (body.retry === true || body.retry === item.videoId)))
        return this.batchView();
      if (this.batch.status === "awaiting_confirmation") return this.batchView();
      this.restoreBatchCredentials(body.credentials);
      for (const item of this.batch.items)
        if ((item.status === "failed" || item.status === "cancelled") && (body.retry === true || body.retry === item.videoId))
          Object.assign(item, { status: "waiting", message: "" });
      this.batch.allowPartialSummary = false;
      this.persistBatch();
      if (this.batch.status !== "running") this.batch.done = this.drain(this.batch);
      return this.batchView();
    }
    if (this.batch && this.batch.status !== "done") throw fail("batch_busy", "上一批还没结束，可以恢复或停止。", 409);
    const { items: rows, includeSummary = false, ...requestBody } = body ?? {};
    const rowsToRun = batchRows(rows, this.validId);
    const confirm = body.confirmedPoints;
    const confirmedItems = new Map(Array.isArray(confirm?.items) ? confirm.items.map(item => [item?.videoId, confirmation(item?.points)]) : []);
    const request = options(rowsToRun.every(item => item.mediaType === "image") ? { kind: "transcript", engine: "bcut" } : requestBody);
    const { kind } = request;
    const items = rowsToRun.map(row => ({
      videoId: row.videoId, title: typeof row.title === "string" ? row.title.trim().slice(0, 320) : "",
      operationId: randomUUID(), attemptId: randomUUID(), mediaType: row.mediaType === "image" ? "image" : "video",
      ...(row.platform === "douyin" ? { platform: row.platform } : {}),
      ...(row.mediaType === "image" && row.sourceUrl ? { sourceUrl: String(row.sourceUrl).slice(0, 2_048) } : {}),
      ...(Number.isFinite(row.durationSeconds) && row.durationSeconds > 0 ? { durationSeconds: row.durationSeconds } : {}),
      confirmedPoints: confirmedItems.get(row.videoId),
      status: "waiting", message: "",
    }));
    if (this.batch?.summary?.key) {
      const { id, items } = this.batch;
      const published = readTask(path.join(this.root, "collections", `${id}.json`));
      if (published && !published.exportItems) {
        saveSync(this.legacyCollectionRows(id), { id, items: items.filter(item => item.status === "completed")
          .map(({ videoId, title, platform, resultKey, durationSeconds, status }) => ({ videoId, title, platform, resultKey, durationSeconds, status })) });
      }
    }
    this.batchCredentials = { config: request.config, videoConfig: request.videoConfig };
    this.batch = { id: randomUUID(), kind, status: "running", items, request: storedRequest(request), includeSummary: includeSummary === true,
      confirmedSummaryPoints: confirmation(confirm?.summaryPoints), summaryAttempt: randomUUID(), summary: null };
    this.persistBatch();
    this.batch.done = this.drain(this.batch);
    return this.batchView();
  }

  restoreBatchCredentials(credentials) {
    if (this.batchCredentials || !needsCredentials(this.batch)) return;
    const { config, videoConfig } = resolveBatchRequest(this.batch.request, credentials);
    this.batchCredentials = { config, videoConfig };
  }

  batchItemRequest(batch, item, stored = false) {
    const body = item.mediaType === "image"
      ? { kind: "ocr", engine: "cloud", sourceUrl: item.sourceUrl }
      : { ...batch.request, ...(stored ? null : this.batchCredentials) };
    return options({ ...body, title: item.title }, stored);
  }

  async pendingQuote(batch) {
    const plans = [];
    for (const item of batch.items.filter(item => ["waiting", "awaiting_confirmation"].includes(item.status))) {
      plans.push(await this.quoteItem(item.videoId, this.batchItemRequest(batch, item, true), item.durationSeconds));
    }
    return this.quotePlans(plans, batch.includeSummary, 0, batch.id);
  }

  async drain(batch) {
    Object.assign(batch, { status: "running", stopped: false, pauseRequested: undefined, cancelRequested: undefined, controller: new AbortController() });
    this.persistBatch();
    const hasWaiting = batch.items.some(item => item.status === "waiting");
    if (hasWaiting) {
      const hasPaidWorks = usesCloud(batch.request) || batch.items.some(item => item.mediaType === "image" && item.status === "waiting");
      const account = hasPaidWorks && this.cloudGateway
        ? await this.cloudGateway.refreshAccount(AbortSignal.any([batch.controller.signal, AbortSignal.timeout(8_000)])).catch(() => null) : null;
      batch.membership = membershipOf(account);
      this.persistBatch();
      await Promise.all(Array.from({ length: batch.membership ? 3 : 1 }, () => this.drainItems(batch)));
    }
    if (batch.cancelRequested) return;
    if (!batch.stopped && batch.items.some(item => item.status === "awaiting_confirmation")) {
      try { batch.quote = await this.pendingQuote(batch); }
      catch (error) { batch.quote = null; console.warn("[video-analysis] 批次重新报价失败", error.code); }
      if (batch.cancelRequested) return;
      batch.status = batch.pauseRequested ? "paused" : "awaiting_confirmation";
      batch.pauseRequested = undefined;
      batch.controller = null;
      this.persistBatch();
      return;
    }
    const completed = batch.items.filter(item => item.status === "completed");
    if (!batch.stopped && batch.includeSummary && completed.length) {
      if (completed.length === batch.items.length || batch.allowPartialSummary) await this.writeBatchSummary(batch);
      else if (!batch.summary?.key) batch.summary = { status: "waiting", title: "收藏夹主题综述", message: "补齐失败项后生成，或仅汇总已完成内容。" };
    }
    if (batch.cancelRequested) return;
    if (!batch.stopped && completed.length === batch.items.length) this.batchCredentials = null;
    batch.status = batch.pauseRequested ? "paused" : batch.summary?.status === "awaiting_confirmation" ? "awaiting_confirmation" : "done";
    batch.pauseRequested = undefined;
    batch.controller = null;
    this.persistBatch();
  }

  async drainItems(batch) {
    while (!batch.stopped && !batch.items.some(item => item.status === "awaiting_confirmation")) {
      const item = batch.items.find(row => row.status === "waiting");
      if (!item) return;
      item.status = "running";
      this.persistBatch();
      try {
        const request = this.batchItemRequest(batch, item);
        const { done, view, state } = this.startJob(item.videoId, this.directory(item.videoId), request, item, batch.confirmedSummaryPoints);
        await done;
        const amounts = state.batchId === batch.id ? { chargedPoints: view.chargedPoints, refundedPoints: view.refundedPoints } : confirmedBilling(null);
        Object.assign(item, amounts, { billingPending: view.billingPending,
          errorCode: view.errorCode, fallback: Boolean(view.note), skipped: view.skipped === true && !Object.values(item.billing ?? {}).some(value => value.chargedPoints > 0) });
        const paused = batch.pauseRequested && (view.status === "cancelled" || view.billingPending && view.status === "failed");
        Object.assign(item, paused ? { status: "waiting", message: "已暂停，稍后可继续。" }
          : { status: view.status, resultKey: view.resultKey, ...(view.errorCode ? batchFailure(view.errorCode)
            : { message: view.note ? "Qwen3-ASR 这次没转写成功，已改用必剪。" : "" }) });
      } catch (error) {
        Object.assign(item, batch.pauseRequested ? { status: "waiting", message: "已暂停，稍后可继续。" }
          : { status: "failed", ...batchFailure(error.code) });
      }
      if (item.errorCode === "reconciliation_unavailable") this.haltBatch(batch, true);
      this.persistBatch();
    }
  }

  haltBatch(batch, pauseRequested) {
    batch.stopped = true;
    batch.pauseRequested = pauseRequested || undefined;
    batch.controller?.abort();
    for (const item of batch.items) {
      if (item.status === "running") this.jobs.get(item.videoId)?.controller.abort();
    }
    this.persistBatch();
  }

  async batchMaterial(batch) {
    const items = [];
    const sources = [];
    const exportItems = [];
    for (const item of batch.items.filter(row => row.status === "completed")) {
      const key = item.resultKey ?? this.jobs.get(item.videoId)?.view.resultKey;
      if (!key) continue;
      const value = await readJson(path.join(this.directory(item.videoId), "results", `${key}.json`));
      if (!value) continue;
      const title = value.article?.title || item.title;
      const record = { recordId: item.videoId, resultKey: key, title };
      exportItems.push(record);
      const text = value.article
        ? [value.article.overview, ...(value.entries ?? []).map(entry => entry.text), value.article.summary].filter(Boolean).join("\n\n")
        : (value.entries ?? []).map(entry => entry.text).filter(Boolean).join("\n\n");
      if (!text) continue;
      items.push({ title, text, durationSeconds: item.durationSeconds ?? 0 });
      sources.push({ number: items.length, ...record, title: title || item.videoId,
        platform: "douyin",
        mediaType: value.kind === "ocr" ? "image" : "video", sourceUrl: value.sourceUrl });
    }
    const version = hash([batch.items.filter(item => item.status === "completed").map(item => [item.videoId, item.resultKey]), items]);
    return { items, sources, exportItems, version };
  }

  async writeBatchSummary(batch) {
    const file = path.join(this.root, "collections", `${batch.id}.json`);
    const { items, sources, exportItems, version } = await this.batchMaterial(batch);
    if (!items.length) {
      batch.summary = { status: "failed", title: "收藏夹主题综述", message: "没有可汇总的作品内容。" };
      return;
    }
    if (items.length < batch.items.length && !batch.allowPartialSummary) {
      batch.summary = { ...batch.summary, status: "waiting", title: "收藏夹主题综述", message: "部分作品缺少可汇总的内容，可选择仅汇总已有内容。" };
      return;
    }
    const gateway = this.cloudGateway;
    const signal = batch.controller.signal;
    const complete = value => ({ status: "completed", key: value.key, title: value.title, itemCount: value.itemCount,
      createdAt: value.createdAt, chargedPoints: value.chargedPoints, refundedPoints: value.refundedPoints });
    const withSources = value => ({ ...value, batchId: batch.id, sources, exportItems });
    const published = await readJson(file);
    if (published?.materialVersion === version) {
      batch.summary = complete(published);
      return;
    }
    try {
      let task;
      if (batch.summaryVersion && gateway) {
        task = await this.waitForStage(batch.summaryAttempt, signal, () => {});
        if (batch.summaryVersion !== version && task.status === "active") task = await this.reconcile(batch.summaryAttempt, "refund");
        batch.summaryBilling = rememberBilling(batch.summaryBilling, batch.summaryAttempt, task);
      }
      if (batch.confirmedSummaryPoints !== undefined && [undefined, "missing", "refunded"].includes(task?.status)) {
        const quote = await this.quotePlans([], true, 0, batch.id);
        if (quote.summaryPoints > batch.confirmedSummaryPoints || quote.totalPoints > quote.balance) {
          batch.quote = quote;
          batch.summary = { status: "awaiting_confirmation", title: "收藏夹主题综述", message: "请确认最新的综述报价。" };
          return;
        }
      }
      if (batch.summaryVersion !== version || task?.status === "refunded") batch.summaryAttempt = randomUUID();
      batch.summaryVersion = version;
      const stage = path.join(this.root, "collections", `.${batch.id}.${batch.summaryAttempt}.json`);
      batch.summary = { ...batch.summary, status: "running", title: "收藏夹主题综述" };
      this.persistBatch();
      let pending = await readJson(stage);
      if (!pending) {
        const document = await makeCollectionSummary({ config: { runtime: "cloud" }, cloudGateway: gateway, items,
          operationId: `summary-${batch.summaryAttempt}`, taskId: batch.summaryAttempt,
          summaryId: batch.id, previousSummaryKey: batch.previousSummaryKey, signal });
        const markdown = [`# ${document.title}`, document.overview,
          ...document.chapters.map(chapter => `## ${chapter.title}\n\n${chapter.text}\n\n来源 [${chapter.source + 1}]`),
          `## 总结\n\n${document.summary}`, `## 来源\n\n${sources.map(source => `[${source.number}] ${source.title}`).join("\n\n")}`].join("\n\n");
        pending = { key: `collection-${batch.id}`, kind: "collection-summary", title: document.title, createdAt: new Date().toISOString(),
          materialVersion: version, itemCount: items.length, entries: document.chapters,
          article: { title: document.title, overview: document.overview, summary: document.summary }, markdown };
        await save(stage, pending, signal);
      }
      signal.throwIfAborted();
      const credits = await this.reconcile(batch.summaryAttempt, "settle");
      batch.summaryBilling = rememberBilling(batch.summaryBilling, batch.summaryAttempt, credits);
      this.persistBatch();
      if (credits.status === "refunded") throw Object.assign(fail("task_refunded", "综述任务已退款，请重试。", 409), { credits });
      const value = withSources({ ...pending, chargedPoints: credits.chargedPoints, refundedPoints: credits.refundedPoints });
      await save(file, value, new AbortController().signal);
      await rm(stage, { force: true }).catch(error => console.warn("[video-analysis] 清理综述暂存结果失败", error));
      batch.summary = complete(value);
    } catch (error) {
      let cause = error;
      if (gateway && batch.summaryVersion && error.code !== "reconciliation_unavailable" && (!pendingBilling(error) || signal.aborted)) {
        try { cause.credits = await this.reconcile(batch.summaryAttempt, "refund"); }
        catch (refundError) { cause = refundError; }
      }
      batch.summaryBilling = rememberBilling(batch.summaryBilling, batch.summaryAttempt, cause.credits);
      if (cause.code === "reconciliation_unavailable") batch.pauseRequested = true;
      batch.summary = { ...batch.summary, ...cause.credits, status: batch.pauseRequested ? "paused" : "failed",
        title: "收藏夹主题综述", message: cause.code === "reconciliation_unavailable" ? reconciliationMessage : "主题综述生成失败，请重试。" };
    }
    this.persistBatch();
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
      const { version, sources, exportItems } = await this.batchMaterial(old);
      if (version === summary.materialVersion) return { ...summary, batchId, sources, exportItems };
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

  async pauseBatch() {
    const batch = this.batch;
    if (batch?.cancelDone) return batch.cancelDone;
    if (batch?.status === "running") {
      this.haltBatch(batch, true);
      await batch.done;
    }
    return this.batchView();
  }

  resumeBatch(credentials, confirmed) {
    const batch = this.batch;
    if (!batch || batch.cancelDone || !["paused", "awaiting_confirmation"].includes(batch.status)) return this.batchView();
    this.restoreBatchCredentials(credentials);
    if (batch.status === "awaiting_confirmation" || batch.items.some(item => item.status === "awaiting_confirmation")) {
      return this.confirmBatch(batch, confirmed);
    }
    for (const item of batch.items) {
      if (item.status === "failed" && item.errorCode === "reconciliation_unavailable") item.status = "waiting";
    }
    batch.done = this.drain(batch);
    return this.batchView();
  }

  async confirmBatch(batch, confirmed) {
    const quote = await this.pendingQuote(batch);
    if (this.batch !== batch || batch.cancelDone || !["paused", "awaiting_confirmation"].includes(batch.status)) return this.batchView();
    batch.quote = quote;
    const count = confirmed?.count;
    if (Number.isInteger(count) && count >= 0 && count <= quote.affordableCount && count <= quote.items.length
        && (count > 0 || !quote.items.length) && confirmation(confirmed.summaryPoints) >= quote.summaryPoints
        && (quote.balance === null || quote.balance >= quote.summaryPoints)
        && quote.items.slice(0, count).every((item, index) => confirmed.items?.[index]?.videoId === item.videoId
          && confirmation(confirmed.items[index].points) >= item.points)) {
      const points = new Map(quote.items.slice(0, count).map(item => [item.videoId, item.points]));
      for (const item of batch.items.filter(item => ["waiting", "awaiting_confirmation"].includes(item.status))) {
        item.confirmedPoints = points.get(item.videoId);
        item.status = points.has(item.videoId) ? "waiting" : "cancelled";
        item.errorCode = undefined;
        item.message = "";
      }
      batch.confirmedSummaryPoints = quote.summaryPoints;
      if (count && count < quote.items.length) batch.allowPartialSummary = true;
      batch.quote = null;
      batch.done = this.drain(batch);
    } else {
      batch.status = "awaiting_confirmation";
      this.persistBatch();
    }
    return this.batchView();
  }

  async cancelBatch() {
    const batch = this.batch;
    if (batch && ["running", "paused", "awaiting_confirmation"].includes(batch.status)) {
      if (batch.cancelDone) return batch.cancelDone;
      batch.cancelDone = this.finishCancellation(batch).finally(() => { batch.cancelDone = null; });
      return batch.cancelDone;
    }
    return this.batchView();
  }

  async finishCancellation(batch) {
    batch.cancelRequested = true;
    try {
      if (batch.status === "running") {
        this.haltBatch(batch, false);
        await batch.done;
      }
      for (const item of batch.items) {
        if (item.billingPending) await this.discardAttempt(item);
        if (["waiting", "awaiting_confirmation"].includes(item.status)) item.status = "cancelled";
      }
      if (batch.summary?.billingPending) {
        const credits = await this.reconcile(batch.summaryAttempt, "refund");
        batch.summaryBilling = rememberBilling(batch.summaryBilling, batch.summaryAttempt, credits);
        if (credits.status === "settled") {
          batch.controller = new AbortController();
          await this.writeBatchSummary(batch);
          batch.controller = null;
        } else {
          Object.assign(batch.summary, credits, { billingPending: false, status: "failed", message: "综述已取消，预扣积分已退回。" });
        }
      }
      batch.pauseRequested = undefined;
      batch.cancelRequested = undefined;
      batch.controller = null;
      batch.quote = null;
      batch.status = "done";
      this.persistBatch();
    } catch (error) {
      batch.status = "paused";
      batch.controller = null;
      this.persistBatch();
      throw error;
    }
    return this.batchView();
  }

  batchView() {
    const batch = this.batch;
    if (batch?.status === "recovery_required") return { batch: null, recovery: batch.message ?? recoveryMessage };
    const kind = batch?.items.length && batch.items.every(item => item.mediaType === "image") ? "ocr" : batch?.kind;
    if (!batch) return { batch: null };
    const billing = batch.items.flatMap(item => Object.values(item.billing ?? {})).concat(Object.values(batch.summaryBilling ?? {}));
    return { batch: { id: batch.id, kind, status: batch.status, quote: batch.quote, summary: batch.summary ?? null,
      concurrency: batch.membership ? 3 : 1, membership: batch.membership ?? null,
      chargedPoints: billing.reduce((sum, value) => sum + value.chargedPoints, 0),
      refundedPoints: billing.reduce((sum, value) => sum + value.refundedPoints, 0),
      skippedCount: batch.items.filter(item => item.status === "completed" && item.skipped).length,
      credentialsRequired: !this.batchCredentials && needsCredentials(batch), items: batch.items.map(item => {
        const job = item.status === "running" ? this.jobs.get(item.videoId)?.view : null;
        const { billing, ...row } = item;
        return { ...row, message: job?.message ?? item.message, billingPending: job?.billingPending ?? item.billingPending };
      }) } };
  }

  async pendingDigest(rows) {
    const candidates = distinctBatchRows(rows, this.validId);
    const existing = new Set(await optional(() => readdir(this.root), []));
    const unfinished = new Set(this.batch?.items?.filter(item => item.status !== "completed").map(item => item.videoId));
    const fresh = [], retry = [];
    for (const { videoId, mediaType } of candidates) {
      if (unfinished.has(videoId)) { retry.push(videoId); continue; }
      if (existing.has(videoId)) {
        const dir = this.directory(videoId);
        const receipts = await optional(() => readdir(path.join(dir, "pending")), []);
        if (receipts.some(name => name.endsWith(".json"))) { retry.push(videoId); continue; }
        const names = await optional(() => readdir(path.join(dir, "results")), []);
        if (mediaType === "image" ? names.some(name => /^ocr-.+\.json$/u.test(name)) : await this.hasVideoResult(dir, names)) continue;
      }
      fresh.push(videoId);
    }
    return { pendingCount: fresh.length + retry.length, videoIds: fresh.concat(retry).slice(0, MAX_BATCH) };
  }

  async hasVideoResult(dir, names) {
    if (names.some(name => /^(?:notes|script)-.+\.json$/u.test(name))) return true;
    for (const name of names) {
      if (!/^transcript-.+\.json$/u.test(name)) continue;
      const value = await readJson(path.join(dir, "results", name));
      if (value && !value.intermediate) return true;
    }
    return false;
  }

  async estimateBatch(body) {
    const { includeSummary = false, items: rows } = body ?? {};
    const items = batchRows(rows, this.validId);
    const request = items.every(item => item.mediaType === "image") ? null : options(body);
    const plans = [];
    for (const item of items) {
      plans.push(await this.quoteItem(item.videoId, item.mediaType === "image"
        ? options({ ...item, kind: "ocr", engine: "cloud" }) : request, item.durationSeconds));
    }
    return this.quotePlans(plans, includeSummary);
  }

  async estimateSingle(videoId, body) {
    const request = options(body);
    return this.quotePlans([await this.quoteItem(videoId, request, body.durationSeconds)], false);
  }

  async quoteItem(videoId, request, listedDuration, { checkPending = true, listedOnly = false } = {}) {
    const directory = this.directory(videoId);
    let alreadyReserved = 0;
    if (checkPending && usesCloud(request)) {
      const receipt = readTask(receiptFile(directory, request.key));
      if (receipt?.submitted && !receipt.refunded) {
        const task = await this.reconcile(receipt.attemptId, "status");
        if (task.status === "settled") return { videoId, skipped: false, stages: [] };
        alreadyReserved = task.reservedPoints ?? 0;
      }
    }
    const saved = await savedResult(directory, request);
    const skipped = Boolean(saved && (!usesCloud(request) || !this.redoResult(request, saved)));
    const plan = { videoId, skipped, stages: [], alreadyReserved };
    if (skipped || !usesCloud(request)) return plan;
    if (request.kind === "ocr") {
      plan.stages.push({ template: "image-grid-ocr" });
      return plan;
    }
    const metadata = await this.mediaForQuote(directory);
    const durationSeconds = !listedOnly && Number.isFinite(metadata?.durationMs) ? metadata.durationMs / 1_000 : listedDuration;
    const audioInfo = request.engine === "cloud" ? await readJson(path.join(directory, "audio.json")) : null;
    if (request.engine === "cloud" && metadata?.hasAudio !== false && !audioInfo?.silent
        && !await readJson(path.join(directory, "results", "transcript-cloud.json"))) {
      plan.stages.push({ template: "transcript", durationSeconds });
    }
    if (request.config?.runtime === "cloud") {
      if (request.withFrames) {
        const frames = await readJson(path.join(directory, "frames.json"));
        const groups = frames && (!listedOnly || metadata?.durationMs === Math.round(durationSeconds * 1_000))
          ? await this.cloudFrameGroups(directory, frames, request.modelId, Math.round(durationSeconds * 1_000)) : null;
        const ranges = groups?.filter(group => group.missing).map(group => group.range);
        if (!ranges || ranges.length) plan.stages.push({ template: "visual-storyboard", durationSeconds, ranges });
      }
      if (request.kind === "notes") plan.stages.push({ template: "spoken-notes", durationSeconds });
    }
    if (plan.stages.length && (!Number.isFinite(durationSeconds) || durationSeconds <= 0))
      throw fail("missing_video_duration", `「${request.title || videoId}」缺少视频时长。请先在播放器读取时长，或使用免费转写和解析。`, 422);
    return plan;
  }

  async mediaForQuote(dir) {
    const metadata = await readJson(path.join(dir, "media.json"));
    if (metadata) return metadata;
    const source = path.join(dir, "source.mp4");
    return await optional(() => stat(source)) ? this.media.inspectVideo(source) : null;
  }

  async quotePlans(plans, includeSummary, reservedPoints = 0, summaryId) {
    const points = plans.map(() => 0);
    const templates = new Map();
    for (const [index, plan] of plans.entries()) {
      for (const { template, ...input } of plan.stages) {
        if (!templates.has(template)) templates.set(template, []);
        templates.get(template).push({ index, input });
      }
    }
    const needsCloud = templates.size > 0 || includeSummary;
    if (needsCloud && !this.cloudGateway) throw fail("cloud_gateway_unconfigured", "云端精析服务地址尚未配置。", 503);
    for (const [template, entries] of templates) {
      if (template === "image-grid-ocr") {
        const quote = await this.cloudGateway.estimate({ template, articleCount: entries.length });
        for (const entry of entries) points[entry.index] += quote.points / entries.length;
      } else {
        const quote = await this.cloudGateway.estimate({ template, breakdown: true, items: entries.map(entry => entry.input) });
        for (const { index, points: price } of quote.items) points[entries[index].index] += price;
      }
    }
    for (const [index, plan] of plans.entries()) points[index] = Math.max(0, points[index] - (plan.alreadyReserved ?? 0));
    const summaryPoints = includeSummary ? (await this.cloudGateway.estimate({ template: "favorite-summary", summaryId })).points : 0;
    const account = needsCloud ? await this.cloudGateway.refreshAccount() : null;
    let remaining = (account?.balance ?? Infinity) + reservedPoints - summaryPoints;
    let affordableCount = 0;
    for (const price of points) {
      if (price > remaining) break;
      remaining -= price;
      affordableCount += 1;
    }
    return { totalPoints: points.reduce((total, value) => total + value, summaryPoints), summaryPoints, needsCloud, balance: account?.balance ?? null,
      ...(account && { trialAvailable: account.trialAvailable ?? false }),
      membership: account?.membership ?? null, affordableCount,
      items: plans.map(({ videoId, skipped }, index) => ({ videoId, points: points[index], skipped })) };
  }

  async runOcr(request, signal, update) {
    if (!this.cloudGateway || !this.resolveImages) throw fail("cloud_gateway_unavailable", "图文 OCR 云端服务尚未配置。", 503);
    const directory = path.join(request.pendingDir, "images");
    const manifest = path.join(request.pendingDir, "ocr-images.json");
    let assets = await readJson(manifest);
    if (!assets) {
      update("images", "正在读取图文图片地址");
      const urls = await this.resolveImages({ sourceUrl: request.sourceUrl, signal });
      if (!urls?.length || urls.length > 9) throw fail("image_count_invalid", "图文 OCR 需要 1 到 9 张图片。", 400);
      assets = [];
      for (const [index, url] of urls.entries()) {
        signal.throwIfAborted();
        update("images", `正在本机下载图片 ${index + 1}/${urls.length}`);
        const { mimeType, bytes } = await fetchImage(url, signal);
        const extension = mimeType === "image/jpeg" ? "jpg" : mimeType.slice("image/".length);
        const filename = `${String(index + 1).padStart(2, "0")}.${extension}`;
        await atomic(path.join(directory, filename), temporary => writeFile(temporary, bytes, { mode: 0o600 }), signal);
        assets.push({ filename, mimeType });
      }
      await save(manifest, assets, signal);
    }
    const images = await Promise.all(assets.map(async ({ filename, mimeType }) => ({ mimeType,
      imageBase64: (await readFile(path.join(directory, filename), { signal })).toString("base64") })));
    update("ocr", "正在识别图文中的文字");
    const answer = await request.executeStage("ocr", (idempotencyKey, taskId) =>
      this.cloudGateway.analyze({ template: "image-grid-ocr", title: request.title, idempotencyKey, taskId, images }, signal));
    return { ...result(request, answer.images.map((image, index) => ({ startMs: index, title: `第 ${index + 1} 张`, text: image.text }))),
      imageAssets: assets.map(asset => asset.filename) };
  }

  shouldWatch(request) {
    return request.kind === "script" && request.config.runtime !== "cloud"
      && (request.videoConfig || !request.config.runtime) && !this.blind.has(request.videoId || request.modelId);
  }

  redoResult(request, saved) {
    return this.shouldWatch(request) ? saved.source !== "video"
      : request.kind === "notes" && saved.article && saved.figures === undefined;
  }

  async writeResult(dir, request, value, signal) {
    await save(path.join(request.pendingDir ?? dir, "results", `${value.key}.json`), value, signal);
  }

  async prepareMedia(videoId, dir, signal, update) {
    signal.throwIfAborted();
    const source = path.join(dir, "source.mp4");
    if (!await optional(() => stat(source))) {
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
    let media = await readJson(metadataFile);
    if (!media) {
      media = await this.media.inspectVideo(source, signal);
      await save(metadataFile, media, signal);
    }
    return { source, media };
  }

  async run(videoId, dir, request, signal, update) {
    const output = key => path.join(dir, "results", `${key}.json`);
    const readPending = key => request.pendingDir ? readJson(path.join(request.pendingDir, "results", `${key}.json`)) : null;
    if (await readPending(request.key)) return;
    const saved = await savedResult(dir, request);
    if (request.kind === "ocr") {
      if (saved) {
        update("done", "已复用图文 OCR", { resultKey: saved.key, skipped: true });
        return;
      }
      const record = await this.runOcr(request, signal, update);
      await this.writeResult(dir, request, record, signal);
      return;
    }
    // 分镜脚本优先让模型看整段视频：另配了视频模型就用它，没配就试上面的模型（本机 Codex / Claude Code 收不了）；
    // 以前按关键帧拆的不拦着重拆
    const watch = this.shouldWatch(request);
    if (saved && !this.redoResult(request, saved)) {
      if (request.kind === "transcript" && saved.intermediate) {
        const { intermediate, ...transcript } = saved;
        await this.writeResult(dir, {}, transcript, signal);
      }
      update("done", "已复用本机解析", { skipped: true });
      return;
    }
    const { source, media } = await this.prepareMedia(videoId, dir, signal, update);
    const transcriptRequest = options({ kind: "transcript", engine: request.engine, title: request.title });
    let transcript = await readJson(output(transcriptRequest.key)) ?? await readPending(transcriptRequest.key);
    if (!transcript) {
      let entries = [];
      if (media.hasAudio) {
        const audio = path.join(dir, "audio.mp3");
        const info = path.join(dir, "audio.json");
        let audioInfo = await readJson(info);
        if (!audioInfo || (!audioInfo.silent && !await optional(() => stat(audio)))) {
          update("audio", "正在提取音轨");
          await atomic(audio, async temp => { audioInfo = await this.media.extractAudio(source, temp, signal, media); }, signal);
          await save(info, audioInfo, signal);
        }
        if (!audioInfo.silent) {
          update("asr", `正在使用${engines[request.engine]}转写音轨`);
          try {
            const transcribe = (idempotencyKey, taskId) => this.transcribe({ engine: request.engine, audioPath: audio, durationSeconds: media.durationMs / 1_000,
              idempotencyKey, taskId, cloudGateway: this.cloudGateway, signal, onProgress: message => update("asr", message) });
            entries = await (request.engine === "cloud" ? request.executeStage("asr", transcribe) : transcribe());
          } catch (error) {
            // Qwen3-ASR 是首选，但它是公共服务，额度用完或连不上时改用必剪：
            // 整件事按必剪重跑（原片、音轨都已在本机），结果记在必剪名下，面板按 resultKey 跟过去
            if (request.engine !== "qwen" || signal.aborted) throw error;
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
      await this.writeResult(dir, request.engine === "cloud" ? request : {}, transcript, signal);
    }
    if (request.kind === "transcript") return;
    const shots = watch ? await this.watch(source, media, request, signal, update) : null;
    if (watch && !shots && saved) {
      update("done", "已复用本机分镜", { skipped: true });
      return;
    }
    let frames = shots ?? [];
    if (!shots && request.withFrames) frames = await this.describe(dir, source, media, request, signal, update);
    let entries, article;
    if (request.kind === "script") entries = scriptEntries(frames, transcript.entries, media.durationMs);
    else {
      const evidence = [...transcript.entries, ...frames.map((frame, i) => ({
        startMs: frame.timeMs, endMs: frames[i + 1]?.timeMs ?? media.durationMs,
        text: `画面：${frame.scene}\n屏幕文字：${frame.screenText}`,
      }))].sort((a, b) => a.startMs - b.startMs);
      if (!evidence.length) throw fail("no_speech", "没有识别到口播，请勾选「结合画面」生成笔记。");
      const notes = (idempotencyKey, taskId) => makeStudyNotes({ config: request.config, localAi: this.localAi, cloudGateway: this.cloudGateway,
        idempotencyKey, taskId, evidence, title: request.title, durationSeconds: media.durationMs / 1_000, signal,
        onProgress: message => update("notes", message) });
      const doc = await (request.config.runtime === "cloud" ? request.executeStage("notes", notes) : notes());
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
    await this.writeResult(dir, request, { ...result(request, entries, article), ...(shots && { source: "video", model: (request.videoConfig ?? request.config).model }) }, signal);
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

  /** 整段视频交给模型拆镜头；收不了（原片太大、接口拒收、答非所问）返回 null，改用关键帧。 */
  async watch(source, media, request, signal, update) {
    // ponytail: 接口请求体一般限 64MB，原片超过 45MB 直接走关键帧；自带的 ffmpeg 没编视频的编码器，要压小再发得先加上
    if ((await stat(source)).size > 45 * 1024 * 1024) return null;
    const config = request.videoConfig ?? request.config;
    update("video", `正在把整段视频交给 ${config.model} 拆镜头`);
    try { return await describeVideo({ config, videoPath: source, durationMs: media.durationMs, signal }); }
    catch (error) {
      if (error.code === "video_unsupported") this.blind.add(request.videoId || request.modelId);
      else if (error.code !== "invalid_model_output") throw error;
      return null;
    }
  }

  async cloudFrameGroups(dir, frames, modelId, durationMs) {
    const groups = [];
    for (let start = 0; start < frames.length; start += 6) {
      const batch = frames.slice(start, start + 6);
      const entries = await Promise.all(batch.map(async frame => ({
        timeMs: frame.timeMs, filePath: path.join(dir, "frames", frame.file),
        description: await readJson(path.join(dir, "descriptions", modelId, `${frame.timeMs}.json`)),
      })));
      groups.push({ entries, missing: entries.some(entry => !entry.description), range: {
        startMs: start === 0 ? 0 : batch[0].timeMs, endMs: frames[start + batch.length]?.timeMs ?? durationMs,
      } });
    }
    return groups;
  }

  async describeCloud(dir, frames, media, request, signal, update) {
    const groups = await this.cloudFrameGroups(dir, frames, request.modelId, media.durationMs);
    const descriptions = [];
    for (const { entries, missing, range } of groups) {
      signal.throwIfAborted();
      if (missing) {
        update("vision", `正在识别画面 ${descriptions.length + 1}–${descriptions.length + entries.length}/${frames.length}`);
        const batchKey = hash(entries.map(frame => frame.timeMs));
        const pending = path.join(request.pendingDir, "frames", `${batchKey}.json`);
        let fresh = await readJson(pending);
        if (!fresh) {
          fresh = await request.executeStage(`visual-${batchKey}`, (idempotencyKey, taskId) => describeFrames({
            config: request.config, frames: entries, range, durationSeconds: media.durationMs / 1_000, idempotencyKey, taskId, signal, cloudGateway: this.cloudGateway }));
          await save(pending, fresh, signal);
        }
        for (const [index, entry] of entries.entries()) {
          entry.description = fresh[index];
          await save(path.join(request.pendingDir, "descriptions", request.modelId, `${entry.timeMs}.json`), entry.description, signal);
        }
      }
      for (const entry of entries) descriptions.push({ ...entry.description, timeMs: entry.timeMs });
    }
    return descriptions;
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
      const extracted = await this.media.extractFrames(source, directory, signal, media);
      if (!extracted.length) throw fail("no_frames", "没有从原片中提取到可读取的画面。");
      frames = extracted.map(({ timeMs, filePath }) => ({ timeMs, file: path.relative(directory, filePath) }));
      await save(manifest, frames, signal);
    }
    if (request.config.runtime === "cloud") return this.describeCloud(dir, frames, media, request, signal, update);
    const descriptions = [];
    const codex = request.config.runtime === "codex";
    for (let start = 0; start < frames.length;) {
      signal.throwIfAborted();
      const batch = frames.slice(start, start + (this.oneImage.has(request.modelId) ? 1 : 6));
      update("vision", `正在识别画面 ${start + 1}${batch.length > 1 ? `–${start + batch.length}` : ""}/${frames.length}`);
      const entries = await Promise.all(batch.map(async frame => {
        const cached = path.join(dir, "descriptions", request.modelId, `${frame.timeMs}.json`);
        return { timeMs: frame.timeMs, filePath: path.join(directory, frame.file), cached, description: await readJson(cached) };
      }));
      const missing = entries.filter(entry => !entry.description);
      if (missing.length) {
        let fresh;
        try {
          fresh = codex
            ? await describeCodexFrames({ config: request.config, localAi: this.localAi, frames: missing, signal })
            : await describeFrames({ config: request.config, frames: missing, signal });
        } catch (error) {
          // 接口拒收多张（Key、限流、网络以外的拒绝）或回答数不对：这批从头一张一张问
          const split = error.code === "invalid_model_output" ||
            error.code === "provider_error" && !error.transient && ![401, 403, 404, 429].includes(error.httpStatus);
          if (codex || missing.length === 1 || !split) throw error;
          this.oneImage.add(request.modelId);
          continue;
        }
        for (const [i, entry] of missing.entries()) {
          entry.description = fresh[i];
          await save(entry.cached, entry.description, signal);
        }
      }
      for (const entry of entries) descriptions.push({ ...entry.description, timeMs: entry.timeMs });
      start += batch.length;
    }
    return descriptions;
  }
}
