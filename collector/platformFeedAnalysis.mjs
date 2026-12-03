import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { VideoAnalysis } from "./videoAnalysis.mjs";

const formats = {
  bilibili: { validId: /^BV[0-9A-Za-z]{10}$/u, sourceUrl: id => "https://www.bilibili.com/video/" + id },
  kuaishou: { validId: /^[a-zA-Z0-9_-]{1,80}$/u, sourceUrl: id => "https://www.kuaishou.com/short-video/" + id },
};
const limit = 512 * 1024 * 1024;
const fail = (status, message) => Object.assign(new Error(message), { status });

async function receiveVideo(request, destination) {
  if (Number(request.headers["content-length"]) > limit) throw fail(413, "视频超过 512 MB。");
  const temp = destination + "." + randomUUID() + ".tmp";
  let received = 0;
  await mkdir(path.dirname(destination), { recursive: true });
  const size = new Transform({ transform(chunk, _encoding, callback) {
    received += chunk.length;
    callback(received > limit ? fail(413, "视频超过 512 MB。") : null, chunk);
  } });
  try {
    await pipeline(request, size, createWriteStream(temp, { flags: "wx", mode: 0o600 }));
    if (!received) throw fail(400, "视频文件为空。");
    await rename(temp, destination);
  } finally { await rm(temp, { force: true }); }
}

export function platformFeedAnalysis({ activeDirectory, localAi, cloudGateway }) {
  const instances = new Map();
  return {
    async handle({ request, response, url, sendJson, readJsonBody }) {
      const [, platform, id, action] = url.pathname.match(/^\/v1\/platform-video-analysis\/(bilibili|kuaishou)\/([\w-]+)(?:\/(source|estimate))?$/u) || [];
      try {
        if (!formats[platform]?.validId.test(id)) throw fail(400, "作品编号无效。");
        const directory = await activeDirectory(platform, url.searchParams.get("account"));
        const open = () => { throw fail(409, "请重新打开视频，读取原片后再解析。"); };
        if (!instances.has(directory)) instances.set(directory, new VideoAnalysis({ directory, localAi, cloudGateway, download: open, ...formats[platform] }));
        const analyzer = instances.get(directory);
        if (action === "source" && request.method === "GET") return sendJson(response, 200, { present: Boolean(await analyzer.cachedSource(id)) });
        if (action === "source" && request.method === "POST") {
          await receiveVideo(request, path.join(analyzer.directory(id), "source.mp4"));
          return sendJson(response, 200, { present: true });
        }
        if (action === "estimate" && request.method === "POST") {
          const body = await readJsonBody(request, 8192);
          const current = await activeDirectory(platform, url.searchParams.get("account"));
          if (current !== directory) throw fail(409, "当前平台账号已切换，请重新打开作品。");
          return sendJson(response, 200, await analyzer.estimateSingle(id, body));
        }
        if (!action && request.method === "GET") return sendJson(response, 200, await analyzer.view(id));
        if (!action && request.method === "DELETE") return sendJson(response, 200, await analyzer.cancel(id));
        if (!action && request.method === "POST") {
          const body = await readJsonBody(request, 8192);
          await activeDirectory(platform, url.searchParams.get("account"));
          if (!await analyzer.cachedSource(id)) open();
          return sendJson(response, 202, await analyzer.start(id, body));
        }
        throw fail(405, "请求方式无效。");
      } catch (error) {
        const malformed = error instanceof SyntaxError || error.message === "body_too_large";
        sendJson(response, error.status || (malformed ? 400 : 500), { error: error.code || "analysis_error",
          message: error.status ? error.message : malformed ? "解析请求格式无效。" : "无法处理视频解析请求。" });
      }
    },
    stop: () => Promise.all([...instances.values()].map(service => service.stop())),
  };
}
