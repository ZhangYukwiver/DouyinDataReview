import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createReceiver } from "./server.mjs";
import { notifier } from "./notify.mjs";
import { encodedSubject, notificationText, notificationSubject } from "./protocol.mjs";
import { feedbackEndpoint } from "../../desktop/feedbackEndpoint.mjs";
import { startupFeedback } from "../../desktop/startupFeedback.mjs";
import { protect } from "./windows.mjs";
import { clearFeedback, makeReport, recentFeedback, rememberFailure, submitFeedback, uploadReport } from "../../src/services/feedback";
import { FeedbackTrace, downloadTrace } from "../../src/services/feedbackTrace";

const token = "t".repeat(36);
const auth = { Authorization: "Bearer " + token };
const fixture = () => rememberFailure({ operation: "sync", platform: "bilibili", code: "bilibili_pagination_incomplete",
  mode: "full", cause: "机密文本 /Users/Alice/a.txt?Cookie=secret" });
let runtime, root, directory;
async function start(notify = vi.fn(), options = {}) {
  runtime = createReceiver({ file: ":memory:", token, notify, ...options });
  await new Promise(resolve => runtime.server.listen(0, "127.0.0.1", resolve));
  root = "http://127.0.0.1:" + runtime.server.address().port;
}
const send = (report, key = "0".repeat(32)) => fetch(root + "/v1/feedback", {
  method: "POST", headers: { "Idempotency-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(report),
});
const query = (ticket, headers = auth) => fetch(root + "/admin/reports" + (ticket ? "/" + ticket : ""), { headers });

afterEach(async () => {
  await runtime?.close();
  runtime = null;
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = null;
  clearFeedback();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("故障反馈", () => {
  it("旧报告不改变存量字段，导入不再显示打包，也不会推断原文件大小", async () => {
    const notify = vi.fn();
    await start(notify);
    const { diagnostics, ...legacy } = fixture().report;
    const report = { ...legacy, operation: "import", stage: "archive", mode: "normal", code: "unknown", symptom: "error" };
    const result = await send(report);
    expect(result.status).toBe(201);
    const { ticket } = await result.json();
    const [detail] = await (await query(ticket)).json();
    expect(detail.reason).toBe("具体原因未识别");
    expect(detail.timeline).toEqual([]);
    const text = notificationText(ticket, report);
    expect(text).toContain("导入数据 · 解析档案");
    expect(text).not.toMatch(/打包文件|MiB/);
    const download = { ...report, operation: "download", stage: "task", code: "media_too_large" };
    expect(notificationSubject(ticket, download)).toContain("媒体文件超过大小上限");
    expect(notificationText(ticket, download)).toContain("媒体大小限制");
    expect(notificationText(ticket, download)).not.toContain("MiB");
  });

  it("真实任务参数与说明只在授权详情出现，邮件同时显示原因、建议、环境和无密钥链接", async () => {
    const notify = vi.fn();
    await start(notify);
    const startAt = Date.now() - 4000;
    const trace = new FeedbackTrace("request", startAt).set({ quality: "1080p", tracks: "combined", sourceUrl: "PRIVATE" });
    const observedAt = new Date(startAt + 1000).toISOString();
    downloadTrace(trace, {
      errorCode: "media_too_large", sourceUrl: "https://user.invalid/PRIVATE", fileName: "PRIVATE.mp4",
      evidence: [{ kind: "media", observedAt, status: 200, declaredBytes: 683 * 1048576, limitBytes: 512 * 1048576,
        bytes: 0, resolution: 1080, headers: { Authorization: "PRIVATE" }, host: "PRIVATE" }],
    });
    const entry = rememberFailure({ operation: "download", platform: "douyin", code: "media_too_large", trace });
    entry.report.diagnostics.note = "只有这段视频下载失败";
    entry.report.diagnostics.frequency = "always";
    entry.report.diagnostics.impact = "partial";
    const id = await uploadReport(entry, root + "/v1/feedback");
    await runtime.flush();
    expect(notify).toHaveBeenCalledTimes(1);
    const report = notify.mock.calls[0][0].report;
    expect(JSON.stringify(report)).not.toMatch(/PRIVATE|https:|Authorization|\.mp4/);
    const subject = notificationSubject(id, report);
    const text = notificationText(id, report);
    expect(subject).toContain("下载视频｜媒体文件超过大小上限");
    const words = encodedSubject(subject).split("\r\n ");
    expect(words.every(word => word.length <= 75)).toBe(true);
    expect(words.map(word => Buffer.from(word.slice(10, -2), "base64").toString("utf8")).join("")).toBe(subject);
    expect(text).toContain("https://feedback.kwiverweb.top/#report=" + id);
    expect(text).toContain("683 MiB");
    expect(text).toContain("512 MiB");
    expect(text).toContain("响应声明大小");
    expect(text).toContain("排查建议");
    expect(text + subject).not.toContain(report.diagnostics.note);
    expect((await query(id, {})).status).toBe(401);
    const [detail] = await (await query(id)).json();
    expect(detail).toMatchObject({ note: report.diagnostics.note, impact: "部分功能不可用", frequency: "每次都会" });
    expect(detail.timeline.map(pair => pair[1])).toEqual(["发起请求", "处理媒体", "检查媒体大小", "本次操作失败"]);
    expect(JSON.stringify(detail)).not.toContain(entry.key);
  });

  it("客户端和服务端拒收疑似敏感说明、伪造字段与超长时间线", async () => {
    const notify = vi.fn();
    await start(notify);
    const item = fixture();
    const post = vi.fn();
    const bad = [
      { note: "账号 xxx@example.invalid" }, { note: "D:\\Users\\DEMO" }, { note: "私密资料.zip" },
      { note: "https://example.invalid" }, { note: "Cookie=example" }, { note: "token:demo" },
      { note: "短信 １２３４５６" }, { note: "内容\nAuthorization: mock" }, { note: "字".repeat(201) },
      { facts: { sourceUrl: "private" } }, { facts: { http: "token" } }, { facts: { quality: "invalid" } },
      { timeline: [{ step: "save", agoMs: 1, text: "chat" }] }, { timeline: [{ step: "request", agoMs: 300001 }] },
      { timeline: Array(101).fill({ step: "request", agoMs: 0 }) }, { schema: 3 }, { frequency: "raw" }, { impact: "raw" },
    ];
    for (const extra of bad) {
      const report = { ...item.report, diagnostics: { ...item.report.diagnostics, ...extra } };
      await expect(uploadReport({ ...item, report }, root + "/v1/feedback", post)).rejects.toThrow("脱敏检查");
      expect((await send(report)).status).toBe(422);
    }
    expect(post).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(await (await query("")).json()).toEqual([]);
  });

  it("只保留本轮故障前 5 分钟最多 100 步，实际接收超限与声明超限分开", () => {
    const now = Date.now();
    const trace = new FeedbackTrace("read_file", now - 500000);
    trace.mark("invalid_user_or_secret", now - 500);
    for (let i = 0; i < 120; i++) trace.mark(i % 2 ? "retry" : "request", now - 300 + i);
    downloadTrace(trace, { errorCode: "media_too_large", evidence: [{ kind: "media", status: 200,
      observedAt: new Date(now).toISOString(), declaredBytes: null, limitBytes: 128, bytes: 256 }] });
    const snapshot = trace.snapshot(now);
    expect(snapshot.timeline).toHaveLength(100);
    expect(snapshot.facts.trigger).toBe("received");
    expect(snapshot.timeline.at(-1)).toEqual({ step: "failed", agoMs: 0 });
    expect(JSON.stringify(snapshot)).not.toMatch(/invalid_user_or_secret|read_file/);
    expect(new FeedbackTrace("request", now - 300001).snapshot(now).timeline).toHaveLength(1);
  });

  it("选填内容只在明确发送后保存，超时重投复用相同正文，成功后不再上传", async () => {
    const post = vi.fn().mockRejectedValueOnce(new Error("断网")).mockResolvedValueOnce(Response.json({ ticket: "DY-AAAA-1234-BBBB" }));
    vi.stubGlobal("fetch", post);
    const item = fixture();
    await expect(submitFeedback(item, { note: "token:PRIVATE" })).rejects.toThrow("未通过脱敏检查");
    expect(post).not.toHaveBeenCalled();
    expect(recentFeedback()[0].submitted).not.toBe(true);
    await expect(submitFeedback(item, { note: "第一次遇到" })).rejects.toThrow("未收到回执");
    const id = await submitFeedback(item, { note: "不要替换首次提交" });
    expect(await submitFeedback(item)).toBe(id);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][1].body).toBe(post.mock.calls[1][1].body);
    expect(recentFeedback()[0].report.diagnostics.note).toBe("第一次遇到");
  });
  it("导入错误显示为解析档案，按受限错误码区分原因，不包含文件名和路径", async () => {
    await start();
    for (const code of ["invalid_json", "invalid_zip", "unsafe_zip", "too_large", "too_complex", "unsupported_format", "read_failed"]) {
      const cause = Object.assign(new Error("C:\\Users\\Alice\\私密文件.zip"), { code });
      const entry = rememberFailure({ operation: "import", platform: "douyin", stage: "archive", cause });
      expect(entry.report.code).toBe(code);
      const ticket = await uploadReport(entry, root + "/v1/feedback");
      const rows = JSON.stringify(await (await query(ticket)).json());
      expect(rows).toContain(code);
      expect(rows).toContain("解析档案");
      expect(rows).not.toMatch(/Alice|私密文件/);
      expect(notificationText(ticket, entry.report)).toContain("导入数据 · 解析档案");
    }
  });

  it("仅在旧收件端明确拒收档案错误码时兼容重试，不发送原始报错", async () => {
    const entry = rememberFailure({ operation: "import", stage: "archive", code: "too_large", cause: "私密文件" });
    const send = vi.fn().mockResolvedValueOnce(new Response(null, { status: 422 }))
      .mockResolvedValueOnce(Response.json({ ticket: "DY-AB12-4567-FE98" }));
    expect(await uploadReport(entry, "https://feedback.example/v1/feedback", send)).toBe("DY-AB12-4567-FE98");
    expect(send.mock.calls.map(([, init]) => JSON.parse(init.body).code)).toEqual(["too_large", "import_failed"]);
    expect(send.mock.calls.map(([, init]) => init.headers["Idempotency-Key"])).toEqual([entry.key, entry.key]);
    expect(JSON.stringify(send.mock.calls)).not.toContain("私密文件");
    send.mockClear().mockResolvedValue(new Response(null, { status: 503 }));
    await expect(uploadReport(entry, "https://feedback.example/v1/feedback", send)).rejects.toThrow("未收到回执");
    expect(send).toHaveBeenCalledTimes(1);
  });

  // 加密、解密分别启动 PowerShell，每个子进程的超时上限是 15 秒。
  it.skipIf(process.platform !== "win32")("Windows 使用当前用户保护和读取 SMTP 设置", () => {
    const data = Buffer.from('{"mail":"demo@example.invalid","password":"TEST_ONLY_配置"}');
    const ciphertext = protect(data, "Protect");
    expect(ciphertext.includes("TEST_ONLY")).toBe(false);
    expect(protect(ciphertext, "Unprotect")).toEqual(data);
  }, 35_000);
  it("启动失败能直接上传，不带异常原文；关闭原生窗口不会上传", async () => {
    await start();
    directory = mkdtempSync(path.join(tmpdir(), "feedback-startup-"));
    writeFileSync(path.join(directory, "feedback.json"), JSON.stringify({ endpoint: root + "/v1/feedback" }));
    const dialog = { showMessageBox: vi.fn().mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 }) };
    const failure = { dialog, root: directory, version: "1.58.2", error: { code: "EACCES", message: "私人路径 /Users/Alice/" } };
    await startupFeedback(failure);
    expect(await (await query("")).json()).toEqual([]);
    await startupFeedback(failure);
    const [result] = await (await query("")).json();
    expect(JSON.stringify(result)).toContain("EACCES");
    expect(dialog.showMessageBox.mock.calls.at(-1)[0].detail).toContain(result.ticket);
    expect(JSON.stringify([result, dialog.showMessageBox.mock.calls])).not.toContain("Alice");
  });

  it("只持久化和发送白名单字段，不传 Cookie、来源页、原始异常、账号和任意错误码", async () => {
    const storage = vi.fn();
    vi.stubGlobal("localStorage", { setItem: storage });
    const secret = "Cookie=DEMO_ONLY; Token=abc https://example.invalid/123?token=bad /Users/Alice/a C:\\Users\\Alice\\file 私信正文";
    const cause = Object.assign(new Error(secret), { code: "fake_private_key", stack: secret });
    const item = rememberFailure({ operation: "login", platform: secret, stage: secret, mode: secret, cause, uid: secret });
    expect(item.report).toMatchObject({ operation: "login", platform: "app", code: "unknown", mode: "normal", stage: "task" });
    expect(JSON.stringify(storage.mock.calls)).not.toMatch(/fake_private_key|Cookie|Alice|token=bad|DEMO_ONLY|私信正文/);
    const transport = vi.fn(async () => Response.json({ ticket: "DY-AB12-4567-FE98" }));
    await uploadReport(item, "https://feedback.example/v1/feedback", transport);
    const init = transport.mock.calls[0][1];
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
    expect(JSON.parse(init.body)).toEqual(item.report);
    expect(init.body).not.toMatch(/fake_private_key|Cookie|Alice|token=bad|DEMO_ONLY|私信正文/);
    await expect(uploadReport({ ...item, report: { ...item.report, cookie: secret } }, "https://feedback.example/v1/feedback", transport)).rejects.toThrow("未发送");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(makeReport({ operation: "download", cause: "文件保存失败，磁盘空间不足" }, secret, Date.now())).toMatchObject({ version: "unknown", symptom: "space" });
    expect(makeReport({ operation: "connect", cause: { code: secret, httpStatus: 503 } }, "1.0.1", Date.now())).toMatchObject({ code: "http_503", symptom: "unavailable" });
    expect(makeReport({ operation: "sync", cause: new Error("收藏夹分页重复：" + secret) }, "1.0.1", Date.now()))
      .toMatchObject({ stage: "favorites", symptom: "repeated" });
  });

  it("接收、回执、通知、按编号查询使用同一份报告；超时重试不会重复通知", async () => {
    const notify = vi.fn();
    await start(notify);
    const item = fixture();
    const url = root + "/v1/feedback";
    const [a, b] = await Promise.all([uploadReport(item, url), uploadReport(item, url)]);
    expect(a).toBe(b);
    await runtime.flush();
    expect(notify).toHaveBeenCalledExactlyOnceWith({ ticket: a, report: item.report });
    expect((await query(a, {})).status).toBe(401);
    expect((await query("", { Authorization: "Bearer incorrect" })).status).toBe(401);
    const found = await query(a);
    expect(found.headers.get("access-control-allow-origin")).toBeNull();
    const result = await found.json();
    expect(result[0]).toMatchObject({ ticket: a, delivered: expect.any(Number), attempts: 1 });
    expect(JSON.stringify(result)).toContain("bilibili_pagination_incomplete");
    expect(JSON.stringify(result)).not.toMatch(/Alice|Cookie|机密文本/);
    expect((await send({ ...item.report, code: "timeout" }, item.key)).status).toBe(409);
    expect((await query("DY-0000-0000-0000")).status).toBe(404);
    expect((await fetch(url)).status).toBe(405);
    expect((await (await query("")).json()).length).toBe(1);
  });

  it("拒绝伪造字段、注入的错误码和超长包，不落库也不触发通知", async () => {
    const notify = vi.fn();
    await start(notify);
    const item = fixture();
    for (const extra of [{ url: "sensitive" }, { code: "SECRET_KEY" }, { code: "constructor" }, { stage: "__proto__" },
      { platform: "toString" }, { version: "v1\nCookie=xxx" }, { occurrences: 0 }, { symptom: "聊天正文" }]) {
      expect((await send({ ...item.report, ...extra })).status).toBe(422);
    }
    const { diagnostics, ...v1 } = item.report;
    expect((await send({ ...v1, error: "x".repeat(3000) })).status).toBe(413);
    expect((await send({ ...item.report, error: "x".repeat(8192) })).status).toBe(413);
    expect((await send(item.report, "mock-account")).status).toBe(400);
    expect(await (await query("")).json()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it("通知平台拒收后重启仍能补发同一编号，30 天后到期清理", async () => {
    const silent = vi.spyOn(console, "warn").mockImplementation(() => {});
    const notify = vi.fn().mockRejectedValueOnce(new Error("secret webhook")).mockResolvedValue(undefined);
    directory = mkdtempSync(path.join(tmpdir(), "feedback-test-"));
    let time = Date.now();
    const config = { file: path.join(directory, "reports.sqlite"), now: () => time };
    await start(notify, config);
    const ticket = await uploadReport(fixture(), root + "/v1/feedback");
    await runtime.flush();
    expect((await (await query(ticket)).json())[0].delivered).toBeNull();
    expect(JSON.stringify(silent.mock.calls)).not.toContain("secret webhook");
    expect(readFileSync(config.file).toString("utf8")).not.toMatch(/机密文本|Cookie|Alice/);
    await runtime.close();
    time += 5500;
    await start(notify, config);
    await runtime.flush();
    expect((await (await query(ticket)).json())[0]).toMatchObject({ delivered: time, attempts: 2 });
    expect(notify).toHaveBeenCalledTimes(2);
    await runtime.close();
    time += 31 * 86400000;
    await start(notify, config);
    expect((await query(ticket)).status).toBe(404);
  });

  it.each([["wecom", "errcode"], ["feishu", "code"]])("校验 %s 的业务回执，通知内容仅给出编号和摘要", async (channel, key) => {
    const hook = vi.fn().mockResolvedValueOnce(Response.json({ [key]: 7 })).mockResolvedValueOnce(Response.json({ [key]: 0 }));
    const notify = notifier({ FEEDBACK_CHANNEL: channel, FEEDBACK_WEBHOOK_URL: "https://example.invalid/secret-webhook" }, hook);
    const event = { ticket: "DY-1111-2222-AAAA", report: fixture().report };
    await expect(notify(event)).rejects.toThrow("未确认");
    await notify(event);
    const payload = hook.mock.calls[1][1].body;
    expect(payload).toContain(event.ticket);
    expect(payload).not.toMatch(/Alice|Cookie|机密文本|secret-webhook/);
  });

  it("无有效回执时不能把 HTTP 成功当成提交成功，生产地址只允许 HTTPS", async () => {
    for (const url of ["http://example.org/v1/feedback", "https://example.org/v1/feedback?key=secret", "https://user:pass@example.org/v1/feedback"]) {
      expect(feedbackEndpoint(url)).toBeNull();
    }
    await expect(uploadReport(fixture(), "https://example.org/v1/feedback", async () => Response.json({ ticket: "secret" }))).rejects.toThrow("未收到回执");
  });
});
