import { splitChatEmoji } from "../domain/chatEmoji";
import { hasChatShareEvidence } from "../domain/chatRecords";
import { foldsWithPrevious, formatChatTime, showsTimeDivider } from "../components/workspace/chatStudioTime";
import { parseStudioImport, type StudioConversation, type StudioMessage } from "./chatStudio";
import type { buildConversationExport } from "./conversationExport";
import { videoLinks, type ChatExportContent } from "./chatExportContent";
import type { MediaFiles } from "./chatMediaExport";

export type ConversationExportData = ReturnType<typeof buildConversationExport>;

export interface ConversationHtmlOptions {
  /** 同一份导出包里已保存的原图和视频，按消息顺序索引。 */
  files?: MediaFiles;
  /** 好友火花天数（单聊顶栏显示，0 则隐藏）。 */
  sparkDays?: number;
  /** 顶栏状态副标题。 */
  status?: string;
  /** 附在画框外的导出说明（如范围提示），不干扰手机画面本身。 */
  notes?: readonly string[];
  /** 时间分割线参考基准时刻，默认取当前时间或会话自带的 referenceTime。 */
  now?: Date;
}

const pad = (value: number) => String(value).padStart(2, "0");
const clock = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

function formatFullStamp(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "时间未提供";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function safeLinkUrl(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function safeImageUrl(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/iu.test(text)) return text;
  if (process.env.EXPO_PUBLIC_DEMO === "1" && text.startsWith("data:image/svg+xml,")) return text;
  return safeLinkUrl(text);
}

function safeVideoUrl(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (/^data:video\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/iu.test(text)) return text;
  return safeLinkUrl(text);
}

// 与 ChatStudio.tsx / chatStudioKit.tsx 完全同款的原生抖音私信 SVG 图标。
const WAVE_BARS = [8, 13, 26, 26, 26, 26, 26, 26, 8, 4, 13, 4, 20, 26, 26]
  .map((h, i) => `<rect x="${(i * 5.2).toFixed(1)}" y="${((27 - h) / 2).toFixed(1)}" width="2.2" height="${h}" rx="1.1"/>`)
  .join("");

const ICONS = {
  back: `<svg width="9" height="16" viewBox="0 0 9 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1 1.2 8 8 15"/></svg>`,
  phone: `<svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.8 2.2c1-.9 2.4-.8 3.1.3l1.5 2.4c.6.9.4 2.1-.4 2.8l-1 .8c1 2.1 2.9 4 5 5.1l.9-1c.7-.8 1.9-1 2.8-.4l2.4 1.5c1.1.7 1.2 2.1.3 3.1l-.9.9c-1.3 1.4-3.3 1.6-5.1.8C8.6 16.2 5.4 13 3.2 8.2c-.8-1.8-.6-3.8.7-5.1Z"/></svg>`,
  more: `<svg width="20" height="5" viewBox="0 0 20 5" fill="currentColor" aria-hidden="true"><circle cx="2.2" cy="2.5" r="2.1"/><circle cx="10" cy="2.5" r="2.1"/><circle cx="17.8" cy="2.5" r="2.1"/></svg>`,
  up: `<svg width="9" height="6" viewBox="0 0 9 6" fill="currentColor" aria-hidden="true"><path d="M4.5.6 8.6 5.5H.4Z"/></svg>`,
  spark: `<svg width="12" height="15" viewBox="0 0 12 15" fill="currentColor" aria-hidden="true"><path d="M6.5 0C7 2.6 11.5 5 11.5 9.5a5.5 5.5 0 0 1-11 0C.5 7.7 1.4 6.1 2.6 5c.2 1.3.8 2.1 1.5 2.4C3.7 4.6 4.7 1.7 6.5 0Z"/></svg>`,
  play: `<svg width="22" height="27" viewBox="0 0 22 27" aria-hidden="true"><path d="M1 3.2C1 1.5 2.8.5 4.3 1.4l15.4 9.9c1.3.9 1.3 2.8 0 3.6L4.3 24.8C2.8 25.7 1 24.7 1 23Z" fill="rgb(255 255 255 / 82%)"/></svg>`,
  smallPlay: `<svg width="9" height="10" viewBox="0 0 9 10" fill="currentColor" aria-hidden="true"><path d="M.5 1.3C.5.5 1.3.1 2 .5l5.9 3.7c.6.4.6 1.3 0 1.7L2 9.5C1.3 9.9.5 9.5.5 8.7Z"/></svg>`,
  wave: `<svg width="76" height="27" viewBox="0 0 76 27" fill="currentColor" aria-hidden="true">${WAVE_BARS}</svg>`,
  call: `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.3 1.6c.9-.9 2.3-.8 3 .2l1.5 2.3c.6.9.4 2-.4 2.7l-.9.8c.9 2 2.7 3.9 4.8 5l.9-1c.7-.8 1.8-1 2.7-.4l2.3 1.5c1 .7 1.2 2.1.3 3l-.9 1c-1.3 1.3-3.2 1.5-4.9.8C7.9 15.4 4.8 12.2 2.7 7.6c-.8-1.8-.6-3.7.7-5Z"/></svg>`,
  grid: `<svg width="22.4" height="22.7" viewBox="0 0 22.4 22.7" fill="none" stroke="currentColor" stroke-width="1.81" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x=".9" y="1.3" width="7.9" height="7.9" rx="2.3"/><rect x=".9" y="13.9" width="7.9" height="7.9" rx="2.3"/><rect x="13.2" y="13.9" width="7.9" height="7.9" rx="2.3"/><rect x="13.3" y="1.6" width="7.4" height="7.4" rx="2.1" transform="rotate(45 17 5.3)"/></svg>`,
  voice: `<svg width="27.1" height="27.1" viewBox="0 0 27.1 27.1" fill="none" stroke="currentColor" stroke-width="1.81" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.55" cy="13.55" r="12.64"/><circle cx="9" cy="13.55" r="1.25" fill="currentColor" stroke="none"/><path d="M12.3 10.2a4.7 4.7 0 0 1 0 6.7M15.15 7.4a8.7 8.7 0 0 1 0 12.3"/></svg>`,
  emoji: `<svg width="27.1" height="27.1" viewBox="0 0 27.1 27.1" fill="none" stroke="currentColor" stroke-width="1.81" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.55" cy="13.55" r="12.64"/><ellipse cx="9" cy="10.3" rx="1.7" ry="2.25" fill="currentColor" stroke="none"/><ellipse cx="18.1" cy="10.3" rx="1.7" ry="2.25" fill="currentColor" stroke="none"/><path d="M10.1 14.8h6.9a3.45 3.25 0 0 1-6.9 0Z" fill="currentColor" stroke="none"/></svg>`,
  plus: `<svg width="27.1" height="27.1" viewBox="0 0 27.1 27.1" fill="none" stroke="currentColor" stroke-width="1.81" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.55" cy="13.55" r="12.64"/><path d="M13.55 6.85v13.4M6.85 13.55h13.4"/></svg>`,
  image: `<svg width="26" height="22" viewBox="0 0 26 22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="1" width="24" height="20" rx="3.5"/><circle cx="8" cy="7.5" r="2"/><path d="m2 18 6.5-6 4.5 4 3.5-3 7.5 6"/></svg>`,
  pin: `<svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M6 0a6 6 0 0 1 6 6c0 3.7-3.5 7.3-6 9.8C3.5 13.3 0 9.7 0 6a6 6 0 0 1 6-6Zm0 3.7a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6Z"/></svg>`,
  multi: `<svg width="17" height="17" viewBox="0 0 17 17" aria-hidden="true"><rect width="13.5" height="13.5" rx="3.8" fill="#fff"/><path d="M15.8 4.5v7.8a3.5 3.5 0 0 1-3.5 3.5H4.5" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  person: `<svg class="cs-avatar" viewBox="0 0 38 38" aria-hidden="true"><circle cx="19" cy="14.5" r="6.8" fill="#f4f4f4"/><path d="M5.5 34a13.5 11 0 0 1 27 0v4h-27Z" fill="#f4f4f4"/></svg>`,
};

const TABS = ["聊天", "公告", "置顶", "收藏", "设置"] as const;

function renderEmojiHtml(text: string): string {
  return splitChatEmoji(text).map((part) => {
    if ("emoji" in part) {
      const src = safeLinkUrl(part.url);
      if (!src) return escapeHtml(part.emoji);
      return `<img class="cs-inline-emoji" src="${escapeHtml(src)}" alt="${escapeHtml(part.emoji)}" title="${escapeHtml(part.emoji)}" referrerpolicy="no-referrer" data-fallback-text="${escapeHtml(part.emoji)}" />`;
    }
    return escapeHtml(part.text);
  }).join("");
}

function renderAvatarHtml(src?: string | null): string {
  const safeSrc = safeImageUrl(src);
  if (!safeSrc) return `<span class="cs-avatar">${ICONS.person}</span>`;
  return `<img class="cs-avatar" src="${escapeHtml(safeSrc)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="next" /><span class="cs-avatar" hidden>${ICONS.person}</span>`;
}

function headerAvatarSrc(conversation: StudioConversation): string {
  if (conversation.avatar) return conversation.avatar;
  if (conversation.type === "direct" && conversation.selfId) {
    const others = conversation.members.filter((m) => m.id !== conversation.selfId);
    if (others.length === 1 && others[0]?.avatar) return others[0].avatar;
  }
  return "";
}

function wrapLink(url: string | null | undefined, inner: string, label: string): string {
  const safe = safeLinkUrl(url);
  if (!safe) return inner;
  return `<a class="cs-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(label)}">${inner}</a>`;
}

function renderCoverCardHtml({
  photo,
  cover,
  video,
  author,
  authorAvatar,
  multi,
  location,
  url,
}: {
  photo?: boolean;
  cover?: string | null;
  video?: string | null;
  author?: string | null;
  authorAvatar?: string | null;
  multi?: boolean;
  location?: string | null;
  url?: string | null;
}): string {
  const safeCover = safeImageUrl(cover);
  const safeVideo = safeVideoUrl(video);
  const playHtml = `<span class="cs-play">${ICONS.play}</span>`;
  const coverMedia = safeCover
    ? `<img src="${escapeHtml(safeCover)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="hide" />`
    : safeVideo
      ? `<video src="${escapeHtml(safeVideo)}" preload="metadata" muted playsinline></video>`
      : "";
  const showPlay = !photo || !safeCover;
  const authorHtml = author
    ? `<div class="cs-video-author">${renderAvatarHtml(authorAvatar)}<span>${escapeHtml(author)}</span></div>`
    : "";
  const card = `<div class="${photo ? "cs-card is-photo" : "cs-card"}">`
    + `<div class="cs-cover">${coverMedia}${showPlay ? playHtml : ""}${multi ? `<span class="cs-photo-multi">${ICONS.multi}</span>` : ""}${authorHtml}</div>`
    + (location ? `<div class="cs-place">${ICONS.pin}<span>${escapeHtml(location)}</span></div>` : "")
    + `</div>`;
  return wrapLink(url, card, photo ? "打开分享的图文" : "打开分享的视频");
}

function renderMessageBodyHtml(message: StudioMessage, content?: ChatExportContent, files?: string[]): string {
  const local = files?.filter(name => /^(?:原图|视频)_\d+(?:_\d+)?\.(?:jpg|png|gif|webp|avif|heic|heif|mp4|webm)$/u.test(name));
  if (local?.length) {
    if (message.type === "image") {
      if (/\.hei[cf]$/u.test(local[0]!)) {
        return `<a class="cs-link cs-bubble" href="${local[0]}" download>保存原图（${local[0]!.slice(-4).toUpperCase()}）</a>`;
      }
      return `<a class="cs-link" href="${local[0]}" aria-label="查看原图"><div class="cs-media"><img src="${local[0]}" alt="聊天图片" loading="lazy"></div></a>`;
    }
    const videos = local.map(name => `<video class="cs-media" src="${name}" controls preload="metadata" playsinline></video>`).join("");
    if (message.type === "share" && message.share?.title) {
      return videos + wrapLink(message.share.url, `<div class="cs-bubble">${escapeHtml(message.share.title)}</div>`, "打开原作品");
    }
    if (message.type === "video" || message.type === "share" || (content?.includes("video") && !content.includes("text"))) return videos;
    return renderMessageBodyHtml(message, content) + videos;
  }
  if ((content === null && message.type === "video") || (content?.includes("video") && !(message.type === "text" && content.includes("text")))) {
    const links = videoLinks(message);
    if (links.length) return '<div class="cs-bubble">' + links.map(url => wrapLink(url, escapeHtml(url), "打开视频")).join("") + "</div>";
  }
  switch (message.type) {
    case "image":
    case "sticker": {
      const sticker = message.type === "sticker";
      const src = safeImageUrl(message.mediaUrl);
      const empty = `<div class="cs-media-empty${sticker ? " is-sticker" : ""}"${src ? " hidden" : ""}>${ICONS.image}</div>`;
      const img = src
        ? `<img src="${escapeHtml(src)}" alt="${sticker ? "聊天表情包" : "聊天图片"}" loading="lazy" referrerpolicy="no-referrer" data-fallback="next" />`
        : "";
      const inner = `<div class="${sticker ? "cs-sticker" : "cs-media"}">${img}${empty}</div>`;
      return !sticker && src && safeLinkUrl(src) ? wrapLink(src, inner, "查看原图") : inner;
    }
    case "video": {
      const legacy = !message.posterUrl && message.mediaUrl?.startsWith("data:image");
      return renderCoverCardHtml({
        cover: legacy ? message.mediaUrl : message.posterUrl,
        video: legacy ? null : message.mediaUrl,
      });
    }
    case "share": {
      const share = message.share;
      if (share?.kind === "profile") {
        const card = `<div class="cs-profile">`
          + renderAvatarHtml(share.authorAvatarUrl)
          + `<div class="cs-profile-text"><b${share.title ? "" : ' class="is-empty"'}>${escapeHtml(share.title || "用户昵称")}</b>`
          + (share.subtitle ? `<span>${escapeHtml(share.subtitle)}</span>` : "")
          + `</div><span class="cs-profile-follow">${escapeHtml(share.buttonText || "已关注")}</span></div>`;
        return wrapLink(share.url, card, "打开用户主页");
      }
      if (share?.kind === "unavailable") {
        return `<div class="cs-unavailable"><b>${escapeHtml(share.title || "视频无法查看")}</b><span>${escapeHtml(share.subtitle || "视频无法查看，请浏览其他精彩内容吧")}</span></div>`;
      }
      if (share && !share.kind && !hasChatShareEvidence(share)) {
        const text = message.text && !/^\[分享\]$/u.test(message.text) ? message.text : share.title ?? "文字消息";
        return `<div class="cs-bubble">${renderEmojiHtml(text)}</div>`;
      }
      return renderCoverCardHtml({
        photo: share?.kind === "photo",
        cover: share?.coverUrl,
        author: share?.author,
        authorAvatar: share?.authorAvatarUrl,
        multi: share?.kind === "photo" && Boolean(share.multiImage),
        location: share?.location,
        url: share?.url,
      });
    }
    case "comment": {
      const { share, comment } = message;
      const sourceName = comment?.sourceType === "image" ? "图文" : "视频";
      const commentImg = comment?.mediaType !== "video" ? safeImageUrl(comment?.mediaUrl) : null;
      const thumbImg = safeImageUrl(share?.coverUrl);
      const sourceInner = `<div class="cs-comment-source">`
        + `<div class="cs-comment-thumb">${thumbImg ? `<img src="${escapeHtml(thumbImg)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="hide" />` : ""}<span class="cs-play">${ICONS.play}</span></div>`
        + `<div><small>来自${sourceName}</small><div class="cs-clamp2">${escapeHtml(share?.title ?? "")}</div></div>`
        + `</div>`;
      return `<div class="cs-comment">`
        + `<div class="cs-comment-head">${escapeHtml(comment?.author ? `分享 @${comment.author} 的评论` : "分享评论")}</div>`
        + `<div class="cs-comment-text">${renderEmojiHtml(comment?.text || message.text)}</div>`
        + (commentImg ? `<img class="cs-comment-image" src="${escapeHtml(commentImg)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="hide" />` : "")
        + wrapLink(share?.url, sourceInner, `打开评论来源${sourceName}`)
        + `</div>`;
    }
    case "call":
      return `<div class="cs-bubble cs-inline">${ICONS.call}<span>${escapeHtml(message.callDurationSeconds != null ? `通话时长 ${clock(message.callDurationSeconds)}` : message.text || "语音通话")}</span></div>`;
    case "voice":
      return `<div class="cs-voice">`
        + `<div class="cs-voice-bar"><span class="cs-voice-play">${ICONS.smallPlay}</span>${ICONS.wave}<span>${message.callDurationSeconds ? `${Math.round(message.callDurationSeconds)}"` : ""}</span></div>`
        + (message.voiceTranscription?.status === "done" && message.text ? `<div class="cs-voice-text">${escapeHtml(message.text)}</div>` : "")
        + `</div>`;
    default:
      return `<div class="cs-bubble">${renderEmojiHtml(message.text)}</div>`;
  }
}

// 直接复用信息演绎台（ChatStudio.css）的原生抖音私信样式，并适配为可自然纵向滚动、可搜索、可打印的离线 HTML。
const STUDIO_EXPORT_CSS = `
:root {
  --cs-phone-width: 390px;
  --cs-phone-radius: 28px;
  --cs-bg: #efefef;
  --cs-font: "HarmonyOS Sans SC", "MiSans", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
  --cs-ink: #0b0b0c;
  --cs-gray: #666666;
  --cs-line: #e3e3e3;
  --cs-chip-bg: #e4e4e4;
  --cs-header-height: 49px;
  --cs-tabs-height: 43px;
  --cs-title-size: 15px;
  --cs-title-weight: 500;
  --cs-status-size: 11.6px;
  --cs-side-padding: 13.4px;
  --cs-row-gap: 14.5px;
  --cs-fold-gap: 4.5px;
  --cs-avatar-size: 37px;
  --cs-avatar-gap: 9.4px;
  --cs-time-size: 12px;
  --cs-name-size: 12px;
  --cs-bubble-radius: 10px;
  --cs-bubble-padding: 8.3px 14.4px;
  --cs-bubble-max: 272.3px;
  --cs-text-size: 15.7px;
  --cs-text-line: 23px;
  --cs-other-bg: #ffffff;
  --cs-mine-top: #6f6ff7;
  --cs-mine-bottom: #398df7;
  --cs-mine-text: #ffffff;
  --cs-mine-bg: linear-gradient(to bottom, var(--cs-mine-top) 0vh, var(--cs-mine-bottom) 100vh) fixed;
  --cs-media-width: 173.3px;
  --cs-image-max-height: 189px;
  --cs-video-height: 231px;
  --cs-card-radius: 10px;
  --cs-sticker-max: 110px;
  --cs-comment-width: 274px;
  --cs-photo-width: 189.5px;
  --cs-profile-width: 273.6px;
  --cs-unavailable-width: 243.3px;
  --cs-quote-max: 279px;
  --cs-quote-bg: #e3e3e3;
  --cs-stage-bg: #f2f3f6;
}

*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  background: var(--cs-stage-bg);
  font-family: var(--cs-font);
  color: #161823;
  -webkit-font-smoothing: antialiased;
}

.cs-export-page {
  min-height: 100vh;
  padding: 20px 12px 28px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.cs-phone {
  display: flex;
  flex-direction: column;
  width: var(--cs-phone-width);
  max-width: 100%;
  min-height: min(844px, calc(100vh - 48px));
  border-radius: var(--cs-phone-radius);
  background: var(--cs-bg);
  color: var(--cs-ink);
  box-shadow: 0 20px 60px rgb(0 0 0 / 18%);
  overflow: clip;
}
.cs-phone.is-group { --cs-row-gap: 15px; }
.cs-phone svg { display: block; flex: none; }

.cs-sticky-top {
  position: sticky;
  top: 0;
  z-index: 4;
  background: var(--cs-bg);
}

.cs-header {
  display: flex;
  align-items: center;
  flex: none;
  height: var(--cs-header-height);
  padding: 0 19px 0 20.6px;
  border-bottom: 1px solid var(--cs-line);
  background: var(--cs-bg);
}
.cs-phone.is-group .cs-header { border-bottom: 0; padding-right: 12.6px; }
.cs-head-avatar { position: relative; flex: none; margin-left: 22.3px; }
.cs-head-avatar > .cs-avatar { width: 38.5px; height: 38.5px; }
.cs-online { position: absolute; right: -2.5px; bottom: -1.5px; width: 15px; height: 15px; border: 1.5px solid var(--cs-bg); border-radius: 50%; background: #76cd48; }
.cs-header-center { flex: 1; min-width: 0; margin: 0 8px 0 12px; padding-top: 1px; }
.cs-title { display: flex; align-items: center; font-size: var(--cs-title-size); font-weight: var(--cs-title-weight); line-height: 20px; }
.cs-title > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-spark { display: flex; align-items: center; gap: 4px; flex: none; margin-left: 5px; color: #9a9a9a; font-size: 13px; font-weight: 400; }
.cs-status { font-size: var(--cs-status-size); line-height: 16px; color: var(--cs-gray); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-header-tools { display: flex; align-items: center; gap: 20px; flex: none; }
.cs-round { display: grid; place-items: center; width: 24.5px; height: 24.5px; border-radius: 50%; background: var(--cs-chip-bg); }

.cs-tabs { display: flex; flex: none; height: var(--cs-tabs-height); padding: 7px 10px 0; border-bottom: 1px solid var(--cs-line); background: var(--cs-bg); }
.cs-tabs > span { flex: 1; height: 25.6px; margin: 0 2.4px; border-radius: 6px; color: #6a6a6a; font-size: 13px; line-height: 25.6px; text-align: center; }
.cs-tabs > span.is-on { background: var(--cs-chip-bg); color: var(--cs-ink); }
.cs-tabs i { position: relative; }
.cs-tabs i::after { content: ""; position: absolute; left: 0; top: -3px; width: 6.3px; height: 6.3px; border-radius: 50%; background: #e84c5a; }

.cs-messages { position: relative; flex: 1; padding: 0 var(--cs-side-padding) 16px; }
.cs-time, .cs-system { margin: 15px 0 2px; text-align: center; font-size: var(--cs-time-size); line-height: 18px; color: var(--cs-gray); }
.cs-system { padding: 0 24px; white-space: pre-wrap; }
.cs-row { display: flex; align-items: flex-start; gap: var(--cs-avatar-gap); margin-top: var(--cs-row-gap); }
.cs-row.is-mine { flex-direction: row-reverse; }
.cs-row.is-folded { margin-top: var(--cs-fold-gap); }
.cs-row.is-folded > .cs-avatar { visibility: hidden; height: 0; }
.cs-avatar > svg { width: 100%; height: 100%; }
.cs-avatar { display: block; overflow: hidden; flex: none; width: var(--cs-avatar-size); height: var(--cs-avatar-size); border-radius: 50%; object-fit: cover; background: #bdbdbd; }
.cs-avatar[hidden] { display: none; }
.cs-phone:not(.is-group) .cs-row > .cs-avatar, .cs-row.is-mine > .cs-avatar { margin-top: 1px; }
.cs-content { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; }
.cs-row.is-mine .cs-content { align-items: flex-end; }
.cs-name { display: flex; align-items: center; gap: 5px; margin: 0 0 4px 1px; font-size: var(--cs-name-size); line-height: 17px; color: var(--cs-gray); }
.cs-tag { padding: 0 3.5px; border-radius: 3px; background: var(--cs-line); font-size: 10.8px; line-height: 15.5px; }
.cs-inline-emoji { display: inline-block; width: 1.25em; height: 1.25em; margin: 0 1px; vertical-align: -0.28em; }
.cs-bubble {
  max-width: var(--cs-bubble-max);
  padding: var(--cs-bubble-padding);
  border-radius: var(--cs-bubble-radius);
  background: var(--cs-other-bg);
  font-size: var(--cs-text-size);
  line-height: var(--cs-text-line);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.cs-row.is-mine .cs-bubble { background: var(--cs-mine-bg); color: var(--cs-mine-text); }
.cs-inline { display: flex; align-items: center; gap: 6px; }

.cs-link { color: inherit; text-decoration: none; display: block; }
.cs-link:hover { opacity: 0.92; }

.cs-quote { display: flex; align-items: center; gap: 10px; max-width: var(--cs-quote-max); margin-top: 5px; padding: 6.5px 6.5px 6.5px 14.5px; border-radius: 8px; background: var(--cs-quote-bg); color: #5c5c5c; font-size: 12.6px; line-height: 18.5px; }
.cs-quote > span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; min-height: 45.5px; align-content: center; }
.cs-quote > img { flex: none; width: 45.5px; height: 45.5px; border-radius: 5px; object-fit: cover; }

.cs-voice { max-width: var(--cs-bubble-max); border-radius: var(--cs-bubble-radius); background: var(--cs-other-bg); font-size: var(--cs-text-size); line-height: var(--cs-text-line); }
.cs-voice-bar { display: flex; align-items: center; height: 50px; padding: 0 22px 0 14px; }
.cs-voice-play { display: grid; place-items: center; width: 24px; height: 24px; margin-right: 12px; border-radius: 50%; background: #f1f1f3; }
.cs-voice-bar > span:last-child { margin-left: 15px; }
.cs-voice-text { margin: 0 12px; padding: 10px 2px 8.5px; border-top: 1px solid #e8e8e8; white-space: pre-wrap; overflow-wrap: anywhere; }
.cs-row.is-mine .cs-voice { background: var(--cs-mine-bg); color: var(--cs-mine-text); }
.cs-row.is-mine .cs-voice-play { background: rgb(255 255 255 / 22%); }
.cs-row.is-mine .cs-voice-text { border-top-color: rgb(255 255 255 / 30%); }

.cs-media, .cs-sticker { position: relative; overflow: hidden; }
.cs-media { border-radius: var(--cs-card-radius); }
video.cs-media { max-width: var(--cs-bubble-max); max-height: 360px; }
.cs-media > img { display: block; max-width: var(--cs-media-width); max-height: var(--cs-image-max-height); min-width: 60px; }
.cs-media-empty { display: grid; place-items: center; width: 132px; height: 132px; background: #e3e3e3; color: #b4b4b4; }
.cs-media-empty.is-sticker { width: 96px; height: 96px; border-radius: 10px; }
.cs-media-empty[hidden] { display: none; }
.cs-sticker > img { display: block; max-width: var(--cs-sticker-max); max-height: var(--cs-sticker-max); }

.cs-card { width: var(--cs-media-width); overflow: hidden; border-radius: var(--cs-card-radius); background: var(--cs-other-bg); }
.cs-card.is-photo { width: var(--cs-photo-width); }
.cs-cover { position: relative; height: var(--cs-video-height); background: linear-gradient(100deg, #2b1a1c, #1a1820 60%, #17161b); }
.cs-card.is-photo > .cs-cover { height: auto; aspect-ratio: 3 / 4; }
.cs-cover > img, .cs-cover > video { display: block; width: 100%; height: 100%; object-fit: cover; }
.cs-play { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
.cs-video-author { position: absolute; left: 10px; right: 10px; bottom: 8.3px; display: flex; align-items: center; gap: 7.5px; color: #fff; font-size: 12px; line-height: 20px; text-shadow: 0 0 3px rgb(0 0 0 / 45%); }
.cs-video-author > .cs-avatar { width: 20.2px; height: 20.2px; }
.cs-video-author > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-photo-multi { position: absolute; top: 11.5px; right: 12px; filter: drop-shadow(0 0 2px rgb(0 0 0 / 35%)); }
.cs-card.is-photo .cs-video-author { left: 11.2px; bottom: 11.2px; gap: 7px; font-size: 12.6px; line-height: 23px; }
.cs-card.is-photo .cs-video-author > .cs-avatar { width: 23px; height: 23px; }
.cs-place { display: flex; align-items: center; gap: 13.3px; height: 44.5px; padding: 0 14.4px; font-size: 12.8px; }
.cs-place > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.cs-profile { display: flex; align-items: center; width: var(--cs-profile-width); max-width: 100%; height: 78.6px; padding: 0 14.4px 0 11.2px; border-radius: var(--cs-card-radius); background: var(--cs-other-bg); }
.cs-profile > .cs-avatar { width: 56.7px; height: 56.7px; }
.cs-profile-text { flex: 1; min-width: 0; margin: 0 8px 0 7.6px; }
.cs-profile-text > b, .cs-profile-text > span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-profile-text > b { font-size: 16px; font-weight: 500; line-height: 22px; }
.cs-profile-text > b.is-empty { color: #b0b0b0; font-weight: 400; }
.cs-profile-text > span { margin-top: 1px; font-size: 12px; line-height: 17px; color: var(--cs-gray); }
.cs-profile-follow { flex: none; min-width: 70.4px; height: 31px; padding: 0 12px; border-radius: 6px; background: #f3f3f3; color: #a0a0a0; font-size: 12.4px; line-height: 31px; text-align: center; white-space: nowrap; }

.cs-unavailable { width: var(--cs-unavailable-width); max-width: 100%; padding: 8.2px 13px 8.8px; border-radius: 8.5px; background: #e4e4e4; }
.cs-unavailable > b { display: block; font-size: 17px; font-weight: 400; line-height: 24px; color: #555557; overflow-wrap: anywhere; }
.cs-unavailable > span { display: block; margin-top: 3px; font-size: 14.4px; line-height: 17px; color: #909090; white-space: pre-wrap; overflow-wrap: anywhere; }

.cs-comment { width: var(--cs-comment-width); max-width: 100%; padding: 13px 18.5px 13.5px; border-radius: var(--cs-card-radius); background: var(--cs-other-bg); }
.cs-comment-head { font-size: 13px; line-height: 22px; color: var(--cs-gray); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-comment-text { margin-top: 2px; font-size: 15.2px; line-height: 28px; white-space: pre-wrap; overflow-wrap: anywhere; }
.cs-comment-image { display: block; max-width: 102px; max-height: 136px; margin-top: 10px; border-radius: 6px; }
.cs-comment-source { display: flex; gap: 9.5px; margin-top: 13px; padding-top: 13px; border-top: 1px solid #e8e8e8; }
.cs-comment-thumb { position: relative; flex: none; width: 66px; height: 66px; border-radius: 6px; overflow: hidden; background: linear-gradient(100deg, #2b1a1c, #17161b); }
.cs-comment-thumb > img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cs-comment-source > div:last-child { min-width: 0; padding-top: 2px; font-size: 14px; line-height: 20px; }
.cs-comment-source small { display: block; margin-bottom: 2px; font-size: 14px; color: var(--cs-gray); }
.cs-clamp2 { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }

.cs-bottom { position: sticky; bottom: 0; z-index: 4; flex: none; padding: 8px 0 10px; background: var(--cs-bg); }
.cs-inputbar { display: flex; align-items: center; gap: 18.4px; height: 45.5px; margin: 0 8.3px; padding: 0 9.4px 0 11.5px; border-radius: 10px; background: #fff; }
.cs-inputbar > span { flex: 1; min-width: 0; margin-left: 1px; color: #666; font-size: 15.2px; white-space: nowrap; overflow: hidden; }

.cs-export-notes {
  width: var(--cs-phone-width);
  max-width: 100%;
  padding: 0 8px;
  color: #8f959e;
  font-size: 12px;
  line-height: 18px;
  text-align: center;
}

@media (max-width: 440px) {
  .cs-export-page { padding: 0; background: var(--cs-bg); }
  .cs-phone { width: 100%; min-height: 100vh; border-radius: 0; box-shadow: none; }
  .cs-export-notes { padding: 10px 14px 16px; }
}

@media print {
  html, body, .cs-export-page { background: #ffffff; padding: 0; }
  .cs-phone { box-shadow: none; border-radius: 0; min-height: auto; }
  .cs-sticky-top, .cs-bottom { position: static; }
  .cs-row.is-mine .cs-bubble, .cs-row.is-mine .cs-voice { background: linear-gradient(to bottom, #6f6ff7, #398df7); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .cs-row, .cs-system { break-inside: avoid; }
}
`.trim();

// 图片或小表情离线链接过期时自动回退，不显示裂图。
const FALLBACK_SCRIPT = `
document.addEventListener("error",function(e){
  var el=e.target;
  if(!el||el.tagName!=="IMG")return;
  var text=el.getAttribute("data-fallback-text");
  if(text!==null){el.replaceWith(document.createTextNode(text));return;}
  var mode=el.getAttribute("data-fallback");
  if(mode==="next"){
    el.hidden=true;
    if(el.nextElementSibling)el.nextElementSibling.hidden=false;
  }else if(mode==="hide"){
    el.hidden=true;
  }
},true);
`.trim();

export function studioConversationHtml(
  conversation: StudioConversation,
  options: { notes?: readonly string[]; now?: Date; chatContent?: ChatExportContent; files?: MediaFiles } = {},
): string {
  const group = conversation.type === "group";
  const members = new Map(conversation.members.map((member) => [member.id, member]));
  const now = options.now ?? (conversation.referenceTime ? new Date(conversation.referenceTime) : new Date());
  const headAvatar = renderAvatarHtml(headerAvatarSrc(conversation));

  const headerHtml = `<div class="cs-sticky-top">`
    + `<header class="cs-header">`
    + ICONS.back
    + `<div class="cs-head-avatar">${headAvatar}${group ? `<span class="cs-online"></span>` : ""}</div>`
    + `<div class="cs-header-center">`
    + `<div class="cs-title"><span>${escapeHtml(conversation.title)}</span>`
    + (!group && conversation.sparkDays ? `<span class="cs-spark">${ICONS.spark}${conversation.sparkDays}</span>` : "")
    + `</div>`
    + (conversation.status ? `<div class="cs-status">${escapeHtml(conversation.status)}</div>` : "")
    + `</div>`
    + (group ? `<span class="cs-round">${ICONS.up}</span>` : `<div class="cs-header-tools">${ICONS.phone}${ICONS.more}</div>`)
    + `</header>`
    + (group
      ? `<div class="cs-tabs">${TABS.map((tab, i) => `<span${i === 0 ? ' class="is-on"' : ""}>${tab}${i === 1 || i === 2 ? "<i></i>" : ""}</span>`).join("")}</div>`
      : "")
    + `</div>`;

  const rows: string[] = [];
  conversation.messages.forEach((message, index) => {
    const previous = conversation.messages[index - 1];
    if (showsTimeDivider(previous?.timestamp, message.timestamp)) {
      const label = message.timestampInferred ? "时间未提供" : formatChatTime(message.timestamp, now);
      const stamp = message.timestampInferred ? "时间未提供" : formatFullStamp(message.timestamp);
      rows.push(`<div class="cs-time" title="${escapeHtml(stamp)}">${escapeHtml(label)}</div>`);
    }
    if (message.type === "system") {
      rows.push(`<div class="cs-system">${escapeHtml(message.text)}</div>`);
      return;
    }
    const sender = members.get(message.senderId);
    const mine = Boolean(conversation.selfId) && message.senderId === conversation.selfId;
    const folded = foldsWithPrevious(previous, message);
    const nameHtml = group && !mine && !folded
      ? `<div class="cs-name">${escapeHtml(sender?.name ?? "")}${sender?.tag ? `<span class="cs-tag">${escapeHtml(sender.tag)}</span>` : ""}</div>`
      : "";
    const quoteImg = message.quote?.mediaUrl ? safeImageUrl(message.quote.mediaUrl) : null;
    const quoteHtml = message.quote
      ? `<div class="cs-quote"><span>${escapeHtml(message.quote.text)}</span>${quoteImg ? `<img src="${escapeHtml(quoteImg)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="hide" />` : ""}</div>`
      : "";
    rows.push(
      `<div class="cs-row${mine ? " is-mine" : ""}${folded ? " is-folded" : ""}">`
      + renderAvatarHtml(sender?.avatar)
      + `<div class="cs-content">${nameHtml}${renderMessageBodyHtml(message, options.chatContent, options.files?.get(index))}${quoteHtml}</div>`
      + `</div>`,
    );
  });

  const notesHtml = options.notes?.length
    ? `<aside class="cs-export-notes" role="note">${options.notes.map((line) => `<div>${escapeHtml(line)}</div>`).join("")}</aside>`
    : "";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(conversation.title)} · 抖音聊天记录</title>
<style>${STUDIO_EXPORT_CSS}</style>
</head>
<body>
<main class="cs-export-page">
  <section class="cs-phone${group ? " is-group" : ""}" aria-label="${escapeHtml(conversation.title)} 聊天记录">
    ${headerHtml}
    <div class="cs-messages">${rows.join("\n")}</div>
    <footer class="cs-bottom" aria-hidden="true">
      <div class="cs-inputbar">${ICONS.grid}<span>发消息或按住说话...</span>${ICONS.voice}${ICONS.emoji}${ICONS.plus}</div>
    </footer>
  </section>
  ${notesHtml}
</main>
<script>${FALLBACK_SCRIPT}</script>
</body>
</html>`;
}

export function conversationHtml(
  data: ConversationExportData,
  selfId: string | null,
  options: ConversationHtmlOptions = {},
): string {
  const raw = JSON.stringify(selfId ? { ...data, selfId } : data);
  const parsed = parseStudioImport(raw, "json");
  const conversation: StudioConversation = {
    ...parsed,
    sparkDays: options.sparkDays ?? parsed.sparkDays,
    status: options.status ?? parsed.status,
  };
  return studioConversationHtml(conversation, {
    chatContent: data.chatContent,
    files: options.files,
    notes: options.notes ?? data.warnings,
    now: options.now,
  });
}
