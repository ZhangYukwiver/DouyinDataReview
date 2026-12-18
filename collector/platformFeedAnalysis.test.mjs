import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { platformFeedAnalysis } from "./platformFeedAnalysis.mjs";

const dirs = [];
afterEach(async () => { while (dirs.length) await rm(dirs.pop(), { recursive: true, force: true }); });
it("isolates cached sources per platform and account and returns results without starting an analysis", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "feed-analysis-"));
  dirs.push(root);
  const routes = platformFeedAnalysis({ activeDirectory: (platform, id) => path.join(root, platform, id) });
  async function request(platform, id, account, method, source, data = "", headers = {}) {
    const url = new URL(`http://localhost/v1/platform-video-analysis/${platform}/${id}${source ? "/source" : ""}?account=${account}`);
    const stream = Object.assign(Readable.from(data ? [Buffer.from(data)] : []), { method, headers });
    let result;
    await routes.handle({
      request: stream,
      url,
      sendJson: (_res, status, body) => { result = { status, body }; },
      readJsonBody: async () => JSON.parse(data),
    });
    return result;
  }
  const id = "BV1Mon76DE2K";
  expect((await request("bilibili", id, "one", "POST", true, "media")).status).toBe(200);
  expect(await readFile(path.join(root, "bilibili/one/video-analysis", id, "source.mp4"), "utf8")).toBe("media");
  expect((await request("bilibili", id, "one", "GET", true)).body.present).toBe(true);
  expect((await request("bilibili", id, "two", "GET", true)).body).toEqual({ present: false, canResolveSource: false });
  expect((await request("kuaishou", id, "one", "GET", true)).body.present).toBe(false);
  expect((await request("kuaishou", "ks1", "one", "GET", false)).body).toEqual({ results: [], job: null });
  expect((await request("bilibili", "invalid", "one", "GET", false)).status).toBe(400);
  expect((await request("bilibili", id, "two", "POST", true, JSON.stringify({ streamKey: "s1" }), { "content-type": "application/json" })).status).toBe(415);
  await routes.stop();
});

it("resolves source on collector side for JSON /source requests and allows direct bilibili start", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "feed-analysis-resolve-"));
  dirs.push(root);
  const resolveSource = vi.fn(async ({ destination }) => {
    await writeFile(destination, "resolved-mp4");
  });
  const routes = platformFeedAnalysis({
    activeDirectory: (platform, id) => path.join(root, platform, id),
    resolveSource,
  });
  async function request(platform, id, account, method, source, bodyText = "", headers = {}) {
    const url = new URL(`http://localhost/v1/platform-video-analysis/${platform}/${id}${source ? "/source" : ""}?account=${account}`);
    const stream = Object.assign(Readable.from(bodyText ? [Buffer.from(bodyText)] : []), { method, headers });
    let result;
    await routes.handle({
      request: stream,
      url,
      sendJson: (_res, status, body) => { result = { status, body }; },
      readJsonBody: async () => JSON.parse(bodyText),
    });
    return result;
  }
  const bvid = "BV1Mon76DE2K";
  expect((await request("bilibili", bvid, "one", "GET", true)).body).toEqual({ present: false, canResolveSource: true });
  const res = await request("bilibili", bvid, "one", "POST", true, JSON.stringify({ streamKey: "k1" }), { "content-type": "application/json" });
  expect(res).toEqual({ status: 200, body: { present: true } });
  expect(resolveSource).toHaveBeenCalledWith(expect.objectContaining({ platform: "bilibili", id: bvid, accountId: "one", streamKey: "k1" }));
  expect(await readFile(path.join(root, "bilibili/one/video-analysis", bvid, "source.mp4"), "utf8")).toBe("resolved-mp4");

  const startBili = await request("bilibili", "BV1abCDefGHi", "one", "POST", false, JSON.stringify({ kind: "transcript", engine: "bcut" }), { "content-type": "application/json" });
  expect(startBili.status).toBe(202);
  const startKs = await request("kuaishou", "ks1", "one", "POST", false, JSON.stringify({ kind: "transcript", engine: "bcut" }), { "content-type": "application/json" });
  expect(startKs.status).toBe(409);
  await routes.stop();
});
