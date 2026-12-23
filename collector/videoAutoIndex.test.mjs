import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { VideoAutoIndex, recentVideos } from "./videoAutoIndex.mjs";

const roots = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const records = [
  { id: "new", mediaType: "video", videoId: "222", title: "新视频", url: "https://www.douyin.com/video/222", occurredAt: "2026-12-02T00:00:00Z" },
  { id: "old", mediaType: "video", videoId: "111", title: "旧视频", url: "https://www.douyin.com/video/111", occurredAt: "2026-12-01T00:00:00Z" },
];

function setup(encoder) {
  const analysis = { jobs: new Map(), cachedSource: async () => null, downloadSpeech: vi.fn(async id => id + ".m4a"),
    results: vi.fn(async () => [{ kind: "transcript", entries: [{ startMs: 0, text: "原声" }] }]) };
  return {
    collector: {
      dataDirectory: roots.at(-1), videoAnalysis: analysis, knowledge: {},
      getReadPermissions: () => ({ videos: true }), assertReadPermission: () => undefined,
      visibleBrowserWorkRunning: () => false, store: { recordsRevision: 1 }, snapshot: { records: { watch_history: records } },
    }, analysis,
  };
}

it("deduplicates watch history and orders the latest watch first", () => {
  expect(recentVideos([
    ...records,
    { ...records[1], id: "duplicate", occurredAt: "2026-12-03T00:00:00Z" },
    { id: "image", mediaType: "image", videoId: "333", occurredAt: "2026-12-04T00:00:00Z" },
  ], 0).map(row => row.videoId)).toEqual(["111", "222"]);
  // 范围按最近观看取，长视频只是排到后面
  const older = { ...records[1], url: "https://www.douyin.com/video/100", occurredAt: "2026-11-01T00:00:00Z" };
  expect(recentVideos([{ ...records[0], durationSeconds: 300 }, records[1], older], 2).map(row => row.videoId)).toEqual(["111", "222"]);
});

it("downloads one track ahead while transcribing and leaves long videos for last", async () => {
  roots.push(await mkdtemp(path.join(tmpdir(), "video-auto-index-")));
  const encoder = { index: vi.fn(), close: vi.fn() };
  const { collector, analysis } = setup(encoder);
  collector.snapshot.records.watch_history = ["4", "3", "2", "1"].map(id =>
    ({ ...records[0], videoId: id, url: "https://www.douyin.com/video/" + id, durationSeconds: id === "4" ? 600 : 30 }));
  const done = new Set(), log = [];
  analysis.results.mockImplementation(async id => done.has(id) ? [{ kind: "transcript", entries: [{ startMs: 0, text: "原声" }] }] : []);
  analysis.start = (id, _request, track) => analysis.jobs.set(id, { view: { status: "completed" }, done: new Promise(resolve => setTimeout(() => {
    log.push([id, track, analysis.downloadSpeech.mock.calls.map(([videoId]) => videoId).join("")]);
    done.add(id);
    resolve();
  }, 20)) });
  const index = new VideoAutoIndex(collector, {}, encoder);
  await index.action({ action: "start", limit: 0 });
  await index.task;
  expect(log).toEqual([["3", "3.m4a", "32"], ["2", "2.m4a", "321"], ["1", "1.m4a", "3214"], ["4", "4.m4a", "3214"]]);
  expect(index.view()).toMatchObject({ status: "ready", done: 4, indexed: 4 });
});

it("pauses at once without marking videos as failed when the login is gone", async () => {
  roots.push(await mkdtemp(path.join(tmpdir(), "video-auto-index-")));
  const encoder = { index: vi.fn(), close: vi.fn() };
  const { collector, analysis } = setup(encoder);
  analysis.results.mockResolvedValue([]);
  analysis.downloadSpeech.mockRejectedValue(Object.assign(new Error("请重新登录"), { code: "browser_reconnect_required" }));
  const index = new VideoAutoIndex(collector, {}, encoder);
  await index.action({ action: "start", limit: 0 });
  await index.task;
  expect(index.view()).toMatchObject({ status: "paused", done: 0, failed: 0, message: "请重新登录" });
  expect(analysis.downloadSpeech).toHaveBeenCalledOnce();
});

it.each(["track_missing", "content_removed"])("skips consecutive %s videos without pausing or treating them as silent videos", async errorCode => {
  roots.push(await mkdtemp(path.join(tmpdir(), "video-auto-index-")));
  const encoder = { index: vi.fn(), close: vi.fn() };
  const { collector, analysis } = setup(encoder);
  collector.snapshot.records.watch_history = ["4", "3", "2", "1"].map(id =>
    ({ ...records[0], videoId: id, url: "https://www.douyin.com/video/" + id }));
  analysis.results.mockImplementation(async id => id > "1" ? [] : [{ kind: "transcript", entries: [{ startMs: 0, text: "原声" }] }]);
  analysis.downloadSpeech.mockRejectedValue(Object.assign(new Error("没有音轨"), { code: errorCode }));
  const index = new VideoAutoIndex(collector, {}, encoder);
  await index.action({ action: "start", limit: 0 });
  await index.task;
  expect(index.view()).toMatchObject({ status: "ready", done: 4, skipped: 3, indexed: 1, empty: 0, failed: 0 });
  expect(encoder.index).toHaveBeenCalledOnce();
});

it("pauses after three new failures in a row but gets past them on resume", async () => {
  roots.push(await mkdtemp(path.join(tmpdir(), "video-auto-index-")));
  const encoder = { index: vi.fn(), close: vi.fn() };
  const { collector, analysis } = setup(encoder);
  collector.snapshot.records.watch_history = ["6", "5", "4", "3", "2", "1"].map(id =>
    ({ ...records[0], videoId: id, url: "https://www.douyin.com/video/" + id }));
  analysis.results.mockImplementation(async id => id > "3" ? [] : [{ kind: "transcript", entries: [{ startMs: 0, text: "原声" }] }]);
  analysis.start = id => analysis.jobs.set(id, { done: Promise.resolve(), view: { status: "failed", errorCode: "content_unavailable" } });
  const index = new VideoAutoIndex(collector, {}, encoder);
  await index.action({ action: "start", limit: 0 });
  await index.task;
  expect(index.view()).toMatchObject({ status: "paused", done: 2, failed: 2 });
  await index.action({ action: "resume" });
  await index.task;
  expect(index.view()).toMatchObject({ status: "ready", done: 6, indexed: 3, failed: 3 });
});

it("saves completed work when paused and skips it after resume", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "video-auto-index-"));
  roots.push(root);
  let calls = 0;
  let block;
  let release;
  const encoder = {
    index: vi.fn(async (_texts, signal) => {
      calls++;
      if (calls === 2) await new Promise((resolve, reject) => {
        release = resolve;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }), close: vi.fn(async () => undefined),
  };
  const { collector } = setup(encoder);
  const index = new VideoAutoIndex(collector, {}, encoder);
  await index.action({ action: "start", limit: 0 });
  await vi.waitFor(() => expect(calls).toBe(2));
  await index.action({ action: "pause" });
  expect(index.view()).toMatchObject({ status: "paused", done: 1, indexed: 1, total: 2 });
  const saved = JSON.parse(await readFile(path.join(root, "knowledge", "auto-index.json"), "utf8"));
  expect(saved.finished).toEqual([["222", "indexed"]]);
  release?.();
  await index.action({ action: "resume" });
  await index.task;
  expect(calls).toBe(3);
  expect(index.view()).toMatchObject({ status: "ready", done: 2, indexed: 2 });
});
