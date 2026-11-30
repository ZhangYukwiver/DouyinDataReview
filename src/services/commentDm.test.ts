import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendChatMessage } from "./chatSend";
import { closeExplore, readExplore, type ExploreComment, type ExplorePage } from "./explorer";
import { LocalCollectorError } from "./localCollector";
import { commentDmBadge, commentDmJob, commentDmTargets, DEFAULT_COMMENT_DM_FILTER, fillCommentDm, privateConversationId, readVideoComments, sendCommentDms, videoQueryFromText } from "./commentDm";
import type { SparkSendUpdate } from "./sparkRenew";

vi.mock("./chatSend", () => ({ CHAT_SEND_UNCONFIRMED: "chat_send_unconfirmed", sendChatMessage: vi.fn() }));
vi.mock("./videoFeed", () => ({ waitForCollector: (operation: () => unknown) => operation() }));
vi.mock("./explorer", () => ({ readExplore: vi.fn(), closeExplore: vi.fn(async () => {}) }));
const connection = { baseUrl: "http://127.0.0.1:4765", token: "test-token" };
const me = "607350412292247";
const now = Date.parse("2026-11-22T12:00:00Z");
const comment = (id: string, uid: string | null, text: string, hoursAgo = 1, name = `用户${id}`): ExploreComment => ({
  id, authorUid: uid, text, name, author: null, likes: 0, replies: 0, publishedAt: new Date(now - hoursAgo * 3_600_000).toISOString() });
beforeEach(() => vi.clearAllMocks());

describe("comment DMs", () => {
  it("reads the video from share text, full links, modal links and bare IDs", () => {
    const id = "7571234567890123456";
    expect(videoQueryFromText("8.94 复制打开抖音，看看【某某的作品】猫猫 # 日常 https://v.douyin.com/iAbCdEf/ 01/23 Abc:/")).toEqual({ kind: "detail", link: "https://v.douyin.com/iAbCdEf/" });
    expect(videoQueryFromText(`https://www.douyin.com/video/${id}?previous_page=app_code_link`)).toEqual({ kind: "detail", id });
    expect(videoQueryFromText(`https://www.douyin.com/jingxuan?modal_id=${id}`)).toEqual({ kind: "detail", id });
    expect(videoQueryFromText(` ${id} `)).toEqual({ kind: "detail", id });
    expect(videoQueryFromText("猫猫视频")).toBeNull();
  });
  it("picks one comment per person by keywords and time, never yourself or people without a DM account", () => {
    const comments = [comment("1", "111", "求资料"), comment("2", "111", "扣1了"), comment("3", "222", "扣1"), comment("4", me, "1"),
      comment("5", null, "1"), comment("6", "333", "1 广告", 2), comment("7", "444", "1", 30), comment("8", "555", "好看")];
    const pick = (patch = {}, sent = {}) => commentDmTargets(comments, { ...DEFAULT_COMMENT_DM_FILTER, ...patch }, { selfUid: me, sent, now }).map((target) => target.comment.id);
    expect(pick()).toEqual(["1", "3", "6", "7", "8"]);
    expect(pick({ include: "1，资料", exclude: "广告" })).toEqual(["1", "3", "7"]);
    expect(pick({ include: "1", days: 1 })).toEqual(["2", "3", "6"]);
    expect(pick({ include: "1" }, { "222": now })).toEqual(["2", "6", "7"]);
    expect(pick({ include: "1", skipSent: false }, { "222": now })).toEqual(["2", "3", "6", "7"]);
  });
  it("orders the two UIDs in a private conversation ID numerically and fills in the nickname", () => {
    expect(privateConversationId(me, "7652969598506517553")).toBe(`0:1:${me}:7652969598506517553`);
    expect(privateConversationId(me, "102530395613")).toBe(`0:1:102530395613:${me}`);
    expect(privateConversationId(me, "607350412292248")).toBe(`0:1:${me}:607350412292248`);
    expect(fillCommentDm(" {昵称} 你好，{昵称}！ ", "小王")).toBe("小王 你好，小王！");
  });
  it("pages through every comment and closes the session", async () => {
    const page = (items: number, hasMore: boolean) => ({ sessionId: "s1", kind: "comments", items: Array.from({ length: items }, (_, i) => comment(String(i), String(100 + i), "1")),
      profile: null, video: null, hasMore, limited: false }) as ExplorePage;
    vi.mocked(readExplore).mockResolvedValueOnce(page(20, true)).mockResolvedValueOnce(page(25, false));
    const seen: number[] = [];
    await readVideoComments(connection, "7571234567890123456", { signal: new AbortController().signal, onPage: (value) => seen.push(value.items.length) });
    expect(seen).toEqual([20, 25]);
    expect(vi.mocked(readExplore).mock.calls.map(([, query]) => query)).toEqual([{ kind: "comments", id: "7571234567890123456" }, { kind: "comments", id: "7571234567890123456", sessionId: "s1" }]);
    expect(closeExplore).toHaveBeenCalledWith(connection, ["s1"]);
  });

  const people = [{ uid: "111", name: "甲" }, { uid: "222", name: "乙" }, { uid: "333", name: "丙" }, { uid: "444", name: "丁" }];
  function send(signal = new AbortController().signal) {
    const log: Array<[string, SparkSendUpdate]> = [];
    return sendCommentDms(connection, me, people, "{昵称}，资料发你了", { signal, accountId: "acc-a", gapMs: () => 0, onUpdate: (uid, update) => log.push([uid, update]) })
      .then(() => Object.fromEntries(log.map(([uid, update]) => [uid, update.state])));
  }
  it("sends each person their own message through a conversation with them, one at a time", async () => {
    vi.mocked(sendChatMessage).mockResolvedValue({ outcome: "confirmed", message: "已发送" });
    expect(Object.values(await send())).toEqual(["sent", "sent", "sent", "sent"]);
    expect(vi.mocked(sendChatMessage).mock.calls[0]).toEqual([connection, "0:1:111:607350412292247", "甲，资料发你了", "acc-a", "111"]);
    expect(vi.mocked(sendChatMessage).mock.calls.map((call) => call[4])).toEqual(["111", "222", "333", "444"]);
  });
  it("keeps going past one refusal but stops after three in a row or an account-wide problem", async () => {
    const refused = { outcome: "rejected" as const, message: "抖音没有接收这条消息。" };
    vi.mocked(sendChatMessage).mockResolvedValueOnce(refused).mockResolvedValueOnce({ outcome: "confirmed", message: "已发送" }).mockResolvedValue(refused);
    expect(Object.values(await send())).toEqual(["failed", "sent", "failed", "failed"]);
    vi.mocked(sendChatMessage).mockReset().mockResolvedValue(refused);
    expect(Object.values(await send())).toEqual(["failed", "failed", "failed", "skipped"]);
    vi.mocked(sendChatMessage).mockReset().mockRejectedValueOnce(new LocalCollectorError("not_receiving", "先开始接收消息"));
    expect(Object.values(await send())).toEqual(["failed", "skipped", "skipped", "skipped"]);
    // 采集器换了账号：一条也别再发
    vi.mocked(sendChatMessage).mockReset().mockRejectedValueOnce(new LocalCollectorError("account_changed", "换号了"));
    expect(Object.values(await send())).toEqual(["failed", "skipped", "skipped", "skipped"]);
  });
  it("finishes the message in flight when stopped, then skips the rest", async () => {
    const controller = new AbortController();
    vi.mocked(sendChatMessage).mockImplementation(async () => { controller.abort(); return { outcome: "confirmed", message: "已发送" }; });
    expect(Object.values(await send(controller.signal))).toEqual(["sent", "skipped", "skipped", "skipped"]);
  });
  it("remembers who was sent to (or may have been) so the next round skips them", async () => {
    vi.mocked(sendChatMessage).mockResolvedValueOnce({ outcome: "confirmed", message: "已发送" }).mockResolvedValueOnce({ outcome: "unknown", message: "待确认" })
      .mockResolvedValue({ outcome: "rejected", message: "没收" });
    vi.useFakeTimers();
    const marked: string[] = [];
    commentDmJob.start(connection, me, "757", people.slice(0, 3), "你好", (uid) => marked.push(uid), "acc-a");
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(commentDmJob.snapshot()).toMatchObject({ running: false, videoId: "757" });
    expect(commentDmBadge(commentDmJob.snapshot()!)).toBe("评论私信 1/3");
    expect(marked).toEqual(["111", "222"]);
    expect(vi.mocked(sendChatMessage).mock.lastCall?.[3]).toBe("acc-a");
    commentDmJob.reset();
  });
});
