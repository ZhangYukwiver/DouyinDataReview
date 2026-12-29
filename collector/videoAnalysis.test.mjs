import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { unzipSync } from "fflate";
import { VideoAnalysis } from "./videoAnalysis.mjs";
import { MAX_VIDEO_BYTES, VideoAnalysisMediaError } from "./videoAnalysisMedia.mjs";
import { runConversation } from "./assistant/chat.mjs";
import { askText, describeVideo, makeStudyNotes } from "./videoAnalysisModel.mjs";

const roots = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const config = { baseUrl: "http://127.0.0.1:54321/v1", apiKey: "example-test-only", model: "test-model" };
const input = (kind, extra = {}) => ({ kind, engine: "bcut", config, ...extra });
async function setup(hasAudio = true, frameList = [0, 3500], extra = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "analysis-test-"));
  roots.push(directory);
  const source = path.join(directory, "sample.mp4");
  await writeFile(source, "fixture");
  const durationMs = Math.max(6000, (frameList.at(-1) ?? 0) + 1000);
  const deps = { directory, download: vi.fn(async () => source),
    transcribe: vi.fn(async () => [{ startMs: 3800, endMs: 5500, text: "第二张图" }]),
    media: {
      inspectVideo: vi.fn(async () => ({ hasAudio, durationMs })),
      extractAudio: vi.fn(async (_, dest) => { await writeFile(dest, "audio"); return { silent: false }; }),
      extractFrameAt: vi.fn(async (_, dest) => writeFile(dest, "jpg")),
      extractFrames: vi.fn(async (_, dir) => Promise.all(frameList.map(async timeMs => {
        const filePath = path.join(dir, timeMs + ".jpg");
        await writeFile(filePath, String(timeMs));
        return { timeMs, filePath };
      }))),
    }, ...extra };
  return { service: new VideoAnalysis(deps), deps };
}
async function run(service, request, videoId = "123") {
  await service.start(videoId, request);
  await service.jobs.get(videoId).done;
  return service.view(videoId);
}
const answer = text => Response.json({ choices: [{ message: { content: JSON.stringify(text) } }] });

it.each(["local", "qwen", "bcut"])("does not fetch the original video for a %s transcript without an audio track", async engine => {
  const downloadSpeech = vi.fn(async () => { throw Object.assign(new Error("无独立音轨"), { code: "track_missing" }); });
  const { service, deps } = await setup(true, [], { speech: {}, downloadSpeech });
  const { job } = await run(service, input("transcript", { engine }));
  expect(job).toMatchObject({ status: "failed", errorCode: "track_missing" });
  expect(downloadSpeech).toHaveBeenCalledOnce();
  expect(deps.download).not.toHaveBeenCalled();
  expect(deps.transcribe).not.toHaveBeenCalled();
});

it("transcribes a track fetched ahead without downloading it again, then removes it", async () => {
  const downloadSpeech = vi.fn(), transcribe = vi.fn(async () => [{ startMs: 0, endMs: 1000, text: "原声" }]);
  const { service, deps } = await setup(true, [], { speech: { transcribe }, downloadSpeech });
  const track = path.join(deps.directory, "ahead.m4a");
  await writeFile(track, "audio");
  await service.start("123", input("transcript", { engine: "local" }), track);
  await service.jobs.get("123").done;
  expect((await service.view("123")).job).toMatchObject({ status: "completed" });
  expect(transcribe.mock.calls[0][0]).toBe(track);
  expect(downloadSpeech).not.toHaveBeenCalled();
  expect(await readdir(deps.directory)).not.toContain("ahead.m4a");
});

it("reuses the converted audio when Qwen falls back to Bcut and releases the temporary track", async () => {
  const downloadSpeech = vi.fn(async () => {
    const file = path.join(deps.directory, "download.m4a");
    await writeFile(file, "audio");
    return file;
  });
  const { service, deps } = await setup(true, [0], { downloadSpeech });
  deps.transcribe.mockRejectedValueOnce(new Error("busy"));
  const { job } = await run(service, input("transcript", { engine: "qwen" }));
  expect(job).toMatchObject({ status: "completed", engine: "bcut" });
  expect(downloadSpeech).toHaveBeenCalledOnce();
  expect(deps.download).not.toHaveBeenCalled();
  expect(deps.media.extractAudio).toHaveBeenCalledOnce();
  expect(await readdir(deps.directory)).not.toContain("download.m4a");
  expect(await service.cachedSource("123")).toBeNull();
});

const frameTimes = init => JSON.parse(init.body).messages[1].content
  .filter(item => item.type === "image_url")
  .map(item => Number(Buffer.from(item.image_url.url.split(",")[1], "base64").toString("utf8")));
const frameAnswer = (init, scene, screenText = "") => answer({
  frames: frameTimes(init).map((timeMs, i) => ({ index: i + 1, scene: typeof scene === "function" ? scene(timeMs, i + 1) : scene, screenText })),
});

// 只替换媒体 IO：watch、describeVideo、HTTP 错误分类、缓存和逐字稿走正常入口。
async function chunkedSetup() {
  const fixture = await setup();
  const { deps } = fixture;
  await truncate(path.join(deps.directory, "sample.mp4"), MAX_VIDEO_BYTES + 1);
  const bounds = [0, 2120, 4660, 6000];
  deps.media.visitVideoChunks = vi.fn(async ({ resumeMs }, visit) => {
    const pending = bounds.slice(1).map((endMs, i) => [bounds[i], endMs]).filter(([start]) => start >= resumeMs);
    while (pending.length) {
      const [startMs, endMs] = pending.shift();
      const filePath = path.join(deps.directory, "chunk.mp4");
      await writeFile(filePath, `${startMs}-${endMs}`);
      try { await visit({ startMs, endMs, originMs: startMs ? startMs - 80 : 0, durationMs: endMs - startMs + 80, remaining: pending.length, filePath }); }
      catch (error) {
        if (error.code !== "video_too_large" || endMs - startMs < 1500) throw error;
        const middle = startMs + 1100;
        pending.unshift([startMs, middle], [middle, endMs]);
        bounds.splice(bounds.indexOf(startMs) + 1, 0, middle);
      } finally { await rm(filePath); }
    }
  });
  return fixture;
}
const videoLabel = init => {
  const url = JSON.parse(init.body).messages[1].content.find(item => item.type === "video_url")?.video_url.url;
  return url && Buffer.from(url.split(",")[1], "base64").toString();
};
const shot = (start, scene, screenText = "") => ({ start, scene, screenText });

it("retains completed results from a retired analysis queue without restarting its work", async () => {
  const { service, deps } = await setup();
  const directory = path.join(service.directory("123"), "results");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "transcript-cloud.json"), JSON.stringify({ key: "transcript-cloud", kind: "transcript",
    engine: "cloud", createdAt: "2026-01-01T00:00:00.000Z", markdown: "# 已保存的逐字稿", entries: [] }));
  await writeFile(service.batchFile, JSON.stringify({ id: "old-analysis-batch", kind: "transcript", status: "running",
    request: { kind: "transcript", engine: "cloud" }, items: [{ videoId: "123", title: "已有结果", status: "completed", resultKey: "transcript-cloud" },
      { videoId: "456", title: "旧任务", status: "running" }] }));
  const restored = new VideoAnalysis(deps);
  expect(restored.batchView().batch).toMatchObject({ status: "done", archived: true, items: [{ status: "completed" }, { status: "cancelled" }] });
  expect(deps.download).not.toHaveBeenCalled();
  expect((await restored.view("123")).results[0].key).toBe("transcript-cloud");
  const exported = unzipSync(await restored.exportBatchZip());
  expect(Buffer.from(exported["notes/01-已有结果.md"]).toString()).toBe("# 已保存的逐字稿");
});

it("resumes a saved local analysis queue with verified credentials supplied again", async () => {
  const { service, deps } = await setup();
  await mkdir(service.root, { recursive: true });
  await writeFile(service.batchFile, JSON.stringify({ id: "saved-analysis-batch", status: "paused", kind: "script",
    request: { ...input("script"), withFrames: true }, items: [{ videoId: "123", status: "waiting" }] }));
  const restored = new VideoAnalysis(deps);
  expect(JSON.parse(await readFile(service.batchFile, "utf8")).request.config).toMatchObject({ credentialRef: "assistant" });
  expect(await readFile(service.batchFile, "utf8")).not.toContain(config.apiKey);
  expect(() => restored.resumeBatch()).toThrow("接口凭据");
  vi.stubGlobal("fetch", vi.fn(async () => answer({ shots: [shot(0, "样片")] })));
  restored.resumeBatch({ config });
  await restored.batch.done;
  expect(restored.batchView().batch).toMatchObject({ status: "done", items: [{ status: "completed" }] });
});

it("uploads a file one byte above the limit in order and merges only a matching shot at a measured seam", async () => {
  const { service, deps } = await chunkedSetup();
  const calls = [];
  vi.stubGlobal("fetch", async (_, init) => {
    const label = videoLabel(init);
    calls.push([label, service.jobs.get("123").view.message]);
    const shots = {
      "0-2120": [shot(0, "甲"), shot(1, "甲"), shot(2, "乙")],
      "2120-4660": [shot(0, "乙"), shot(0.8, "甲")],
      "4660-6000": [shot(0, "甲", "新字幕")],
    };
    return answer({ shots: shots[label] });
  });
  const { job, results } = await run(service, input("script"));
  expect(job.status).toBe("completed");
  expect(calls.map(([label]) => label)).toEqual(["0-2120", "2120-4660", "4660-6000"]);
  calls.forEach(([, message], i) => expect(message).toContain(`第 ${i + 1}/3 段`));
  const script = results.find(r => r.kind === "script");
  expect(script.source).toBe("video");
  expect(script.entries.map(e => [e.startMs, e.endMs])).toEqual([[0, 1000], [1000, 2000], [2000, 2840], [2840, 4660], [4660, 6000]]);
  expect(script.entries[3].text).toContain("原声台词：第二张图");
  expect(deps.media.extractFrames).not.toHaveBeenCalled();
  expect(deps.transcribe).toHaveBeenCalledOnce();
});

it("restores successful ranges after a 413 split and cancellation without uploading them again", async () => {
  const { service, deps } = await chunkedSetup();
  const calls = [];
  let wait = true;
  vi.stubGlobal("fetch", async (_, init) => {
    const label = videoLabel(init);
    calls.push(label);
    if (label === "2120-4660") return new Response("Request Entity Too Large", { status: 413 });
    if (label === "3220-4660" && wait)
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
    return answer({ shots: [shot(0, label)] });
  });
  await service.start("123", input("script"));
  await vi.waitFor(() => expect(calls.at(-1)).toBe("3220-4660"));
  expect((await service.cancel("123")).job.status).toBe("cancelled");
  const dir = path.join(deps.directory, "video-analysis/123/descriptions");
  const saved = JSON.parse(await readFile(path.join(dir, (await readdir(dir))[0], "video-chunks.json")));
  expect(saved.map(({ startMs, endMs, shots }) => [startMs, endMs, shots[0].timeMs])).toEqual([[0, 2120, 0], [2120, 3220, 2120]]);
  expect(service.blind.size).toBe(0);
  wait = false;
  const resumed = new VideoAnalysis(deps);
  const { results } = await run(resumed, input("script"));
  expect(deps.media.visitVideoChunks.mock.calls.at(-1)[0].resumeMs).toBe(3220);
  expect(calls).toEqual(["0-2120", "2120-4660", "2120-3220", "3220-4660", "3220-4660", "4660-6000"]);
  expect(results.find(r => r.kind === "script").entries.map(e => e.startMs)).toEqual([0, 2120, 3220, 4660]);
  expect(deps.transcribe).toHaveBeenCalledOnce();
});

it.each([
  ["no keyframe", "关键帧", 0, 0],
  ["unsupported", "不支持直接读取整段视频", 1, 1],
  ["no shots", "重试后仍未取得有效镜头", 2, 0],
])("falls back to ordinary keyframes with an explanation for %s", async (reason, note, attempts, blind) => {
  const { service, deps } = await chunkedSetup();
  if (reason === "no keyframe") deps.media.visitVideoChunks.mockRejectedValue(new VideoAnalysisMediaError("video_unsplittable", "没有可切分的关键帧。"));
  let uploads = 0;
  vi.stubGlobal("fetch", (_, init) => {
    if (!videoLabel(init)) return frameAnswer(init, "回退画面");
    uploads++;
    if (reason === "unsupported") return Response.json({ error: { message: "video input is not supported" } }, { status: 400 });
    return answer({ shots: [] });
  });
  const { results, job } = await run(service, input("script"));
  expect(job).toMatchObject({ status: "completed", note: expect.stringContaining(note) });
  expect(results.find(r => r.kind === "script").entries[0].text).toContain("回退画面");
  expect(uploads).toBe(attempts);
  expect(service.blind.size).toBe(blind);
  expect(deps.media.extractFrames).toHaveBeenCalledOnce();
  await expect(readFile(path.join(deps.directory, "chunk.mp4"))).rejects.toMatchObject({ code: "ENOENT" });
});

const articleAnswer = source => ({ title: "如何验证想法", overview: "用实验找出问题。", summary: "根据证据做取舍。",
  chapters: [{ source, title: "先做实验", text: "### 验证方法\n\n先用真实样本检查假设，再决定是否继续。" }] });

const deepseek = { ...config, baseUrl: "https://API.DeepSeek.com/v1" };
const reply = (content, reason) => Response.json({ choices: [{ message: { content }, finish_reason: reason }] });
function expectObjectRequest(body, field) {
  expect(body.response_format).toEqual({ type: "json_object" });
  const prompt = body.messages[0].content;
  expect(prompt).toMatch(/json/iu);
  const example = prompt.match(/示例：(\{[^\n]+?\})(?=。|\n|$)/u)?.[1];
  expect(JSON.parse(example)).toHaveProperty(field);
}

it("requests JSON objects for DeepSeek video, frame, batch note and article prompts", async () => {
  const { service, deps } = await setup();
  deps.transcribe.mockResolvedValue([{ startMs: 0, endMs: 100, text: "甲".repeat(32000) }]);
  const fields = [];
  vi.stubGlobal("fetch", async (_, init) => {
    const body = JSON.parse(init.body);
    const content = body.messages[1].content;
    const field = Array.isArray(content) ? (content.some(x => x.type === "video_url") ? "shots" : "frames")
      : Array.isArray(JSON.parse(content)) ? "notes" : "chapters";
    expectObjectRequest(body, field);
    fields.push(field);
    if (field === "shots") return answer({ shots: [{ start: 0, scene: "开头", screenText: "" }] });
    if (field === "frames") return frameAnswer(init, "画面");
    if (field === "notes") return answer({ notes: [{ source: JSON.parse(content)[0].source, title: "标题", text: "摘要" }] });
    return answer(articleAnswer(0));
  });
  expect((await run(service, input("script", { config: deepseek }))).job.status).toBe("completed");
  expect((await run(service, input("notes", { config: deepseek, withFrames: true }))).job.status).toBe("completed");
  expect(fields).toEqual(["shots", "frames", "notes", "notes", "chapters"]);
});

it.each(["https://api.deepseek.com.example/v1", "https://example.com/api.deepseek.com/v1", config.baseUrl])(
  "omits response_format for the video analysis provider %s", async baseUrl => {
    const { service } = await setup();
    const model = vi.fn(async (_, init) => {
      expect(JSON.parse(init.body)).not.toHaveProperty("response_format");
      return answer(articleAnswer(0));
    });
    vi.stubGlobal("fetch", model);
    expect((await run(service, input("notes", { config: { ...config, baseUrl } }))).job.status).toBe("completed");
    expect(model).toHaveBeenCalledOnce();
  });

it("leaves ordinary chat and knowledge askText requests unchanged on DeepSeek", async () => {
  const model = vi.fn(async (_, init) => {
    expect(JSON.parse(init.body)).not.toHaveProperty("response_format");
    return reply("普通文本", "stop");
  });
  vi.stubGlobal("fetch", model);
  expect(await askText({ config: deepseek, system: 'JSON 对象 {"answer":"答复"}', content: "材料",
    outputSchema: { type: "object" } })).toBe("普通文本");
  expect(await askText({ config: deepseek, system: "请返回 JSON 数组", content: "材料" })).toBe("普通文本");
  expect(await runConversation({ config: deepseek, history: [{ role: "user", content: "请给出 JSON" }], system: () => "一般问答" }))
    .toMatchObject({ text: "普通文本" });
  expect(model).toHaveBeenCalledTimes(3);
});

it.each([["", "stop", "空正文", 0], [" \n ", undefined, "纯空白", 3], ['{"x":', "length", "输出长度上限", 5],
  ["secret-fixture", "stop", "无效的 JSON", 14]])(
  "shows article failure metadata after exactly one correction (%j)", async (content, reason, diagnosis, length) => {
    const { service } = await setup();
    const model = vi.fn(() => reply(content, reason));
    vi.stubGlobal("fetch", model);
    const { job } = await run(service, input("notes", { config: deepseek }));
    expect(job).toMatchObject({ status: "failed", stage: "notes", errorCode: "invalid_model_output" });
    for (const detail of ["生成整篇学习笔记", diagnosis, `正文长度 ${length}`, `结束原因 ${reason ?? "未提供"}`])
      expect(job.message).toContain(detail);
    expect(job.message).not.toContain("secret-fixture");
    expect(model).toHaveBeenCalledTimes(2);
  });

it("retains the streamed truncation and the correction failure for the actual long-note batch", async () => {
  const { service, deps } = await setup();
  deps.transcribe.mockResolvedValue([7000, 6000, 12000, 10000].map((size, i) => ({
    startMs: i, endMs: i + 1, text: "甲".repeat(size),
  })));
  const sources = [];
  vi.stubGlobal("fetch", (_, init) => {
    const body = JSON.parse(init.body);
    expectObjectRequest(body, "notes");
    sources.push(JSON.parse(body.messages[1].content).map(row => row.source));
    if (sources.length === 1) return answer({ notes: [{ source: 0, title: "标题", text: "正文" }] });
    if (sources.length === 3) return reply(" \t", undefined);
    const chunks = [{ delta: { content: '{"x"' } }, { delta: { content: ":" }, finish_reason: "length" }];
    return new Response(chunks.map(choice => "data: " + JSON.stringify({ choices: [choice] }) + "\n\n").join("") + "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } });
  });
  const { job } = await run(service, input("notes", { config: deepseek }));
  expect(sources).toEqual([[0, 1], [2], [2]]);
  expect(job).toMatchObject({ status: "failed", errorCode: "invalid_model_output" });
  expect(job.message).toMatch(/第 2\/3 批.*纯空白.*正文长度 2，结束原因 未提供.*首次失败.*第 2\/3 批.*长度上限.*正文长度 5，结束原因 length/u);
});

it("attributes a concurrent frame failure to its actual frames through retry and subdivision", async () => {
  const { service } = await setup(false, Array.from({ length: 12 }, (_, i) => i * 100));
  const failedSizes = [];
  vi.stubGlobal("fetch", (_, init) => {
    const times = frameTimes(init);
    if (times[0] !== 600) return frameAnswer(init, "场景");
    failedSizes.push(times.length);
    return failedSizes.length === 1 ? reply("  ", "stop") : reply("bad", undefined);
  });
  const { job } = await run(service, input("notes", { config: deepseek, withFrames: true }));
  expect(failedSizes).toEqual([6, 6, 3, 3, 1, 1]);
  expect(job).toMatchObject({ status: "failed", errorCode: "invalid_model_output" });
  expect(job.message).toMatch(/识别画面（关键帧 7–7\/12）.*无效的 JSON.*正文长度 3，结束原因 未提供.*首次失败.*关键帧 7–12\/12.*纯空白.*正文长度 2，结束原因 stop/u);
});

it("uses WorkBuddy for voice-based study notes without an API key", async () => {
  const { service } = await setup();
  const converse = vi.fn(async (runtime, { onText }) => {
    expect(runtime).toBe("workbuddy");
    onText("正在整理素材。");
    onText(JSON.stringify(articleAnswer(0)));
  });
  service.localAi = { converse };
  const fetch = vi.fn(() => { throw new Error("must use the local runtime"); });
  vi.stubGlobal("fetch", fetch);
  const { job, results } = await run(service, input("notes", { config: { runtime: "workbuddy", model: "" }, withFrames: false }));
  expect(job.status).toBe("completed");
  expect(results.find(row => row.kind === "notes").article.title).toBe("如何验证想法");
  expect(converse).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it("explains WorkBuddy's text-only limitation for keyframes without making an API request", async () => {
  const { service, deps } = await setup();
  const fetch = vi.fn(() => { throw new Error("must not use an API"); });
  vi.stubGlobal("fetch", fetch);
  const { job } = await run(service, input("script", { config: { runtime: "workbuddy", model: "" } }));
  expect(job).toMatchObject({ status: "failed", errorCode: "vision_unsupported", message: expect.stringContaining("WorkBuddy") });
  expect(deps.media.extractFrames).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("writes one article across long-video batches and corrects an invalid chapter citation", async () => {
  const evidence = [
    { startMs: 0, endMs: 500, text: "甲".repeat(32000) },
    { startMs: 500, endMs: 1500, text: "乙" },
  ];
  let drafts = 0;
  const converse = vi.fn(async (_, { outputSchema, onText, prompt }) => {
    onText("正在整理");
    if (outputSchema.properties.notes) {
      const batch = JSON.parse(prompt);
      onText(JSON.stringify({ notes: [{ source: batch[0].source, title: "材料", text: batch[0].text[0] }] }));
    } else {
      expect(JSON.parse(prompt).materials.map(row => row.text)).toEqual(["材料：甲", "材料：乙"]);
      onText(JSON.stringify(articleAnswer(drafts++ === 0 ? [0, 1] : 1)));
    }
  });
  const notes = await makeStudyNotes({ config: { runtime: "codex" }, evidence, localAi: { converse }, onProgress: vi.fn() });
  expect(notes.entries.map(row => row.startMs)).toEqual([500]);
  expect(drafts).toBe(2);
  expect(notes.title).toBe("如何验证想法");
});

it("retries the same Codex attachments once and aligns the valid reply by 1-based index", async () => {
  const { deps } = await setup();
  const invalid = [{ index: 1, scene: "画面 0", screenText: "" }, { index: 3, scene: "越界", screenText: "" }];
  const valid = [{ index: 2, scene: "画面 3500", screenText: "" }, { index: 1, scene: "画面 0", screenText: "" }];
  const replies = [invalid, invalid, invalid, valid];
  const converse = vi.fn(async (runtime, options) => {
    const { imagePaths, prompt, onText } = options;
    expect(options.systemPrompt).toContain("JSON 数组");
    expect(options).not.toHaveProperty("response_format");
    expect(runtime).toBe("codex");
    expect(imagePaths.map(file => path.basename(file))).toEqual(["0.jpg", "3500.jpg"]);
    expect(prompt).toContain("1 到 2");
    onText(JSON.stringify(replies.shift()));
  });
  const service = new VideoAnalysis({ ...deps, localAi: { converse } });
  const request = input("script", { config: { runtime: "codex", model: "" } });
  expect((await run(service, request)).job.errorCode).toBe("invalid_model_output");
  expect(converse).toHaveBeenCalledTimes(2);
  const script = (await run(service, request)).results.find(r => r.kind === "script");
  expect(converse).toHaveBeenCalledTimes(4);
  expect(script.entries.map(e => e.startMs)).toEqual([0, 3500]);
  expect(script.entries[0].text).toContain("画面 0");
  expect(script.entries[1].text).toContain("画面 3500");
  expect(deps.transcribe).toHaveBeenCalledTimes(1);
});

it("keeps transcript and completed frames after an image request fails, and reuses them across outputs and restarts", async () => {
  const { service, deps } = await setup();
  let imageCalls = 0;
  let videoCalls = 0;
  const model = vi.fn(async (_, init) => {
    const { messages } = JSON.parse(init.body);
    if (typeof messages[1].content === "string") return answer(articleAnswer(1));
    if (messages[1].content.some(item => item.type === "video_url")) {
      videoCalls++;
      return Response.json({ error: { message: "video_url is not a valid content type" } }, { status: 400 });
    }
    imageCalls++;
    const times = frameTimes(init);
    expect(messages[1].content.filter(item => item.type === "image_url")).toHaveLength(times.length);
    if (times.length > 1) return Response.json({ error: { message: "too many images in one request" } }, { status: 400 });
    if (imageCalls === 3) return Response.json({ error: { message: "Model does not support images" } }, { status: 400 });
    if (imageCalls === 4) expect(times).toEqual([3500]);
    return frameAnswer(init, "图示", "下一步");
  });
  vi.stubGlobal("fetch", model);
  const failed = await run(service, input("script"));
  expect(failed.job.errorCode).toBe("vision_unsupported");
  expect(failed.results.map(r => r.kind)).toEqual(["transcript"]);
  const resumed = new VideoAnalysis(deps);
  const { results } = await run(resumed, input("script"));
  const script = results.find(r => r.kind === "script");
  expect(script.entries[1]).toMatchObject({ startMs: 3500, endMs: 6000 });
  expect(script.entries[1].text).toContain("第二张图");
  expect(imageCalls).toBe(4);
  const legacyKey = script.key.replace("script-", "notes-");
  const legacy = { ...script, kind: "notes", key: legacyKey, markdown: "旧版笔记" };
  const resultsDir = path.join(deps.directory, "video-analysis/123/results");
  await writeFile(path.join(resultsDir, legacyKey + ".json"), JSON.stringify(legacy));
  const notes = await run(resumed, input("notes", { withFrames: true }));
  const article = notes.results.find(r => r.article);
  expect(article.entries[0].startMs).toBe(3500);
  expect(article.markdown).toContain("[1. 先做实验](#1-先做实验)");
  expect(article.markdown).toContain("## 视频核心观点");
  expect(article.markdown).toContain("## AI 总结");
  expect(notes.results.find(r => r.key === legacyKey)).toEqual(legacy);
  const { notes: history } = await resumed.listNotes();
  expect(history.map(note => note.key).sort()).toEqual([legacyKey, article.key].sort());
  expect(history.find(note => note.key === article.key)).toMatchObject({ videoId: "123", title: article.article.title, withFrames: true });
  expect(history.find(note => note.key === legacyKey)?.title).toBe("");
  expect(history[0]).not.toHaveProperty("entries");
  await run(resumed, input("notes", { withFrames: true }));
  await run(resumed, input("script"));
  expect(videoCalls).toBe(2);
  expect(model).toHaveBeenCalledTimes(7);
  for (const work of [deps.download, deps.media.extractFrames, deps.media.extractAudio, deps.transcribe])
    expect(work).toHaveBeenCalledTimes(1);
  expect(await readFile(path.join(deps.directory, "video-analysis/123/results", script.key + ".json"), "utf8")).not.toContain(config.apiKey);
});

it("splits shots from the whole video when the model accepts it, replacing an earlier keyframe script", async () => {
  const { service, deps } = await setup();
  let sees = false;
  const model = vi.fn(async (_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content[1].type !== "video_url") return frameAnswer(init, "关键帧");
    return answer({ shots: sees ? [{ start: 3.5, scene: "第二镜", screenText: "" }, { start: 0, scene: "开场", screenText: "标题" }] : [] });
  });
  vi.stubGlobal("fetch", model);
  const keyframes = (await run(service, input("script"))).results.find(r => r.kind === "script");
  expect(keyframes.source).toBeUndefined();
  expect(keyframes.entries[0].text).toContain("画面：关键帧");
  sees = true;
  const { results } = await run(new VideoAnalysis(deps), input("script"));
  const script = results.find(r => r.kind === "script");
  expect(results.filter(r => r.kind === "script")).toHaveLength(1);
  expect(script).toMatchObject({ key: keyframes.key, source: "video" });
  expect(script.entries.map(e => [e.startMs, e.endMs])).toEqual([[0, 3500], [3500, 6000]]);
  expect(script.entries[0].text).toContain("屏幕文字：标题");
  expect(script.entries[1].text).toContain("画面：第二镜\n原声台词：第二张图");
  expect(deps.media.extractFrames).toHaveBeenCalledTimes(1);
  expect(model).toHaveBeenCalledTimes(3);
});

it("sends the whole video to the separately configured video model and keeps the main model for the keyframe fallback", async () => {
  const { service, deps } = await setup();
  const videoConfig = { baseUrl: "http://127.0.0.1:54322/v1", apiKey: "video-test-only", model: "video-model" };
  const calls = [];
  vi.stubGlobal("fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const video = body.messages[1].content.some(item => item.type === "video_url");
    calls.push([video ? "video" : "image", new URL(url).port, body.model, init.headers.Authorization]);
    if (!video) return frameAnswer(init, "关键帧");
    return body.model === "video-model" ? answer({ shots: [{ start: 0, scene: "开场", screenText: "" }] })
      : Response.json({ error: { message: "video input is not supported" } }, { status: 400 });
  });
  const watched = (await run(service, input("script", { videoConfig }))).results.find(r => r.kind === "script");
  expect(watched).toMatchObject({ source: "video", model: "video-model" });
  expect(calls).toEqual([["video", "54322", "video-model", "Bearer video-test-only"]]);
  expect(JSON.stringify(watched)).not.toContain("video-test-only");
  calls.length = 0;
  const { results } = await run(service, input("script", { videoConfig: { ...videoConfig, model: "blind-model" } }));
  const fallback = results.find(r => r.kind === "script" && r.key !== watched.key);
  expect(fallback.source).toBeUndefined();
  expect(fallback.model).toBe("test-model");
  expect(calls).toEqual([["video", "54322", "blind-model", "Bearer video-test-only"],
    ["image", "54321", "test-model", "Bearer example-test-only"]]);
  expect(deps.media.extractFrames).toHaveBeenCalledTimes(1);
});

it("illustrates only the chapters the model marks, and lets a note saved before figures be redone once", async () => {
  const { service, deps } = await setup();
  const model = vi.fn(async () => answer({ ...articleAnswer(0), chapters: [
    { source: 0, title: "看[图]", text: "图里是流程。", figure: true }, { source: 0, title: "观点", text: "只是口述。", figure: false }] }));
  vi.stubGlobal("fetch", model);
  const note = (await run(service, input("notes"))).results.find(r => r.article);
  expect(deps.media.extractFrameAt).toHaveBeenCalledTimes(1);
  expect(deps.media.extractFrameAt.mock.calls[0][2]).toBe(4650);
  const image = `data:image/jpeg;base64,${Buffer.from("jpg").toString("base64")}`;
  expect(note.entries.map(e => e.figure)).toEqual([image, undefined]);
  expect(note.figures).toBe(1);
  expect(note.markdown).toContain(`## 1. 看[图]\n\n![1. 看\\[图\\]](${image})\n\n图里是流程。\n\n## 2. 观点\n\n只是口述。`);
  await run(service, input("notes"));
  expect(model).toHaveBeenCalledTimes(1);
  const file = path.join(deps.directory, "video-analysis/123/results", note.key + ".json");
  const { figures, ...old } = note;
  await writeFile(file, JSON.stringify(old));
  await run(service, input("notes"));
  await run(service, input("notes"));
  expect(model).toHaveBeenCalledTimes(2);
  expect(JSON.parse(await readFile(file, "utf8")).figures).toBe(1);
});

it("keeps silent frames useful without calling ASR and preserves the empty timed transcript", async () => {
  const { service, deps } = await setup(false);
  vi.stubGlobal("fetch", (_, init) => frameAnswer(init, "录屏", "保存"));
  const transcript = await run(service, { kind: "transcript", engine: "qwen" });
  expect(transcript.results[0].entries).toEqual([]);
  expect(deps.media.extractFrames).not.toHaveBeenCalled();
  const script = await run(service, input("script"));
  expect(script.results.find(r => r.kind === "script").entries[0].text).toContain("原声台词：\n");
  expect(deps.transcribe).not.toHaveBeenCalled();
});

it("falls back to Bcut when the preferred Qwen service fails, and files everything under Bcut", async () => {
  const { service, deps } = await setup();
  deps.transcribe.mockImplementation(async ({ engine }) => {
    if (engine === "qwen") throw Object.assign(new Error("配额不足"), { code: "qwen_quota" });
    return [{ startMs: 100, endMs: 900, text: "必剪听到的" }];
  });
  vi.stubGlobal("fetch", async () => answer(articleAnswer(0)));
  const { job, results } = await run(service, input("notes", { engine: "qwen" }));
  expect(deps.transcribe.mock.calls.map(([call]) => call.engine)).toEqual(["qwen", "bcut"]);
  expect(job).toMatchObject({ status: "completed", engine: "bcut", note: expect.stringContaining("配额不足") });
  expect(results.map(r => r.key).sort()).toEqual([job.resultKey, "transcript-bcut"].sort());
  expect(job.resultKey).toMatch(/^notes-bcut-voice-/u);
  expect(deps.media.extractAudio).toHaveBeenCalledTimes(1);
});

it("runs a batch one video at a time, keeps going after a failure, and can stop and retry what did not finish", async () => {
  const { service, deps } = await setup();
  let active = 0, peak = 0, broken = true;
  deps.transcribe.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return [];
  });
  const download = deps.download.getMockImplementation();
  deps.download.mockImplementation(async id => {
    if (id === "222" && broken) throw Object.assign(new Error("没有取得原片。"), { code: "download_failed" });
    return download();
  });
  const request = { kind: "transcript", engine: "bcut" };
  const rows = () => service.batchView().batch.items.map(item => [item.videoId, item.status]);
  expect(() => service.startBatch({ ...request, items: [{ videoId: "x" }] })).toThrow("1 到 100");
  service.startBatch({ ...request, items: [{ videoId: "111", title: "甲" }, { videoId: "222" }, { videoId: "111" }, { videoId: "../3" }, { videoId: "333" }] });
  expect(() => service.startBatch({ ...request, items: [{ videoId: "444" }] })).toThrow("上一批");
  await service.batch.done;
  expect(service.batchView().batch).toMatchObject({ kind: "transcript", status: "done" });
  expect(rows()).toEqual([["111", "completed"], ["222", "failed"], ["333", "completed"]]);
  expect(service.batchView().batch.items[1].message).toBe("没有取得原片。");
  expect(peak).toBe(1);
  expect((await service.view("333")).results.map(r => r.key)).toEqual(["transcript-bcut"]);
  broken = false;
  service.startBatch({ retry: "222" });
  await service.batch.done;
  expect(rows()).toEqual([["111", "completed"], ["222", "completed"], ["333", "completed"]]);
  deps.transcribe.mockImplementation(({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })));
  service.startBatch({ ...request, engine: "qwen", items: [{ videoId: "555" }, { videoId: "666" }] });
  await vi.waitFor(() => expect(deps.transcribe).toHaveBeenCalledTimes(4));
  expect((await service.cancelBatch()).batch).toMatchObject({ status: "done", items: [{ status: "cancelled" }, { status: "cancelled" }] });
});

it("coalesces duplicate starts, cancels a running stage and retries without publishing partial data", async () => {
  const { service, deps } = await setup();
  deps.transcribe.mockImplementationOnce(({signal}) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  await Promise.all([service.start("123", input("transcript")), service.start("123", input("transcript"))]);
  await vi.waitFor(() => expect(deps.transcribe).toHaveBeenCalledTimes(1));
  expect(() => service.start("123", input("notes"))).toThrow("正在解析");
  expect(await service.cancel("123")).toMatchObject({ job: { status: "cancelled" }, results: [] });
  expect((await run(service, input("transcript"))).job.status).toBe("completed");
  expect(deps.download).toHaveBeenCalledTimes(1);
});

it("retries invalid_model_output once on the same batch, then splits only that batch without shrinking later batches", async () => {
  const frames = Array.from({ length: 18 }, (_, i) => i * 1000);
  const { service } = await setup(false, frames);
  const batchSizes = [];
  let badFirst = 0;
  let badSecond = 0;
  vi.stubGlobal("fetch", vi.fn(async (_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content.some(item => item.type === "video_url"))
      return Response.json({ error: { message: "video unsupported" } }, { status: 400 });
    const times = frameTimes(init);
    batchSizes.push(times.length);
    // 第一批 6 张：连续 2 次错乱 index（原批重试 1 次仍失败 → 当前批拆成 3+3）
    if (times[0] === 0 && times.length === 6 && badFirst++ < 2)
      return answer({ frames: times.map(() => ({ index: 1, scene: "重复", screenText: "" })) });
    // 第二批 6 张：仅第 1 次格式错 → 原批重试 1 次直接成功（不拆批），且乱序 index 可映回原 timeMs
    if (times[0] === 6000 && times.length === 6) {
      if (badSecond++ === 0) return answer({ frames: [] });
      return answer({ frames: [...times].reverse().map((timeMs, idx) => ({
        index: times.length - idx, scene: `镜头 ${timeMs}`, screenText: "",
      })) });
    }
    // 第三批 6 张：不带 index 字段时按返回顺序对齐
    if (times[0] === 12000 && times.length === 6)
      return answer({ frames: times.map(timeMs => ({ scene: `顺序 ${timeMs}`, screenText: "" })) });
    return frameAnswer(init, timeMs => `镜头 ${timeMs}`);
  }));
  const { job, results } = await run(service, input("script"));
  expect(job.status).toBe("completed");
  expect(job.note).toContain("不支持直接读取整段视频");
  expect(job.note).not.toContain("每批");
  // 三批共发 5 次 6 张请求（第 1 批 2 次失败 + 第 2 批 1 次失败 1 次成功 + 第 3 批 1 次成功）和 2 次 3 张请求
  expect(batchSizes.filter(n => n === 6)).toHaveLength(5);
  expect(batchSizes.filter(n => n === 3)).toHaveLength(2);
  const script = results.find(r => r.kind === "script");
  expect(script.entries.map(e => e.startMs)).toEqual(frames);
  expect(script.entries[6].text).toContain("镜头 6000");
  expect(script.entries[12].text).toContain("顺序 12000");
  expect(script.entries[17].text).toContain("顺序 17000");
});

it("keeps the video fallback reason when unsplittable footage enters the 6→3→1 frame pool", async () => {
  const frames = Array.from({ length: 18 }, (_, i) => i * 1000);
  const { service, deps } = await setup(false, frames);
  await truncate(path.join(deps.directory, "sample.mp4"), MAX_VIDEO_BYTES + 1);
  deps.media.visitVideoChunks = vi.fn(async () => {
    throw new VideoAnalysisMediaError("video_unsplittable", "该段没有可继续无损切分的关键帧。");
  });
  const sizes = [];
  vi.stubGlobal("fetch", (_, init) => {
    const times = frameTimes(init);
    sizes.push(times.length);
    if (times.length > 1) return new Response("Too many images", { status: 413 });
    return frameAnswer(init, timeMs => `回退画面 ${timeMs}`);
  });
  const { job, results } = await run(service, input("script"));
  expect(deps.media.visitVideoChunks).toHaveBeenCalledOnce();
  expect(job.status).toBe("completed");
  expect(job.note).toContain("没有可继续无损切分的关键帧");
  expect(job.note).toContain("每批 1 张");
  expect(new Set(sizes)).toEqual(new Set([6, 3, 1]));
  expect(results.find(r => r.kind === "script").entries.map(e => e.startMs)).toEqual(frames);
});

it("shrinks batch size for the current task after verified multi-image 400 rejection, without locking later videos", async () => {
  const frames = Array.from({ length: 24 }, (_, i) => i * 1000);
  const { service } = await setup(false, frames);
  const sizesByVideo = { first: [], second: [] };
  let phase = "first";
  vi.stubGlobal("fetch", vi.fn(async (_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content.some(item => item.type === "video_url"))
      return Response.json({ error: { message: "video unsupported" } }, { status: 400 });
    const times = frameTimes(init);
    sizesByVideo[phase].push({ start: times[0], size: times.length });
    if (phase === "first" && times.length > 1)
      return Response.json({ error: { message: "only one image is allowed" } }, { status: 400 });
    return frameAnswer(init, timeMs => `帧 ${timeMs}`);
  }));
  const first = await run(service, input("script"), "101");
  expect(first.job.status).toBe("completed");
  expect(first.job.note).toContain("每批 1 张");
  expect(sizesByVideo.first.filter(call => call.start >= 18000).map(call => call.size)).toEqual([1, 1, 1, 1, 1, 1]);
  // 同一进程下一条视频重新从 6 张/批开始，不被上一条永久锁死
  phase = "second";
  const second = await run(service, input("script"), "102");
  expect(second.job.status).toBe("completed");
  expect(sizesByVideo.second.map(call => call.size)).toEqual([6, 6, 6, 6]);
  expect(second.job.note).not.toContain("每批");
});

it.each([3, 1])("after 413, uses the verified size %i for later batches", async validSize => {
  const frames = Array.from({ length: 24 }, (_, i) => i * 1000);
  const { service } = await setup(false, frames);
  const sizes = [];
  vi.stubGlobal("fetch", vi.fn(async (_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content.some(item => item.type === "video_url"))
      return Response.json({ error: { message: "video unsupported" } }, { status: 400 });
    const times = frameTimes(init);
    sizes.push({ start: times[0], size: times.length });
    if (times.length > 3) return Response.json({ error: { message: "request entity too large" } }, { status: 413 });
    if (times.length > validSize) return answer({ frames: [] });
    return frameAnswer(init, timeMs => `帧 ${timeMs}`);
  }));
  const { job, results } = await run(service, input("script"));
  expect(job.status).toBe("completed");
  expect(job.note).toContain("单批图片体积超出接口限制");
  expect(job.note).toContain(`每批 ${validSize} 张`);
  expect(sizes.filter(call => call.start >= 18000).map(call => call.size)).toEqual(Array(6 / validSize).fill(validSize));
  expect(results.find(r => r.kind === "script").entries).toHaveLength(24);
});

it("treats HTTP 524 as transient retry instead of misclassifying as single-image fallback", async () => {
  const frames = Array.from({ length: 6 }, (_, i) => i * 1000);
  const { service } = await setup(false, frames);
  const sizes = [];
  let timedOut = false;
  vi.stubGlobal("fetch", vi.fn(async (_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content.some(item => item.type === "video_url"))
      return Response.json({ error: { message: "video unsupported" } }, { status: 400 });
    const times = frameTimes(init);
    sizes.push(times.length);
    if (!timedOut) {
      timedOut = true;
      return new Response("<html>524 timeout</html>", { status: 524 });
    }
    return frameAnswer(init, timeMs => `帧 ${timeMs}`);
  }));
  const { job } = await run(service, input("script"));
  expect(job.status).toBe("completed");
  expect(sizes).toEqual([6, 6]);
  expect(job.note).not.toContain("每批");
});

it.each([{ index: true }, { index: [1] }, { index: "1" }, { index: null }])("retries an invalid index on a single frame without coercion ($index)", async ({ index }) => {
  const { service } = await setup(false, [0]);
  let imageCalls = 0;
  vi.stubGlobal("fetch", async (_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content.some(item => item.type === "video_url")) return answer({ shots: [] });
    imageCalls++;
    return imageCalls === 1 ? answer({ frames: [{ index, scene: "错位", screenText: "" }] }) : frameAnswer(init, "重试成功");
  });
  const { job, results } = await run(service, input("script"));
  expect(job.status).toBe("completed");
  expect(imageCalls).toBe(2);
  expect(results.find(r => r.kind === "script").entries[0].text).toContain("重试成功");
});

it.each([
  [500, "internal server error"],
  [400, "invalid image data"],
  [400, "only one image format is supported"],
])("preserves HTTP %i (%s) without splitting", async (status, message) => {
  const { service } = await setup(false, [0, 1000, 2000, 3000, 4000, 5000]);
  const model = vi.fn(async () => Response.json({ error: { message } }, { status }));
  vi.stubGlobal("fetch", model);
  const { job } = await run(service, input("notes", { withFrames: true }));
  expect(job).toMatchObject({ status: "failed", errorCode: "provider_error", message: expect.stringContaining(message) });
  expect(job.note).toBeUndefined();
  expect(model).toHaveBeenCalledOnce();
});

it("keeps frame order and monotonic progress when concurrent batches finish out of order", async () => {
  const frames = Array.from({ length: 18 }, (_, i) => i * 1000);
  const { service } = await setup(false, frames, { rateLimitDelayMs: 15 });
  let inFlight = 0;
  let peak = 0;
  let rateLimited = false;
  const seenCompleted = [];
  vi.stubGlobal("fetch", vi.fn(async (_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content.some(item => item.type === "video_url"))
      return Response.json({ error: { message: "video unsupported" } }, { status: 400 });
    const times = frameTimes(init);
    inFlight++;
    peak = Math.max(peak, inFlight);
    try {
      // 后面的批次故意更快返回，验证输出仍按时间排序、进度单调递增
      await new Promise(resolve => setTimeout(resolve, times[0] === 0 ? 35 : 5));
      if (!rateLimited && times[0] === 6000) {
        rateLimited = true;
        return Response.json({ error: { message: "rate limit" } }, { status: 429 });
      }
      return frameAnswer(init, timeMs => `并发 ${timeMs}`);
    } finally {
      inFlight--;
      const match = /正在识别画面 (\d+)\/18/.exec(service.jobs.get("123")?.view.message ?? "");
      if (match) seenCompleted.push(Number(match[1]));
    }
  }));
  const { job, results } = await run(service, input("script"));
  expect(job.status).toBe("completed");
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(3);
  for (let i = 1; i < seenCompleted.length; i++) expect(seenCompleted[i]).toBeGreaterThanOrEqual(seenCompleted[i - 1]);
  const script = results.find(r => r.kind === "script");
  expect(script.entries.map(e => e.startMs)).toEqual(frames);
  expect(script.entries[0].text).toContain("并发 0");
  expect(script.entries[17].text).toContain("并发 17000");
});

it("serializes retries and new batches after three simultaneous 429 responses", async () => {
  const frames = Array.from({ length: 24 }, (_, i) => i * 1000);
  const backoffMs = 20;
  const { service } = await setup(false, frames, { rateLimitDelayMs: backoffMs });
  const firstWave = Promise.withResolvers();
  const starts = [];
  let active = 0, peakAfter429 = 0;
  let waveTime, retryTime;
  vi.stubGlobal("fetch", async (_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content.some(item => item.type === "video_url")) return answer({ shots: [] });
    const times = frameTimes(init);
    starts.push(times[0]);
    if (starts.length <= 3) {
      if (starts.length === 3) {
        waveTime = Date.now();
        firstWave.resolve();
      }
      await firstWave.promise;
      return new Response(null, { status: 429 });
    }
    retryTime ??= Date.now();
    peakAfter429 = Math.max(peakAfter429, ++active);
    await new Promise(resolve => setTimeout(resolve, 15));
    active--;
    return frameAnswer(init, timeMs => `画面 ${timeMs}`);
  });
  const { job, results } = await run(service, input("script"));
  expect(job.status).toBe("completed");
  expect(peakAfter429).toBe(1);
  expect(retryTime - waveTime).toBeGreaterThanOrEqual(backoffMs);
  expect(starts.slice(0, 3).sort((a, b) => a - b)).toEqual([0, 6000, 12000]);
  expect(starts.slice(3).sort((a, b) => a - b)).toEqual([0, 6000, 12000, 18000]);
  expect(results.find(r => r.kind === "script").entries.map(entry => entry.startMs)).toEqual(frames);
});

it("cancels all three in-flight frame requests before returning", async () => {
  const frames = Array.from({ length: 24 }, (_, i) => i * 1000);
  const { service: cancelling } = await setup(false, frames);
  let started = 0, aborted = 0, settled = 0;
  vi.stubGlobal("fetch", vi.fn((_, init) => {
    const { content } = JSON.parse(init.body).messages[1];
    if (content.some(item => item.type === "video_url"))
      return Promise.resolve(Response.json({ error: { message: "video unsupported" } }, { status: 400 }));
    return new Promise((_, reject) => {
      started++;
      init.signal.addEventListener("abort", () => { aborted++; reject(init.signal.reason); }, { once: true });
    }).finally(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      settled++;
    });
  }));
  await cancelling.start("999", input("script"));
  await vi.waitFor(() => expect(started).toBe(3));
  const cancelled = await cancelling.cancel("999");
  expect(cancelled.job.status).toBe("cancelled");
  expect(aborted).toBe(3);
  expect(settled).toBe(3);
  expect(started).toBe(3);
  expect(cancelled.results.map(result => result.kind)).toEqual(["transcript"]);
});

it("splits long audio by silences, skips silent chunks, retries transient errors, and resumes checkpoints", async () => {
  const { deps } = await setup();
  const durationMs = 1_200_000;
  deps.media.inspectVideo = vi.fn(async () => ({ hasAudio: true, durationMs }));
  deps.media.detectAudioSilences = vi.fn(async () => [
    { startMs: 298_000, endMs: 302_000 },
    { startMs: 598_000, endMs: 602_000 },
    { startMs: 898_000, endMs: 902_000 },
  ]);
  const extracted = [];
  deps.media.extractAudioChunk = vi.fn(async (_audio, dest, range) => {
    extracted.push([range.startMs, range.endMs]);
    await writeFile(dest, `${range.startMs}-${range.endMs}`);
    return { silent: range.startMs === 300_000 };
  });
  let transientOnce = true;
  let abortOnThird = true;
  const controllerRef = [];
  deps.transcribe = vi.fn(async ({ audioPath, signal }) => {
    const label = await readFile(audioPath, "utf8");
    if (label === "0-300000" && transientOnce) {
      transientOnce = false;
      throw Object.assign(new Error("网络波动"), { retryable: true });
    }
    if (label === "600000-900000" && abortOnThird) {
      abortOnThird = false;
      controllerRef[0].abort();
      signal.throwIfAborted();
    }
    return [{ startMs: 1000, endMs: 2500, text: `片段-${label}` }];
  });

  const service1 = new VideoAnalysis({ ...deps, rateLimitDelayMs: 5 });
  await service1.start("123", input("transcript"));
  controllerRef[0] = service1.jobs.get("123").controller;
  await service1.jobs.get("123").done;
  expect(service1.jobs.get("123").view.status).toBe("cancelled");
  expect(extracted).toEqual([[0, 300_000], [300_000, 600_000], [600_000, 900_000]]);

  extracted.length = 0;
  const service2 = new VideoAnalysis({ ...deps, rateLimitDelayMs: 5 });
  const { job, results } = await run(service2, input("transcript"));
  expect(job.status).toBe("completed");
  expect(extracted).toEqual([[600_000, 900_000], [900_000, 1_200_000]]);
  expect(results[0].entries).toEqual([
    { startMs: 1000, endMs: 2500, text: "片段-0-300000" },
    { startMs: 601_000, endMs: 602_500, text: "片段-600000-900000" },
    { startMs: 901_000, endMs: 902_500, text: "片段-900000-1200000" },
  ]);
});

it("switches long audio cleanly on first-chunk Qwen failure and switches in-place on mid-way quota exhaustion", async () => {
  const { deps } = await setup();
  deps.media.inspectVideo = vi.fn(async () => ({ hasAudio: true, durationMs: 620_000 }));
  deps.media.detectAudioSilences = vi.fn(async () => []);
  deps.media.extractAudioChunk = vi.fn(async (_audio, dest, range) => {
    await writeFile(dest, `${range.startMs}-${range.endMs}`);
    return { silent: false };
  });

  const callsFirstFail = [];
  deps.transcribe = vi.fn(async ({ engine, audioPath }) => {
    const label = await readFile(audioPath, "utf8");
    callsFirstFail.push([engine, label]);
    if (engine === "qwen") throw Object.assign(new Error("首段配额不足"), { code: "qwen_quota", retryable: true });
    return [{ startMs: 500, endMs: 1000, text: `${engine}-${label}` }];
  });
  const firstFallback = await run(new VideoAnalysis({ ...deps, rateLimitDelayMs: 5 }), { kind: "transcript", engine: "qwen" }, "101");
  expect(firstFallback.job).toMatchObject({ status: "completed", engine: "bcut", resultKey: "transcript-bcut" });
  expect(callsFirstFail).toEqual([["qwen", "0-300000"], ["bcut", "0-300000"], ["bcut", "300000-620000"]]);

  const callsMidFail = [];
  deps.transcribe = vi.fn(async ({ engine, audioPath }) => {
    const label = await readFile(audioPath, "utf8");
    callsMidFail.push([engine, label]);
    if (engine === "qwen" && label === "300000-620000") {
      throw Object.assign(new Error("中段配额耗尽"), { code: "qwen_quota", retryable: true });
    }
    return [{ startMs: 500, endMs: 1000, text: `${engine}-${label}` }];
  });
  const midFallback = await run(new VideoAnalysis({ ...deps, rateLimitDelayMs: 5 }), { kind: "transcript", engine: "qwen" }, "102");
  expect(midFallback.job).toMatchObject({ status: "completed", note: expect.stringContaining("已改用必剪继续后续分段") });
  expect(callsMidFail).toEqual([["qwen", "0-300000"], ["qwen", "300000-620000"], ["bcut", "300000-620000"]]);
  expect(midFallback.results[0].entries.map(e => e.text)).toEqual(["qwen-0-300000", "bcut-300000-620000"]);
});

it.each([["Video duration exceeds limit", true], ["视频时长超过限制", true], ["Payload size exceeds limit", false]])("preserves the video limit type for recutting: %s", async (message, durationOnly) => {
  const { deps } = await setup();
  vi.stubGlobal("fetch", async () => Response.json({ error: { message } }, { status: 400 }));
  await expect(describeVideo({ config, videoPath: path.join(deps.directory, "sample.mp4"), durationMs: 6000 }))
    .rejects.toMatchObject({ code: "video_too_large", durationOnly });
});

it("backs off and retries when watchChunks receives HTTP 429", async () => {
  const { deps } = await setup();
  await truncate(path.join(deps.directory, "sample.mp4"), MAX_VIDEO_BYTES + 1);
  deps.media.visitVideoChunks = vi.fn(async (_opts, visit) => {
    const filePath = path.join(deps.directory, "chunk.mp4");
    await writeFile(filePath, "chunk-0");
    try { await visit({ startMs: 0, endMs: 6000, originMs: 0, durationMs: 6000, remaining: 0, filePath }); }
    finally { await rm(filePath, { force: true }); }
  });
  let attempts = 0;
  vi.stubGlobal("fetch", async () => {
    attempts += 1;
    if (attempts === 1) return Response.json({ error: { message: "rate limit" } }, { status: 429 });
    return answer({ shots: [shot(0, "重试成功")] });
  });
  const service = new VideoAnalysis({ ...deps, rateLimitDelayMs: 10 });
  const { job, results } = await run(service, input("script"));
  expect(attempts).toBe(2);
  expect(job.status).toBe("completed");
  expect(results.find(r => r.kind === "script").entries[0].text).toContain("重试成功");
});

it("retries strict condensation, reuses saved condensation cache, and guides truncated article retries", async () => {
  const { service, deps } = await setup();
  deps.transcribe.mockResolvedValue([{ startMs: 0, endMs: 1000, text: "甲".repeat(33_000) }]);
  const prompts = [];
  let condenseTries = 0;
  let articleTries = 0;
  vi.stubGlobal("fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    const system = body.messages[0].content;
    const content = body.messages[1].content;
    prompts.push(system);
    if (Array.isArray(JSON.parse(content))) {
      condenseTries += 1;
      if (condenseTries === 1) {
        return answer({ notes: [{ source: 0, title: "未压小", text: "乙".repeat(33_500) }] });
      }
      if (condenseTries === 2) expect(system).toContain("压缩到输入的一半以内");
      return answer({ notes: [{ source: 0, title: "精简", text: "浓缩结论" }] });
    }
    articleTries += 1;
    if (articleTries === 1) return reply('{"title":"截断', "length");
    if (articleTries === 2) expect(system).toContain("达到输出长度上限被截断");
    return answer(articleAnswer(0));
  });
  const { job, results } = await run(service, input("notes", { config: deepseek }));
  expect(job.status).toBe("completed");
  expect(condenseTries).toBe(2);
  expect(articleTries).toBe(2);
  expect(results.find(r => r.article).article.title).toBe("如何验证想法");

  const savedCache = [];
  const savedNotes = await makeStudyNotes({
    config,
    evidence: [{ startMs: 0, endMs: 1000, text: "甲".repeat(33_000) }],
    saveCondensed: async rows => { savedCache.push(rows); },
    onProgress: vi.fn(),
  });
  expect(savedNotes.title).toBe("如何验证想法");
  expect(savedCache).toEqual([[{ source: 0, text: "精简：浓缩结论" }]]);

  const reloadedCache = [];
  const loaded = await makeStudyNotes({
    config,
    evidence: [{ startMs: 0, endMs: 1000, text: "甲".repeat(33_000) }],
    loadCondensed: async () => savedCache[0],
    saveCondensed: async rows => { reloadedCache.push(rows); },
    onProgress: vi.fn(),
  });
  expect(loaded.title).toBe("如何验证想法");
  expect(reloadedCache).toHaveLength(0);
});
