import { describe, expect, it } from "vitest";
import type { ChatConversationSummary, ChatMessage } from "../domain/chatRecords";
import { parseStudioImport } from "./chatStudio";
import { studioHandoff } from "./chatStudioBridge";

// 构造样例
const friend: ChatConversationSummary = { id: "0:1:10:20", kind: "friend", name: "好友样例", avatarUrl: "https://example.org/f.png", messageCount: 2, ownMessageCount: 1 };
const message = (id: string, senderId: string, text: string): ChatMessage => ({
  id, conversationId: friend.id, conversationType: "friend", conversationName: friend.name, senderId, senderName: senderId === "10" ? "我" : "小乙",
  senderAvatarUrl: null, sentAt: "2026-11-30T08:00:00.000Z", type: "text", text, mediaUrl: null, share: null, callDurationSeconds: null,
});

describe("工作台 → 演绎台", () => {
  it("聊天页交过去的会话在演绎台里原样导入：成员、谁是我、头像、火花天数", () => {
    const handoff = studioHandoff(friend, [message("1", "20", "在吗"), message("2", "10", "在")], "10", { sparkDays: 12 });
    expect(handoff.sparkDays).toBe(12);
    const conversation = parseStudioImport(handoff.raw, "json");
    expect(conversation.title).toBe("好友样例");
    expect(conversation.avatar).toBe("https://example.org/f.png");
    expect(conversation.selfId).toBe("10");
    expect(conversation.messages.map(m => m.text)).toEqual(["在吗", "在"]);
  });

  it("没有本地消息时报错", () => {
    expect(() => studioHandoff(friend, [], "10")).toThrow();
  });
});
