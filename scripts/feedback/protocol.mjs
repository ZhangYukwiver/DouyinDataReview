import { randomBytes, timingSafeEqual } from "node:crypto";
import { operations, platforms, reportRows, stages, symptoms, validKey, validReport, validTicket } from "../../src/services/feedbackSchema.ts";

export function notificationText(ticket, report) {
  return ["DouyinDataReview 收到反馈 " + ticket, platforms[report.platform] + " · " + operations[report.operation] +
    " · " + stages[report.stage], symptoms[report.symptom] + " · " + report.code + " · v" + report.version].join("\n");
}

export const ticketId = () => "DY-" + randomBytes(6).toString("hex").toUpperCase().match(/.{4}/g).join("-");
export const fields = "ticket, payload, created, attempts, delivered";
export const retention = 30 * 86400000;
export const validToken = value => typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
export function details(row) {
  const { payload, ...meta } = row;
  const report = JSON.parse(payload);
  return { ...meta, occurred: report.occurred, rows: reportRows(report) };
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
      if (Number(input.get("content-length")) > 2048) return reply(413);
      if (!body) return reply(400);
      const bytes = new Uint8Array(2048);
      let size = 0;
      for await (const chunk of body) {
        if (size + chunk.length > bytes.length) return reply(413);
        bytes.set(chunk, size);
        size += chunk.length;
      }
      let report;
      try { report = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size))); }
      catch { return reply(400); }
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
