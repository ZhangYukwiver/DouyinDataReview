import { isVideoAddress } from "./chatShare.mjs";

export const REPORT_IMAGE_PATH = "/api/chat-report/image";

// 只接受图片 CDN 的完整 HTTPS 来源。路径和签名参数分别赋值，不能改变目标主机。
function reportImageAddress(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const source = new URL(value);
  if (source.protocol !== "https:" || source.username || source.password || source.port || isVideoAddress(source)) return null;
  const origin = source.origin;
  if (!/^https:\/\/(?:[a-z0-9][a-z0-9-]{0,62}\.)*(?:douyinpic|douyinvod|byteimg|ibytedtos|douyinstatic)\.com$/u.test(origin)) return null;
  const target = new URL(origin);
  target.pathname = source.pathname;
  target.search = source.search;
  return target.href;
}

export function isReportImageUrl(value) {
  return reportImageAddress(value) !== null;
}

export async function readReportImage(value) {
  const url = reportImageAddress(value);
  if (!url) throw new Error("图片来源无效");
  const response = await fetch(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    headers: { Accept: "image/avif,image/webp,image/*" }, signal: AbortSignal.timeout(8000) });
  const limit = 16 * 1024 * 1024;
  let mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const binary = !mime || mime === "application/octet-stream";
  if (!response.ok || !response.body || (!binary && !/^image\/(?:png|jpeg|gif|webp|avif)$/u.test(mime)) ||
    Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error("无法读取图片");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); throw new Error("图片过大"); }
    chunks.push(value);
    // Some signed images have a generic MIME. Check the signature before reading further.
    if (binary && (!mime || mime === "application/octet-stream") && size >= 12) {
      const header = new Uint8Array(await new Blob(chunks).slice(0, 12).arrayBuffer());
      const magic = String.fromCharCode(...header);
      if (magic.startsWith("\x89PNG\r\n\x1a\n")) mime = "image/png";
      else if (header[0] === 255 && header[1] === 216 && header[2] === 255) mime = "image/jpeg";
      else if (/^GIF8[79]a/u.test(magic)) mime = "image/gif";
      else if (magic.startsWith("RIFF") && magic.endsWith("WEBP")) mime = "image/webp";
      else if (/^....ftypavi[fs]$/su.test(magic)) mime = "image/avif";
      else { await reader.cancel(); throw new Error("不是图片"); }
    }
  }
  if (!mime?.startsWith("image/")) throw new Error("不是图片");
  return new Blob(chunks, { type: mime });
}
