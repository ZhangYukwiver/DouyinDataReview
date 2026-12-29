import { retention } from "./protocol.mjs";

// 不用“查询、插入”两步决定是否创建，避免两个边缘请求同时拿到新编号。
export async function store(db, key, payload, ticket, now) {
  const created = await db.prepare(
    "INSERT INTO reports(ticket,request_key,payload,created,retry_at) VALUES(?,?,?,?,?) " +
    "ON CONFLICT(request_key) DO NOTHING RETURNING ticket"
  ).bind(ticket, key, payload, now, now).first();
  if (created) return { status: 201, ticket: created.ticket };
  const prior = await db.prepare("SELECT ticket,payload FROM reports WHERE request_key=?").bind(key).first();
  return prior?.payload === payload ? { status: 200, ticket: prior.ticket } : { status: 409 };
}

export async function pending(db, now) {
  const result = await db.prepare("SELECT ticket FROM reports WHERE delivered IS NULL AND retry_at<=? " +
    "AND created>=? ORDER BY retry_at LIMIT 4").bind(now, now - retention).all();
  return result.results;
}

export async function deliver(db, ticket, send, env, clock = Date.now) {
  const now = clock();
  // 即时发送和定时补发共用一次原子领取。进程中断两分钟后可重新领取。
  const row = await db.prepare("UPDATE reports SET attempts=attempts+1, retry_at=? " +
    "WHERE ticket=? AND delivered IS NULL AND retry_at<=? AND created>=? RETURNING payload,attempts")
    .bind(now + 120000, ticket, now, now - retention).first();
  if (!row) return;
  let delivered = null;
  try {
    await send(env, ticket, JSON.parse(row.payload));
    delivered = clock();
  } catch {
    // 不记录 SMTP 响应原文、API 异常或用户输入。
    console.warn("反馈通知等待重试", ticket);
  }
  const delay = Math.min(3600000, 60000 * 2 ** Math.min(row.attempts - 1, 6));
  await db.prepare("UPDATE reports SET delivered=?,retry_at=? WHERE ticket=? AND attempts=? AND delivered IS NULL")
    .bind(delivered, clock() + delay, ticket, row.attempts).run();
}
