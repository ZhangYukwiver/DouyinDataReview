import { createDecipheriv } from "node:crypto";
import { DirectHistoryError } from "./directHistory.mjs";

// 普通图片和语音使用相同的 AES-GCM 封装，前 12 字节是 IV，末 16 字节是校验值。
export function decryptChatMedia(data, skey) {
  const hex = String(skey || "").match(/[\da-f]{2}/giu);
  if (!hex) return data;
  const key = Buffer.from(hex.join(""), "hex");
  if (![16, 24, 32].includes(key.length) || data.length < 29) throw new Error("Invalid chat media");
  const decipher = createDecipheriv(`aes-${key.length * 8}-gcm`, key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
}

const MAX_BYTES = 20 * 1024 * 1024;
function imageUrls(list) {
  return (Array.isArray(list) ? list : []).filter(value => {
    if (typeof value !== "string" || value.length > 2048 || !URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password
      && /\.(douyinpic|byteimg|douyinstatic|ibytedtos)\.com$/iu.test(url.hostname);
  }).slice(0, 3);
}

// 只在当前账号的采集器内存中保存这部分，不能并入聊天正文或导出文件。
export function chatImageResource(resource) {
  const original = imageUrls(resource.origin_url_list);
  const large = imageUrls(resource.large_url_list);
  const preview = large.length ? large : imageUrls(resource.medium_url_list);
  if (!original.length && !preview.length) return null;
  return { preview, original, skey: resource.skey };
}

function imageType(bytes) {
  const head = bytes.subarray(0, 12).toString("hex");
  if (head.startsWith("ffd8ff")) return "image/jpeg";
  if (head.startsWith("89504e470d0a1a0a")) return "image/png";
  if (/^47494638(37|39)61/u.test(head)) return "image/gif";
  if (/^52494646.{8}57454250/u.test(head)) return "image/webp";
  if (/^.{8}66747970617669(66|73)/u.test(head)) return "image/avif";
  return null;
}

export async function fetchChatImage(resource, { original = false, signal, fetch = globalThis.fetch } = {}) {
  const { preview, original: full, skey } = resource;
  const urls = original ? [...full, ...preview] : [...preview, ...full];
  for (const url of new Set(urls)) {
    signal?.throwIfAborted();
    try {
      const response = await fetch(url, { redirect: "error", signal });
      if (!response.ok || Number(response.headers.get("content-length")) > MAX_BYTES) {
        await response.body?.cancel();
        continue;
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > MAX_BYTES) break;
        chunks.push(chunk);
      }
      if (!length || length > MAX_BYTES) continue;
      const data = decryptChatMedia(Buffer.concat(chunks, length), skey);
      const type = imageType(data);
      if (type) return { data, type };
    } catch { signal?.throwIfAborted(); }
  }
  throw new DirectHistoryError("chat_image_unavailable", "图片暂时无法加载，请重试。");
}
