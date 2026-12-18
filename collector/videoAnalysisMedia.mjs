import { mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCENE_THRESHOLD = 0.35;
const MIN_FRAME_INTERVAL_SECONDS = 0.5;
const FRAME_BUDGET = 300;
const FRAME_SCALE_FILTER = "scale='if(gt(iw,ih),min(960,iw),-2)':'if(gt(iw,ih),-2,min(960,ih))'";
const BUNDLE_INPUT = ["-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0"];
const MAX_DIAGNOSTIC_BYTES = 1_000_000;
export const MAX_VIDEO_BYTES = 45 * 1024 * 1024;
const TARGET_VIDEO_BYTES = 38 * 1024 * 1024;
const MAX_CHUNK_MS = 120_000;

export class VideoAnalysisMediaError extends Error {
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = "VideoAnalysisMediaError";
    this.code = code;
  }
}

function binaryName(kind) {
  return process.platform === "win32" ? `${kind}.exe` : kind;
}

function existsFile(filePath) {
  return stat(filePath).then((value) => value.isFile()).catch(() => false);
}

async function resolveTool(kind) {
  const binary = binaryName(kind);
  const target = `${process.platform}-${process.arch}`;
  const resources = process.resourcesPath;
  if (resources) {
    const bundled = join(resources, "media-tools", target, binary);
    if (await existsFile(bundled)) return bundled;
    if (projectDirectory.endsWith(".asar") || projectDirectory === join(resources, "app"))
      throw new VideoAnalysisMediaError("tool_missing", `安装包缺少 ${binary}，请重新安装桌面应用。`);
  }
  const staged = join(projectDirectory, "build", "media-tools", target, binary);
  return await existsFile(staged) ? staged : binary;
}

function abortError() {
  return new VideoAnalysisMediaError("aborted", "视频解析已取消。");
}

function runTool(command, args, { signal, onStderr } = {}) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolvePromise, reject) => {
    let settled = false;
    let aborted = false;
    let stderr = "";
    let stdout = "";
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", stop);
      if (error) reject(error);
      else resolvePromise(result);
    };
    const stop = () => {
      aborted = true;
      child.kill("SIGTERM");
      setTimeout(() => { if (!settled) child.kill("SIGKILL"); }, 1500);
    };
    signal?.addEventListener("abort", stop, { once: true });
    child.on("error", (error) => finish(aborted ? abortError() : new VideoAnalysisMediaError("tool_failed", "媒体工具启动失败。", error)));
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-MAX_DIAGNOSTIC_BYTES);
      onStderr?.(chunk);
    });
    child.on("close", (code, signalName) => {
      if (settled) return;
      if (aborted) return finish(abortError());
      if (code === 0) return finish(null, { stdout, stderr });
      finish(new VideoAnalysisMediaError("tool_failed", `媒体工具执行失败（${signalName || code}）。`, new Error(stderr.slice(-1200))));
    });
  });
}

function ensurePath(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${name} 必须是文件路径。`);
  return resolve(value);
}

export async function muxVideoTracks(video, audio, output, signal) {
  const ffmpeg = await resolveTool("ffmpeg");
  await runTool(ffmpeg, ["-nostdin", "-y", "-loglevel", "error", "-i", video, ...(audio ? ["-i", audio] : []),
    "-map", "0:v:0", ...(audio ? ["-map", "1:a:0"] : []), "-c", "copy", "-movflags", "+faststart", output], { signal });
}

async function probeVideo(filePath, signal, inputOptions = []) {
  const inputPath = ensurePath(filePath, "filePath");
  const probe = await resolveTool("ffprobe");
  let result;
  try {
    result = await runTool(probe, [
      "-v", "error", "-show_entries", "format=start_time,duration:stream=codec_type,start_time:stream_disposition=attached_pic",
      "-of", "json", ...inputOptions, inputPath,
    ], { signal });
  } catch (error) {
    if (error instanceof VideoAnalysisMediaError) throw error;
    throw new VideoAnalysisMediaError("probe_failed", "无法读取视频信息。", error);
  }
  let metadata;
  try { metadata = JSON.parse(result.stdout); }
  catch (error) { throw new VideoAnalysisMediaError("probe_invalid", "视频信息格式无效。", error); }
  const durationSeconds = Number(metadata?.format?.duration);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) {
    throw new VideoAnalysisMediaError("probe_invalid", "视频没有有效时长。");
  }
  const video = metadata.streams?.find(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic);
  return {
    durationSeconds,
    durationMs: Math.round(durationSeconds * 1000),
    videoStartMs: Math.round((Number(video?.start_time) - Number(metadata.format.start_time)) * 1000),
    hasVideo: Boolean(video),
    hasAudio: Array.isArray(metadata?.streams) && metadata.streams.some((stream) => stream?.codec_type === "audio"),
  };
}

export async function inspectVideo(filePath, signal) {
  const { durationMs, hasAudio } = await probeVideo(filePath, signal);
  return { durationMs, hasAudio };
}

export function inspectBundleSource(filePath, signal) {
  return probeVideo(filePath, signal, BUNDLE_INPUT);
}

export async function extractBundleAudio(filePath, directory, signal) {
  const ffmpeg = await resolveTool("ffmpeg");
  const args = ["-nostdin", "-v", "error", "-xerror", ...BUNDLE_INPUT, "-i", ensurePath(filePath, "filePath"),
    "-map", "0:a:0", "-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-ac", "1", "-ar", "16000", "-b:a", "32k"];
  let file = join(directory, "audio.m4a");
  try { await runTool(ffmpeg, [...args, "-c:a", "aac", "-f", "mp4", file], { signal }); }
  catch (error) {
    if (!/unknown encoder|encoder.*not found|requested output format/iu.test(error.cause?.message ?? "")) throw error;
    file = join(directory, "audio.mp3");
    await runTool(ffmpeg, [...args, "-c:a", "libmp3lame", file], { signal });
  }
  const { hasAudio, hasVideo, durationSeconds } = await probeVideo(file, signal);
  if (!hasAudio || hasVideo) throw new VideoAnalysisMediaError("invalid_bundle_audio", "无法读取导出的独立音轨。");
  return { file, durationSeconds };
}

const cannotSplit = reason => new VideoAnalysisMediaError("video_unsplittable", reason);

// 按参考视频包的序号切；关键帧的 PTS 减去容器起点才是播放器时间，DTS 会因 B 帧提前。
async function videoKeyframes(source, signal) {
  const { stdout } = await runTool(await resolveTool("ffprobe"), ["-v", "error", "-select_streams", "v:0",
    "-show_entries", "packet=pts_time,flags:format=start_time", "-of", "csv=p=1", source], { signal });
  const keys = [];
  let frame = 0, origin;
  for (const line of stdout.split(/\r?\n/u)) {
    const [kind, seconds, flags] = line.split(",");
    if (kind === "format") origin = Number(seconds);
    if (kind !== "packet") continue;
    if (flags?.includes("K") && !flags.includes("D")) keys.push({ frame, seconds: Number(seconds) });
    frame++;
  }
  if (!Number.isFinite(origin) || keys[0]?.frame !== 0 || !Number.isFinite(keys[0].seconds))
    throw cannotSplit("无法确认原片的播放起点或首个可独立读取的关键帧。");
  return keys.map(({ frame, seconds }) => ({ frame, timeMs: Math.round((seconds - origin) * 1000) }));
}

// 外层清单保留参考流的 PTS；内层 MP4 平移负 DTS，保留关键帧前已经开始的音频。
async function copySegments(ffmpeg, directory, part, cuts, signal) {
  const folder = await mkdtemp(join(directory, "cut-"));
  const list = join(folder, "times.csv");
  await runTool(ffmpeg, ["-nostdin", "-v", "error", "-copyts", "-start_at_zero", "-i", part.filePath,
    "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-avoid_negative_ts", "disabled", "-f", "segment",
    "-reference_stream", "v:0", "-segment_frames", cuts.map(key => key.frame - part.start.frame).join(","),
    "-segment_format", "mp4", "-segment_format_options", "avoid_negative_ts=make_zero", "-reset_timestamps", "1",
    "-segment_list_type", "csv", "-segment_list", list, join(folder, "%d.mp4")], { signal });
  const rows = (await readFile(list, "utf8")).trim().split(/\r?\n/u);
  const starts = [part.start, ...cuts];
  if (rows.length !== starts.length) throw cannotSplit("实际切出的 MP4 数量与参考视频关键帧不符。");
  return starts.map((start, i) => {
    const actual = part.originMs + Math.round(Number(rows[i].split(",")[1]) * 1000);
    if (i && !(Math.abs(actual - start.timeMs) <= 1)) throw cannotSplit("分段的实际播放起点与原片关键帧不符。");
    return { start, end: starts[i + 1] ?? part.end, filePath: join(folder, `${i}.mp4`) };
  });
}

/** 串行消费 MP4；调用方可用 video_too_large 要求按当前范围内的关键帧再分。 */
export async function visitVideoChunks({ source, size, durationMs, resumeMs = 0, signal }, visit) {
  if (resumeMs === durationMs && durationMs > 0) return;
  const [first, ...following] = await videoKeyframes(source, signal);
  const keys = following.filter(key => key.timeMs > 0 && key.timeMs < durationMs);
  if (resumeMs && !keys.some(key => key.timeMs === resumeMs)) throw cannotSplit("已保存的分段边界无法与原片对齐。");
  const targetMs = Math.min(MAX_CHUNK_MS, durationMs * TARGET_VIDEO_BYTES / size);
  const cuts = [];
  let from = 0;
  for (const [i, key] of keys.entries()) {
    const nextMs = keys[i + 1]?.timeMs ?? durationMs;
    if (key.timeMs === resumeMs || (durationMs - from > targetMs && (key.timeMs + nextMs) / 2 >= from + targetMs)) {
      cuts.push(key);
      from = key.timeMs;
    }
  }
  // 最后一个关键帧很靠前时，片尾可能比它更接近目标，仍要尝试这个可用的切点。
  if (!cuts.length && keys.length) cuts.push(keys.at(-1));
  if (!cuts.length) throw cannotSplit("原片超限，范围内没有可供无损切分的关键帧。");
  const directory = await mkdtemp(join(tmpdir(), "video-chunks-"));
  try {
    const ffmpeg = await resolveTool("ffmpeg");
    const pending = await copySegments(ffmpeg, directory, {
      filePath: source, start: { frame: 0, timeMs: 0 }, end: { timeMs: durationMs }, originMs: 0,
    }, cuts, signal);
    while (pending.length) {
      signal?.throwIfAborted();
      const part = pending.shift();
      const { filePath, start: { timeMs: startMs }, end: { timeMs: endMs } } = part;
      if (endMs <= resumeMs) {
        await rm(filePath);
        continue;
      }
      const bytes = (await stat(filePath)).size;
      const info = await probeVideo(filePath, signal);
      if (!bytes || !info.durationMs || !Number.isFinite(info.videoStartMs)) throw cannotSplit("无损切出的 MP4 没有可读取的画面或时长。");
      // 同一关键帧在原片和新 MP4 播放器中的时间差，把模型的段内时间移回原片。
      part.originMs = (part.start.frame === 0 ? first.timeMs : startMs) - info.videoStartMs;
      let reason = bytes > MAX_VIDEO_BYTES ? "分段仍超过 45 MiB" : info.durationMs > MAX_CHUNK_MS ? "分段仍超过 120 秒" : "";
      if (!reason) {
        try { await visit({ filePath, startMs, endMs, originMs: part.originMs, durationMs: info.durationMs, remaining: pending.length }); }
        catch (error) {
          if (error.code !== "video_too_large") throw error;
          reason = error.message;
        }
      }
      if (reason) {
        const middle = (startMs + endMs) / 2;
        const cut = keys.filter(key => key.timeMs > startMs && key.timeMs < endMs)
          .reduce((best, key) => !best || Math.abs(key.timeMs - middle) < Math.abs(best.timeMs - middle) ? key : best, null);
        if (!cut) throw cannotSplit(`${reason}，该段没有可继续无损切分的关键帧。`);
        pending.unshift(...await copySegments(ffmpeg, directory, part, [cut], signal));
      }
      await rm(filePath);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function extractAudio(filePath, outputPath, signal, metadata) {
  const inputPath = ensurePath(filePath, "filePath");
  const destination = ensurePath(outputPath, "outputPath");
  const info = metadata ?? await inspectVideo(inputPath, signal);
  if (!info.hasAudio) return { silent: true };
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const ffmpeg = await resolveTool("ffmpeg");
  await runTool(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y", "-i", inputPath,
    "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "64k", destination,
  ], { signal });
  const volume = await runTool(ffmpeg, [
    "-hide_banner", "-i", destination, "-af", "volumedetect", "-f", "null", "-",
  ], { signal });
  const match = /max_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/u.exec(volume.stderr);
  const silent = match?.[1] === "-inf" || (match && Number(match[1]) <= -60);
  return { silent: Boolean(silent) };
}

function parseShowinfoTimestamps(stderr) {
  const timestamps = [];
  for (const line of stderr.split(/\r?\n/u)) {
    const match = /showinfo.*?pts_time:\s*(-?(?:\d+(?:\.\d*)?|\.\d+))/u.exec(line);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0) timestamps.push(Math.round(value * 1000));
  }
  return timestamps;
}

export async function extractFrames(filePath, outputDirectory, signal, metadata) {
  const inputPath = ensurePath(filePath, "filePath");
  const directory = ensurePath(outputDirectory, "outputDirectory");
  const info = metadata ?? await inspectVideo(inputPath, signal);
  if (info.durationMs <= 0) return [];
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const name of await readdir(directory)) {
    if (/^frame-\d{6}\.jpg$/u.test(name)) await rm(join(directory, name), { force: true });
  }
  const ffmpeg = await resolveTool("ffmpeg");
  const durationSeconds = info.durationMs / 1000;
  const sceneGapSeconds = Math.max(MIN_FRAME_INTERVAL_SECONDS, durationSeconds / FRAME_BUDGET);
  const periodicGapSeconds = Math.max(7, sceneGapSeconds);
  const tailFrameStartSeconds = Math.max(0, durationSeconds - 0.75);
  const filter = `select='isnan(prev_selected_t)+gt(scene\\,${SCENE_THRESHOLD})*gte(t-prev_selected_t\\,${sceneGapSeconds})+gte(t-prev_selected_t\\,${periodicGapSeconds})+gte(t\\,${tailFrameStartSeconds})*lt(prev_selected_t\\,${tailFrameStartSeconds})',${FRAME_SCALE_FILTER},showinfo`;
  const result = await runTool(ffmpeg, [
    "-hide_banner", "-loglevel", "info", "-i", inputPath,
    "-map", "0:v:0", "-an", "-vf", filter, "-fps_mode", "passthrough",
    "-q:v", "4", join(directory, "frame-%06d.jpg"),
  ], { signal });
  const files = (await readdir(directory))
    .filter((name) => /^frame-\d{6}\.jpg$/u.test(name))
    .sort()
    .map((name) => join(directory, name));
  if (files.length === 0) return [];
  const timestamps = parseShowinfoTimestamps(result.stderr);
  if (timestamps.length !== files.length) {
    throw new VideoAnalysisMediaError("frame_timestamps_missing", "无法为画面帧对齐原片时间。", new Error(`frames=${files.length}, timestamps=${timestamps.length}`));
  }
  return files.map((framePath, index) => ({ timeMs: timestamps[index], filePath: framePath }))
    .sort((a, b) => a.timeMs - b.timeMs);
}

/** 取原片某一刻的一帧存成 JPEG（学习笔记的配图），长边不超过 960。 */
export async function extractFrameAt(filePath, outputPath, timeMs, signal, { bundle = false } = {}) {
  const ffmpeg = await resolveTool("ffmpeg");
  await runTool(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y", "-ss", (timeMs / 1000).toFixed(3),
    ...(bundle ? ["-xerror", ...BUNDLE_INPUT] : []), "-i", ensurePath(filePath, "filePath"),
    "-map", bundle ? "0:V:0" : "0:v:0", "-an", "-frames:v", "1", "-vf", FRAME_SCALE_FILTER,
    "-q:v", "4", "-update", "1", ensurePath(outputPath, "outputPath"),
  ], { signal });
}

export const mediaToolNames = Object.freeze({ ffmpeg: binaryName("ffmpeg"), ffprobe: binaryName("ffprobe") });

