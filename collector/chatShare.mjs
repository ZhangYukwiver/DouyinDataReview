// 仅遍历图片字段内的 URL 列表。每个入口继续用它自己的 URL 许可规则。
const listKeys = ["url", "url_list", "urlList", "urls", "origin_url_list", "large_url_list", "medium_url_list", "thumb_url_list"];
export const isDouyinPage = url => /(^|\.)douyin\.com$/iu.test(url.hostname) && /^\/(?:video|note|user|share)(?:\/|$)/u.test(url.pathname);
export function isVideoAddress(url) {
  return /\.(?:mp4|m3u8|webm)$/iu.test(url.pathname) || /^video/iu.test(url.searchParams.get("mime_type") ?? "")
    || (/(^|\.)douyin\.com$/iu.test(url.hostname) && /^\/aweme\/v1\/play\w*(?:\/|$)/u.test(url.pathname));
}

export function chatCoverUrl(values, accept, messageMedia) {
  let expired = null;
  function pick(value, depth, ambiguous) {
    if (!value || depth > 5) return null;
    if (typeof value === "string") {
      const url = accept(value);
      if (!url) return null;
      let parsed;
      try { parsed = new URL(url); } catch { return null; }
      // 消息的 url 有时是作品页面或视频流，不能交给图片组件。
      if (isVideoAddress(parsed) || isDouyinPage(parsed)) return null;
      if (ambiguous && !/(^|\.)(?:douyinpic|byteimg)\.com$/iu.test(parsed.hostname)
        && !/\.(?:png|jpe?g|gif|webp|avif)(?:$|[~:])/iu.test(parsed.pathname)
        && !/^data:image\//iu.test(url)) return null;
      const until = parsed.searchParams.get("x-expires") || parsed.searchParams.get("expires");
      if (until && /^\d{10}$/u.test(until) && Number(until) * 1000 <= Date.now()) { expired ??= url; return null; }
      return url;
    }
    if (typeof value !== "object") return null;
    const entries = Array.isArray(value) ? value.slice(0, 20) : listKeys.map(key => value[key]);
    for (const entry of entries) {
      const url = pick(entry, depth + 1, ambiguous);
      if (url) return url;
    }
    return null;
  }
  return pick(values, 0, false) ?? pick(messageMedia, 0, true) ?? expired;
}

/** @returns {Partial<import("../src/domain/chatRecords").ChatShare>} */
export function chatShareFields(share, text) {
  const { kind } = share;
  /** @type {Partial<import("../src/domain/chatRecords").ChatShare>} */
  const fields = {};
  if (["video", "photo", "profile", "unavailable"].includes(kind)) fields.kind = kind;
  if (!kind || kind === "photo" || kind === "video") {
    const location = text(share.location ?? share.poi_info?.poi_name ?? share.poi_name);
    if (location) fields.location = location;
    if (kind === "photo" && typeof share.multiImage === "boolean") fields.multiImage = share.multiImage;
  }
  if (kind === "profile" || kind === "unavailable") {
    const subtitle = text(share.subtitle);
    if (subtitle) fields.subtitle = subtitle;
    const button = kind === "profile" && text(share.buttonText);
    if (button) fields.buttonText = button;
  }
  return fields;
}
