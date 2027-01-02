import { WorkerMailer, LogLevel } from "worker-mailer";
import { encodedSubject, notificationSubject, notificationText } from "./protocol.mjs";

export async function sendNotice(env, ticket, report) {
  const from = env.FEEDBACK_MAIL_FROM, to = env.FEEDBACK_MAIL_TO;
  const valid = address => typeof address === "string" && /^[^\s@,;<>]+@[^\s@,;<>]+$/u.test(address);
  if (!valid(from) || !valid(to)) throw new Error("请配置单个收发邮箱");
  const subject = notificationSubject(ticket, report);
  const text = notificationText(ticket, report);
  // 只用隐式 TLS，禁止不加密的 SMTP 和 STARTTLS 降级。收件人只取服务端配置。
  if (env.FEEDBACK_CHANNEL !== "smtp" || !env.FEEDBACK_SMTP_HOST ||
      !env.FEEDBACK_SMTP_USER || !env.FEEDBACK_SMTP_PASS) throw new Error("SMTP 配置不完整");
  const mailer = await WorkerMailer.connect({
    host: env.FEEDBACK_SMTP_HOST, port: 465, secure: true, startTls: false,
    authType: ["login", "plain"], logLevel: LogLevel.NONE, socketTimeoutMs: 5000, responseTimeoutMs: 5000,
    credentials: { username: env.FEEDBACK_SMTP_USER, password: env.FEEDBACK_SMTP_PASS },
  });
  try {
    await mailer.send({ from: { email: from }, to: { email: to }, subject, headers: { Subject: encodedSubject(subject) }, text });
  } finally {
    // SMTP 已接受 DATA 后，断开连接失败不应触发第二次投递。
    await mailer.close().catch(() => {});
  }
}
