import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DouyinCollector } from "./douyinCollector.mjs";
import { CollectorStore } from "./store.mjs";

let directory;
const opened = [];
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), "group-history-")); });
afterEach(async () => {
  for (const c of opened.splice(0)) c.groupHistory.close();
  await rm(directory, { recursive: true, force: true });
});
function collector(account = "a") {
  const dataDirectory = path.join(directory, account);
  const c = new DouyinCollector({ dataDirectory, store: new CollectorStore(dataDirectory) });
  opened.push(c);
  return c;
}
const row = (id, overrides = {}) => ({ id: String(id), conversationId: "group", conversationType: "group",
  senderId: "123", text: "消息" + id, type: "text", sentAt: new Date(1_800_000_000_000 + id * 1000).toISOString(), ...overrides });
const request = { conversationId: "group", forExport: true };
const mockClient = handler => ({ conversations: new Map([["group", { id:"group", type:2, kind:"group" }]]), messages: vi.fn(handler) });
const page = (ids, cursor = null) => ({ messages: ids.map(id => row(id)), hasMore: cursor !== null, cursor });

it("resumes older history after a restart without skipping a gap covered only by a push", async () => {
  const first = collector();
  const cancel = new AbortController();
  const initial = mockClient(async () => page([6, 5], "1234"));
  await expect(first.readGroupHistory(initial, first.chatRunId, cancel.signal, () => cancel.abort())).rejects.toThrow();
  first.groupHistory.save("group", [row(10)]);
  first.groupHistory.close();
  const second = collector();
  const resume = mockClient(async ({before}) => {
    if (before === null) return page([10, 9], "2345");
    if (before === "2345") return page([8, 7, 6, 5], "3456");
    if (before === "1234") return page([4, 3, 2, 1]);
    throw new Error("unexpected cursor");
  });
  await second.readGroupHistory(resume, second.chatRunId, new AbortController().signal, () => {});
  expect(resume.messages.mock.calls.map(([q]) => q.before)).toEqual([null, "2345", "1234"]);
  expect((await second.readChatMessages(request)).messages.map(m => m.id)).toEqual(Array.from({length:10}, (_,i) => String(i + 1)));
  second.groupHistory.close();
  const third = collector();
  const incremental = mockClient(async () => page([11, 10, 9], "777"));
  await third.readGroupHistory(incremental, third.chatRunId, new AbortController().signal, () => {});
  expect(incremental.messages).toHaveBeenCalledTimes(1);
  const result = await third.readChatMessages(request);
  expect(result.historyComplete).toBe(true);
  expect(result.messages).toHaveLength(11);
  expect(incremental.messages).toHaveBeenCalledTimes(1);
});

it("isolates accounts and group names, retains saved bodies across cache clearing and exports while paused", async () => {
  const first = collector();
  first.groupHistory.save("group", [row(1), row(1, {text:null}), row(2, {senderId:"456"}), row(3,{conversationId:"other"})]);
  first.groupHistory.save("other", [row(1, { conversationId:"other", senderName:"另一个群的名片" })]);
  first.groupHistory.saveProfiles("group", [{senderId:"123",senderName:"本群昵称"}]);
  first.snapshot = await first.store.load();
  await first.clearRecords();
  expect(await readFile(first.store.filePath, "utf8")).not.toContain("消息1");
  first.groupHistory.close();
  const offline=collector();
  offline.ensureDirectApi=vi.fn(() => { throw new Error("offline"); });
  const result=await offline.readChatMessages(request);
  expect(result.messages).toMatchObject([{ text:"消息1", senderName:"本群昵称",senderNumber:1 },{ text:"消息2",senderNumber:2 }]);
  expect(offline.ensureDirectApi).not.toHaveBeenCalled();
  expect((await collector("b").readChatMessages(request)).messages).toEqual([]);
  offline.externalSource = { readPermissions: {videos:true,chat:false} };
  await expect(offline.readChatMessages(request)).rejects.toMatchObject({code:"chat_read_disabled"});
});

it("exports equal timestamps in stable pages without duplicate rows when new messages arrive", async () => {
  const c = collector();
  const batch = Array.from({length:1005}, (_,i) => row(i, {sentAt:row(0).sentAt}));
  c.groupHistory.save("group", batch);
  const first = await c.readChatMessages(request);
  expect(first.messages).toHaveLength(1000);
  c.groupHistory.save("group",[row(2000)]);
  const last = await c.readChatMessages({...request, before:first.cursor});
  expect(last.hasMore).toBe(false);
  expect(new Set([...first.messages,...last.messages].map(m => m.id))).toEqual(new Set(batch.map(m => m.id)));
});

it("rolls back a failed page together with its cursor", () => {
  const db=collector().groupHistory;
  db.save("group",[row(1)],{newest:10, older:"42"});
  expect(() => db.save("group",[row(2)],{newest:20,older:{}})).toThrow();
  expect(db.checkpoint("group")).toMatchObject({newest:10, older:"42"});
  expect(db.page("group").messages).toHaveLength(1);
});

it("keeps counts above the friend limit across saves, status updates and reopening", async () => {
  const c = collector();
  c.snapshot = await c.store.load();
  c.snapshot.chatConversations = [{id:"group",kind:"group",messageCount:120000,ownMessageCount:110000}];
  await c.clearRecords();
  expect(c.getStatus().counts.chat_messages).toBe(120000);
  const saved = await collector().store.load();
  expect(saved.chatConversations[0]).toMatchObject({messageCount:120000,ownMessageCount:110000});
});
