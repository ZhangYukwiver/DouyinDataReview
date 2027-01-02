import { randomBytes, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { operations, platforms, reportRows, reportStage, factRows, timelineRows, frequencies, impacts, validKey, validReport, validTicket } from "../../src/services/feedbackSchema.ts";
import { diagnose } from "../../src/services/feedbackDiagnosis.ts";
import { OFFICIAL_FEEDBACK_URL } from "../../desktop/feedbackEndpoint.mjs";

const inbox = new URL(OFFICIAL_FEEDBACK_URL).origin;
export function notificationSubject(ticket, report) {
  return [operations[report.operation], diagnose(report).reason, "v" + report.version, ticket].join("｜");
}

// worker-mailer 默认只生成一个 encoded-word。按 UTF-8 字符边界分段，首行给 Subject 前缀留空间。
export function encodedSubject(subject) {
  const parts = [];
  let chunk = "";
  for (const char of subject) {
    if (Buffer.byteLength(chunk + char) > 39) { parts.push(chunk); chunk = ""; }
    chunk += char;
  }
  parts.push(chunk);
  return parts.map(part => "=?UTF-8?B?" + Buffer.from(part).toString("base64") + "?=").join("\r\n ");
}

export function notificationText(ticket, report) {
  const { reason, suggestion } = diagnose(report);
  const d = report.diagnostics;
  const lines = [
    platforms[report.platform] + " · " + operations[report.operation] + " · " + reportStage(report),
    reason + (report.code === "unknown" ? "" : "（" + report.code + "）"),
    report.os + " · " + report.client + " · v" + report.version,
    "发生时间　" + new Date(report.occurred).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) + "（北京时间）",
    "近 5 分钟内本机同类失败 " + report.occurrences + " 次",
    ...factRows(report).map(([label, value]) => label + "　" + value),
  ];
  if (d?.frequency) lines.push("用户选择的频率　" + frequencies[d.frequency]);
  if (d?.impact) lines.push("使用影响　" + impacts[d.impact]);
  if (d?.note) lines.push("用户已补充说明，登录后台后可查看。");
  lines.push("", "排查建议", suggestion, "", "反馈编号　" + ticket, "查看完整报告（需登录）", inbox + "/#report=" + ticket);
  return lines.join("\n");
}

export const ticketId = () => "DY-" + randomBytes(6).toString("hex").toUpperCase().match(/.{4}/g).join("-");
export const fields = "ticket, payload, created, attempts, delivered";
export const retention = 30 * 86400000;
export const validToken = value => typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
export function details(row) {
  const { payload, ...meta } = row;
  const report = JSON.parse(payload);
  const d = report.diagnostics;
  return {
    ...meta, occurred: report.occurred, rows: reportRows(report), ...diagnose(report),
    timeline: timelineRows(report), note: d?.note,
    frequency: d?.frequency && frequencies[d.frequency], impact: d?.impact && impacts[d.impact],
  };
}
function authorized(header, token) {
  if (!header || !validToken(token)) return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(header), b = encoder.encode("Bearer " + token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
const uploadHeaders = {
  ...headers,
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST",
  "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key",
};

// 收件端只允许受限 JSON，管理凭证和任何上传内容都不会写进访问日志。
export async function route({ method, path, headers: input, body }, { token, page, script, insert, read, allow }) {
  const upload = path === "/v1/feedback";
  const reply = (status, data = {}) => status === 204 ? new Response(null, { status, headers: uploadHeaders })
    : Response.json(data, { status, headers: upload ? uploadHeaders : headers });
  try {
    if (upload) {
      if (method === "OPTIONS") return reply(204);
      if (method !== "POST") return reply(405);
      const key = input.get("idempotency-key");
      if (input.has("authorization") || input.has("cookie") || !validKey(key)) return reply(400);
      if (!/^application\/json(?:;|$)/i.test(input.get("content-type") ?? "")) return reply(415);
      if (Number(input.get("content-length")) > 8192) return reply(413);
      if (!body) return reply(400);
      const bytes = new Uint8Array(8192);
      let size = 0;
      for await (const chunk of body) {
        if (size + chunk.length > bytes.length) return reply(413);
        bytes.set(chunk, size);
        size += chunk.length;
      }
      let report;
      try { report = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size))); }
      catch { return reply(400); }
      if (size > 2048 && report?.diagnostics?.schema !== 2) return reply(413);
      if (!validReport(report)) return reply(422);
      if (allow && !await allow("submit")) return reply(429);
      const result = await insert(key, JSON.stringify(report));
      return reply(result.status, result.ticket ? { ticket: result.ticket } : {});
    }
    if (method !== "GET" || !validToken(token)) return reply(404);
    if (path === "/" || path === "/inbox.js") {
      const html = path === "/";
      return new Response(html ? page : script, {
        headers: { ...headers, "Content-Type": (html ? "text/html" : "text/javascript") + "; charset=utf-8" },
      });
    }
    if (!authorized(input.get("authorization"), token)) {
      if (allow && !await allow("login")) return reply(429);
      return reply(401);
    }
    const prefix = "/admin/reports";
    const ticket = path.startsWith(prefix + "/") ? path.slice(prefix.length + 1) : null;
    if (path !== prefix && !validTicket(ticket)) return reply(404);
    const rows = await read(ticket);
    if (ticket && !rows.length) return reply(404);
    return reply(200, rows.map(details));
  } catch {
    // 不向客户端或日志转发数据库异常、请求原文和认证信息。
    return reply(500);
  }
}
