import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { notificationSubject, notificationText } from "./protocol.mjs";

const run = promisify(execFile);
function emailChannel(env) {
  const { FEEDBACK_SMTP_HOST: host, FEEDBACK_SMTP_USER: user, FEEDBACK_SMTP_PASS: pass,
    FEEDBACK_MAIL_FROM: from, FEEDBACK_MAIL_TO: to } = env;
  const port = Number(env.FEEDBACK_SMTP_PORT || 465);
  const mailbox = value => typeof value === "string" && /^[^\s@,;<>]+@[^\s@,;<>]+$/u.test(value);
  if (!host || !user || !pass || !mailbox(from) || !mailbox(to) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("请检查 SMTP 地址、登录配置和单个收发邮箱");
  // 只在邮件服务器安装这一项依赖，不打进桌面端或其它接收端。
  const mailer = createRequire(import.meta.url)("nodemailer");
  const transport = mailer.createTransport({
    host, port, secure: port === 465 || env.FEEDBACK_SMTP_SECURE === "1", requireTLS: true,
    auth: { user, pass }, connectionTimeout: 10000, greetingTimeout: 8000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return async (subject, text) => {
    const receipt = await transport.sendMail({ from, to, subject, text });
    if (receipt.accepted?.length !== 1 || receipt.rejected?.length) throw new Error("邮件未被接受");
  };
}

export function sendTestMail(settings) {
  return emailChannel(settings)("【邮件连通性测试】", "这是一封 DouyinDataReview 反馈通知测试邮件。没有发生故障，也没有创建反馈记录。");
}

export function notifier(env = process.env, send = fetch) {
  const url = env.FEEDBACK_WEBHOOK_URL;
  const channel = env.FEEDBACK_CHANNEL || (url ? "webhook" : process.platform === "darwin" ? "mac" : "console");
  if (!["mac", "console", "webhook", "wecom", "feishu", "smtp"].includes(channel)) throw new Error("无效的 FEEDBACK_CHANNEL");
  const email = channel === "smtp" ? emailChannel(env) : null;
  if (!email && !["mac", "console"].includes(channel)) {
    if (!URL.canParse(url) || new URL(url).protocol !== "https:") throw new Error("请配置 HTTPS 通知地址");
  }
  return async ({ ticket, report: r }) => {
    const text = notificationText(ticket, r);
    if (channel === "console") { console.log(text); return; }
    if (email) return email(notificationSubject(ticket, r), text);
    if (channel === "mac") {
      await run("/usr/bin/osascript", ["-e", 'on run argv\n display notification (item 1 of argv) with title "工作台反馈"\nend run', text], { timeout: 6000 });
      return;
    }
    const body = channel === "wecom" ? { msgtype: "text", text: { content: text } }
      : channel === "feishu" ? { msg_type: "text", content: { text } } : { ticket, text };
    const response = await send(url, {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": ticket,
        ...(channel === "webhook" && env.FEEDBACK_WEBHOOK_TOKEN ? { Authorization: "Bearer " + env.FEEDBACK_WEBHOOK_TOKEN } : {}) },
      redirect: "error", body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("通知请求失败");
    if (channel === "webhook") { await response.body?.cancel(); return; }
    const result = await response.json();
    if ((channel === "feishu" ? result.code : result.errcode) !== 0) throw new Error("通知平台未确认");
  };
}
