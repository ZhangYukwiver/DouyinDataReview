import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { feedbackEndpoint, postFeedback } from "./feedbackEndpoint.mjs";

// 工作台尚未加载时也能报错。仅从异常对象中取已知系统错误码。
export async function startupFeedback({ dialog, error, root, version, send }) {
  const url = await readFile(path.join(root, "feedback.json"), "utf8")
    .then(data => feedbackEndpoint(JSON.parse(data).endpoint)).catch(() => null);
  const title = "DouyinDataReview";
  const code = ["ENOENT", "EACCES", "ENOSPC", "EPERM", "EIO", "EADDRINUSE", "EROFS", "SQLITE_CANTOPEN"].includes(error?.code)
    ? error.code : "unknown";
  const os = { darwin: "macOS", win32: "Windows", linux: "Linux" }[process.platform] || "其他";
  const report = {
    version: /^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(version) ? version : "unknown", os, client: "桌面端",
    platform: "app", operation: "startup", stage: "prepare", mode: "normal", code,
    symptom: code === "ENOSPC" ? "space" : ["EACCES", "EPERM", "EROFS"].includes(code) ? "access" : "error",
    occurred: Date.now(), occurrences: 1,
  };
  const message = report.symptom === "space" ? "磁盘空间不足，请腾出空间后重新打开应用。"
    : report.symptom === "access" ? "无法访问启动所需的文件，请检查读写权限。" : "应用启动失败，请重新打开应用。";
  const summary = [report.version, os, "桌面端启动失败", code, new Date(report.occurred).toLocaleString()].join(" · ");
  if (!url) { dialog.showErrorBox(title, message + "\n" + summary); return; }
  const key = randomBytes(16).toString("hex");
  let retry = false;
  while (true) {
    const result = await dialog.showMessageBox({
      title, type: "error", message: retry ? "暂未收到回执，可以重试。" : message,
      detail: "仅发送本次启动的脱敏摘要，保留 30 天。\n" + summary,
      buttons: [retry ? "重新发送" : "发送脱敏报告", "关闭"], cancelId: 1, defaultId: 1,
    });
    if (result.response !== 0) return;
    let ticket;
    try { ticket = await postFeedback(url, key, report, send); }
    catch { retry = true; continue; }
    await dialog.showMessageBox({ title, type: "info", message: "反馈已收到", detail: "请记下反馈编号 " + ticket, buttons: ["关闭"] });
    return;
  }
}
