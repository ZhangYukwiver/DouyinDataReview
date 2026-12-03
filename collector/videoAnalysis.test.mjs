import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { renameSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { unzipSync } from "fflate";
import { fixtureCloudResults, openCloudGatewayFixture } from "./fixtures/cloudGateway.mjs";
import { CloudGatewayClient } from "./cloudGateway.mjs";
import { VideoAnalysis } from "./videoAnalysis.mjs";
import { makeStudyNotes } from "./videoAnalysisModel.mjs";

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const roots = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const config = { baseUrl: "http://127.0.0.1:54321/v1", apiKey: "example-test-only", model: "test-model" };
const input = (kind, extra = {}) => ({ kind, engine: "bcut", config, ...extra });
async function setup(hasAudio = true) {
  const directory = await mkdtemp(path.join(tmpdir(), "analysis-test-"));
  roots.push(directory);
  const source = path.join(directory, "sample.mp4");
  await writeFile(source, "fixture");
  const deps = { directory, download: vi.fn(async () => source),
    transcribe: vi.fn(async () => [{ startMs: 3800, endMs: 5500, text: "第二张图" }]),
    media: {
      inspectVideo: vi.fn(async () => ({ hasAudio, durationMs: 6000 })),
      extractAudio: vi.fn(async (_, dest) => { await writeFile(dest, "audio"); return { silent: false }; }),
      extractFrameAt: vi.fn(async (_, dest) => writeFile(dest, "jpg")),
      extractFrames: vi.fn(async (_, dir) => Promise.all([0, 3500].map(async timeMs => {
        const filePath = path.join(dir, timeMs + ".jpg");
        await writeFile(filePath, "frame");
        return { timeMs, filePath };
      }))),
    } };
  return { service: new VideoAnalysis(deps), deps };
}
async function run(service, request) {
  await service.start("123", request);
  await service.jobs.get("123").done;
  return service.view("123");
}
async function setupCloud(onTestFinished, overrides = {}) {
  const { deps } = await setup();
  const gateway = await openCloudGatewayFixture(overrides);
  onTestFinished(() => gateway.close());
  const cloudGateway = new CloudGatewayClient({ dataDirectory: deps.directory, baseUrl: gateway.baseUrl });
  deps.cloudGateway = cloudGateway;
  deps.transcribe = undefined;
  const service = new VideoAnalysis(deps);
  return { service, deps, cloudGateway, gateway };
}

const cloud = { engine: "cloud", config: { runtime: "cloud" } };

function frameFixture(deps, times) {
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  deps.media.extractFrames.mockImplementation(async (_, dir) => Promise.all(times.map(async timeMs => {
    const filePath = path.join(dir, `${timeMs}.jpg`);
    await writeFile(filePath, "frame");
    return { timeMs, filePath };
  })));
}
const answer = text => Response.json({ choices: [{ message: { content: JSON.stringify(text) } }] });
const frameTimes = init => JSON.parse(init.body).messages[1].content.flatMap(item => /原片位置 (\d+)/.exec(item.text ?? "")?.[1] ?? []).map(Number);
const frameAnswer = (init, scene, screenText = "") => answer({ frames: frameTimes(init).map(timeMs => ({ timeMs, scene, screenText })) });

const articleAnswer = source => ({ title: "如何验证想法", overview: "用实验找出问题。", summary: "根据证据做取舍。",
  chapters: [{ source, title: "先做实验", text: "### 验证方法\n\n先用真实样本检查假设，再决定是否继续。" }] });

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

it("attaches the keyframe files to Codex and saves descriptions only when they match the timestamps", async () => {
  const { deps } = await setup();
  let times = [3500, 0];
  const converse = vi.fn(async (runtime, { imagePaths, prompt, onText }) => {
    expect(runtime).toBe("codex");
    expect(imagePaths.map(file => path.basename(file))).toEqual(["0.jpg", "3500.jpg"]);
    expect(prompt).toContain("0、3500");
    onText(JSON.stringify(times.map(timeMs => ({ timeMs, scene: `画面 ${timeMs}`, screenText: "" }))));
  });
  const service = new VideoAnalysis({ ...deps, localAi: { converse } });
  const request = input("script", { config: { runtime: "codex", model: "" } });
  expect((await run(service, request)).job.errorCode).toBe("invalid_model_output");
  times = [0, 3500];
  const script = (await run(service, request)).results.find(r => r.kind === "script");
  expect(script.entries.map(e => e.startMs)).toEqual(times);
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

it("runs Douyin image-grid OCR locally, charges once per article, and resumes from saved OCR", async () => {
  const { service } = await setup();
  const firstId = "1234567890123456788";
  const secondId = "1234567890123456789";
  const firstUrl = `https://www.douyin.com/note/${firstId}`;
  const secondUrl = `https://www.douyin.com/note/${secondId}`;
  const cloudAnalyze = vi.fn(async request => ({ images: request.images.map((_, index) => ({ index, text: `识别文字 ${index + 1}` })) }));
  service.cloudGateway = { analyze: cloudAnalyze, task: vi.fn(async () => ({ status: "settled", chargedPoints: 1, refundedPoints: 0 })), estimate: vi.fn(async ({ articleCount }) => ({ points: articleCount })),
    refreshAccount: vi.fn(async () => ({ balance: 20, membership: null })) };
  service.resolveImages = vi.fn(async () => ["https://p3.douyinpic.com/ocr.jpg"]);
  vi.stubGlobal("fetch", vi.fn(async () => {
    const response = new Response(Buffer.from("jpeg"), { headers: { "content-type": "image/jpeg" } });
    Object.defineProperty(response, "url", { value: "https://p3.douyinpic.com/ocr.jpg" });
    return response;
  }));

  await service.start(firstId, { kind: "ocr", engine: "cloud", platform: "douyin", sourceUrl: firstUrl, title: "抖音图文", operationId: "stable-ocr-operation" });
  await service.jobs.get(firstId).done;
  const single = await service.view(firstId);
  expect(single.job.status).toBe("completed");
  expect(single.results[0]).toMatchObject({ kind: "ocr", sourceUrl: firstUrl, entries: [{ title: "第 1 张", text: "识别文字 1" }] });
  expect(cloudAnalyze.mock.calls[0][0].idempotencyKey).toBe("stable-ocr-operation-ocr");

  const request = { kind: "notes", engine: "qwen", config: { runtime: "cloud" }, items: [
    { videoId: firstId, title: "已做过的图文", mediaType: "image", platform: "douyin", sourceUrl: firstUrl },
    { videoId: secondId, title: "抖音图文", mediaType: "image", platform: "douyin", sourceUrl: secondUrl },
  ] };
  const estimate = await service.estimateBatch(request);
  expect(estimate.totalPoints).toBe(1);
  expect(estimate.items).toEqual([{ videoId: firstId, points: 0, skipped: true }, { videoId: secondId, points: 1, skipped: false }]);

  const batch = service.startBatch({ ...request, items: request.items.slice(1) });
  await service.batch.done;
  expect(batch.batch.kind).toBe("ocr");
  expect(service.batchView().batch.items).toMatchObject([{ mediaType: "image", status: "completed", sourceUrl: secondUrl }]);
  expect(cloudAnalyze).toHaveBeenCalledTimes(2);
  const archive = unzipSync(await service.exportBatchZip());
  expect(Object.keys(archive).filter(name => !name.endsWith("/")).sort()).toEqual(["assets/01-抖音图文-ocr-1.jpg", "notes/01-抖音图文.md"].sort());
  expect(Buffer.from(archive["notes/01-抖音图文.md"]).toString()).toContain("../assets/01-抖音图文-ocr-1.jpg");
  expect(Buffer.from(archive["assets/01-抖音图文-ocr-1.jpg"]).toString()).toBe("jpeg");
});

it.each([null, "monthly", "annual"])("applies %s membership concurrency and reconciles each attempt", async membership => {
  const mock = fixtureCloudResults;
  let active = 0, peak = 0, failNotes = false;
  const waiters = [];
  const handlers = { ...mock, async analyze(template, payload, signal) {
    if (template !== "spoken-notes") return mock.analyze(template, payload, signal);
    peak = Math.max(peak, ++active);
    try {
      if (payload.title !== "复用") await new Promise(resolve => waiters.push(resolve));
      if (failNotes && payload.title === "失败") throw new Error("fixture upstream failure");
      return mock.analyze(template, payload, signal);
    } finally { active -= 1; }
  } };
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers,
    redeemCodes: membership ? { MEMBER: { credits: 0, membership } } : { PACK: { credits: 30 } } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  await cloudGateway.redeem(membership ? "MEMBER" : "PACK");
  await run(service, { ...input("notes", cloud), title: "复用" });
  peak = 0;
  const before = (await cloudGateway.refreshAccount()).balance;
  failNotes = true;
  const items = ["甲", "失败", "乙", "复用"].map((title, index) => ({ title, videoId: index === 3 ? "123" : String(200 + index), durationSeconds: 60 }));
  const request = { ...input("notes", cloud), items };
  service.startBatch({ ...request, confirmedPoints: await service.estimateBatch(request) });
  const concurrency = membership ? 3 : 1;
  for (let count = 0; count < 3; count += concurrency) {
    await vi.waitFor(() => expect(waiters).toHaveLength(concurrency));
    waiters.splice(0).forEach(release => release());
  }
  await service.batch.done;
  expect(peak).toBe(concurrency);
  expect(service.batchView().batch).toMatchObject({ membership, concurrency, chargedPoints: 3, refundedPoints: 1.5, skippedCount: 1,
    items: [{ status: "completed" }, { status: "failed", chargedPoints: 0, refundedPoints: 1.5 }, { status: "completed" }, { status: "completed", skipped: true }] });
  expect((await cloudGateway.refreshAccount()).balance).toBe(before - 3);
  const restored = new VideoAnalysis(deps);
  failNotes = false;
  restored.startBatch({ retry: "201" });
  await vi.waitFor(() => expect(waiters).toHaveLength(1));
  waiters.pop()();
  await restored.batch.done;
  expect(restored.batchView().batch).toMatchObject({ chargedPoints: 4.5, refundedPoints: 1.5, skippedCount: 1 });
  expect((await cloudGateway.refreshAccount()).balance).toBe(before - 4.5);
});

it.each([false, true])("keeps the previous batch's refund out of a new batch (legacy receipt: %s)", async legacy => {
  const mock = fixtureCloudResults;
  let failNotes = true;
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock,
    async analyze(template, payload, signal) {
      if (failNotes && template === "spoken-notes" && payload.title === "失败") throw new Error("fixture failure");
      return mock.analyze(template, payload, signal);
    } } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const items = ["甲", "失败", "乙"].map((title, index) => ({ title, videoId: String(210 + index), durationSeconds: 60 }));
  const request = { ...input("notes", cloud), items };
  service.startBatch({ ...request, confirmedPoints: await service.estimateBatch(request) });
  await service.batch.done;
  const previous = service.batchView().batch;
  expect(previous).toMatchObject({ chargedPoints: 3, refundedPoints: 1.5 });
  const failed = previous.items[1];
  const receiptPath = path.join(service.directory(failed.videoId), "pending", `${failed.resultKey}.json`);
  const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
  expect(receipt).toMatchObject({ batchId: previous.id, attemptId: failed.attemptId, refunded: true });
  if (legacy) {
    delete receipt.batchId;
    await writeFile(receiptPath, JSON.stringify(receipt));
  }

  const balanceBefore = (await cloudGateway.refreshAccount()).balance;
  failNotes = false;
  const restored = new VideoAnalysis(deps);
  const second = { ...request, items: [items[1], items[0]] };
  restored.startBatch({ ...second, confirmedPoints: await restored.estimateBatch(second) });
  await restored.batch.done;
  expect(restored.batchView().batch).toMatchObject({ status: "done", chargedPoints: 1.5, refundedPoints: 0, skippedCount: 1,
    items: [{ status: "completed", chargedPoints: 1.5, refundedPoints: 0 }, { status: "completed", skipped: true, refundedPoints: 0 }] });
  expect(restored.batch.id).not.toBe(previous.id);
  expect(restored.batch.items[0].attemptId).not.toBe(failed.attemptId);
  expect(await cloudGateway.task(failed.attemptId)).toMatchObject({ status: "refunded", refundedPoints: 1.5 });
  expect((await cloudGateway.refreshAccount()).balance).toBe(balanceBefore - 1.5);
  expect(new VideoAnalysis(deps).batchView().batch).toMatchObject({ refundedPoints: 0, chargedPoints: 1.5 });
});

it("pauses all three active works, records actual refunds and resumes without duplicating a charge", async () => {
  const mock = fixtureCloudResults;
  let block = true, entered = 0;
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { redeemCodes: { MEMBER: { credits: 0, membership: "annual" } },
    handlers: { ...mock, async analyze(template, payload, signal) {
      if (block && template === "spoken-notes") { entered += 1; await delayUntilAborted(signal); }
      return mock.analyze(template, payload, signal);
    } } });
  await cloudGateway.redeem("MEMBER");
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const items = ["111", "222", "333", "444"].map(videoId => ({ videoId, durationSeconds: 60 }));
  service.startBatch({ ...input("notes", cloud), items });
  await vi.waitFor(() => expect(entered).toBe(3));
  const attempts = service.batch.items.slice(0, 3).map(item => item.attemptId);
  expect((await service.pauseBatch()).batch).toMatchObject({ status: "paused", chargedPoints: 0, refundedPoints: 4.5 });
  for (const id of attempts) expect(await cloudGateway.task(id)).toMatchObject({ status: "refunded", refundedPoints: 1.5 });
  expect((await cloudGateway.refreshAccount()).balance).toBe(20);
  block = false;
  const restored = new VideoAnalysis(deps);
  restored.resumeBatch();
  await restored.batch.done;
  const batch = restored.batchView().batch;
  expect(batch).toMatchObject({ status: "done", concurrency: 3, chargedPoints: 6, refundedPoints: 4.5 });
  expect(batch.items.map(item => item.status)).toEqual(Array(4).fill("completed"));
  expect((await cloudGateway.refreshAccount()).balance).toBe(14);
});

it("recovers every running slot from the persisted queue after an interrupted process", async () => {
  const { service, deps } = await setup();
  const items = ["111", "222", "333", "444"].map(videoId => ({ videoId, status: "running" }));
  await mkdir(service.root, { recursive: true });
  await writeFile(service.batchFile, JSON.stringify({ id: "running-after-crash", kind: "transcript", status: "running", items, includeSummary: false,
    request: { kind: "transcript", engine: "bcut" } }));
  const restored = new VideoAnalysis(deps);
  expect(restored.batch.items.map(item => item.status)).toEqual(Array(4).fill("waiting"));
  await vi.waitFor(() => expect(restored.batchView().batch.status).toBe("done"));
  expect(restored.batch.items.map(item => item.status)).toEqual(Array(4).fill("completed"));
});

it("keeps numbered sources local and exports the historical storyboard with its original frames", async () => {
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished);
  frameFixture(deps, [0, 5_000, 9_000]);
  const send = vi.spyOn(cloudGateway, "analyze");
  const items = ["111", "222"].map((videoId, index) => ({ videoId, title: `原片 ${index + 1}`, platform: "douyin", durationSeconds: 60 }));
  service.startBatch({ ...input("script", cloud), items, includeSummary: true });
  await service.batch.done;
  const { id } = service.batch;
  const summary = await service.collectionSummary(id);
  expect(summary).toMatchObject({ batchId: id, itemCount: 2, sources: [
    { number: 1, recordId: "111", title: "原片 1", platform: "douyin" }, { number: 2, recordId: "222", title: "原片 2", platform: "douyin" },
  ] });
  expect(summary.markdown).toContain("来源 [1]");
  expect(summary.markdown).toContain("[2] 原片 2");
  const payload = send.mock.calls.find(([request]) => request.template === "favorite-summary")[0];
  expect(payload.items.map(item => Object.keys(item).sort())).toEqual(Array(2).fill(["durationSeconds", "text", "title"]));

  service.startBatch({ kind: "transcript", engine: "bcut", items: [{ videoId: "333", title: "新批次" }] });
  await service.batch.done;
  const restored = new VideoAnalysis(deps);
  const files = unzipSync(await restored.exportBatchZip(id));
  expect(Buffer.from(files["00-收藏夹主题综述.md"]).toString()).toBe(summary.markdown);
  expect(Object.keys(files).filter(name => /^assets\/.+\.jpg$/u.test(name))).toHaveLength(6);
  expect(files["notes/01-原片 1.md"]).toBeDefined();
  expect(files["notes/01-新批次.md"]).toBeUndefined();
  for (const [index, { videoId, title }] of items.entries()) {
    const order = `0${index + 1}`;
    const markdown = Buffer.from(files[`notes/${order}-${title}.md`]).toString();
    for (const [frame, time] of [0, 5_000, 9_000].entries()) {
      const asset = `assets/${order}-frame-${frame + 1}.jpg`;
      expect(markdown).toContain(`(../${asset})`);
      expect(Buffer.from(files[asset])).toEqual(await readFile(path.join(service.directory(videoId), "frames", `${time}.jpg`)));
    }
  }
});

it("recreates missing or empty listed frames from the original and rejects unavailable shots", async () => {
  const { service, deps } = await setupCloud(onTestFinished);
  frameFixture(deps, [0, 5_000, 9_000]);
  deps.media.extractFrameAt.mockImplementation(async (_, target, timeMs) => writeFile(target, `local frame ${timeMs}`));
  service.startBatch({ ...input("script", cloud), includeSummary: true, items: [{ videoId: "111", title: "缺图分镜" }] });
  await service.batch.done;
  const directory = service.directory("111");
  const batchId = service.batch.id;
  await rm(path.join(directory, "frames", "5000.jpg"));
  await writeFile(path.join(directory, "frames", "9000.jpg"), "");
  const files = unzipSync(await service.exportBatchZip(batchId));
  expect(Buffer.from(files["assets/01-frame-2.jpg"]).toString()).toBe("local frame 5000");
  expect(Buffer.from(files["assets/01-frame-3.jpg"]).toString()).toBe("local frame 9000");
  expect(Buffer.from(files["notes/01-缺图分镜.md"]).toString()).toContain("../assets/01-frame-2.jpg");
  expect((await readdir(directory)).some(name => name.startsWith(".storyboard-"))).toBe(false);
  await rm(path.join(directory, "source.mp4"));
  await expect(service.exportBatchZip(batchId)).rejects.toMatchObject({ code: "missing_storyboard_frame", status: 409,
    message: expect.stringContaining("「缺图分镜」第 2 个镜头（0:05.0）") });
  expect(deps.download).toHaveBeenCalledOnce();
});

it("extracts one local image for each shot from the whole-video analysis", async () => {
  const { service, deps } = await setup();
  const model = vi.fn(async (_, init) => {
    expect(JSON.parse(init.body).messages[1].content[1].type).toBe("video_url");
    return answer({ shots: [{ start: 0, scene: "开场", screenText: "" }, { start: 3.5, scene: "第二镜", screenText: "" }] });
  });
  vi.stubGlobal("fetch", model);
  deps.media.extractFrameAt.mockImplementation(async (_, output, timeMs) => writeFile(output, `shot ${timeMs}`));
  service.startBatch({ ...input("script"), items: [{ videoId: "111", title: "整片分镜" }] });
  await service.batch.done;
  expect((await service.view("111")).results.find(result => result.kind === "script").source).toBe("video");
  const files = unzipSync(await service.exportBatchZip());
  const markdown = Buffer.from(files["notes/01-整片分镜.md"]).toString();
  expect(markdown).toContain("![分镜 1](../assets/01-frame-1.jpg)");
  expect(markdown).toContain("![分镜 2](../assets/01-frame-2.jpg)");
  expect(Buffer.from(files["assets/01-frame-1.jpg"]).toString()).toBe("shot 0");
  expect(Buffer.from(files["assets/01-frame-2.jpg"]).toString()).toBe("shot 3500");
  expect(deps.media.extractFrames).not.toHaveBeenCalled();
  expect(model).toHaveBeenCalledOnce();
});

it("retains the last legacy summary's batch manifest when a new batch replaces it", async () => {
  const { service, deps } = await setupCloud(onTestFinished);
  service.startBatch({ ...input("transcript", cloud), includeSummary: true, items: [{ videoId: "111", title: "原综述作品" }] });
  await service.batch.done;
  const { id } = service.batch;
  const summary = await service.collectionSummary(id);
  const { batchId, sources, exportItems, ...legacy } = summary;
  await writeFile(path.join(service.root, "collections", `${id}.json`), JSON.stringify(legacy));
  service.startBatch({ kind: "transcript", engine: "bcut", items: [{ videoId: "222", title: "新批次作品" }] });
  await service.batch.done;
  const restored = new VideoAnalysis(deps);
  expect(await restored.collectionSummary(id)).toMatchObject({ batchId, sources, exportItems });
  const files = unzipSync(await restored.exportBatchZip(id));
  expect(files["notes/01-原综述作品.md"]).toBeDefined();
  expect(files["notes/01-新批次作品.md"]).toBeUndefined();
});

it.each(["video", "image"])("selects the next page of a large %s collection from local results", async mediaType => {
  const { service } = await setup();
  const rows = Array.from({ length: 120 }, (_, i) => ({ videoId: String(90000 + i), mediaType }));
  expect(await service.pendingDigest(rows)).toEqual({ pendingCount: 120, videoIds: rows.slice(0, 100).map(item => item.videoId) });
  for (const { videoId } of rows.slice(0, 100)) {
    const dir = path.join(service.directory(videoId), "results");
    await mkdir(dir, { recursive: true });
    const key = mediaType === "image" ? "ocr-cloud-fixture" : "transcript-qwen";
    await writeFile(path.join(dir, `${key}.json`), JSON.stringify({ key }));
  }
  service.batch = { items: [{ videoId: rows[0].videoId, status: "failed" }] };
  expect(await service.pendingDigest(rows)).toEqual({ pendingCount: 21, videoIds: [...rows.slice(100), rows[0]].map(item => item.videoId) });
});

it("prices an optional favorite summary through Cloud Gateway for any selected analysis runtime", async () => {
  const { service } = await setup();
  service.cloudGateway = {
    estimate: vi.fn(async ({ template }) => ({ points: template === "favorite-summary" ? 2 : 0 })),
    refreshAccount: vi.fn(async () => ({ balance: 20, membership: null })),
    task: vi.fn(async () => ({ status: "settled", chargedPoints: 2, refundedPoints: 0 })),
    analyze: vi.fn(async request => ({ title: "收藏夹主题综述", overview: "共同主题", chapters: [{ title: "方法", text: "反复验证", source: 0 }], summary: "总结" })),
  };
  const request = { kind: "transcript", engine: "bcut", includeSummary: true, items: [{ videoId: "111", title: "作品", durationSeconds: 60 }] };
  const estimate = await service.estimateBatch(request);
  expect(estimate).toMatchObject({ totalPoints: 2, summaryPoints: 2, balance: 20, membership: null, items: [{ points: 0 }] });
  service.startBatch(request);
  await service.batch.done;
  expect(service.batch.summary.status).toBe("completed");
  expect(service.cloudGateway.analyze).toHaveBeenCalledWith(expect.objectContaining({ template: "favorite-summary", idempotencyKey: expect.any(String) }), expect.any(AbortSignal));
});

it("uses the per-item prices and summary fee to find the affordable batch prefix", async ({ onTestFinished }) => {
  const { service } = await setupCloud(onTestFinished);
  const items = [360, 360, 60].map((durationSeconds, index) => ({ videoId: String(index + 1), durationSeconds }));
  for (const [kind, prices, totalPoints, affordableCount] of [
    ["transcript", [3, 3, 0.5], 8.5, 3],
    ["notes", [9, 9, 1.5], 21.5, 2],
    ["script", [15, 15, 2.5], 34.5, 1],
  ]) {
    const quote = await service.estimateBatch({ kind, engine: "cloud", config: { runtime: "cloud" }, includeSummary: true,
      items: [items[0], items[0], ...items.slice(1)] });
    expect(quote).toMatchObject({ totalPoints, summaryPoints: 2, balance: 20, affordableCount });
    expect(quote.items.map(item => item.points)).toEqual(prices);
  }
  await expect(service.estimateBatch({ kind: "transcript", engine: "cloud", items: [{ videoId: "1" }] }))
    .rejects.toMatchObject({ code: "missing_video_duration", status: 422 });
});

it("returns the shared trial state for the first single and batch cloud quotes", async () => {
  const { service, cloudGateway, gateway } = await setupCloud(onTestFinished);
  const request = { ...input("notes", cloud), durationSeconds: 2_400 };
  expect(await cloudGateway.peekAccount()).toMatchObject({ trialAvailable: true, balance: 0 });
  expect(await service.estimateSingle("111", request)).toMatchObject({ trialAvailable: false, balance: 20, totalPoints: 60 });
  expect(await cloudGateway.peekAccount()).toMatchObject({ trialAvailable: false, balance: 20 });
  expect(await service.estimateBatch({ ...request, items: [{ videoId: "111", durationSeconds: 2_400 }] })).toMatchObject({ trialAvailable: false, balance: 20 });
  expect(gateway.requests.filter(route => route === "/v1/auth/trial")).toHaveLength(1);
});

it("charges notes by original video duration and completes cloud storyboards across frame groups", async ({ onTestFinished }) => {
  const { service, cloudGateway, deps } = await setupCloud(onTestFinished);
  const times = [0, 7_000, 14_000, 21_000, 28_000, 35_000, 42_000, 49_000, 56_000, 59_500];
  frameFixture(deps, times);
  const { results } = await run(service, input("transcript", cloud));
  expect(results[0].entries[0].endMs).toBe(8_000);
  const startBalance = (await cloudGateway.refreshAccount()).balance;
  const items = [{ videoId: "123", durationSeconds: 8 }];
  const notesQuote = await service.estimateBatch({ ...input("notes", cloud), items });
  expect(notesQuote.totalPoints).toBe(1);
  const notes = await run(service, input("notes", cloud));
  expect(notes.job.status).toBe("completed");
  const afterNotes = (await cloudGateway.refreshAccount()).balance;
  expect(startBalance - afterNotes).toBe(notesQuote.totalPoints);

  const scriptQuote = await service.estimateBatch({ ...input("script", cloud), items });
  expect(scriptQuote.totalPoints).toBe(2);
  const script = await run(service, input("script", cloud));
  expect(script.job.status).toBe("completed");
  const entries = script.results.find(result => result.kind === "script").entries;
  expect(entries.map(entry => entry.startMs)).toEqual(times);
  expect(entries[0].text).toContain("已接收本地关键帧");
  expect(entries.at(-1).endMs).toBe(60_000);
  expect(afterNotes - (await cloudGateway.refreshAccount()).balance).toBe(scriptQuote.totalPoints);
  expect(await service.estimateSingle("123", input("script", cloud))).toMatchObject({ needsCloud: false, totalPoints: 0, affordableCount: 1,
    items: [{ videoId: "123", points: 0, skipped: true }] });
  const guided = input("notes", { ...cloud, withFrames: true });
  const reuse = await service.estimateBatch({ ...guided, items: [{ videoId: "123" }] });
  expect(reuse.totalPoints).toBe(1);
  const illustrated = await run(service, guided);
  expect(illustrated.job).toMatchObject({ status: "completed", chargedPoints: 1, refundedPoints: 0 });
  const withSummary = await service.estimateBatch({ ...guided, includeSummary: true, items: [{ videoId: "123" }] });
  expect(withSummary).toMatchObject({ totalPoints: 2, summaryPoints: 2, items: [{ skipped: true, points: 0 }] });
});

it.each(["notes", "script"])("refunds every held stage of a failed %s job and preserves previously delivered charges", async kind => {
  const mock = fixtureCloudResults;
  let failUpstream = true;
  const analyze = vi.fn(async (template, payload, signal) => {
    if (failUpstream && (template === "spoken-notes" || (template === "visual-storyboard" && payload.range.startMs)))
      throw Object.assign(new Error("fixture upstream failure"), { code: "fixture_down", status: 502 });
    return mock.analyze(template, payload, signal);
  });
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, analyze } });
  frameFixture(deps, [0, 7_000, 14_000, 21_000, 28_000, 35_000, 42_000, 49_000, 56_000, 59_500]);
  await service.start("122", input("transcript", cloud));
  await service.jobs.get("122").done;
  const before = (await cloudGateway.refreshAccount()).balance;
  const failed = await run(service, input(kind, cloud));
  expect(failed.job).toMatchObject({ status: "failed", chargedPoints: 0, refundedPoints: kind === "notes" ? 1.5 : 2.5 });
  expect(failed.results).toEqual([]);
  expect((await service.view("122")).results).toHaveLength(1);
  expect((await cloudGateway.refreshAccount()).balance).toBe(before);
  failUpstream = false;
  const restored = new VideoAnalysis(deps);
  const request = input(kind, cloud);
  const chargedPoints = kind === "notes" ? 1.5 : 2.5;
  expect(await restored.estimateSingle("123", request)).toMatchObject({ totalPoints: chargedPoints, needsCloud: true });
  const receipt = path.join(service.directory("123"), "pending", `${failed.job.resultKey}.json`);
  const old = JSON.parse(await readFile(receipt, "utf8"));
  expect(old.refunded).toBe(true);
  delete old.refunded;
  await writeFile(receipt, JSON.stringify(old));
  const quote = await restored.estimateBatch({ ...request, items: [{ videoId: "123" }] });
  expect(quote).toMatchObject({ totalPoints: chargedPoints, needsCloud: true });
  expect((await run(restored, { ...request, confirmedPoints: quote.totalPoints })).job).toMatchObject({ status: "completed", chargedPoints });
}, 15_000);

it("reuses one summary charge when a user requests a partial summary and completes the batch later", async ({ onTestFinished }) => {
  const mock = fixtureCloudResults;
  let blocked = true;
  const analyze = vi.fn(async (template, payload, signal) => {
    if (template === "spoken-notes" && payload.title === "待补" && blocked) throw new Error("fixture offline");
    return mock.analyze(template, payload, signal);
  });
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, analyze } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  service.startBatch({ ...input("notes", cloud), includeSummary: true, items: [{ videoId: "111", title: "首条" }, { videoId: "222", title: "待补" }] });
  await service.batch.done;
  expect(service.batchView().batch.summary.status).toBe("waiting");
  expect((await cloudGateway.refreshAccount()).balance).toBe(18.5);
  expect(() => service.startBatch({ retrySummary: true })).toThrow("还有作品未完成");
  service.startBatch({ retrySummary: true, allowPartialSummary: true });
  await service.batch.done;
  expect(await service.batchSummary()).toMatchObject({ itemCount: 1, chargedPoints: 2 });
  const id = service.batch.id;
  const restored = new VideoAnalysis(deps);
  blocked = false;
  restored.startBatch({ retry: true });
  await restored.batch.done;
  expect(restored.batch.id).toBe(id);
  expect(await restored.batchSummary()).toMatchObject({ itemCount: 2, chargedPoints: 0 });
  expect((await cloudGateway.refreshAccount()).balance).toBe(15);
  expect(analyze.mock.calls.filter(([template]) => template === "favorite-summary")).toHaveLength(2);
});

it("waits for explicit consent before summarizing completed works with missing material", async ({ onTestFinished }) => {
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished);
  deps.media.inspectVideo.mockImplementation(file => ({ hasAudio: !file.includes(`${path.sep}222${path.sep}`), durationMs: 60_000 }));
  service.startBatch({ kind: "transcript", engine: "cloud", includeSummary: true, items: [{ videoId: "111" }, { videoId: "222" }] });
  await service.batch.done;
  expect(service.batch.items.map(item => item.status)).toEqual(["completed", "completed"]);
  expect(service.batch.summary.status).toBe("waiting");
  expect((await cloudGateway.refreshAccount()).balance).toBe(19.5);
  service.startBatch({ retrySummary: true, allowPartialSummary: true });
  await service.batch.done;
  expect(await service.batchSummary()).toMatchObject({ itemCount: 1, chargedPoints: 2 });
});

it("pauses a settled summary on a reconciliation 404 and publishes it on ordinary resume", async ({ onTestFinished }) => {
  const mock = fixtureCloudResults;
  const analyze = vi.fn(mock.analyze);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, analyze } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const fetchImpl = cloudGateway.fetch;
  let dropSettlement = true;
  let unavailable = false;
  let requests = 0;
  cloudGateway.fetch = async (url, request) => {
    const payload = url.endsWith("/v1/credits/task") ? JSON.parse(request.body) : null;
    if (unavailable && payload?.action === "status") {
      requests += 1;
      return Response.json({ error: { code: "not_found" } }, { status: 404 });
    }
    const response = await fetchImpl(url, request);
    if (dropSettlement && payload?.action === "settle" && payload.taskId === service.batch.summaryAttempt) {
      expect((await response.json()).status).toBe("settled");
      dropSettlement = false;
      throw new Error("lost collection summary settlement reply");
    }
    return response;
  };
  service.startBatch({ ...input("transcript", cloud), includeSummary: true, items: [{ videoId: "123" }] });
  await service.batch.done;
  const key = service.batch.summaryAttempt;
  expect(service.batch.summary).toMatchObject({ status: "failed", billingPending: true });
  unavailable = true;
  service.startBatch({ retrySummary: true });
  await service.batch.done;
  expect(service.batchView().batch).toMatchObject({ status: "paused", summary: { status: "paused", billingPending: true,
    message: expect.stringContaining("网关地址、版本") } });
  expect(requests).toBe(1);
  const restored = new VideoAnalysis(deps);
  expect(restored.batch.summaryAttempt).toBe(key);
  expect(restored.batch.summary.message).toContain("网关地址、版本");
  unavailable = false;
  restored.resumeBatch();
  await restored.batch.done;
  expect(restored.batchView().batch).toMatchObject({ status: "done", summary: { status: "completed", chargedPoints: 2 } });
  expect((await restored.batchSummary())?.itemCount).toBe(1);
  expect(restored.batch.summaryAttempt).toBe(key);
  expect(analyze).toHaveBeenCalledOnce();
  expect((await cloudGateway.refreshAccount()).balance).toBe(17.5);
}, 15_000);

it("scrubs both legacy model keys from disk and restores a paused API queue from current settings", async () => {
  const { deps } = await setup();
  const directory = path.join(deps.directory, "video-analysis");
  await mkdir(directory, { recursive: true });
  const batchFile = path.join(directory, "batch.json");
  const videoConfig = { ...config, model: "video-model", apiKey: "fixture-video-credential" };
  await writeFile(batchFile, JSON.stringify({ id: "legacy-credential-batch", kind: "script", status: "paused", includeSummary: false,
    items: [{ videoId: "123", status: "waiting" }], request: { ...input("script", { videoConfig }), withFrames: true }, summaryConfig: config }));
  const staleTemp = `${batchFile}.12345678-abcd-4123-abcd-123456789abc.tmp`;
  await copyFile(batchFile, staleTemp);
  const service = new VideoAnalysis(deps);
  const saved = JSON.parse(await readFile(batchFile, "utf8"));
  expect(JSON.stringify(saved)).not.toMatch(/apiKey|fixture-video-credential|example-test-only/u);
  await expect(readFile(staleTemp)).rejects.toMatchObject({ code: "ENOENT" });
  expect(saved.request).toMatchObject({ config: { credentialRef: "assistant" }, videoConfig: { credentialRef: "video" } });
  expect(service.batchView().batch.credentialsRequired).toBe(true);
  expect(() => service.resumeBatch()).toThrow("接口凭据");
  expect(() => service.resumeBatch({ config: { ...config, model: "changed" }, videoConfig })).toThrow("模型不同");
  vi.stubGlobal("fetch", vi.fn(async () => answer({ shots: [{ start: 0, scene: "本机测试画面", screenText: "" }] })));
  service.resumeBatch({ config, videoConfig });
  await service.batch.done;
  expect(service.batch.items[0].status).toBe("completed");
  expect(await readFile(batchFile, "utf8")).not.toMatch(/apiKey|fixture-video-credential|example-test-only/u);
});

it("probes a cached source before a single paid quote, without downloading or calling an upstream model", async ({ onTestFinished }) => {
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished);
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const dir = service.directory("123");
  await mkdir(dir, { recursive: true });
  await copyFile(path.join(deps.directory, "sample.mp4"), path.join(dir, "source.mp4"));
  const quote = await service.estimateSingle("123", input("script", cloud));
  expect(quote).toMatchObject({ needsCloud: true, totalPoints: 2.5, balance: 20, affordableCount: 1 });
  expect(deps.media.inspectVideo).toHaveBeenCalledOnce();
  expect(deps.download).not.toHaveBeenCalled();
  expect(deps.media.extractFrames).not.toHaveBeenCalled();
  expect((await cloudGateway.refreshAccount()).balance).toBe(20);
  await expect(service.estimateSingle("124", input("script", cloud))).rejects.toMatchObject({ code: "missing_video_duration" });
  expect(await service.estimateSingle("124", input("transcript"))).toMatchObject({ totalPoints: 0, needsCloud: false });
});

it("retries a refunded in-flight item after a pause and restart with a new attempt for the same work", async ({ onTestFinished }) => {
  const mock = fixtureCloudResults;
  let paused = false;
  let callStarted = false;
  const analyze = vi.fn(async (template, payload, signal) => {
    if (payload.title === "中断" && !paused) {
      callStarted = true;
      await delayUntilAborted(signal);
    }
    return mock.analyze(template, payload, signal);
  });
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, analyze } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  service.startBatch({ ...input("notes", cloud), items: [{ videoId: "111", title: "首条" }, { videoId: "222", title: "中断" }, { videoId: "333", title: "末条" }] });
  await vi.waitFor(() => expect(callStarted).toBe(true));
  const { attemptId, operationId } = service.batch.items[1];
  await service.pauseBatch();
  expect((await cloudGateway.task(attemptId))).toMatchObject({ status: "refunded", refundedPoints: 1.5 });
  const restored = new VideoAnalysis(deps);
  expect(restored.batch.items.map(item => item.status)).toEqual(["completed", "waiting", "waiting"]);
  paused = true;
  restored.resumeBatch();
  await restored.batch.done;
  expect(restored.batch.items.map(item => item.status)).toEqual(["completed", "completed", "completed"]);
  expect(restored.batch.items[1].operationId).toBe(operationId);
  expect(restored.batch.items[1].attemptId).not.toBe(attemptId);
  expect((await cloudGateway.refreshAccount()).balance).toBe(15.5);
});

it.each(["asr", "analyze"])("keeps the old attempt when the %s reply is lost and replays its prepared stage", async stage => {
  const mock = fixtureCloudResults;
  const analyze = vi.fn(mock.analyze);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, analyze } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const fetchImpl = cloudGateway.fetch;
  let loseReply = true;
  cloudGateway.fetch = async (url, request) => {
    const response = await fetchImpl(url, request);
    if (url.endsWith(`/v1/cloud/${stage}`) && loseReply) {
      await response.arrayBuffer();
      loseReply = false;
      throw new Error("fixture lost reply");
    }
    return response;
  };
  service.startBatch({ ...input("notes", cloud), items: [{ videoId: "123", durationSeconds: 60 }] });
  await service.batch.done;
  const { attemptId, operationId } = service.batch.items[0];
  expect(service.batch.items[0]).toMatchObject({ status: "failed", billingPending: true });
  expect(await cloudGateway.task(attemptId)).toMatchObject({ status: "active", reservedPoints: stage === "asr" ? 0.5 : 1.5 });
  const restored = new VideoAnalysis(deps);
  const quote = await restored.estimateSingle("123", input("notes", cloud));
  expect(quote.totalPoints).toBe(stage === "asr" ? 1 : 0);
  restored.startBatch({ retry: true });
  await restored.batch.done;
  expect(restored.batch.items[0]).toMatchObject({ operationId, attemptId, status: "completed", chargedPoints: 1.5 });
  expect(analyze).toHaveBeenCalledOnce();
  expect((await cloudGateway.refreshAccount()).balance).toBe(18.5);
}, 15_000);

it.each(["single", "batch"])("requires a known remaining quote and honors the new confirmation for %s recovery", async entry => {
  const mock = fixtureCloudResults;
  const analyze = vi.fn(mock.analyze);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, analyze } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const fetchImpl = cloudGateway.fetch;
  let loseReply = true;
  let unavailable = false;
  cloudGateway.fetch = async (url, request) => {
    if (unavailable && url.endsWith("/v1/credits/task"))
      return Response.json({ error: { code: "not_found" } }, { status: 404 });
    const response = await fetchImpl(url, request);
    if (loseReply && url.endsWith("/v1/cloud/asr")) {
      loseReply = false;
      await response.arrayBuffer();
      throw new Error("lost ASR acknowledgement");
    }
    return response;
  };
  const request = input("notes", { ...cloud, durationSeconds: 60 });
  const items = [{ videoId: "123", durationSeconds: 60 }];
  const failed = await run(service, { ...request, confirmedPoints: 1.5 });
  expect(failed.job).toMatchObject({ status: "failed", billingPending: true });
  const file = path.join(service.directory("123"), "pending", `${failed.job.resultKey}.json`);
  const initial = JSON.parse(await readFile(file, "utf8"));
  const restored = new VideoAnalysis(deps);
  unavailable = true;
  await expect(restored.estimateSingle("123", request)).rejects.toMatchObject({ code: "reconciliation_unavailable", status: 503 });
  await expect(restored.estimateBatch({ ...request, items })).rejects.toMatchObject({ code: "reconciliation_unavailable", status: 503 });
  unavailable = false;
  const quote = await restored.estimateSingle("123", request);
  expect(quote).toMatchObject({ totalPoints: 1, balance: 19.5 });
  if (entry === "single") {
    expect((await run(restored, { ...request, confirmedPoints: 0 })).job).toMatchObject({ status: "awaiting_confirmation", chargedPoints: 0 });
  } else {
    restored.startBatch({ ...request, items, confirmedPoints: { items: [{ videoId: "123", points: 0 }] } });
    await restored.batch.done;
    expect(restored.batchView().batch).toMatchObject({ status: "awaiting_confirmation", quote: { totalPoints: 1, affordableCount: 1 } });
  }
  expect(analyze).not.toHaveBeenCalled();
  expect(JSON.parse(await readFile(file, "utf8")).attemptId).toBe(initial.attemptId);
  expect((await cloudGateway.refreshAccount()).balance).toBe(19.5);
  if (entry === "single") {
    expect((await run(restored, { ...request, confirmedPoints: quote.totalPoints })).job.status).toBe("completed");
  } else {
    await restored.resumeBatch(undefined, { ...restored.batch.quote, count: 1 });
    await restored.batch.done;
    expect(restored.batch.items[0].status).toBe("completed");
  }
  expect(analyze).toHaveBeenCalledOnce();
  expect((await cloudGateway.refreshAccount()).balance).toBe(18.5);
}, 15_000);

it.each(["single", "new batch"])("recovers a previous batch through %s after settlement reply loss and batch replacement", async entry => {
  const mock = fixtureCloudResults;
  const transcribeAudio = vi.fn(mock.transcribeAudio);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, transcribeAudio } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const originalFetch = cloudGateway.fetch;
  let loseReply = true;
  cloudGateway.fetch = async (url, request) => {
    const response = await originalFetch(url, request);
    if (loseReply && url.endsWith("/v1/credits/task") && JSON.parse(request.body).action === "settle") {
      expect((await response.json()).status).toBe("settled");
      loseReply = false;
      if (entry === "new batch") return new Response("{", { status: 200 });
      throw new Error("lost settlement reply");
    }
    return response;
  };
  const request = input("transcript", cloud);
  service.startBatch({ ...request, items: [{ videoId: "123" }] });
  await service.batch.done;
  expect(service.batch.items[0]).toMatchObject({ status: "failed", billingPending: true });
  expect((await service.view("123")).results).toEqual([]);
  expect((await cloudGateway.refreshAccount()).balance).toBe(19.5);
  const restored = new VideoAnalysis(deps);
  restored.startBatch({ kind: "transcript", engine: "bcut", items: [{ videoId: "999" }] });
  await restored.batch.done;
  expect((await restored.estimateSingle("123", request)).totalPoints).toBe(0);
  if (entry === "single") await run(restored, request);
  else {
    restored.startBatch({ ...request, items: [{ videoId: "123" }] });
    await restored.batch.done;
  }
  const delivered = await restored.view("123");
  expect(delivered.job.status).toBe("completed");
  expect(delivered.results).toHaveLength(1);
  expect(transcribeAudio).toHaveBeenCalledOnce();
  expect((await cloudGateway.refreshAccount()).balance).toBe(19.5);
}, 15_000);

it.each([false, true])("refuses a stale same-key result and recovers a settled receipt (legacy: %s)", async legacy => {
  const mock = fixtureCloudResults;
  const transcribeAudio = vi.fn(mock.transcribeAudio);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, transcribeAudio } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const id = "missing-artifact-test";
  const dir = service.directory("123");
  const key = "transcript-cloud.json";
  const missing = path.join(deps.directory, key);
  const task = cloudGateway.task.bind(cloudGateway);
  cloudGateway.task = async (taskId, action, signal) => {
    const result = await task(taskId, action, signal);
    if (action === "settle") await rename(path.join(dir, "pending", id, id, "results", key), missing);
    return result;
  };
  const request = input("transcript", { ...cloud, operationId: id });
  const failed = await run(service, request);
  expect(failed.job).toMatchObject({ status: "failed", errorCode: "delivery_pending", billingPending: true, chargedPoints: 0.5 });
  expect(failed.results).toEqual([]);
  const receipt = path.join(dir, "pending", key);
  if (legacy) {
    const old = JSON.parse(await readFile(receipt, "utf8"));
    delete old.resultDigest;
    await writeFile(receipt, JSON.stringify(old));
  }
  const restored = new VideoAnalysis(deps);
  await mkdir(path.join(dir, "results"), { recursive: true });
  const fresh = JSON.parse(await readFile(missing, "utf8"));
  await writeFile(path.join(dir, "results", key), JSON.stringify({ ...fresh, markdown: "stale version with the same key" }));
  expect((await run(restored, request)).job.errorCode).toBe("delivery_pending");
  expect(JSON.parse(await readFile(receipt, "utf8")).attemptId).toBe(id);
  await rename(missing, legacy ? path.join(dir, "pending", id, id, "results", key) : path.join(dir, "results", key));
  const delivered = await run(restored, request);
  expect(delivered.job.status).toBe("completed");
  expect(delivered.results).toHaveLength(1);
  expect(transcribeAudio).toHaveBeenCalledOnce();
  expect((await cloudGateway.refreshAccount()).balance).toBe(19.5);
});

it.each(["missing", "same-name", "empty", "legacy"])("preserves a settled OCR receipt for %s images until verified originals are published", async damage => {
  const mock = fixtureCloudResults;
  const analyze = vi.fn(mock.analyze);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, analyze } });
  const dir = service.directory("123456789012");
  deps.resolveImages = service.resolveImages = async () => ["https://p3.douyinpic.com/01.jpg", "https://p3.douyinpic.com/02.jpg"];
  vi.stubGlobal("fetch", vi.fn(async url => new Response(path.basename(url), { headers: { "Content-Type": "image/jpeg" } })));
  const removed = path.join(deps.directory, "removed.jpg");
  const task = cloudGateway.task.bind(cloudGateway);
  let staged;
  cloudGateway.task = async (taskId, action, signal) => {
    const result = await task(taskId, action, signal);
    if (action === "settle") {
      staged = path.join(dir, "pending", service.batch.items[0].operationId, taskId, "images");
      await mkdir(path.join(dir, "images"), { recursive: true });
      if (damage === "legacy") {
        const current = service.batch.items[0];
        const file = path.join(dir, "pending", `${current.requestKey}.json`);
        const receipt = JSON.parse(await readFile(file, "utf8"));
        delete receipt.imageStamps;
        await writeFile(file, JSON.stringify(receipt));
        await writeFile(path.join(dir, "images", "01.jpg"), "02.jpg");
        await rename(path.join(staged, "01.jpg"), removed);
        throw new Error("legacy OCR acknowledgement lost");
      }
      await rename(path.join(staged, "01.jpg"), removed);
      await rename(path.join(staged, "02.jpg"), path.join(dir, "images", "02.jpg"));
      if (damage !== "missing") await writeFile(path.join(dir, "images", "01.jpg"), damage === "same-name" ? "02.jpg" : "01.jpg");
      if (damage === "empty") await writeFile(path.join(staged, "01.jpg"), "");
    }
    return result;
  };
  service.startBatch({ items: [{ videoId: "123456789012", mediaType: "image", sourceUrl: "https://www.douyin.com/note/123456789012" }] });
  await service.batch.done;
  const item = service.batch.items[0];
  const restored = new VideoAnalysis(deps);
  if (damage === "legacy") {
    restored.startBatch({ retry: true });
    await restored.batch.done;
  }
  expect(restored.batch.items[0]).toMatchObject({ status: "failed", errorCode: "delivery_pending", billingPending: true, chargedPoints: 1 });
  expect((await service.view(item.videoId)).results).toEqual([]);
  const receipt = JSON.parse(await readFile(path.join(dir, "pending", `${item.resultKey}.json`), "utf8"));
  expect(receipt.attemptId).toBe(item.attemptId);
  if (damage === "legacy") expect(receipt.imageStamps).toBeUndefined();
  else expect(receipt.imageStamps["01.jpg"]).toEqual({ size: 6, digest: createHash("sha256").update("01.jpg").digest("hex") });
  await expect(service.exportBatchZip()).rejects.toMatchObject({ code: "empty_batch_export" });
  await rename(removed, path.join(staged, "01.jpg"));
  restored.startBatch({ retry: true });
  await restored.batch.done;
  expect(restored.batch.items[0]).toMatchObject({ status: "completed", billingPending: false, chargedPoints: 1 });
  const images = Object.entries(unzipSync(await restored.exportBatchZip())).filter(([name]) => name.endsWith(".jpg"));
  expect(images.map(([, bytes]) => Buffer.from(bytes).toString())).toEqual(["01.jpg", "02.jpg"]);
  expect(analyze).toHaveBeenCalledOnce();
  expect((await cloudGateway.refreshAccount()).balance).toBe(19);
}, 15_000);

it("keeps an in-flight attempt in the running queue for more than ten seconds and completes without another retry", async ({ onTestFinished }) => {
  const mock = fixtureCloudResults;
  const upstream = Promise.withResolvers();
  const reached = Promise.withResolvers();
  const transcribeAudio = vi.fn(async (...args) => { reached.resolve(); await upstream.promise; return mock.transcribeAudio(...args); });
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, transcribeAudio } });
  onTestFinished(() => { upstream.resolve(); });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const originalFetch = cloudGateway.fetch;
  let inFlight;
  cloudGateway.fetch = async (url, request) => {
    if (!inFlight && url.endsWith("/v1/cloud/asr")) {
      inFlight = originalFetch(url, request).then(response => response.arrayBuffer());
      await reached.promise;
      throw new Error("lost client connection while upstream continues");
    }
    return originalFetch(url, request);
  };
  service.startBatch({ ...input("transcript", cloud), items: [{ videoId: "123" }] });
  await service.batch.done;
  const { attemptId } = service.batch.items[0];
  const restored = new VideoAnalysis(deps);
  restored.startBatch({ retry: true });
  await new Promise(resolve => setTimeout(resolve, 10_500));
  expect(restored.batchView().batch).toMatchObject({ status: "running", items: [{ status: "running", attemptId, billingPending: true }] });
  upstream.resolve();
  await inFlight;
  await restored.batch.done;
  expect(restored.batch.items[0]).toMatchObject({ status: "completed", attemptId, chargedPoints: 0.5 });
  expect(transcribeAudio).toHaveBeenCalledOnce();
}, 20_000);

it.each([404, 200])("pauses on an incompatible reconciliation response (HTTP %i) and resumes the same receipt", async status => {
  const mock = fixtureCloudResults;
  const transcribeAudio = vi.fn(mock.transcribeAudio);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, transcribeAudio } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const originalFetch = cloudGateway.fetch;
  let dropSettlement = true;
  let incompatible = false;
  const actions = [];
  cloudGateway.fetch = async (url, request) => {
    if (url.endsWith("/v1/credits/task")) {
      const { action } = JSON.parse(request.body);
      if (incompatible) {
        actions.push(action);
        return Response.json(status === 404 ? { error: { code: "not_found", message: "missing route" } } : { status: "unsupported", inFlight: true }, { status });
      }
      if (action === "settle" && dropSettlement) {
        dropSettlement = false;
        await (await originalFetch(url, request)).arrayBuffer();
        throw new Error("lost settlement response");
      }
    }
    return originalFetch(url, request);
  };
  service.startBatch({ ...input("transcript", cloud), items: [{ videoId: "123" }, { videoId: "124" }] });
  await service.batch.done;
  const { attemptId } = service.batch.items[0];
  const restored = new VideoAnalysis(deps);
  incompatible = true;
  restored.startBatch({ retry: true });
  await restored.batch.done;
  expect(restored.batchView().batch).toMatchObject({ status: "paused", items: [{ attemptId, billingPending: true,
    errorCode: "reconciliation_unavailable", message: expect.stringContaining("网关地址、版本") }, { status: "completed" }] });
  expect(actions).toEqual(["status"]);
  incompatible = false;
  restored.resumeBatch();
  await restored.batch.done;
  expect(restored.batch.items[0]).toMatchObject({ attemptId, status: "completed", chargedPoints: 0.5 });
  expect(transcribeAudio).toHaveBeenCalledTimes(2);
  expect((await cloudGateway.refreshAccount()).balance).toBe(19);
}, 15_000);

it("requires the measured price before a single paid job and recomputes the batch prefix when the source is longer", async ({ onTestFinished }) => {
  const mock = fixtureCloudResults;
  const transcribeAudio = vi.fn(mock.transcribeAudio);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, transcribeAudio } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 360_000 });
  const request = input("notes", { ...cloud, durationSeconds: 60 });
  expect((await service.estimateSingle("123", request)).totalPoints).toBe(1.5);
  const single = await run(service, { ...request, confirmedPoints: 1.5 });
  expect(single.job).toMatchObject({ status: "awaiting_confirmation", chargedPoints: 0 });
  expect(single.durationSeconds).toBe(360);
  expect(transcribeAudio).not.toHaveBeenCalled();
  expect(await readFile(path.join(service.directory("123"), "source.mp4"), "utf8")).toBe("fixture");
  const current = await service.estimateSingle("123", request);
  expect(current.totalPoints).toBe(9);
  expect((await run(service, request)).job.status).toBe("awaiting_confirmation");
  expect((await cloudGateway.refreshAccount()).balance).toBe(20);
  expect((await run(service, { ...request, confirmedPoints: current.totalPoints })).job.chargedPoints).toBe(9);
  expect(deps.download).toHaveBeenCalledTimes(1);

  const rows = [{ videoId: "234", durationSeconds: 60 }, { videoId: "345", durationSeconds: 360 }];
  const batchRequest = { ...request, includeSummary: true, items: rows };
  const first = await service.estimateBatch(batchRequest);
  expect(first).toMatchObject({ totalPoints: 12.5, affordableCount: 1 });
  service.startBatch({ ...batchRequest, confirmedPoints: first });
  await service.batch.done;
  expect(service.batchView().batch).toMatchObject({ status: "awaiting_confirmation", quote: { totalPoints: 20, affordableCount: 1, balance: 11 },
    items: [{ status: "awaiting_confirmation", chargedPoints: 0 }, { status: "waiting" }] });
  const restored = new VideoAnalysis(deps);
  const stale = await restored.resumeBatch(null, { ...first, count: 1 });
  expect(stale.batch.status).toBe("awaiting_confirmation");
  expect((await cloudGateway.refreshAccount()).balance).toBe(11);
  const quote = stale.batch.quote;
  await restored.resumeBatch(null, { ...quote, count: quote.affordableCount });
  await restored.batch.done;
  expect(restored.batch.items.map(item => item.status)).toEqual(["completed", "cancelled"]);
  expect((await restored.batchSummary()).chargedPoints).toBe(2);
  expect((await cloudGateway.refreshAccount()).balance).toBe(0);
});

it("keeps provider diagnostics and credential-bearing interface paths out of fresh and migrated queues", async () => {
  const { service, deps } = await setup();
  const marker = "synthetic-credential-for-redaction";
  const secretConfig = { ...config, baseUrl: `http://127.0.0.1:54321/${marker}/v1`, apiKey: marker };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: `provider echoed ${marker}` } }, { status: 401 })));
  service.startBatch({ ...input("notes", { config: secretConfig }), items: [{ videoId: "123" }] });
  await service.batch.done;
  expect(service.batch.items[0]).toMatchObject({ status: "failed", errorCode: "provider_error", message: "模型接口请求失败，请检查 AI 设置。" });
  expect((await service.view("123")).job.message).not.toContain(marker);
  expect(await readFile(service.batchFile, "utf8")).not.toContain(marker);
  const saved = JSON.parse(await readFile(service.batchFile, "utf8"));
  saved.request.config = { ...secretConfig, credentialRef: "assistant" };
  saved.items[0].message = `legacy diagnostics ${marker}`;
  await writeFile(service.batchFile, JSON.stringify(saved));
  const restored = new VideoAnalysis(deps);
  expect(await readFile(service.batchFile, "utf8")).not.toContain(marker);
  expect(() => restored.startBatch({ retry: true, credentials: { config: { ...secretConfig, baseUrl: config.baseUrl } } })).toThrow("模型不同");
  vi.stubGlobal("fetch", vi.fn(async () => answer(articleAnswer(0))));
  restored.startBatch({ retry: true, credentials: { config: secretConfig } });
  await restored.batch.done;
  expect(restored.batch.items[0].status).toBe("completed");
  expect(await readFile(service.batchFile, "utf8")).not.toContain(marker);
});

it("moves an older unresolved batch entry to a work receipt before the batch can be replaced", async ({ onTestFinished }) => {
  const mock = fixtureCloudResults;
  const transcribeAudio = vi.fn(mock.transcribeAudio);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, transcribeAudio } });
  deps.media.inspectVideo.mockResolvedValue({ hasAudio: true, durationMs: 60_000 });
  const task = cloudGateway.task.bind(cloudGateway);
  cloudGateway.task = async (id, action, signal) => {
    const result = await task(id, action, signal);
    if (action === "settle") throw new Error("settled acknowledgement lost");
    return result;
  };
  const request = input("transcript", cloud);
  service.startBatch({ ...request, items: [{ videoId: "123" }] });
  await service.batch.done;
  const batch = JSON.parse(await readFile(service.batchFile, "utf8"));
  delete batch.items[0].requestKey;
  batch.items[0].submitted = true;
  const file = path.join(service.directory("123"), "pending", "transcript-cloud.json");
  await rm(file);
  await writeFile(service.batchFile, JSON.stringify(batch));
  cloudGateway.task = task;
  const upgraded = new VideoAnalysis(deps);
  expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ batchId: batch.id, attemptId: batch.items[0].attemptId, submitted: true });
  upgraded.startBatch({ ...request, items: [{ videoId: "123" }] });
  await upgraded.batch.done;
  expect(upgraded.batch.items[0].status).toBe("completed");
  expect(upgraded.batchView().batch).toMatchObject({ chargedPoints: 0, refundedPoints: 0 });
  expect(transcribeAudio).toHaveBeenCalledOnce();
  expect((await cloudGateway.refreshAccount()).balance).toBe(19.5);
});

it.each([true, false])("cleans old temporary credentials when the official queue is broken (valid copy: %s)", async validCopy => {
  const { service, deps } = await setup();
  const marker = "synthetic-credential-for-recovery";
  const legacy = JSON.stringify({ id: "broken-queue", kind: "notes", status: "paused", items: [{ videoId: "123", status: "waiting" }],
    request: input("notes", { config: { ...config, apiKey: marker } }) });
  const broken = legacy.slice(0, -1);
  const temporary = `${service.batchFile}.12345678-abcd-4123-abcd-123456789abc.tmp`;
  await mkdir(service.root, { recursive: true });
  await writeFile(service.batchFile, broken);
  await writeFile(temporary, validCopy ? legacy : broken);
  const restored = new VideoAnalysis(deps);
  expect(await readdir(service.root)).toEqual(["batch.json"]);
  if (validCopy) {
    expect(restored.batchView().batch).toMatchObject({ id: "broken-queue", status: "paused", credentialsRequired: true });
    expect(await readFile(restored.batchFile, "utf8")).not.toContain(marker);
  } else {
    expect(restored.batchView()).toMatchObject({ batch: null, recovery: expect.stringContaining("恢复有效的 batch.json 备份") });
    expect(() => restored.startBatch({ kind: "transcript", engine: "bcut", items: [{ videoId: "123" }] })).toThrow("批次文件已损坏");
    expect(await readFile(restored.batchFile, "utf8")).toBe(broken);
  }
});

it("keeps a verified sanitized recovery copy if replacing the broken queue is blocked", async () => {
  const { service, deps } = await setup();
  const marker = "synthetic-recovery-key";
  const legacy = JSON.stringify({ id: "blocked-queue-recovery", kind: "notes", status: "paused", items: [{ videoId: "123", status: "waiting" }],
    request: input("notes", { config: { ...config, apiKey: marker } }) });
  const broken = legacy.slice(0, -1);
  const temporary = `${service.batchFile}.12345678-abcd-4123-abcd-123456789abc.tmp`;
  const sanitized = path.join(service.root, "batch.recovery.json");
  await mkdir(service.root, { recursive: true });
  await writeFile(service.batchFile, broken);
  await writeFile(temporary, legacy);
  const nativeRename = vi.mocked(renameSync).getMockImplementation();
  vi.mocked(renameSync).mockImplementation((source, dest) => {
    if (dest === service.batchFile) throw Object.assign(new Error("locked queue"), { code: "EPERM" });
    return nativeRename(source, dest);
  });
  try {
    const blocked = new VideoAnalysis(deps);
    expect(blocked.batchView()).toMatchObject({ batch: null, recovery: expect.stringContaining("batch.recovery.json") });
    expect(await readFile(service.batchFile, "utf8")).toBe(broken);
    expect(await readFile(sanitized, "utf8")).not.toContain(marker);
    await expect(readFile(temporary)).rejects.toMatchObject({ code: "ENOENT" });
  } finally { vi.mocked(renameSync).mockImplementation(nativeRename); }
  const restored = new VideoAnalysis(deps);
  expect(restored.batchView().batch).toMatchObject({ id: "blocked-queue-recovery", status: "paused", credentialsRequired: true });
  expect(await readFile(service.batchFile, "utf8")).not.toContain(marker);
  await expect(readFile(sanitized)).rejects.toMatchObject({ code: "ENOENT" });
});

it("reuses a settled frame group from a legacy queue and charges only for its remaining work", async ({ onTestFinished }) => {
  const mock = fixtureCloudResults;
  const analyze = vi.fn(mock.analyze);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished, { handlers: { ...mock, analyze } });
  const times = [0, 7_000, 14_000, 21_000, 28_000, 35_000, 42_000, 49_000, 56_000, 59_500];
  frameFixture(deps, times);
  await run(service, input("transcript", cloud));
  const firstGroup = times.slice(0, 6);
  const operationId = "legacy-work-operation";
  const batchKey = createHash("sha256").update(JSON.stringify(firstGroup)).digest("hex").slice(0, 24);
  await cloudGateway.analyze({ template: "visual-storyboard", idempotencyKey: `${operationId}-visual-${batchKey}`, durationSeconds: 60,
    range: { startMs: 0, endMs: times[6] }, frames: firstGroup.map(timeMs => ({ timeMs, mimeType: "image/jpeg", imageBase64: "ZnJhbWU=" })) });
  expect((await cloudGateway.refreshAccount()).balance).toBe(18);
  await writeFile(service.batchFile, JSON.stringify({ id: "legacy-storyboard-batch", kind: "script", status: "paused", includeSummary: false,
    items: [{ videoId: "123", status: "waiting", operationId }], request: input("script", { ...cloud, withFrames: true }) }));
  const restored = new VideoAnalysis(deps);
  restored.resumeBatch();
  await restored.batch.done;
  expect(restored.batch.items[0]).toMatchObject({ operationId, status: "completed", chargedPoints: 0.5 });
  expect((await restored.view("123")).results.find(item => item.kind === "script").entries).toHaveLength(10);
  expect(analyze.mock.calls.map(([, payload]) => payload.range.startMs)).toEqual([0, 42_000]);
  expect((await cloudGateway.refreshAccount()).balance).toBe(17.5);
});

function delayUntilAborted(signal) {
  return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

it("finds legacy Douyin OCR results after a share link refresh", async ({ onTestFinished }) => {
  const id = "1234567890123456789";
  const link = `https://www.douyin.com/note/${id}`;
  const imageUrls = Array.from({ length: 5 }, (_, index) => `https://p3.douyinpic.com/image-${index}.jpg`);
  const { service, deps, cloudGateway } = await setupCloud(onTestFinished);
  const resolveImages = vi.fn(async () => imageUrls);
  service.resolveImages = resolveImages;
  vi.stubGlobal("fetch", vi.fn(async url => {
    expect(imageUrls).toContain(url);
    return new Response(Buffer.from("jpeg"), { headers: { "content-type": "image/jpeg" } });
  }));
  const input = { kind: "ocr", engine: "cloud", platform: "douyin", sourceUrl: `${link}?utm_source=legacy` };
  await service.start(id, input);
  await service.jobs.get(id).done;
  const [first] = (await service.view(id)).results;
  expect(first.entries).toHaveLength(5);
  expect((await cloudGateway.refreshAccount()).balance).toBe(19);
  const directory = path.join(deps.directory, "video-analysis", id, "results");
  const oldKey = `ocr-cloud-${createHash("sha256").update(JSON.stringify(["douyin", input.sourceUrl])).digest("hex").slice(0, 24)}`;
  const newFile = path.join(directory, `${first.key}.json`);
  await writeFile(newFile, JSON.stringify({ ...first, key: oldKey, sourceUrl: `${link}?utm_source=legacy` }));
  await rename(newFile, path.join(directory, `${oldKey}.json`));
  const refreshed = { ...input, sourceUrl: `${link}?utm_source=share` };
  expect(await service.estimateSingle(id, refreshed)).toMatchObject({ totalPoints: 0, items: [{ skipped: true }] });
  await service.start(id, refreshed);
  await service.jobs.get(id).done;
  const current = await service.view(id);
  expect(current.job).toMatchObject({ status: "completed", chargedPoints: 0, resultKey: oldKey });
  expect(current.results).toHaveLength(1);
  expect(resolveImages).toHaveBeenCalledOnce();
  expect((await cloudGateway.refreshAccount()).balance).toBe(19);
});

it("persists a paused batch and resumes an interrupted item after collector restart", async () => {
  const { service, deps } = await setup();
  deps.transcribe.mockImplementation(({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  service.startBatch({ kind: "transcript", engine: "bcut", items: [{ videoId: "111" }, { videoId: "222" }] });
  await vi.waitFor(() => expect(deps.transcribe).toHaveBeenCalledOnce());
  await service.pauseBatch();
  expect(service.batchView().batch).toMatchObject({ status: "paused", items: [{ status: "waiting" }, { status: "waiting" }] });

  const queueFile = path.join(deps.directory, "video-analysis/batch.json");
  const saved = JSON.parse(await readFile(queueFile, "utf8"));
  saved.status = "running";
  saved.items[0].status = "running";
  await writeFile(queueFile, JSON.stringify(saved));
  deps.transcribe.mockImplementation(async () => []);
  const restarted = new VideoAnalysis(deps);
  await vi.waitFor(() => expect(restarted.batchView().batch.status).toBe("done"));
  expect(restarted.batchView().batch.items.map(item => item.status)).toEqual(["completed", "completed"]);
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
