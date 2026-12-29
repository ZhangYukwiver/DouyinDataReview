import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { MIN_FREE_BYTES, OriginalBackup } from "./originalBackup.mjs";
import { VideoDownloadError } from "./videoDownloader.mjs";

const roots = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const fail = (code, message = code) => Object.assign(new Error(message), { code });
const [A, B, C, D, E] = ["10001", "10002", "10003", "10004", "10005"];

async function setup(answer = () => {}, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "original-backup-"));
  roots.push(root);
  const directory = path.join(root, "抖音视频", "原片备份");
  const collector = { dataDirectory: root, syncPromise: null, assertReadPermission: vi.fn(), yieldToForeground: async () => {},
    visibleBrowserWorkRunning: () => false, ensureDirectApi: async () => ({}) };
  const asked = [];
  const download = async ({ sourceUrl, outputDirectory, signal, onProgress }) => {
    const id = sourceUrl.split("/").at(-1);
    asked.push(id);
    const fileName = await answer(id, signal, onProgress) ?? `标题-${id}.mp4`;
    const filePath = path.join(outputDirectory, fileName);
    await writeFile(filePath, "video");
    return { filePath, fileName, bytes: 5 };
  };
  const open = () => new OriginalBackup(collector, { directory: () => directory, interval: 0, download, free: async () => MIN_FREE_BYTES * 2, ...options });
  return { root, directory, collector, asked, open, backup: open() };
}
const run = async (backup, body) => { await backup.action(body); await backup.task; return backup.view(); };

it("saves each chosen video once and offers the local file for playback", async () => {
  const { backup, asked, directory } = await setup();
  expect(await backup.source(A)).toBeNull();
  expect(await run(backup, { action: "add", ids: [A, B, A] })).toMatchObject({ running: false, paused: false, message: "", queue: [], files: { [A]: 5, [B]: 5 }, directory });
  await run(backup, { action: "add", ids: [A, C] });
  expect(asked).toEqual([A, B, C]);
  expect(await backup.source(A)).toBe(path.join(directory, `标题-${A}.mp4`));
  expect(await backup.source("../../etc")).toBeNull();
});

it("follows what is really on disk: moved files lose the mark, returning files get it back", async () => {
  const { root, backup, directory } = await setup();
  await run(backup, { action: "add", ids: [A] });
  const file = path.join(directory, `标题-${A}.mp4`);
  await rename(file, path.join(root, "away.mp4"));
  expect(await backup.source(A)).toBeNull();
  expect((await backup.view()).files).toEqual({});
  await rename(path.join(root, "away.mp4"), file);
  expect(await backup.source(A)).toBe(file);
});

it("does not adopt or remove unrelated files or replacements, including after a restart", async () => {
  const { backup, directory, open } = await setup();
  await mkdir(directory, { recursive: true });
  const unrelated = path.join(directory, `旧的-${A}.mp4`);
  await writeFile(unrelated, "x");
  await run(backup, { action: "add", ids: [B] });
  const next = open();
  await next.restore();
  expect((await next.view()).files).toEqual({ [B]: 5 });
  const file = await next.source(B);
  await rename(file, file + ".old");
  await writeFile(file, "other");
  await next.action({ action: "remove", ids: [A, B] });
  expect((await next.view()).files).toEqual({});
  expect(await readFile(unrelated, "utf8")).toBe("x");
  expect(await readFile(file, "utf8")).toBe("other");
});

it("keeps old backups after the download location changes", async () => {
  const { root, backup } = await setup();
  await run(backup, { action: "add", ids: [A] });
  backup.directory = () => path.join(root, "新位置");
  expect((await run(backup, { action: "add", ids: [B] })).files).toEqual({ [A]: 5, [B]: 5 });
});

it("resumes the queue by itself after a restart, but stays paused if the user paused", async () => {
  let hold = true;
  const { backup, open, asked, directory } = await setup((id, signal) => id === B && hold
    ? new Promise((_, reject) => signal.addEventListener("abort", () => reject(new VideoDownloadError("download_aborted", "取消")))) : undefined);
  await backup.action({ action: "add", ids: [A, B, C] });
  await vi.waitFor(() => expect(asked).toEqual([A, B]));
  const part = pid => `.backup-${pid}-12345678-1234-1234-1234-123456789abc.part`;
  const busy = part(process.pid);
  await writeFile(path.join(directory, part(99999999)), "half");
  await writeFile(path.join(directory, busy), "half");
  await writeFile(path.join(directory, `别人的.part`), "x");
  await backup.suspend();
  hold = false;
  const reopened = open();
  await reopened.restore();
  await reopened.task;
  expect(asked).toEqual([A, B, B, C]);
  expect((await readdir(directory)).sort()).toEqual([busy, `别人的.part`, `标题-${A}.mp4`, `标题-${B}.mp4`, `标题-${C}.mp4`].sort());

  hold = true;
  await rm(path.join(directory, `标题-${B}.mp4`));
  await reopened.action({ action: "add", ids: [B] });
  expect(await reopened.action({ action: "pause" })).toMatchObject({ running: false, paused: true, queue: [expect.any(String)] });
  const third = open();
  await third.restore();
  expect(third.task).toBeNull();
  hold = false;
  expect(await run(third, { action: "resume" })).toMatchObject({ queue: [], files: { [B]: 5 } });
});

it("skips works that are gone or not videos and says why, without counting them as errors", async () => {
  const { backup, directory, asked } = await setup((id) => {
    if (id === B) throw new VideoDownloadError("not_video", "这是图文作品。");
    if (id !== E) throw new VideoDownloadError("content_removed", "作品已删除或不可见。");
  });
  const view = await run(backup, { action: "add", ids: [A, B, C, D, E] });
  expect(view).toMatchObject({ paused: false, message: "", queue: [], files: { [E]: 5 } });
  expect(view.failed).toMatchObject({ [A]: { reason: "作品已删除或不可见。", settled: true }, [B]: { reason: expect.stringContaining("图文"), settled: true } });
  await run(backup, { action: "retry" });
  expect(asked).toEqual([A, B, C, D, E]);
  expect(await readdir(directory)).toEqual([`标题-${E}.mp4`]);
});

it("stops after three failures in a row, then continues past them and can retry them", async () => {
  let down = true;
  const { backup, asked } = await setup(() => { if (down) throw new VideoDownloadError("media_download_failed", "网络不通"); });
  const view = await run(backup, { action: "add", ids: [A, B, C, D] });
  expect(view).toMatchObject({ paused: true, queue: [expect.any(String)], message: expect.stringContaining("网络不通") });
  down = false;
  await run(backup, { action: "resume" });
  expect(asked).toEqual([A, B, C, D]);
  expect(Object.keys((await run(backup, { action: "retry" })).files)).toHaveLength(4);
});

it("stops at once on login or rate limits and keeps that work queued", async () => {
  let limited = true;
  const { backup, asked } = await setup(() => { if (limited) throw fail("rate_limited", "触发限流"); });
  expect(await run(backup, { action: "add", ids: [A, B] })).toMatchObject({ paused: true, message: "触发限流", queue: [A, B], failed: {} });
  limited = false;
  await run(backup, { action: "resume" });
  expect(asked).toEqual([A, A, B]);
});

it("stops before the disk fills up", async () => {
  const { backup, asked } = await setup(undefined, { free: async () => MIN_FREE_BYTES - 1 });
  expect(await run(backup, { action: "add", ids: [A] })).toMatchObject({ paused: true, queue: [expect.any(String)], message: expect.stringContaining("磁盘只剩") });
  expect(asked).toEqual([]);
});

it("explains an unwritable folder instead of showing a system error", async () => {
  const { root, backup } = await setup();
  await writeFile(path.join(root, "抖音视频"), "not a folder");
  expect((await run(backup, { action: "add", ids: [A] })).message).toContain("备份文件夹写不进去");
});

it("deletes only the chosen backups and rejects malformed ids", async () => {
  const { backup, directory } = await setup();
  await run(backup, { action: "add", ids: [A, B] });
  await writeFile(path.join(directory, "我自己的.mp4"), "mine");
  expect((await backup.action({ action: "remove", ids: [A, C] })).files).toEqual({ [B]: 5 });
  expect((await readdir(directory)).sort()).toEqual([`标题-${B}.mp4`, "我自己的.mp4"].sort());
  for (const ids of [undefined, [], ["../x"], [10001]]) await expect(backup.action({ action: "remove", ids })).rejects.toMatchObject({ code: "invalid_request" });
});

it("cancels what is left without deleting finished backups", async () => {
  const { backup } = await setup((id) => { if (id === B) throw fail("rate_limited"); });
  await run(backup, { action: "add", ids: [A, B, C] });
  expect(await backup.action({ action: "cancel" })).toMatchObject({ running: false, paused: false, queue: [], message: "", files: { [A]: 5 } });
});

it("starts fresh when its progress file is damaged", async () => {
  const { root, backup } = await setup();
  await writeFile(path.join(root, "original-backups.json"), "{oops");
  await backup.restore();
  expect(await backup.view()).toMatchObject({ running: false, queue: [], message: expect.stringContaining("读不出来") });
});

it("restores a paused queue without a directory list and never claims legacy shared files", async () => {
  const { backup, open, directory } = await setup();
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `旧的-${A}.mp4`), "video");
  for (const directories of [undefined, [directory]]) {
    await writeFile(backup.file, JSON.stringify({ directories, queue: [B], paused: true, failed: [] }));
    const restored = open();
    await restored.restore();
    expect(await restored.view()).toMatchObject({ files: {}, paused: true, queue: [B] });
    expect(await restored.source(A)).toBeNull();
  }
});

it("queues additions without resuming a manual pause", async () => {
  const { backup, asked } = await setup();
  await backup.action({ action: "pause" });
  expect(await backup.action({ action: "add", ids: [A, B] })).toMatchObject({ paused: true, running: false, queue: [A, B] });
  expect(asked).toEqual([]);
  await run(backup, { action: "resume" });
  expect(asked).toEqual([A, B]);
});

it("orders an add behind an in-flight cancellation from another window", async () => {
  const { backup, asked } = await setup((id, signal) => id === A ? new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }) : undefined);
  await backup.action({ action: "add", ids: [A, B] });
  await vi.waitFor(() => expect(asked).toEqual([A]));
  await Promise.all([backup.action({ action: "cancel" }), backup.action({ action: "add", ids: [C] })]);
  await backup.task;
  expect(asked).toEqual([A, C]);
  expect((await backup.view()).files).toEqual({ [C]: 5 });
});

it("uses the new directory for the next queued video and keeps the first one playable", async () => {
  const { backup, root, directory } = await setup(id => {
    if (id === A) backup.directory = () => path.join(root, "新位置");
  });
  await run(backup, { action: "add", ids: [A, B] });
  expect(path.dirname(await backup.source(A))).toBe(directory);
  expect(path.dirname(await backup.source(B))).toBe(path.join(root, "新位置"));
});

it("reports an unreadable directory instead of silently showing an empty library", async () => {
  const { backup, directory } = await setup();
  await run(backup, { action: "add", ids: [A] });
  await rename(directory, directory + "-moved");
  expect((await backup.view()).message).toContain("无法读取");
  await writeFile(directory, "not a folder");
  expect((await backup.view()).message).toContain("无法读取");
  await rm(directory);
  await rename(directory + "-moved", directory);
  expect(await backup.view()).toMatchObject({ message: "", files: { [A]: 5 } });
});
