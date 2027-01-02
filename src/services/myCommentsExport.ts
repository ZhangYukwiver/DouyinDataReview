import type { PersonalRecordCollection, PersonalVideoRecord } from "../domain/personalRecords";
import { localDay, localStamp, saveFile } from "./conversationExport";
import { escapeHtml } from "./conversationHtml";
import type { MyComment } from "./localCollector";

export type CommentExportFormat = "html" | "txt" | "json";
export type CommentThread = MyComment & { videoUrl: string | null };

// 在应用里发的评论可能只有作品编号。页面和文件都从本机记录补齐作品信息，回复始终跟着原评论。
export function commentThreads(comments: MyComment[], records: PersonalRecordCollection): CommentThread[] {
  if (!comments.length) return [];
  const known = new Map<string, PersonalVideoRecord>();
  for (const list of [records.watch_history, records.liked_videos, records.favorite_videos]) {
    for (const record of list) {
      if (record.videoId && !known.has(record.videoId)) known.set(record.videoId, record);
    }
  }
  return comments.map(comment => {
    const { videoId, video } = comment;
    const fallback = videoId ? known.get(videoId) : null;
    return {
      ...comment,
      videoUrl: videoId ? `https://www.douyin.com/video/${encodeURIComponent(videoId)}` : null,
      video: fallback ? {
        title: video?.title || fallback.title, author: video?.author || fallback.author, coverUrl: video?.coverUrl || fallback.coverUrl || null,
      } : video,
    };
  });
}

// 导出只保留阅读和整理需要的字段，不带签名封面、头像地址和用户账号。
function portableThread({ id, text, at, likes, source, videoId, videoUrl, video, replies }: CommentThread) {
  return {
    id, text, at, likes, source, videoId, videoUrl,
    video: video && { title: video.title, author: video.author },
    replies: replies.map(reply => ({
      id: reply.id, at: reply.at, text: reply.text, user: { name: reply.user.name }, label: reply.label,
      replyToName: reply.replyToName, quote: reply.quote,
    })),
  };
}

function renderThread(comment: CommentThread, index: number, html: boolean) {
  const { video, videoUrl, replies } = comment;
  const title = [video?.title, video?.author && `@${video.author}`].filter(Boolean).join(" · ") || "抖音作品";
  const link = videoUrl || "视频链接不可用";
  const mine = comment.text ?? "（未读到评论原文）";
  const meta = [localStamp(comment.at), comment.likes !== null && `${comment.likes} 赞`, `${replies.length} 条回复`].filter(Boolean).join(" · ");
  const rows = replies.map(reply => {
    const by = [reply.user.name, reply.label, localStamp(reply.at)].filter(Boolean).join(" · ");
    const quote = Object.hasOwn(reply, "quote") ? `回复 ${reply.replyToName ? "@" + reply.replyToName : "楼里的人"}：${reply.quote ?? "…"}` : "";
    if (!html) return `  ↳ ${by}\r\n${quote ? "    " + quote + "\r\n" : ""}    ${reply.text}`;
    return `<li><small>${escapeHtml(by)}</small>${quote ? `<blockquote>${escapeHtml(quote)}</blockquote>` : ""}<p>${escapeHtml(reply.text)}</p></li>`;
  });
  if (!html) return [`${index + 1}. ${title}`, link, `我 · ${meta}`, mine, ...rows].join("\r\n");
  return `<article><h2>${index + 1}. ${escapeHtml(title)}</h2>
    ${videoUrl ? `<a href="${escapeHtml(videoUrl)}" rel="noopener noreferrer" target="_blank">${escapeHtml(link)}</a>` : `<small>${link}</small>`}
    <p class="mine">${escapeHtml(mine)}</p><small>我 · ${escapeHtml(meta)}</small>
    ${rows.length ? `<ul>${rows.join("")}</ul>` : ""}</article>`;
}

export function commentsBlob(threads: CommentThread[], format: CommentExportFormat, now: Date) {
  if (format === "json") {
    const data = { exportedAt: now.toISOString(), comments: threads.map(portableThread) };
    return new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
  }
  const summary = `${threads.length} 条评论 · ${threads.reduce((n, item) => n + item.replies.length, 0)} 条回复 · ${localDay(now)} 导出`;
  const content = threads.map((comment, index) => renderThread(comment, index, format === "html")).join("\r\n\r\n");
  if (format === "txt") return new Blob([`\uFEFF我的评论\r\n${summary}\r\n\r\n${content}`], { type: "text/plain;charset=utf-8" });
  return new Blob([`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>我的评论 · 抖音</title><style>
body{max-width:720px;margin:32px auto;padding:0 16px;color:#20232c;background:#f5f6f8;font:15px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,p{margin:0}h1{font-size:26px}h2{font-size:16px}a{color:#166b75;font-size:14px}
article{background:white;padding:20px;margin:18px 0;border-radius:14px;border:1px solid #e4e7eb}
p,blockquote{white-space:pre-wrap}.mine{font-weight:600;font-size:17px;margin-top:16px}
small,blockquote{color:#596574;font-size:13px}blockquote{margin:6px 0;padding-left:10px;border-left:3px solid #c8d4da}
ul{list-style:none;margin:16px 0 0;padding:0 0 0 18px;border-left:2px solid #d4e7e7}li+li{margin-top:12px}
</style><body><h1>我的评论</h1><small>${summary}</small>${content}</body></html>`], { type: "text/html;charset=utf-8" });
}

export function saveMyComments(threads: CommentThread[], format: CommentExportFormat) {
  const now = new Date();
  const name = `抖音_我的评论_${localDay(now)}.${format}`;
  saveFile(commentsBlob(threads, format, now), name);
  return name;
}
