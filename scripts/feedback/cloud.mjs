// 本机向导。Wrangler 负责 OAuth 和云端操作，SMTP 授权码只经 stdin 交给 secret bulk。
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { validTicket } from "../../desktop/feedbackEndpoint.mjs";

const cwd = fileURLToPath(new URL(".", import.meta.url));
const cli = path.join(cwd, "node_modules/wrangler/bin/wrangler.js");
const privateDir = path.join(cwd, ".deploy");
const target = path.join(privateDir, "wrangler.json");
const settings = file => JSON.parse(readFileSync(file, "utf8"));
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });

function wrangler(args, { json = false, input, interactive = false } = {}) {
  const hidden = json || input !== undefined;
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: "utf8", env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true",
      ...(interactive ? {} : { CI: "1" }) },
    input, stdio: hidden ? ["pipe", "pipe", "pipe"] : "inherit",
  });
  if (result.status !== 0) throw new Error(args[0] === "whoami" ? "请先用 npm run feedback:login 登录 Cloudflare" :
    "Cloudflare 操作失败，请核对登录、账号权限及网络。步骤 " + args.slice(0, 2).join(" "));
  return json ? JSON.parse(result.stdout) : result.stdout;
}

export function targetConfig(base, name, accountId, databaseId) {
  const config = { ...base, account_id: accountId, name, main: "../worker.mjs",
    d1_databases: [{ binding: "DB", database_name: name, database_id: databaseId, migrations_dir: "../migrations" }] };
  delete config.$schema;
  return config;
}

async function deploy(account) {
  const { validToken } = await import("./protocol.mjs");
  mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  const file = path.join(privateDir, "name");
  if (!existsSync(file)) writeFileSync(file, "dy-feedback-" + randomBytes(4).toString("hex"), { mode: 0o600, flag: "wx" });
  const name = readFileSync(file, "utf8").trim();
  if (!/^dy-feedback-[0-9a-f]{8}$/.test(name)) throw new Error("项目名称无效");
  const old = existsSync(target) ? settings(target) : null;
  if (old && (old.name !== name || old.account_id !== account.id)) throw new Error("本地项目和登录账号不匹配，已停止");
  process.env.CLOUDFLARE_ACCOUNT_ID = account.id;
  const db = () => wrangler(["d1", "list", "--json"], { json: true }).find(item => item.name === name);
  let database = db();
  if (old && database?.uuid !== old.d1_databases[0].database_id) throw new Error("已有数据库标识变更，已停止");
  if (!database) {
    wrangler(["d1", "create", name, "--update-config=false"]);
    database = db();
  }
  if (!database?.uuid) throw new Error("暂未取得 D1 编号，请重新执行部署");
  const config = targetConfig(settings(path.join(cwd, "wrangler.json")), name, account.id, database.uuid);
  // 保留已核对并绑定的自定义域名，后续升级不会把路由从配置抹掉。
  if (old?.routes) config.routes = old.routes;
  save(target, config);
  const adminDir = path.join(homedir(), ".config", "dy-feedback", name);
  mkdirSync(adminDir, { recursive: true, mode: 0o700 });
  const adminFile = path.join(adminDir, "admin.json");
  if (!existsSync(adminFile)) {
    if (old) throw new Error("请先恢复本机管理密钥，避免覆盖线上密钥");
    save(adminFile, { FEEDBACK_ADMIN_TOKEN: randomBytes(32).toString("hex") });
  }
  if (!validToken(settings(adminFile).FEEDBACK_ADMIN_TOKEN)) throw new Error("本地管理密钥格式无效");
  wrangler(["d1", "migrations", "apply", "DB", "--remote", "--config", target]);
  wrangler(["deploy", "--config", target, "--secrets-file", adminFile], { interactive: !!process.stdin.isTTY });
  console.log("管理密钥仅保存在本机文件及 Worker Secret。请妥善保存文件 " + adminFile);
  console.log("首次部署后运行 npm run feedback:mail。发布前确认 feedback.kwiverweb.top 已绑定当前 Worker。");
}

async function configureMail(ask, secret) {
  if (!existsSync(target)) throw new Error("请先部署 Worker");
  const config = settings(target);
  const from = await ask("完整发件邮箱 > ");
  const to = await ask("收件邮箱（回车表示自己）> ") || from;
  if (![from, to].every(s => /^[^\s@,;<>]+@[^\s@,;<>]+$/u.test(s))) throw new Error("请输入单个邮箱地址");
  const host = /@qq\.com$/i.test(from) ? "smtp.qq.com" : await ask("SMTP 服务器域名（SSL 465）> ");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) throw new Error("请输入 SMTP 服务器域名");
  console.log("目标 Worker " + config.name + "，发信服务器 " + host + ":465，收件人 " + to);
  if (!["yes", "y", "是"].includes((await ask("确认保存到此 Worker 的加密 Secrets？输入 yes > ")).toLowerCase())) {
    console.log("已取消，邮箱配置未保存。");
    return;
  }
  const pass = await secret();
  if (!pass || /[\r\n\0]/.test(pass)) throw new Error("未取得有效授权码");
  wrangler(["secret", "bulk", "--config", target], { input: JSON.stringify({
    FEEDBACK_CHANNEL: "smtp", FEEDBACK_SMTP_HOST: host, FEEDBACK_SMTP_USER: from, FEEDBACK_SMTP_PASS: pass,
    FEEDBACK_MAIL_FROM: from, FEEDBACK_MAIL_TO: to,
  }) });
  console.log("SMTP 设置已提交。请使用客户端提交一份脱敏测试报告，核对邮件编号和收件箱。");
}

async function main() {
  if (!existsSync(cli)) throw new Error("请先执行 npm ci --prefix scripts/feedback");
  if (process.argv[2] === "lookup") {
    const ticket = process.argv[3]?.trim().toUpperCase();
    if (!validTicket(ticket)) throw new Error("请在命令后提供完整的 DY 反馈编号");
    if (!existsSync(target)) throw new Error("找不到此部署的本地配置");
    const { fields, details, retention } = await import("./protocol.mjs");
    const query = "SELECT " + fields + " FROM reports WHERE ticket='" + ticket + "' AND created>=" + (Date.now() - retention);
    const [result] = wrangler(["d1", "execute", "DB", "--config", target, "--remote", "--json", "--command", query], { json: true });
    const row = result.results[0];
    if (!row) { console.log("未找到反馈，或已超过 30 天保留期"); return; }
    console.log(ticket, row.delivered ? "邮件服务已接受" : "等待通知", "尝试次数", row.attempts);
    const report = details(row);
    console.log("原因", report.reason);
    for (const [field, value] of report.rows) console.log(field, value);
    if (report.frequency) console.log("发生频率", report.frequency);
    if (report.impact) console.log("影响程度", report.impact);
    if (report.note) console.log("用户说明", report.note);
    for (const [offset, step] of report.timeline) console.log(offset, step);
    console.log("排查建议", report.suggestion);
    return;
  }
  if (process.argv[2] === "login") {
    wrangler(["login", "--device", "--use-keyring", "--scopes", "account:read", "user:read", "workers_scripts:write", "d1:write"], { interactive: true });
    return;
  }
  const identity = wrangler(["whoami", "--json"], { json: true });
  if (!identity.loggedIn || !identity.accounts?.length) throw new Error("请先登录具有 Workers 和 D1 权限的账号");
  let muted = false;
  const output = new Writable({ write(chunk, _, done) { if (!muted) process.stdout.write(chunk); done(); } });
  const terminal = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const ask = async text => (await terminal.question(text)).trim();
  const secret = async () => {
    process.stdout.write("SMTP 授权码（不回显）> ");
    muted = true;
    try { return await terminal.question(""); } finally { muted = false; console.log(); }
  };
  try {
    if (process.argv[2] === "mail") {
      if (!process.stdin.isTTY) throw new Error("请从本机终端打开邮箱向导");
      if (!existsSync(target) || !identity.accounts.some(a => a.id === settings(target).account_id))
        throw new Error("当前账号下没有已部署的反馈服务");
      await configureMail(ask, secret);
      return;
    }
    if (process.argv[2] !== "deploy") throw new Error("请选择 login、deploy 或 mail");
    const accounts = identity.accounts;
    let account = accounts.length === 1 ? accounts[0] : null;
    if (!account && process.stdin.isTTY) {
      accounts.forEach((a, i) => console.log(i + 1, a.name, a.id.slice(-6)));
      account = accounts[Number(await ask("请选择账号序号 > ")) - 1];
    }
    if (!account) throw new Error("请选择明确的 Cloudflare 账号");
    if (!process.argv.includes("--confirmed") && (await ask("在 " + account.name + " 创建或更新 D1 和公网 Worker？输入 DEPLOY > ")).toUpperCase() !== "DEPLOY") {
      console.log("已取消部署。");
      return;
    }
    terminal.close();
    await deploy(account);
  } finally { terminal.close(); }
}

if (import.meta.main) main().catch(error => { console.error(error.message); process.exitCode = 1; });
