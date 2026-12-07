import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { expect, it, vi } from "vitest";
import { ClientBundleExport, exportClientBundle } from "./clientBundle.mjs";
import * as media from "./videoAnalysisMedia.mjs";
import { saveClientBundle } from "../desktop/videoDownloads.mjs";

const source = fileURLToPath(new URL("./fixtures/video-analysis/cut-and-tone.mp4", import.meta.url));

function mockBundleMedia(durationSeconds, onTestFinished) {
  onTestFinished(() => { vi.restoreAllMocks(); });
  vi.spyOn(media, "inspectBundleSource").mockResolvedValue({
    hasAudio: true, hasVideo: true, durationSeconds, durationMs: durationSeconds * 1000,
  });
  vi.spyOn(media, "extractBundleAudio").mockImplementation(async (_source, directory) => {
    const file = path.join(directory, "audio.m4a");
    await writeFile(file, "test audio");
    return { file, durationSeconds };
  });
  vi.spyOn(media, "extractFrameAt").mockImplementation(async (_source, file, timeMs) => {
    const frame = Buffer.from([0xff, 0xd8, 0, 0, 0, 0, 0xff, 0xd9]);
    frame.writeUInt32BE(timeMs, 2);
    await writeFile(file, frame);
  });
}

it("exports cached video through the v1 pack writer while skipping other entries", async ({ onTestFinished }) => {
  const root = await mkdtemp(path.join(tmpdir(), "ddr-bundle-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  mockBundleMedia(2, onTestFinished);
  const resolveSource = vi.fn(async () => source);
  const signal = new AbortController().signal;
  const save = (file, name, activeSignal) => saveClientBundle(root, file, name, activeSignal);
  const onProgress = vi.fn();
  const items = [{ videoId: "11", title: "测试图文", mediaType: "image" }, { videoId: "22", title: "测试视频" },
    { videoId: "22", title: "重复作品" }, { title: "缺少编号" }];
  const { saved, rows } = await exportClientBundle(items, { resolveSource, save, signal, onProgress });
  expect(resolveSource).toHaveBeenCalledTimes(1);
  expect(rows.map(({ state, message }) => [state, message])).toEqual([
    ["skipped", "图文作品"], ["prepared", undefined], ["skipped", "重复作品"], ["skipped", "缺少有效作品编号"],
  ]);
  expect(onProgress).toHaveBeenCalledWith(1, { state: "prepared", message: undefined, frameCount: 2 });
  expect(saved).toMatchObject({ itemCount: 1, fileName: expect.stringMatching(/\.ddrpack\.zip$/u) });
  const files = unzipSync(await readFile(saved.filePath));
  const manifest = JSON.parse(Buffer.from(files["manifest.json"]).toString("utf8"));
  expect(manifest).toMatchObject({ schemaVersion: 1, exportedFrom: "DouyinDataReview-OSS", items: [
    { id: "item_02", type: "video", title: "测试视频", durationSec: 2, originalBytes: expect.any(Number),
      audioPath: expect.stringMatching(/^items\/item_02\/audio\.(m4a|mp3)$/u) },
  ] });
  const [{ audioPath, keyframes }] = manifest.items;
  expect(keyframes).toEqual([
    { path: "items/item_02/kf_0001.jpg", timeMs: 0 }, { path: "items/item_02/kf_0002.jpg", timeMs: 1000 },
  ]);
  expect(Object.keys(files).sort()).toEqual(["manifest.json", audioPath, ...keyframes.map(frame => frame.path)].sort());
  expect(await readdir(root)).toEqual([saved.fileName]);

  const onlySkipped = await exportClientBundle(items.slice(0, 1), { resolveSource, save, signal });
  expect(onlySkipped.saved).toBeNull();
  expect(await readdir(root)).toEqual([saved.fileName]);
  await expect(exportClientBundle(Array(41).fill(items[1]), { resolveSource, save, signal })).rejects.toMatchObject({ code: "bundle_item_count" });
});

it("writes the same normalized selection shown by the export job", async ({ onTestFinished }) => {
  const root = await mkdtemp(path.join(tmpdir(), "ddr-bundle-job-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  mockBundleMedia(2, onTestFinished);
  const videoId = vi.fn().mockReturnValueOnce("22").mockReturnValue("99");
  const resolveSource = vi.fn(async () => source);
  const exporter = new ClientBundleExport(() => ({ resolveSource, save: (file, name, signal) => saveClientBundle(root, file, name, signal) }));
  const view = exporter.start([{ get videoId() { return videoId(); }, title: " 测试  视频 " }, { videoId: "22" }], "default");
  expect(view.rows).toEqual([{ title: "测试 视频", state: "waiting" }, { title: "作品 2", state: "skipped", message: "重复作品" }]);
  await exporter.job.done;
  expect(videoId).toHaveBeenCalledTimes(1);
  expect(resolveSource).toHaveBeenCalledExactlyOnceWith("22", expect.any(AbortSignal));
  expect(view).toMatchObject({ status: "done", saved: { itemCount: 1 } });
  expect(view.rows).toMatchObject([{ state: "prepared", frameCount: 2 }, { state: "skipped", message: "重复作品" }]);
});

it("retains forty audio tracks and reserves a ZIP entry for the manifest", async ({ onTestFinished }) => {
  const root = await mkdtemp(path.join(tmpdir(), "ddr-bundle-limit-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  mockBundleMedia(60, onTestFinished);

  const selected = Array.from({ length: 40 }, (_, index) => ({ videoId: String(index + 1), title: `作品 ${index + 1}` }));
  const { saved, rows } = await exportClientBundle(selected, { resolveSource: async () => source, signal: new AbortController().signal,
    save: (file, name, signal) => saveClientBundle(root, file, name, signal) });
  expect(saved.itemCount).toBe(40);
  const files = unzipSync(await readFile(saved.filePath));
  expect(Object.keys(files)).toHaveLength(520);
  const { items } = JSON.parse(Buffer.from(files["manifest.json"]).toString("utf8"));
  expect(items.map(item => item.title)).toEqual(selected.map(item => item.title));
  const references = ["manifest.json"];
  for (const [index, item] of items.entries()) {
    const count = index === 39 ? 11 : 12;
    expect(rows[index]).toMatchObject({ state: "prepared", frameCount: count });
    expect(item.audioPath).toBe(`items/${item.id}/audio.m4a`);
    expect(item.keyframes.map(frame => frame.timeMs)).toEqual(Array.from({ length: count }, (_, frame) => frame * 5000));
    references.push(item.audioPath, ...item.keyframes.map(frame => frame.path));
  }
  expect(Object.keys(files).sort()).toEqual(references.sort());
});

it("publishes only complete copies and preserves previous files when cancelled", async ({ onTestFinished }) => {
  const root = await mkdtemp(path.join(tmpdir(), "ddr-bundle-save-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, "out");
  const source = path.join(root, "fixture.zip");
  const name = "fixture.ddrpack.zip";
  await mkdir(target);
  await writeFile(source, "fixture bytes");
  const signal = new AbortController().signal;
  const [first, second] = await Promise.all([saveClientBundle(target, source, name, signal), saveClientBundle(target, source, name, signal)]);
  expect(first).not.toBe(second);
  expect(await readFile(first, "utf8")).toBe("fixture bytes");
  expect(await readFile(second, "utf8")).toBe("fixture bytes");
  await expect(saveClientBundle(target, source, name, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect((await readdir(target)).sort()).toEqual([path.basename(first), path.basename(second)].sort());
});
