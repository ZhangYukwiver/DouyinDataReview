import page from "./inbox.html";
import script from "./inbox.js";
import { fields, retention, route, ticketId, validToken } from "./protocol.mjs";
import { deliver, pending, store } from "./d1.mjs";
import { sendNotice } from "./workerMail.mjs";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    return route({
      method: request.method, path: url.pathname + url.search,
      headers: request.headers, body: request.body,
    }, {
      token: env.FEEDBACK_ADMIN_TOKEN, page, script,
      // 仅在边缘限流器使用请求来源，不入库、不进入邮件。
      async allow(kind) {
        const ip = request.headers.get("cf-connecting-ip") || "local";
        const result = await env.THROTTLE.limit({ key: kind + ":" + ip });
        return result.success;
      },
      async insert(key, payload) {
        if (!validToken(env.FEEDBACK_ADMIN_TOKEN) || !env.FEEDBACK_MAIL_FROM || !env.FEEDBACK_MAIL_TO ||
            !env.FEEDBACK_SMTP_HOST || !env.FEEDBACK_SMTP_USER || !env.FEEDBACK_SMTP_PASS || env.FEEDBACK_CHANNEL !== "smtp") {
          return { status: 503 };
        }
        const result = await store(env.DB, key, payload, ticketId(), Date.now());
        if (result.status === 201) {
          ctx.waitUntil(deliver(env.DB, result.ticket, sendNotice, env).catch(() => {
            // 落库后投递失败由定时任务重试，异常原文可能含邮件地址或登录信息。
            console.warn("反馈通知暂未完成", result.ticket);
          }));
        }
        return result;
      },
      async read(ticket) {
        const since = Date.now() - retention;
        const query = ticket
          ? env.DB.prepare("SELECT " + fields + " FROM reports WHERE ticket=? AND created>=?").bind(ticket, since)
          : env.DB.prepare("SELECT " + fields + " FROM reports WHERE created>=? ORDER BY created DESC, rowid DESC LIMIT 50").bind(since);
        return (await query.all()).results;
      },
    });
  },

  async scheduled(event, env) {
    const now = Date.now();
    // 只在整点清理，按索引找过期行。历史报告即使尚未清除也不会再展示或补发。
    if (new Date(event.scheduledTime).getUTCMinutes() === 0) {
      await env.DB.prepare("DELETE FROM reports WHERE created<?").bind(now - retention).run();
    }
    const rows = await pending(env.DB, now);
    await Promise.all(rows.map(({ ticket }) => deliver(env.DB, ticket, sendNotice, env)));
  },
};
