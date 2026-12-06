import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const spawns = [];
vi.mock("node:child_process", () => ({
  spawn: vi.fn((command, args) => {
    spawns.push({ command, args });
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
  }),
}));

import { extractFrames } from "./videoAnalysisMedia.mjs";

const roots = [];
afterEach(async () => {
  spawns.length = 0;
  await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

it("scales extracted keyframes to long edge <= 960 with JPEG quality 4", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "media-scale-"));
  roots.push(dir);
  const frames = await extractFrames(path.join(dir, "source.mp4"), path.join(dir, "frames"), undefined, { durationMs: 2000, hasAudio: false });
  expect(frames.map(f => f.timeMs)).toEqual([0, 1500]);
  expect(spawns).toHaveLength(1);
  const { args } = spawns[0];
  const vf = args[args.indexOf("-vf") + 1];
  expect(vf).toContain("scale='if(gt(iw,ih),min(960,iw),-2)':'if(gt(iw,ih),-2,min(960,ih))'");
  expect(vf).toMatch(/select=.*,scale=.*,showinfo/u);
  expect(args[args.indexOf("-q:v") + 1]).toBe("4");
});
