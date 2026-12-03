import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { platformFeedAnalysis } from "./platformFeedAnalysis.mjs";
import { CloudGatewayClient } from "./cloudGateway.mjs";
import { openCloudGatewayFixture } from "./fixtures/cloudGateway.mjs";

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

it("runs cloud ASR through the Bilibili and Kuaishou executor routes", async ({ onTestFinished }) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "feed-cloud-analysis-"));
  dirs.push(root);
  const gateway = await openCloudGatewayFixture();
  onTestFinished(() => gateway.close());
  const cloudGateway = new CloudGatewayClient({ dataDirectory: root, baseUrl: gateway.baseUrl });
  const activeDirectory = platform => path.join(root, platform);
  const routes = platformFeedAnalysis({ activeDirectory, cloudGateway });
  onTestFinished(() => routes.stop());
  const input = { kind: "transcript", engine: "cloud" };
  for (const [platform, id] of [["bilibili", "BV1Mon76DE2K"], ["kuaishou", "ks1"]]) {
    const directory = path.join(activeDirectory(platform), "video-analysis", id);
    await mkdir(directory, { recursive: true });
    await Promise.all(Object.entries({ "source.mp4": "fixture", "audio.mp3": "fixture", "audio.json": '{"silent":false}',
      "media.json": '{"hasAudio":true,"durationMs":60000}' }).map(([file, content]) => writeFile(path.join(directory, file), content)));
    async function request(method, suffix = "") {
      const url = new URL(`http://localhost/v1/platform-video-analysis/${platform}/${id}${suffix}`);
      let result;
      await routes.handle({ request: { method }, url, readJsonBody: async () => input,
        sendJson: (_response, status, body) => { result = { status, body }; } });
      return result;
    }
    expect(await request("POST", "/estimate")).toMatchObject({ status: 200, body: { totalPoints: 0.5 } });
    expect((await request("POST")).status).toBe(202);
    await vi.waitFor(async () => expect((await request("GET")).body.job).toMatchObject({ status: "completed", chargedPoints: 0.5 }));
  }
  expect((await cloudGateway.refreshAccount()).balance).toBe(19);
});
