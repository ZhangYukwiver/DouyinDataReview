// 正式客户端和打包脚本使用同一地址，不依赖发版机的环境变量。
export const OFFICIAL_FEEDBACK_URL = "https://feedback.kwiverweb.top/v1/feedback";
export function appFeedbackEndpoint(override) {
  const configured = override?.trim();
  return feedbackEndpoint(configured || OFFICIAL_FEEDBACK_URL);
}

// 公开的收件地址也是桌面 CSP 放行的唯一新目标。开发时只允许回环地址走 HTTP。
export function feedbackEndpoint(input) {
  if (typeof input !== "string" || !/^https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/v1\/feedback$/.test(input)) return null;
  try {
    const u = new URL(input);
    if (u.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(u.hostname)) return null;
    return u.href;
  } catch { return null; }
}

export const validTicket = value => typeof value === "string" && /^DY-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/u.test(value);

// 被工作台和启动失败时的原生窗口共用。不接受 HTTP 重定向，不携带登录状态。
export async function postFeedback(url, key, report, send = fetch) {
  if (!feedbackEndpoint(url)) throw new Error("此版本尚未配置反馈服务，可复制下方摘要。");
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 12000);
  try {
    const response = await send(url, {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(report), credentials: "omit", referrerPolicy: "no-referrer",
      cache: "no-store", redirect: "error", signal: stop.signal,
    });
    const result = response.ok ? await response.json() : null;
    if (validTicket(result?.ticket)) return result.ticket;
  } catch { /* 不把传输层错误文本带进提示。 */ }
  finally { clearTimeout(timer); }
  throw new Error("未收到回执。可以稍后重试同一份报告，不会重复创建。");
}
