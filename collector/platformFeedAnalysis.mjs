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
const limit = 2 * 1024 * 1024 * 1024;
const fail = (status, message) => Object.assign(new Error(message), { status });

async function receiveVideo(request, destination) {
  if (Number(request.headers["content-length"]) > limit) throw fail(413, "视频超过 2 GB。");
  const temp = destination + "." + randomUUID() + ".tmp";
  let received = 0;
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  const size = new Transform({ transform(chunk, _encoding, callback) {
    received += chunk.length;
    callback(received > limit ? fail(413, "视频超过 2 GB。") : null, chunk);
  } });
  try {
    await pipeline(request, size, createWriteStream(temp, { flags: "wx", mode: 0o600 }));
    if (!received) throw fail(400, "视频文件为空。");
    await rename(temp, destination);
  } finally { await rm(temp, { force: true }); }
}

export function platformFeedAnalysis({ activeDirectory, localAi, resolveSource = null }) {
  const instances = new Map();
  return {
    async handle({ request, response, url, sendJson, readJsonBody }) {
      const [, platform, id, source] = url.pathname.match(/^\/v1\/platform-video-analysis\/(bilibili|kuaishou)\/([\w-]+)(\/source)?$/u) || [];
      try {
        if (!formats[platform]?.validId.test(id)) throw fail(400, "作品编号无效。");
        const accountId = url.searchParams.get("account");
        const directory = await activeDirectory(platform, accountId);
        const open = () => { throw fail(409, "请重新打开视频，读取原片后再解析。"); };
        if (!instances.has(directory)) {
          const state = { accountId };
          const download = platform === "bilibili" && resolveSource
            ? async (videoId, signal) => {
                const destination = path.join(directory, "video-analysis", videoId, "source.mp4");
                await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
                await resolveSource({ platform, id: videoId, accountId: state.accountId, streamKey: null, url: null, destination, signal });
                return destination;
              }
            : open;
          instances.set(directory, { analyzer: new VideoAnalysis({ directory, localAi, download, ...formats[platform] }), state });
        }
        const entry = instances.get(directory);
        entry.state.accountId = accountId;
        const analyzer = entry.analyzer;
        if (source && request.method === "GET") return sendJson(response, 200, {
          present: Boolean(await analyzer.cachedSource(id)), canResolveSource: Boolean(resolveSource),
        });
        if (source && request.method === "POST") {
          request.setTimeout?.(0);
          response?.setTimeout?.(0);
          const controller = new AbortController();
          const abort = () => { if (!response?.writableEnded) controller.abort(); };
          request.once?.("aborted", abort);
          response?.once?.("close", abort);
          try {
            const contentType = String(request.headers?.["content-type"] ?? "").toLowerCase();
            const destination = path.join(analyzer.directory(id), "source.mp4");
            if (contentType.includes("application/json")) {
              if (!resolveSource) throw fail(415, "当前版本不支持服务端拉取原片。");
              const body = await readJsonBody(request, 8192);
              await activeDirectory(platform, accountId);
              await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
              const streamKey = typeof body?.streamKey === "string" ? body.streamKey : null;
              const mediaUrl = typeof body?.url === "string" ? body.url : null;
              await resolveSource({ platform, id, accountId, streamKey, url: mediaUrl, destination, signal: controller.signal });
              return sendJson(response, 200, { present: true });
            }
            await receiveVideo(request, destination);
            return sendJson(response, 200, { present: true });
          } finally {
            request.off?.("aborted", abort);
            response?.off?.("close", abort);
          }
        }
        if (!source && request.method === "GET") return sendJson(response, 200, await analyzer.view(id));
        if (!source && request.method === "DELETE") return sendJson(response, 200, await analyzer.cancel(id));
        if (!source && request.method === "POST") {
          const body = await readJsonBody(request, 8192);
          await activeDirectory(platform, accountId);
          if (!(platform === "bilibili" && resolveSource) && !await analyzer.cachedSource(id)) open();
          return sendJson(response, 202, await analyzer.start(id, body));
        }
        throw fail(405, "请求方式无效。");
      } catch (error) {
        const malformed = error instanceof SyntaxError || error.message === "body_too_large";
        sendJson(response, error.status || (malformed ? 400 : 500), { error: error.code || "analysis_error",
          message: error.status ? error.message : malformed ? "解析请求格式无效。" : "无法处理视频解析请求。" });
      }
    },
    stop: () => Promise.all([...instances.values()].map(({ analyzer }) => analyzer.stop())),
  };
}
