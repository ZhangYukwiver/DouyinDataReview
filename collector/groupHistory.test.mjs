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

it("deletes a chat locally, keeps old messages out of later reads, and brings it back on a new message or an import", async () => {
  const friendRow = (id, sentAt, conversationId = "friend") => ({ id, conversationId, conversationType: "friend", senderId: "9", type: "text", text: id, sentAt });
  const old = [friendRow("old-2", "2026-01-02T00:00:00.000Z"), friendRow("old-1", "2026-01-01T00:00:00.000Z")];
  const oldGroup = [1, 2].map(id => row(id, { sentAt: `2026-01-0${id}T00:00:00.000Z` }));
  const other = friendRow("other-1", "2026-01-01T00:00:00.000Z", "other");
  // 按真实流程接收：每次都把抖音上的旧消息原样再给一遍
  const receive = async c => {
    let push;
    const client = { conversations: new Map([["friend", { id: "friend", type: 1, kind: "friend", name: "好友" }], ["other", { id: "other", type: 1, kind: "friend", name: "别人" }],
      ["group", { id: "group", type: 2, kind: "group", name: "群" }]]),
      initialize: async ({ onPayload }) => onPayload({ conversations: [...client.conversations.values()], messages: [...old, ...oldGroup] }),
      connect: async ({ onPayload }) => { push = onPayload; }, close: async () => {},
      messages: vi.fn(async ({ conversationId }) => conversationId === "group" ? { messages: oldGroup, hasMore: false }
        : { pageMessages: conversationId === "friend" ? old : [other], hasMore: conversationId === "friend", cursor: "1" }) };
    c.chatHistoryPageLimit = 2;
    c.ensureDirectApi = async () => ({ session: { uid: "me" }, chatClient: client });
    c.startChatObservation();
    await vi.waitFor(() => expect(c.chat?.historyReady).toBe(true), { timeout: 3_000 });
    return { client, push: message => push({ messages: [message], conversations: [] }) };
  };
  const chats = c => c.snapshot.chatConversations.map(item => item.id).sort();
  const texts = c => c.snapshot.chatMessages.map(item => item.id).sort();

  const first = collector();
  first.snapshot = await first.store.load();
  const live = await receive(first);
  await vi.waitFor(() => expect(first.groupHistory.page("group").messages).toHaveLength(2));
  expect(chats(first)).toEqual(["friend", "group", "other"]);
  // 接收中直接删，之后的存盘不能把它写回去
  await first.deleteConversation("friend");
  await first.deleteConversation("group");
  await live.push(friendRow("other-2", new Date(Date.now() + 60_000).toISOString(), "other"));
  expect(chats(first)).toEqual(["other"]);
  expect(texts(first)).toEqual(["other-1", "other-2"]);
  expect(first.groupHistory.page("group").messages).toEqual([]);
  await expect(first.deleteConversation("friend")).rejects.toMatchObject({ code: "conversation_not_found", status: 404 });
  await first.stopChatObservation();
  first.groupHistory.close();

  // 重启后整个重读：旧消息和空会话都不回来，也不再往前翻页
  const second = collector();
  second.snapshot = await second.store.load();
  const again = await receive(second);
  expect(again.client.messages.mock.calls.filter(([q]) => q.conversationId === "friend")).toHaveLength(1);
  await vi.waitFor(() => expect(again.client.messages.mock.calls.some(([q]) => q.conversationId === "group")).toBe(true));
  expect(chats(second)).toEqual(["other"]);
  const fresh = new Date(Date.now() + 60_000).toISOString();
  await again.push(friendRow("new-1", fresh));
  await again.push(row(3, { sentAt: fresh }));
  expect(chats(second)).toEqual(["friend", "group", "other"]);
  expect(texts(second)).toEqual(["new-1", "other-1", "other-2"]);
  expect(second.groupHistory.page("group").messages.map(item => item.id)).toEqual(["3"]);
  expect(second.snapshot.chatConversations.find(item => item.id === "group").messageCount).toBe(1);

  await second.importRecords({ chatMessages: old });
  expect(texts(second)).toEqual(["new-1", "old-1", "old-2", "other-1", "other-2"]);
  expect(second.store.deletedChats).not.toHaveProperty("friend");
});
