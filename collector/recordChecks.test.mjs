import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { RecordChecks, detailState } from "./recordChecks.mjs";

const roots = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const ok = (id) => ({ aweme_detail: { aweme_id: id } });
const gone = (filter_reason) => ({ aweme_detail: null, filter_detail: { filter_reason } });
const fail = (code, message = code) => Object.assign(new Error(message), { code });
const row = (id) => ({ id: `r${id}`, videoId: id, mediaType: "video", url: `https://www.douyin.com/video/${id}` });

async function setup(ids, answer) {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), "record-checks-"));
  roots.push(dataDirectory);
  const request = vi.fn(async (_path, { query }) => answer(query.aweme_id));
  const collector = { dataDirectory, syncPromise: null, assertReadPermission: vi.fn(), yieldToForeground: async () => {}, visibleBrowserWorkRunning: () => false,
    ensureDirectApi: async () => ({ request }), snapshot: { records: { liked_videos: ids.map(row), favorite_videos: [row(ids[0])] } } };
  const asked = () => request.mock.calls.map(([, { query }]) => query.aweme_id);
  return { collector, asked, checks: new RecordChecks(collector, { interval: 0 }) };
}
const run = async (checks, action = "start", type = "liked_videos") => { await checks.action({ action, type }); await checks.task; return checks.view(); };

it("only trusts an explicit reason about the work itself", () => {
  expect(detailState(ok("10001"), "10001")).toBe("ok");
  expect(detailState(gone("status_deleted"), "10001")).toBe("deleted");
  expect(detailState(gone("status_self_see"), "10001")).toBe("hidden");
  for (const payload of [gone(""), {}, null, ok("99999")]) expect(detailState(payload, "10001")).toBe("unknown");
});

it("keeps results across restarts, shares them between lists and only asks for what is left", async () => {
  const { collector, checks, asked } = await setup(["10001", "10002", "10003"], (id) => id === "10002" ? gone("status_deleted") : ok(id));
  collector.snapshot.records.liked_videos.push(row("10001"), { ...row("10009"), mediaType: "live" });
  expect(await run(checks)).toMatchObject({ running: false, message: "", removed: { 10002: "deleted" }, lists: { liked_videos: { total: 3, done: 3 }, favorite_videos: { total: 1, done: 1 } } });
  const reopened = new RecordChecks(collector, { interval: 0 });
  await reopened.restore();
  collector.snapshot.records.liked_videos.push(row("10004"));
  await run(reopened);
  expect(asked()).toEqual(["10001", "10002", "10003", "10004"]);
});

it("rechecks from scratch but keeps old marks until the new answer arrives", async () => {
  let back = false;
  const { checks, asked } = await setup(["10001"], (id) => back ? ok(id) : gone("status_self_see"));
  await run(checks);
  await new Promise((resolve) => setTimeout(resolve, 5));
  back = true;
  const view = await checks.action({ action: "recheck", type: "liked_videos" });
  expect(view).toMatchObject({ running: true, removed: { 10001: "hidden" }, lists: { liked_videos: { done: 0 } } });
  await checks.task;
  expect(checks.view().removed).toEqual({});
  expect(asked()).toHaveLength(2);
});

it("stops at once on login or rate limits, marks nothing, and does not get stuck on that work", async () => {
  let limited = true;
  const { checks, asked } = await setup(["10001", "10002"], (id) => { if (limited) throw fail("rate_limited", "触发限流"); return ok(id); });
  expect(await run(checks)).toMatchObject({ running: false, message: "触发限流", removed: {}, lists: { liked_videos: { done: 0 } } });
  limited = false;
  await run(checks);
  expect(asked()).toEqual(["10001", "10002", "10001"]);
});

it("skips a stray network error but stops after three in a row", async () => {
  const ids = ["10001", "10002", "10003", "10004", "10005"];
  const stray = await setup(ids, (id) => { if (id === "10002") throw fail("request_failed"); return ok(id); });
  expect((await run(stray.checks)).lists.liked_videos.done).toBe(4);
  const down = await setup(ids, () => { throw fail("request_failed", "网络不通"); });
  expect(await run(down.checks)).toMatchObject({ message: "网络不通", lists: { liked_videos: { done: 0 } } });
  expect(down.asked()).toHaveLength(3);
});

it("pauses when Douyin keeps answering without a reason, never marks those, and moves on when resumed", async () => {
  const { checks, asked } = await setup(["10001", "10002", "10003", "10004", "10005", "10006"], () => gone(""));
  const view = await run(checks);
  expect(view.message).toContain("连续 5 条");
  expect(view.removed).toEqual({});
  await run(checks);
  expect(asked()).toHaveLength(6);
});

it("pauses mid-run, refuses a second run and rejects unknown lists", async () => {
  const { collector, checks } = await setup(["10001", "10002"], ok);
  checks.interval = 60_000;
  await checks.action({ action: "start", type: "liked_videos" });
  await expect(checks.action({ action: "start", type: "favorite_videos" })).rejects.toMatchObject({ code: "check_busy" });
  await vi.waitFor(() => expect(checks.view().lists.liked_videos.done).toBe(1));
  expect(await checks.action({ action: "pause" })).toMatchObject({ running: false, message: "", lists: { liked_videos: { done: 1 } } });
  await expect(checks.action({ action: "start", type: "watch_history" })).rejects.toMatchObject({ status: 400 });
  collector.assertReadPermission.mockImplementation(() => { throw fail("videos_read_disabled"); });
  await expect(checks.action({ action: "start", type: "liked_videos" })).rejects.toMatchObject({ code: "videos_read_disabled" });
});

it("starts empty when the saved file is damaged", async () => {
  const { collector, checks } = await setup(["10001"], ok);
  await writeFile(path.join(collector.dataDirectory, "record-checks.json"), "{oops");
  await checks.restore();
  expect(checks.view()).toMatchObject({ running: false, removed: {} });
});
