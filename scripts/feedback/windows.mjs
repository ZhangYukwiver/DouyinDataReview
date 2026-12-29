import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { notifier, sendTestMail } from "./notify.mjs";
import { validTicket } from "../../desktop/feedbackEndpoint.mjs";

const server = fileURLToPath(new URL("./server.mjs", import.meta.url));
const local = path.join(process.env.LOCALAPPDATA || ".", "DouyinFeedback");
const config = path.join(local, "settings.dpapi");

// 凭据只走匿名管道，Windows 当前用户保护整份配置。不给进程参数、脚本或日志写入授权码。
export function protect(data, action) {
  const exe = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); " +
    "$r=[Security.Cryptography.ProtectedData]::" + action + "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Console]::Out.Write([Convert]::ToBase64String($r))";
  const output = execFileSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, input: data.toString("base64"), stdio: ["pipe", "pipe", "pipe"], timeout: 15000,
  });
  const result = Buffer.from(output.toString("ascii"), "base64");
  if (!result.length) throw new Error("Windows 数据保护服务不可用");
  return result;
}

export function mailSettings({ address, to, host, port, password }) {
  const settings = {
    FEEDBACK_CHANNEL: "smtp", FEEDBACK_SMTP_HOST: host || (/@qq\.com$/i.test(address) ? "smtp.qq.com" : ""),
    FEEDBACK_SMTP_PORT: port || "465", FEEDBACK_SMTP_USER: address, FEEDBACK_SMTP_PASS: password,
    FEEDBACK_MAIL_FROM: address, FEEDBACK_MAIL_TO: to || address, FEEDBACK_ADMIN_TOKEN: randomBytes(32).toString("hex"),
  };
  notifier(settings); // 只检查格式和依赖，保存前不登录、不发送。
  return settings;
}

function loadSettings() {
  if (!existsSync(config)) throw new Error("请先配置邮箱");
  const settings = JSON.parse(protect(readFileSync(config), "Unprotect").toString("utf8"));
  return { ...settings, FEEDBACK_DATABASE: path.join(local, "reports.sqlite"), FEEDBACK_PORT: "47860" };
}

function run(settings, args = []) {
  const result = spawnSync(process.execPath, [server, ...args], {
    stdio: "inherit", env: { ...process.env, ...settings },
  });
  process.exitCode = result.status ?? 1;
}

async function main() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) throw new Error("请在目标 Windows 用户会话上运行");
  if (process.argv[2] === "--serve") { run(loadSettings()); return; }
  let hidden = false;
  const output = new Writable({ write(chunk, encoding, done) {
    if (!hidden) process.stdout.write(chunk);
    done();
  } });
  const input = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const ask = async question => (await input.question(question)).trim();
  try {
    console.log("\nDouyinDataReview 反馈服务\n1  配置发件邮箱和收件邮箱\n2  发送一封测试邮件\n3  启动接收服务（保持窗口打开）\n4  按反馈编号查询\n5  查看本机收件箱地址和管理密钥\n0  退出\n");
    const choice = await ask("输入选项并回车 > ");
    if (choice === "0") return;
    if (choice === "1") {
      if (existsSync(config) && (await ask("将替换当前邮箱设置和管理密钥，已有报告保留。输入 YES 确认 > ")) !== "YES") return;
      const address = await ask("发件邮箱全名 > ");
      const to = await ask("收件邮箱（回车表示发给自己）> ");
      const host = await ask(/@qq\.com$/i.test(address) ? "SMTP 地址（回车使用 smtp.qq.com）> " : "SMTP 地址 > ");
      const port = await ask("端口（回车使用 465，支持 587）> ");
      process.stdout.write("SMTP 授权码（输入不显示，请勿使用邮箱登录密码）> ");
      hidden = true;
      const password = await input.question("");
      hidden = false;
      console.log();
      const values = mailSettings({ address, to, host, port, password });
      const data = Buffer.from(JSON.stringify(values));
      const ciphertext = protect(data, "Protect");
      if (!data.equals(protect(ciphertext, "Unprotect"))) throw new Error("配置校验失败");
      mkdirSync(local, { recursive: true });
      const temporary = config + "." + randomBytes(6).toString("hex");
      writeFileSync(temporary, ciphertext, { flag: "wx" });
      renameSync(temporary, config);
      console.log("设置已按当前 Windows 用户加密保存。请重新打开菜单，选 2 测试邮件。已运行的服务需重启。");
      return;
    }
    if (!["2", "3", "4", "5"].includes(choice)) return;
    const settings = loadSettings();
    if (choice === "2") {
      console.log("测试收件人 " + settings.FEEDBACK_MAIL_TO);
      if (await ask("仅发送一封测试邮件。输入 YES 确认 > ") !== "YES") return;
      try {
        await sendTestMail(settings);
        console.log("SMTP 已接受测试邮件，不会创建反馈记录。请检查收件箱和垃圾邮件。");
      } catch (error) {
        console.log(error?.code === "EAUTH" ? "登录失败，请检查发件邮箱、SMTP 服务开关和授权码。" : "未能发送，请检查 SMTP 地址、端口、TLS、收件人和网络。");
        process.exitCode = 1;
      }
    } else if (choice === "3") {
      input.close();
      run(settings);
    } else if (choice === "4") {
      const ticket = (await ask("反馈编号 > ")).toUpperCase();
      if (!validTicket(ticket)) { console.log("反馈编号格式不正确。"); return; }
      input.close();
      run(settings, ["lookup", ticket]);
    } else if (choice === "5") {
      console.log("仅在本机打开 http://127.0.0.1:47860/，请勿转发密钥或截图。");
      if (await ask("在本机显示管理密钥？输入 YES 确认 > ") === "YES") console.log(settings.FEEDBACK_ADMIN_TOKEN);
    }
  } finally { input.close(); }
}

if (import.meta.main) main().catch(() => {
  console.error("操作未完成。请确认安装包已完整解压、邮箱参数正确，并使用保存设置的同一台 Windows 和同一用户。");
  process.exitCode = 1;
});
