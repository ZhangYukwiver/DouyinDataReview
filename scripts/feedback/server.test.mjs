import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createReceiver } from "./server.mjs";
import { notifier } from "./notify.mjs";
import { feedbackEndpoint } from "../../desktop/feedbackEndpoint.mjs";
import { startupFeedback } from "../../desktop/startupFeedback.mjs";
import { protect } from "./windows.mjs";
import { clearFeedback, makeReport, rememberFailure, uploadReport } from "../../src/services/feedback";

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
    expect((await send({ ...item.report, error: "x".repeat(3000) })).status).toBe(413);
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
