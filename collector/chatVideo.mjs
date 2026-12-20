import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { DirectHistoryError } from "./directHistory.mjs";
import { fetchMediaStream, isAllowedMediaUrl } from "./videoDownloader.mjs";

// 抖音网页私信下载组件 @pc-im/im 1.0.0.1367。首次下载时取固定版本，校验后仅在内存复用。
const CDN = "https://lf3-social.iesdouyin.com/obj/douyin-social-cdn/pcim/static/js/";
const scripts = {
  "async/1188.456721e4.js": "214038c9c620c906584c9faf6cda61bce1b1c84c6e9e2ea3299e16079ef16b68",
  "lib-polyfill.0fdb8394.js": "1a5fb6f9c8c811eedba229e45c3c8a9292412034b5d11ba8f1e890965ae21c73",
  "async/2323.780c9dbf.js": "9e655e63dd8240cefee8a4901a3e6386d458b964f15ce763e6d81cd8e827451c",
  "async/387.7b4bde1b.js": "d545977cab5418042f54be7d3d69fe9d8cdccd0dd9b927eaad59b44bbabb9de7",
};
const LIMIT = 500 * 1024 * 1024;
const unavailable = () => new DirectHistoryError("video_unavailable", "私信视频已失效或暂时无法下载。");
let runtime;

async function loadRuntime(signal) {
  if (runtime) return runtime;
  try {
    const [[, entry], ...imports] = await Promise.all(Object.entries(scripts).map(async ([file, digest]) => {
      const url = CDN + file;
      const response = await fetch(url, { redirect: "error", signal });
      if (!response.ok) throw unavailable();
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== digest) throw unavailable();
      return [url, bytes.toString("utf8")];
    }));
    runtime = { entry, imports: new Map(imports) };
    return runtime;
  } catch {
    signal.throwIfAborted();
    throw new DirectHistoryError("video_component_unavailable", "抖音视频下载组件加载或校验失败，请检查网络后重试。");
  }
}

async function runPlayer(bytes, skey, signal) {
  const sdk = await loadRuntime(signal);
  signal.throwIfAborted();
  const file = new URL("./chatVideoWorker.mjs", import.meta.url);
  file.pathname = file.pathname.replace(/app\.asar\//u, "app.asar.unpacked/");
  const worker = new Worker(file, { workerData: { sdk, bytes, skey }, transferList: [bytes], env: {} });
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new DirectHistoryError("video_decode_failed", "抖音未能处理这条视频，请重新下载。"));
      worker.once("message", data => data ? resolve(Buffer.from(data)) : fail());
      worker.once("error", fail);
      worker.once("exit", fail);
      signal.addEventListener("abort", fail, { once: true });
    });
  } finally { await worker.terminate(); }
}

/** 私信没有作品页。播放地址和本条消息的播放资料止于采集器，不交给工作台。 */
export async function downloadChatVideo({ urls, skey }, signal) {
  for (const url of new Set(urls.filter(isAllowedMediaUrl))) {
    let bytes;
    try {
      const response = await fetchMediaStream({ url, referer: "https://www.douyin.com/", signal });
      if (Number(response.headers.get("content-length")) > LIMIT) {
        await response.body.cancel();
        throw new DirectHistoryError("video_too_large", "单个视频不能超过 500 MB。");
      }
      bytes = await response.arrayBuffer();
      if (!bytes.byteLength) continue;
    } catch (error) {
      signal.throwIfAborted();
      if (error.code === "video_too_large") throw error;
      continue;
    }
    const data = skey ? await runPlayer(bytes, skey, signal) : Buffer.from(bytes);
    if (data.toString("ascii", 4, 8) === "ftyp") return data;
  }
  throw unavailable();
}
