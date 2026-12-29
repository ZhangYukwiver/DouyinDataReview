import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { validTicket } from "../../desktop/feedbackEndpoint.mjs";
import { route, ticketId, details, fields, retention, validToken } from "./protocol.mjs";
import { notifier } from "./notify.mjs";

const defaultFile = path.resolve("ops-data/feedback/reports.sqlite");

export function createReceiver({ file = defaultFile, token, notify, now = Date.now }) {
  if (token && !validToken(token)) throw new Error("管理密钥需要 32 到 128 位随机字母、数字、横杠或下划线");
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;");
  db.exec(readFileSync(new URL("./migrations/0001_feedback.sql", import.meta.url), "utf8"));
  const find = db.prepare("SELECT ticket, payload FROM reports WHERE request_key=?");
  const save = db.prepare("INSERT INTO reports(ticket,request_key,payload,created,retry_at) VALUES(?,?,?,?,?)");
  const next = db.prepare("SELECT ticket,payload,attempts FROM reports WHERE delivered IS NULL AND retry_at<=? ORDER BY retry_at LIMIT 1");
  const expire = () => db.prepare("DELETE FROM reports WHERE created<?").run(now() - retention);
  expire();
  const cleanup = setInterval(expire, 3600000).unref();
  // 先持久化再唤醒通知，进程中断或远端拒收时，同一行仍是待发送状态。
  let running = null, closed = false;
  async function deliver() {
    while (!closed) {
      const row = next.get(now());
      if (!row) break;
      let delivered = null;
      try {
        await notify({ ticket: row.ticket, report: JSON.parse(row.payload) });
        delivered = now();
      } catch {
        // fetch 和子进程的异常可能含 webhook 密钥，不能打印原始错误。
        console.warn("反馈通知等待重试", row.ticket);
      }
      const delay = Math.min(3600000, 5000 * 2 ** Math.min(row.attempts, 10));
      db.prepare("UPDATE reports SET delivered=?,attempts=attempts+1,retry_at=? WHERE ticket=?")
        .run(delivered, now() + delay, row.ticket);
    }
  }
  const flush = () => running ??= deliver().catch(() => console.error("反馈通知队列暂不可用")).finally(() => { running = null; });
  const timer = setInterval(flush, 5000).unref();
  void flush();

  const page = readFileSync(new URL("./inbox.html", import.meta.url));
  const script = readFileSync(new URL("./inbox.js", import.meta.url));
  let windowStart = now(), uploads = 0;
  function insert(key, payload) {
    const existing = find.get(key);
    if (existing) return existing.payload === payload ? { status: 200, ticket: existing.ticket } : { status: 409 };
    if (now() - windowStart >= 60000) { windowStart = now(); uploads = 0; }
    if (++uploads > 60) return { status: 429 };
    const ticket = ticketId();
    save.run(ticket, key, payload, now(), now());
    void flush();
    return { status: 201, ticket };
  }
  function read(ticket) {
    return ticket ? db.prepare("SELECT " + fields + " FROM reports WHERE ticket=?").all(ticket)
      : db.prepare("SELECT " + fields + " FROM reports ORDER BY created DESC, rowid DESC LIMIT 50").all();
  }
  const handler = async (req, res) => {
    const response = await route({ method: req.method, path: req.url, headers: new Headers(req.headers), body: req },
      { token, page, script, insert, read });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  };
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const close = async () => {
    closed = true; clearInterval(timer); clearInterval(cleanup);
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await running;
    db.close();
  };
  return { server, close, flush };
}

if (import.meta.main) {
  process.umask(0o077);
  const file = process.env.FEEDBACK_DATABASE || defaultFile;
  if (process.argv[2] === "lookup") {
    const ticket = process.argv[3]?.trim().toUpperCase();
    if (!validTicket(ticket)) throw new Error("请提供有效反馈编号");
    const db = new DatabaseSync(file, { readOnly: true });
    const row = db.prepare("SELECT " + fields + " FROM reports WHERE ticket=?").get(ticket);
    db.close();
    if (row) {
      console.log(ticket, new Date(row.created).toISOString(), row.delivered ? "已通知" : "通知待重试");
      for (const [k, v] of details(row).rows) console.log(k, v);
    } else { console.log("未找到反馈"); process.exitCode = 1; }
  } else {
    const { server, close } = createReceiver({ file, token: process.env.FEEDBACK_ADMIN_TOKEN, notify: notifier() });
    server.listen(Number(process.env.FEEDBACK_PORT || 47860), "127.0.0.1", () =>
      console.log("反馈服务已启动，监听 127.0.0.1:" + server.address().port));
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  }
}
