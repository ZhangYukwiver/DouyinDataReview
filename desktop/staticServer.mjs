import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { feedbackEndpoint } from "./feedbackEndpoint.mjs";
import { readDouyinEmojiUrls, selectStudioEmojiUrls, STUDIO_EMOJI_PATH } from "../collector/douyinEmoji.mjs";
import { isReportImageUrl, readReportImage, REPORT_IMAGE_PATH } from "../collector/chatReportImage.mjs";

const CONTENT_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".wasm", "application/wasm"],
  [".webp", "image/webp"],
]);

// The story pages under /story are self-contained prototype HTML: inline scripts, inline styles and Google Fonts.
const STORY_CSP = "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self' data: https://fonts.gstatic.com; frame-ancestors 'self'; img-src 'self' data: https:; media-src 'self'; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com";

// 'wasm-unsafe-eval' 只放行 WebAssembly 编译（知识库在 Worker 里算语义向量），不放行 eval
const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; base-uri 'none'; connect-src 'self' http://127.0.0.1:* http://localhost:* https://douyincdn.com https://*.douyincdn.com https://zhangyukwiver.github.io https://*.bilivideo.com https://*.bilivideo.cn https://*.kwaicdn.com https://*.kwimgs.com https://*.gifshow.com https://*.yximgs.com https://*.kuaishou.com; font-src 'self' data: https://fonts.gstatic.com; frame-ancestors 'none'; frame-src 'self' https://player.bilibili.com; img-src 'self' data: https:; media-src 'self' https: blob: http://127.0.0.1:* http://localhost:*; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

function resolveAssetPath(rootDirectory, pathname) {
  const relativePath = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const resolvedPath = path.resolve(rootDirectory, relativePath);
  const rootPrefix = `${path.resolve(rootDirectory)}${path.sep}`;
  return resolvedPath === path.resolve(rootDirectory) || resolvedPath.startsWith(rootPrefix)
    ? resolvedPath
    : null;
}

function send(response, statusCode, headers, body, headOnly) {
  response.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    ...headers,
    "Content-Length": body.length,
  });
  response.end(headOnly ? undefined : body);
}

export function applicationCsp(endpoint) {
  const feedback = feedbackEndpoint(endpoint);
  return SECURITY_HEADERS["Content-Security-Policy"].replace("connect-src 'self'",
    feedback?.startsWith("https:") ? "connect-src 'self' " + feedback : "connect-src 'self'");
}

export async function startStaticServer({ rootDirectory, host = "127.0.0.1", port = 0, platformPackAsset }) {
  const absoluteRoot = path.resolve(rootDirectory);
  const indexPath = path.join(absoluteRoot, "index.html");
  const indexBody = await readFile(indexPath);
  const appCsp = await readFile(path.join(absoluteRoot, "feedback.json"), "utf8")
    .then(text => applicationCsp(JSON.parse(text).endpoint)).catch(() => applicationCsp(null));
  let studioEmojiRequest;
  let studioEmojiRefreshAt = 0;

  const server = createServer(async (request, response) => {
    const headOnly = request.method === "HEAD";
    if (request.method !== "GET" && !headOnly) {
      send(response, 405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" }, Buffer.from("Method Not Allowed"), headOnly);
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url ?? "/", `http://${request.headers.host ?? host}`).pathname;
    } catch {
      send(response, 400, { "Content-Type": "text/plain; charset=utf-8" }, Buffer.from("Bad Request"), headOnly);
      return;
    }

    if (pathname === REPORT_IMAGE_PATH) {
      const address = server.address();
      const authority = `${host}:${address.port}`;
      const url = request.headers["x-chat-report-image"];
      if (headOnly || !["localhost", "127.0.0.1"].includes(host) || request.headers.host !== authority ||
          (request.headers.origin && request.headers.origin !== `http://${authority}`) ||
          typeof url !== "string" || !isReportImageUrl(url)) {
        send(response, 403, {}, Buffer.alloc(0), headOnly);
        return;
      }
      try {
        const image = await readReportImage(url);
        send(response, 200, { "Cache-Control": "no-store", "Content-Type": image.type }, Buffer.from(await image.arrayBuffer()), false);
      } catch { send(response, 502, { "Cache-Control": "no-store" }, Buffer.alloc(0), false); }
      return;
    }
    if (pathname === STUDIO_EMOJI_PATH) {
      try {
        if (!studioEmojiRequest || Date.now() >= studioEmojiRefreshAt) {
          studioEmojiRefreshAt = Date.now() + 3_600_000;
          studioEmojiRequest = readDouyinEmojiUrls().then(selectStudioEmojiUrls).then(urls => {
            if (Object.keys(urls).length === 0) throw new Error("清单缺少已核对的表情");
            return urls;
          }).catch(error => {
            studioEmojiRequest = undefined;
            throw error;
          });
        }
        const urls = await studioEmojiRequest;
        send(response, 200, { "Cache-Control": "no-store", "Content-Type": CONTENT_TYPES.get(".json") }, Buffer.from(JSON.stringify(urls)), headOnly);
      } catch {
        send(response, 502, { "Cache-Control": "no-store", "Content-Type": CONTENT_TYPES.get(".json") }, Buffer.from('{"error":"emoji_list_unavailable"}'), headOnly);
      }
      return;
    }

    if (/^\/_expo\/static\/js\/web\/(?:bilibili|kuaishou|heybox)Pack-[a-f0-9]+\.js$/u.test(pathname) && platformPackAsset) {
      const body = platformPackAsset(pathname.slice(1));
      send(response, body ? 200 : 404, { "Cache-Control": "no-store", "Content-Type": CONTENT_TYPES.get(".js") }, body ?? Buffer.alloc(0), headOnly);
      return;
    }
    let assetPath;
    try {
      assetPath = resolveAssetPath(absoluteRoot, pathname);
    } catch {
      send(response, 400, { "Content-Type": "text/plain; charset=utf-8" }, Buffer.from("Bad Request"), headOnly);
      return;
    }
    if (!assetPath) {
      send(response, 403, { "Content-Type": "text/plain; charset=utf-8" }, Buffer.from("Forbidden"), headOnly);
      return;
    }

    try {
      const details = await stat(assetPath);
      if (!details.isFile()) throw Object.assign(new Error("not_file"), { code: "ENOENT" });
      const body = await readFile(assetPath);
      const contentType = CONTENT_TYPES.get(path.extname(assetPath).toLowerCase()) ?? "application/octet-stream";
      const story = pathname.startsWith("/story/");
      // 知识库的 Worker 和运行库文件名不带内容哈希，升级后要换新，不能按一年不变缓存
      const cacheControl = story || pathname.startsWith("/knowledge/") || path.basename(assetPath) === "index.html"
        ? "no-cache"
        : "public, max-age=31536000, immutable";
      send(response, 200, { "Cache-Control": cacheControl, "Content-Type": contentType, "Content-Security-Policy": story ? STORY_CSP : appCsp }, body, headOnly);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        send(response, 500, { "Content-Type": "text/plain; charset=utf-8" }, Buffer.from("Internal Server Error"), headOnly);
        return;
      }
      const acceptsHtml = request.headers.accept?.includes("text/html") ?? false;
      if (acceptsHtml) {
        send(response, 200, { "Cache-Control": "no-cache", "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": appCsp }, indexBody, headOnly);
      } else {
        send(response, 404, { "Content-Type": "text/plain; charset=utf-8" }, Buffer.from("Not Found"), headOnly);
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Static server did not expose a TCP port.");
  let closed = false;
  return {
    url: `http://${host}:${address.port}`,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}
