// Node 的测试运行器单独启动本地 workerd/D1，不访问云账号或真实邮箱。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { store, deliver, pending } from "./d1.mjs";
import { ticketId, retention } from "./protocol.mjs";

test("本地 D1 并发提交、重试领取、进程中断恢复和过期", async t => {
  const runtime = await getPlatformProxy({ configPath: fileURLToPath(new URL("./wrangler.json", import.meta.url)), persist: false, remoteBindings: false });
  t.after(() => runtime.dispose());
  const db = runtime.env.DB;
  const migration = readFileSync(new URL("./migrations/0001_feedback.sql", import.meta.url), "utf8");
  await db.exec(migration.replaceAll("\n", " "));
  let now = Date.now();
  const clock = () => now;
  const input = '{"code":"http_503"}';
  const requests = await Promise.all(Array.from({ length: 5 }, () => store(db, "a".repeat(32), input, ticketId(), now)));
  const ticket = requests[0].ticket;
  assert.equal(requests.filter(r => r.status === 201).length, 1);
  assert.ok(requests.every(r => r.ticket === ticket));
  assert.equal((await store(db, "a".repeat(32), "{}", ticketId(), now)).status, 409);
  let attempts = 0;
  const send = async (_env, sentTicket, payload) => {
    attempts++;
    assert.equal(sentTicket, ticket);
    assert.equal(payload.code, "http_503");
    if (attempts === 1) throw new Error("模拟通知失败");
  };
  const drain = () => deliver(db, ticket, send, {}, clock);
  await Promise.all([drain(), drain()]);
  assert.equal(attempts, 1);
  assert.equal((await pending(db, now)).length, 0);
  now += 60000;
  assert.equal((await pending(db, now))[0].ticket, ticket);
  await Promise.all([drain(), drain()]);
  assert.equal(attempts, 2);
  assert.equal((await db.prepare("SELECT delivered FROM reports WHERE ticket=?").bind(ticket).first()).delivered, now);
  const other = await store(db, "b".repeat(32), input, ticketId(), now);
  await db.prepare("UPDATE reports SET retry_at=? WHERE ticket=?").bind(now + 120000, other.ticket).run();
  assert.equal((await pending(db, now)).length, 0);
  now += 120000;
  assert.equal((await pending(db, now)).length, 1);
  now += retention + 1;
  assert.equal((await pending(db, now)).length, 0);
  await db.prepare("DELETE FROM reports WHERE created<?").bind(now - retention).run();
  assert.equal((await db.prepare("SELECT count(*) AS n FROM reports").first()).n, 0);
});
