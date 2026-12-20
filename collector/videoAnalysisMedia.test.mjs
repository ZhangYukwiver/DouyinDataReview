import { EventEmitter } from "node:events";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VideoAnalysis } from "./videoAnalysis.mjs";
import {
  AUDIO_CHUNK_TARGET_MS,
  detectAudioSilences,
  extractAudioChunk,
  extractFrames,
  inspectVideo,
  planAudioSplits,
  visitVideoChunks,
} from "./videoAnalysisMedia.mjs";

vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const fixture = fileURLToPath(new URL("./fixtures/video-analysis/cut-and-tone.mp4", import.meta.url));
const hasTools = ["ffmpeg", "ffprobe"].every(tool => spawnSync(tool, ["-version"], { stdio: "ignore" }).status === 0);
const directories = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const dir of directories.splice(0)) await rm(dir, { force: true, recursive: true });
});

async function sourceVideo(loops, offsetSeconds = 0) {
  const dir = await mkdtemp(path.join(tmpdir(), "chunk-media-test-"));
  directories.push(dir);
  const source = path.join(dir, "source.mp4");
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-stream_loop", String(loops), "-i", fixture, "-c", "copy",
    "-output_ts_offset", String(offsetSeconds), source]);
  // 稀疏补齐 MP4 尾部，走真实的大文件切分，同时保持提交的测试素材很小。
  const size = 46 * 1024 * 1024;
  await truncate(source, size);
  return { source, size, ...(await inspectVideo(source)) };
}

const tooLarge = () => Object.assign(new Error("接口拒收了这个大小的视频"), { code: "video_too_large" });
describe.skipIf(!hasTools)("lossless MP4 segmentation with FFmpeg", () => {
  it("reads timed MP4 subtitles during analysis and preserves a manual import", async ({ skip }) => {
    const encoders = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
    if (!encoders.includes("mov_text")) return skip();
    const directory = await mkdtemp(path.join(tmpdir(), "video-subtitles-"));
    directories.push(directory);
    const source = path.join(directory, "test.mp4"), srt = path.join(directory, "test.srt");
    await writeFile(srt, "1\n00:00:00,600 --> 00:00:01,500\n有字幕\n\n2\n00:00:02,000 --> 00:00:02,800\n第二句\n");
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", fixture, "-i", srt, "-c", "copy", "-c:s", "mov_text", source]);
    const analysis = new VideoAnalysis({ directory, readSubtitles: true, download: async () => source, transcribe: async () => [] });
    const run = async id => {
      await analysis.start(id, { kind: "transcript", engine: "bcut" });
      await analysis.jobs.get(id).done;
      expect(await analysis.view(id)).toMatchObject({ job: { status: "completed" }, results: [{ kind: "transcript" }] });
      return JSON.parse(await readFile(path.join(analysis.directory(id), "results", "subtitles.json"), "utf8")).entries;
    };
    expect(await run("123")).toEqual([{ startMs: 600, text: "有字幕" }, { startMs: 2000, text: "第二句" }]);
    await analysis.importSubtitles("456", { text: "00:00.000 --> 00:01.000\n已校对" });
    expect(await run("456")).toMatchObject([{ startMs: 0, text: "已校对" }]);
  });

  it("maps local video time to source keyframe PTS with nonzero container start, earlier audio and B-frames", async () => {
    const input = await sourceVideo(0, 5);
    const probe = file => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
      "format=start_time:packet=pts_time,dts_time,flags", "-of", "json", file]));
    const source = probe(input.source);
    expect(Number(source.format.start_time)).toBeGreaterThan(0);
    const keys = source.packets.filter(p => p.flags.includes("K"));
    expect(Number(keys[0].pts_time)).toBeGreaterThan(Number(source.format.start_time));
    const ranges = [];
    await visitVideoChunks(input, async part => {
      const key = keys[ranges.length];
      expect(Number(key.dts_time)).toBeLessThan(Number(key.pts_time));
      const sourceMs = Math.round((Number(key.pts_time) - Number(source.format.start_time)) * 1000);
      const clip = probe(part.filePath);
      const clipMs = Math.round((Number(clip.packets[0].pts_time) - Number(clip.format.start_time)) * 1000);
      expect(part.originMs + clipMs).toBe(sourceMs);
      expect(part.startMs).toBe(ranges.length ? sourceMs : 0);
      ranges.push(part);
    });
    expect(ranges).toHaveLength(2);
    expect(ranges[1].originMs).toBeLessThan(ranges[1].startMs);
  });

  it("uploads real MP4s through watch, keeps the accepted child on an API failure and resumes from disk", async () => {
    const { source } = await sourceVideo(3);
    const directory = path.dirname(source);
    const deps = { directory, download: async () => source, transcribe: vi.fn(async () => []) };
    const request = { kind: "script", engine: "bcut", config: { baseUrl: "http://localhost:54321/v1", model: "test", apiKey: "test" } };
    const uploaded = [];
    vi.stubGlobal("fetch", (_, init) => {
      const [, attachment] = JSON.parse(init.body).messages[1].content;
      const data = Buffer.from(attachment.video_url.url.split(",")[1], "base64");
      expect(data.toString("ascii", 4, 8)).toBe("ftyp");
      uploaded.push(data);
      if (uploaded.length === 1) return Response.json({ error: { message: "Video duration exceeds limit" } }, { status: 400 });
      if (uploaded.length === 3) return new Response("Unauthorized", { status: 401 });
      const shots = [{ start: 0, scene: `分段 ${uploaded.length}`, screenText: "" }];
      return Response.json({ choices: [{ message: { content: JSON.stringify({ shots }) } }] });
    });
    async function analyze() {
      const service = new VideoAnalysis(deps);
      await service.start("123", request);
      await service.jobs.get("123").done;
      expect(service.blind.size).toBe(0);
      return service.view("123");
    }
    expect((await analyze()).job.status).toBe("failed");
    expect(uploaded[1].length).toBeLessThan(uploaded[0].length);
    const descriptions = path.join(directory, "video-analysis", "123", "descriptions");
    const file = path.join(descriptions, (await readdir(descriptions))[0], "video-chunks.json");
    const [child] = JSON.parse(await readFile(file));
    expect(child).toMatchObject({ startMs: 0, shots: [{ timeMs: 0, scene: "分段 2" }] });
    const { job, results } = await analyze();
    expect(job.status).toBe("completed");
    const script = results.find(row => row.kind === "script");
    expect(script.source).toBe("video");
    expect(script.entries[1].startMs).toBe(child.endMs);
    expect(uploaded.slice(3).every(data => !data.equals(uploaded[1]))).toBe(true);
    expect(deps.transcribe).toHaveBeenCalledOnce();
  });

  it("recuts a rejected range on a real keyframe and resumes inside the original segment after a stop", async () => {
    const input = await sourceVideo(3);
    const controller = new AbortController();
    const tried = [], files = [];
    let resumeMs;
    await expect(visitVideoChunks({ ...input, signal: controller.signal }, async part => {
      tried.push([part.startMs, part.endMs]);
      if (files.length) await expect(stat(files.at(-1))).rejects.toMatchObject({ code: "ENOENT" });
      files.push(part.filePath);
      if (tried.length === 1) throw tooLarge();
      resumeMs = part.endMs;
      controller.abort();
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(tried).toHaveLength(2);
    expect(resumeMs).toBeGreaterThan(0);
    expect(resumeMs).toBeLessThan(tried[0][1]);
    await expect(stat(path.dirname(path.dirname(files[0])))).rejects.toMatchObject({ code: "ENOENT" });
    const resumed = [];
    await visitVideoChunks({ ...input, resumeMs }, async part => {
      resumed.push(part);
      expect(part.startMs).toBe(resumed.at(-2)?.endMs ?? resumeMs);
      expect((await stat(part.filePath)).size).toBeLessThan(45 * 1024 * 1024);
      execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-xerror", "-i", part.filePath, "-f", "null", "-"]);
    });
    expect(resumed.at(-1).endMs).toBe(input.durationMs);
    await expect(stat(path.dirname(path.dirname(resumed[0].filePath)))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("explains a rejected single GOP and cleans every temporary MP4 on fallback", async () => {
    const input = await sourceVideo(0);
    let file;
    await expect(visitVideoChunks(input, async part => {
      file = part.filePath;
      throw tooLarge();
    })).rejects.toMatchObject({ code: "video_unsplittable", message: expect.stringContaining("没有可继续无损切分的关键帧") });
    await expect(stat(path.dirname(path.dirname(file)))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(input.source)).size).toBe(input.size);
  });
});

it("scales extracted keyframes to long edge <= 960 with JPEG quality 4", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "media-scale-"));
  directories.push(dir);
  spawn.mockClear().mockImplementationOnce((command, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr.setEncoding = () => {};
    child.kill = () => {};
    const outputPattern = args.at(-1);
    queueMicrotask(async () => {
      if (outputPattern?.includes("frame-%06d.jpg")) {
        const dir = path.dirname(outputPattern);
        await writeFile(path.join(dir, "frame-000001.jpg"), "jpg1");
        await writeFile(path.join(dir, "frame-000002.jpg"), "jpg2");
        child.stderr.emit("data", "[Parsed_showinfo_2] n:0 pts_time:0\n[Parsed_showinfo_2] n:1 pts_time:1.5\n");
      }
      child.emit("close", 0, null);
    });
    return child;
  });
  const frames = await extractFrames(path.join(dir, "source.mp4"), path.join(dir, "frames"), undefined, { durationMs: 2000, hasAudio: false });
  expect(frames.map(f => f.timeMs)).toEqual([0, 1500]);
  expect(spawn).toHaveBeenCalledTimes(1);
  const args = spawn.mock.lastCall[1];
  const vf = args[args.indexOf("-vf") + 1];
  expect(vf).toContain("scale='if(gt(iw,ih),min(960,iw),-2)':'if(gt(iw,ih),-2,min(960,ih))'");
  expect(vf).toMatch(/select=.*,scale=.*,showinfo/u);
  expect(args[args.indexOf("-q:v") + 1]).toBe("4");
});

describe("long video audio splitting and streaming frame extraction", () => {
  it("plans audio splits by silence preference, hard cut fallback, and short tail merging", () => {
    expect(planAudioSplits(0)).toEqual([]);
    expect(planAudioSplits(AUDIO_CHUNK_TARGET_MS + 15_000)).toEqual([{ startMs: 0, endMs: AUDIO_CHUNK_TARGET_MS + 15_000 }]);

    const silences = [
      { startMs: 280_000, endMs: 282_000 }, // midpoint 281_000
      { startMs: 308_000, endMs: 312_000 }, // midpoint 310_000 (closer to 300_000)
      { startMs: 590_000, endMs: 600_000 }, // midpoint 595_000
    ];
    expect(planAudioSplits(620_000, silences)).toEqual([
      { startMs: 0, endMs: 310_000 },
      { startMs: 310_000, endMs: 620_000 },
    ]);

    expect(planAudioSplits(620_000, [])).toEqual([
      { startMs: 0, endMs: 300_000 },
      { startMs: 300_000, endMs: 620_000 },
    ]);

    expect(planAudioSplits(631_000, [])).toEqual([
      { startMs: 0, endMs: 300_000 },
      { startMs: 300_000, endMs: 600_000 },
      { startMs: 600_000, endMs: 631_000 },
    ]);
  });

  it("streams showinfo timestamps past 1MB diagnostic logs and reports monotonic frame progress", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "media-stream-frames-"));
    directories.push(dir);
    spawn.mockClear().mockImplementationOnce((_command, args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdout.setEncoding = () => {};
      child.stderr.setEncoding = () => {};
      child.kill = () => {};
      const outputPattern = args.at(-1);
      queueMicrotask(async () => {
        const frameDir = path.dirname(outputPattern);
        await writeFile(path.join(frameDir, "frame-000001.jpg"), "jpg1");
        await writeFile(path.join(frameDir, "frame-000002.jpg"), "jpg2");
        await writeFile(path.join(frameDir, "frame-000003.jpg"), "jpg3");
        // Emit early showinfo line, then > 1MB filler, then split line across chunks without trailing newline
        child.stderr.emit("data", "[Parsed_showinfo_2] n:0 pts_time:1.0\n");
        child.stderr.emit("data", `${"x".repeat(600_000)}\n`);
        child.stderr.emit("data", `${"y".repeat(600_000)}\n`);
        child.stderr.emit("data", "[Parsed_showinfo_2] n:1 pts_ti");
        child.stderr.emit("data", "me:5.0\n[Parsed_showinfo_2] n:2 pts_time:9.5");
        child.emit("close", 0, null);
      });
      return child;
    });
    const progress = [];
    const frames = await extractFrames(
      path.join(dir, "source.mp4"),
      path.join(dir, "frames"),
      undefined,
      { durationMs: 10_000, hasAudio: false },
      { onProgress: pct => progress.push(pct) },
    );
    expect(frames.map(f => f.timeMs)).toEqual([1000, 5000, 9500]);
    expect(progress).toEqual([10, 50, 95]);
  });

  it("learns tightened chunk byte limit after video_too_large so subsequent chunks recut before uploading", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "media-adaptive-chunk-"));
    directories.push(dir);
    const source = path.join(dir, "source.mp4");
    await writeFile(source, "source");

    const prevImpl = spawn.getMockImplementation();
    const keyTimes = [0, 5_000, 10_000, 15_000, 20_000, 25_000, 30_000, 35_000];
    const partStarts = new Map();
    try {
      spawn.mockClear().mockImplementation((command, args) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stdout.setEncoding = () => {};
        child.stderr.setEncoding = () => {};
        child.kill = () => {};
        queueMicrotask(async () => {
          if (path.parse(command).name === "ffprobe") {
            if (args.includes("packet=pts_time,flags:format=start_time")) {
              child.stdout.emit("data", [
                "format,0.000000",
                ...keyTimes.map(ms => `packet,${(ms / 1000).toFixed(6)},K_`),
              ].join("\n"));
            } else {
              child.stdout.emit("data", JSON.stringify({
                format: { start_time: "0", duration: "10" },
                streams: [{ codec_type: "video", start_time: "0" }],
              }));
            }
          } else {
            const listPath = args[args.indexOf("-segment_list") + 1];
            const folder = path.dirname(listPath);
            const segFrames = args[args.indexOf("-segment_frames") + 1].split(",").map(Number);
            const count = segFrames.length + 1;
            const inputArg = args[args.indexOf("-i") + 1];
            const baseMs = partStarts.get(inputArg) ?? 0;
            const baseIndex = keyTimes.indexOf(baseMs);
            const startsMs = [0, ...segFrames.map(offset => keyTimes[baseIndex + offset] - baseMs)];
            const chunkSize = inputArg === source ? 120 : 50;
            const rows = [];
            for (let i = 0; i < count; i++) {
              const outFile = path.join(folder, `${i}.mp4`);
              partStarts.set(outFile, baseMs + startsMs[i]);
              await writeFile(outFile, Buffer.alloc(chunkSize, i));
              rows.push(`${i}.mp4,${(startsMs[i] / 1000).toFixed(3)},${((startsMs[i] + 5000) / 1000).toFixed(3)}`);
            }
            await writeFile(listPath, rows.join("\n"));
          }
          child.emit("close", 0, null);
        });
        return child;
      });

      const visited = [];
      await visitVideoChunks({ source, size: 90 * 1024 * 1024, durationMs: 40_000 }, async part => {
        const bytes = (await stat(part.filePath)).size;
        visited.push([part.startMs, part.endMs, bytes]);
        if (bytes >= 120 && part.startMs === 0) {
          throw Object.assign(new Error("请求体过大"), { code: "video_too_large" });
        }
        if (bytes >= 120) {
          throw new Error("should not upload unsplit 120-byte sibling after learning limit");
        }
      });
      expect(visited).toEqual([
        [0, 15_000, 120],
        [0, 5_000, 50],
        [5_000, 15_000, 50],
        [15_000, 20_000, 50],
        [20_000, 30_000, 50],
        [30_000, 35_000, 50],
        [35_000, 40_000, 50],
      ]);
    } finally {
      spawn.mockImplementation(prevImpl);
    }
  });

  describe.skipIf(!hasTools)("real FFmpeg silence detection and audio chunking", () => {
    it("detects silences and extracts a timed MP3 audio chunk", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "media-audio-chunk-"));
      directories.push(dir);
      const info = await inspectVideo(fixture);
      expect(info.hasAudio).toBe(true);
      const silences = await detectAudioSilences(fixture);
      expect(Array.isArray(silences)).toBe(true);
      const chunkPath = path.join(dir, "chunk.mp3");
      const halfMs = Math.max(500, Math.floor(info.durationMs / 2));
      const result = await extractAudioChunk(fixture, chunkPath, { startMs: 0, endMs: halfMs });
      expect(typeof result.silent).toBe("boolean");
      expect((await stat(chunkPath)).size).toBeGreaterThan(0);
    });
  });
});
