import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it } from "vitest";
import { platformFeedAnalysis } from "./platformFeedAnalysis.mjs";

const dirs = [];
afterEach(async () => { while (dirs.length) await rm(dirs.pop(), { recursive: true, force: true }); });
it("isolates cached sources per platform and account and returns results without starting an analysis", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "feed-analysis-"));
  dirs.push(root);
  const routes = platformFeedAnalysis({ activeDirectory: (platform, id) => path.join(root, platform, id) });
  async function request(platform, id, account, method, source, data = "") {
    const url = new URL(`http://localhost/v1/platform-video-analysis/${platform}/${id}${source ? "/source" : ""}?account=${account}`);
    const stream = Object.assign(Readable.from(Buffer.from(data)), { method, headers: {} });
    let result;
    await routes.handle({ request: stream, url, sendJson: (_res, status, body) => { result = { status, body }; } });
    return result;
  }
  const id = "BV1Mon76DE2K";
  expect((await request("bilibili", id, "one", "POST", true, "media")).status).toBe(200);
  expect(await readFile(path.join(root, "bilibili/one/video-analysis", id, "source.mp4"), "utf8")).toBe("media");
  expect((await request("bilibili", id, "one", "GET", true)).body.present).toBe(true);
  expect((await request("bilibili", id, "two", "GET", true)).body.present).toBe(false);
  expect((await request("kuaishou", id, "one", "GET", true)).body.present).toBe(false);
  expect((await request("kuaishou", "ks1", "one", "GET", false)).body).toEqual({ results: [], job: null });
  expect((await request("bilibili", "invalid", "one", "GET", false)).status).toBe(400);
  await routes.stop();
});
