import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isSyntheticChatPlaceholder } from "./chatNormalizer.mjs";
import { ChatSendError } from "./chatSender.mjs";
import { normalizeChatMessage } from "./store.mjs";

// 每个账号独立。群消息不参与 records.json 的整份重写，也不挤占好友消息的保留额度。
export class GroupHistory {
  constructor(directory) {
    this.directory = path.join(directory, "group-history");
  }

  open() {
    if (this.db) return this.db;
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(this.directory, "messages.sqlite"));
    db.exec("PRAGMA synchronous=FULL");
    db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        room TEXT NOT NULL, id TEXT NOT NULL, sent INTEGER NOT NULL, sender TEXT, body TEXT NOT NULL,
        PRIMARY KEY(room, id)
      );
      CREATE INDEX IF NOT EXISTS chronological ON messages(room, sent, id);
      CREATE TABLE IF NOT EXISTS members (
        room TEXT NOT NULL, sender TEXT NOT NULL, number INTEGER NOT NULL, name TEXT, avatar TEXT,
        PRIMARY KEY(room, sender), UNIQUE(room, number)
      );
      CREATE TABLE IF NOT EXISTS history (room TEXT PRIMARY KEY, newest INTEGER NOT NULL, older TEXT);
    `);
    this.put = db.prepare(`INSERT INTO messages VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(room, id) DO UPDATE SET body=excluded.body, sent=excluded.sent, sender=excluded.sender
      WHERE messages.body <> excluded.body AND excluded.sent >= messages.sent
        AND (json_extract(excluded.body,'$.text') IS NOT NULL OR json_extract(messages.body,'$.text') IS NULL)`);
    this.member = db.prepare(`INSERT INTO members VALUES (?, ?, (SELECT coalesce(max(number),0)+1 FROM members WHERE room=?), ?, ?)
      ON CONFLICT(room, sender) DO UPDATE SET name=coalesce(excluded.name, members.name), avatar=coalesce(excluded.avatar, members.avatar)`);
    this.db = db;
    return db;
  }

  close() {
    this.db?.close();
    this.db = null;
  }

  checkpoint(room) {
    return this.open().prepare("SELECT newest, older FROM history WHERE room=?").get(room);
  }

  message(room, id) {
    const row = this.open().prepare("SELECT body FROM messages WHERE room=? AND id=?").get(room, id);
    return row && JSON.parse(row.body);
  }

  counts(room, self) {
    return this.open().prepare("SELECT count(*) AS messageCount, count(*) FILTER (WHERE sender=?) AS ownMessageCount FROM messages WHERE room=?").get(self, room);
  }

  transaction(write) {
    const db = this.open();
    db.exec("BEGIN");
    try {
      write(db);
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  saveProfiles(room, profiles) {
    this.transaction(() => {
      for (const p of profiles) this.member.run(room, p.senderId, room, p.senderName || null, p.senderAvatarUrl || null);
    });
  }

  // 删除会话：删除那一刻之后才到的新消息留着
  remove(room, until) {
    this.transaction(db => {
      db.prepare("DELETE FROM messages WHERE room=? AND sent<=?").run(room, until);
      for (const table of ["members", "history"]) db.prepare(`DELETE FROM ${table} WHERE room=?`).run(room);
    });
  }

  // 翻页位置与这一页一起提交。推送和初始化返回的零散消息不能推进历史游标。
  save(room, messages, checkpoint) {
    this.transaction(db => {
      for (const raw of messages) {
        const m = normalizeChatMessage(raw);
        if (!m || m.conversationId !== room || m.conversationType !== "group" || isSyntheticChatPlaceholder(m)) continue;
        if (m.senderId && m.type !== "system") this.member.run(room, m.senderId, room, m.senderName, m.senderAvatarUrl ?? null);
        const { senderName, senderAvatarUrl, voiceResource, ...body } = m;
        this.put.run(room, m.id, Date.parse(m.sentAt) || 0, m.senderId, JSON.stringify(body));
      }
      if (checkpoint) db.prepare("INSERT OR REPLACE INTO history VALUES (?, ?, ?)").run(room, checkpoint.newest, checkpoint.older);
    });
  }

  page(room, before, exporting) {
    if (typeof room !== "string" || !room || room.length > 300) throw new ChatSendError("invalid_request", "群聊编号无效。", 400);
    const limit = exporting ? 1000 : 100;
    const params = [room];
    if (before != null) {
      const pair = typeof before === "string" && before.length <= 2000 && JSON.parse(before);
      if (!Array.isArray(pair) || !Number.isSafeInteger(pair[0]) || typeof pair[1] !== "string")
        throw new ChatSendError("invalid_request", "群聊翻页位置无效。", 400);
      params.push(pair[0], pair[1]);
    }
    const rows = this.open().prepare(`SELECT m.id, m.sent, m.body, p.number, p.name, p.avatar
      FROM messages m LEFT JOIN members p ON m.room=p.room AND m.sender=p.sender
      WHERE m.room=? ${before == null ? "" : "AND (m.sent,m.id)<(?,?)"}
      ORDER BY m.sent DESC, m.id DESC LIMIT ?`).all(...params, limit + 1);
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const last = rows.at(-1);
    const messages = rows.reverse().map(row => {
      const message = JSON.parse(row.body);
      message.senderName = row.name;
      if (message.type !== "system" && row.number) {
        message.senderNumber = row.number;
        if (row.avatar) message.senderAvatarUrl = row.avatar;
      }
      return message;
    });
    const oldestId = !exporting && this.db.prepare("SELECT id FROM messages WHERE room=? ORDER BY sent,id LIMIT 1").get(room)?.id;
    return { conversationId: room, messages, hasMore, cursor: last && (hasMore || !exporting) ? JSON.stringify([last.sent, last.id]) : null,
      ...(!exporting && {oldestId}),
      historyComplete: this.checkpoint(room)?.older === null };
  }
}
