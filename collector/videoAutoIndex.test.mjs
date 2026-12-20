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
  const analysis = { jobs: new Map(), results: vi.fn(async () => [{ kind: "transcript", entries: [{ startMs: 0, text: "原声" }] }]) };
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
