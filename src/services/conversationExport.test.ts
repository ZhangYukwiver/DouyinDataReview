import { describe, expect, it, vi } from "vitest";
import { buildConversationExport, conversationExportName, conversationHtml, conversationText, groupSenders, saveConversationExport, studioConversationHtml } from "./conversationExport";
import type { ChatConversationSummary, ChatMessage } from "../domain/chatRecords";

const friend: ChatConversationSummary = { id: "friend-a", kind: "friend", name: "同名好友", messageCount: 500, ownMessageCount: 250 };
const message = (id: number, conversationId = friend.id): ChatMessage => ({ id: String(id), conversationId, conversationType: "friend", conversationName: friend.name,
  senderId: id % 2 ? "self" : "peer", senderName: null, sentAt: "2026-11-09T10:00:00Z", type: "text", text: `测试 ${id}`, mediaUrl: null, share: null, callDurationSeconds: null });

describe("single conversation export", () => {
  it("exports images and video URLs separately or together, in message order and within one conversation", () => {
    const image = "https://p3.douyinpic.com/pic.jpg", clip = "https://www.douyin.com/video/123";
    const cover = "https://p3.douyinpic.com/cover.jpg";
    const card = { title: "分享标题", author: "作者", coverUrl: cover, url: clip };
    const messages: ChatMessage[] = [
      { ...message(1), type: "share", share: card, mediaUrl: cover },
      { ...message(2), type: "image", text: "[图片]", mediaUrl: image },
      { ...message(3), type: "share", share: { ...card, kind: "photo" } },
      { ...message(4), type: "share", share: { ...card, kind: "profile" } },
      { ...message(5), type: "share", share: card, text: "[分享图文]周末" },
      { ...message(6), type: "video", mediaUrl: cover, posterUrl: cover },
      { ...message(7), type: "sticker", mediaUrl: image },
      { ...message(8, "friend-b"), type: "image", mediaUrl: image },
      { ...message(9), type: "share", share: { ...card, url: null } },
      message(10),
      { ...message(11), type: "image", mediaUrl: null, text: "[仅看一次图片]" },
    ];
    expect(conversationText(buildConversationExport(friend, messages, undefined, ["image"]), null)).toBe(image);
    expect(buildConversationExport(friend, messages, undefined, ["photo"]).chatMessages.map(m => m.id)).toEqual(["3", "5"]);
    const videos = buildConversationExport(friend, messages, undefined, ["video"], "self");
    expect(conversationText(videos, "self")).toBe(clip);
    expect(JSON.stringify(videos)).not.toMatch(/cover\.jpg|分享标题|测试 1/u);
    const both = buildConversationExport(friend, messages, undefined, ["image", "video"], "self");
    expect(both.chatConversations[0]).toMatchObject({ messageCount: 2, ownMessageCount: 1 });
    expect(both.chatMessages.map(m => m.id)).toEqual(["1", "2"]);
    expect(conversationText(both, "self")).toBe(clip + "\r\n" + image);
    const html = conversationHtml(both, "self");
    expect(html).toContain('href="' + clip + '"');
    expect(html).toContain('src="' + image + '"');
    expect(html).not.toContain(cover);
    expect(buildConversationExport(friend, messages).chatMessages[0]).toMatchObject({ share: card, mediaUrl: cover });
    expect(() => buildConversationExport(friend, messages, undefined, [])).toThrow("没有符合");
    expect(() => buildConversationExport(friend, messages, undefined, ["voice"])).toThrow("没有符合");
  });
  it("keeps direct video, comment source and pasted links without unrelated text or duplicate messages", () => {
    const file = "https://v1.douyinvod.com/clip.mp4", url = "https://www.douyin.com/video/321";
    const group = { ...friend, kind: "group" as const };
    const messages: ChatMessage[] = [
      { ...message(1), type: "video", mediaUrl: file, posterUrl: "https://p3.douyinpic.com/cover.jpg" },
      { ...message(2), type: "comment", share: { url, author: null, title: "标题", coverUrl: null },
        comment: { id: "c", author: "作者", text: "评论", mediaType: null, mediaUrl: null, sourceType: "video" } },
      { ...message(3), text: "附言 https://v.douyin.com/Ab-C/ 和 " + url + "。" },
      { ...message(4), text: "https://www.douyin.com/note/123 https://fakedouyin.com/video/987" },
    ];
    const data = buildConversationExport(group, messages, "近 7 天", ["video"], "self");
    expect(conversationText(data, "self")).toBe([file, url, "https://v.douyin.com/Ab-C/", url].join("\r\n"));
    expect(JSON.stringify(data)).not.toMatch(/附言|评论|封面|标题|cover\.jpg/u);
    expect(conversationHtml(data, "self").match(/aria-label="打开视频"/gu)).toHaveLength(4);
    expect(buildConversationExport(group, messages, "近 7 天", ["video", "text"]).chatMessages).toHaveLength(4);
  });
  it("exports all 500 local messages, excludes a same-named friend and strips voice secrets", () => {
    const messages = Array.from({ length: 500 }, (_, id) => message(id));
    const sensitive = { ...message(501), voiceResource: { secret: "must-not-export" } };
    const result = buildConversationExport(friend, [...messages, message(600, "friend-b"), sensitive]);
    expect(result.chatMessages).toHaveLength(501);
    expect(result.chatConversations).toHaveLength(1);
    expect(result.chatConversations[0]?.messageCount).toBe(501);
    expect(result.parts).toEqual(["chat"]);
    expect(result.records).toEqual({ watch_history: [], liked_videos: [], favorite_videos: [] });
    expect(JSON.stringify(result)).not.toContain("must-not-export");
    expect(sensitive.voiceResource.secret).toBe("must-not-export");
  });
  it("exports the picked group messages with the range note and refuses empty matches", () => {
    const group: ChatConversationSummary = { id: "group-a", kind: "group", name: null, messageCount: 0, ownMessageCount: 0 };
    const picked = [{ ...message(1, "group-a"), conversationType: "group" as const, senderId: "m1", senderName: null }];
    const data = buildConversationExport(group, picked, "范围：近 7 天");
    expect(data.chatMessages).toHaveLength(1);
    expect(data.warnings).toEqual(["范围：近 7 天"]);
    expect(conversationText(data, "self")).toMatch(/^群聊\r\n范围：近 7 天[\s\S]*\] 群成员\r\n测试 1/u);
    expect(() => buildConversationExport(group, [message(1)])).toThrow();
    expect(() => buildConversationExport(friend, [message(1, "other")])).toThrow();
    expect(() => buildConversationExport(friend, [{ ...message(1), conversationType: "group" }])).toThrow();
  });
  it("labels self in text and makes a safe Windows filename", () => {
    expect(conversationText(buildConversationExport(friend, [message(1)]), "self")).toContain("] 我\r\n测试 1");
    expect(conversationExportName('../a:<b>', "txt")).not.toMatch(/[<>:"/\\|?*]/u);
  });
  it("writes text timestamps in local time and leaves JSON in UTC", () => {
    const sentAt = "2026-11-09T18:30:05.000Z";
    const data = buildConversationExport(friend, [{ ...message(1), sentAt }]);
    const stamp = /\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\]/u.exec(conversationText(data, "self"));
    // 不带时区后缀的时间按本地解析，能还原成同一时刻才算写对
    expect(new Date(`${stamp?.[1]}T${stamp?.[2]}`).toISOString()).toBe(sentAt);
    expect(data.chatMessages[0]?.sentAt).toBe(sentAt);
    expect(conversationText(buildConversationExport(friend, [{ ...message(1), sentAt: null }]), "self")).toContain("[时间未提供]");
  });
  it("lists group senders by message count with the latest nickname", () => {
    const at = (id: number, senderId: string | null, senderName: string | null) => ({ ...message(id, "group-a"), senderId, senderName });
    expect(groupSenders([at(1, "m1", "旧昵称"), at(2, "self", null), at(3, "m1", "新昵称"), at(4, "m1", null), at(5, null, null)], "self")).toEqual([
      { id: "m1", name: "新昵称", count: 3 }, { id: "self", name: "我", count: 1 }, { id: "", name: "未知成员", count: 1 },
    ]);
  });
  it("uses the same temporary speaker labels for group selection and text export", () => {
    const rows = [1, 2].map(i => ({ ...message(i, "g"), conversationType: "group" as const, senderId: `id-${i}`, senderNumber: i, senderName: null }));
    const data = buildConversationExport({ ...friend, kind: "group", id: "g" }, rows);
    expect(groupSenders(rows, null).map(row => row.name)).toEqual(["群成员 #1", "群成员 #2"]);
    expect(conversationText(data, null)).toContain("] 群成员 #2");
    expect(conversationHtml(data, null)).toContain("群成员 #2");
  });

  it("keeps a text message without a body in the HTML and preserves the surrounding group history", () => {
    const group = { ...friend, id: "g", kind: "group" as const };
    const rows = [1, 2, 3].map(id => ({ ...message(id, group.id), conversationType: "group" as const,
      senderName: id === 2 ? "小周" : "我", text: id === 2 ? null : `第${id}条` }));
    const data = buildConversationExport(group, rows, "近 30 天");
    const html = conversationHtml(data, "self");
    expect(html.match(/class="cs-row\b/gu)).toHaveLength(3);
    expect(html).toMatch(/第1条[\s\S]*小周[\s\S]*\[文字内容未提供\][\s\S]*第3条/u);
    expect(data.chatMessages[1]?.text).toBeNull();
  });

  it("renders ChatStudio native Douyin-style HTML for friend chats and all message types", () => {
    const richFriend: ChatConversationSummary = { ...friend, avatarUrl: "https://p3.douyinpic.com/avatar.jpg" };
    const messages: ChatMessage[] = [
      { ...message(1), senderId: "peer", senderName: "好友A", sentAt: "2026-11-09T10:00:00Z", text: "[宕机]早安[未知码]" },
      { ...message(2), senderId: "peer", senderName: "好友A", sentAt: "2026-11-09T10:01:00Z", text: "连续第二句" },
      { ...message(3), senderId: "self", senderName: "我", sentAt: "2026-11-09T10:02:00Z", text: "收到" },
      { ...message(4), type: "system", sentAt: "2026-11-09T10:10:00Z", text: "你们已成为好友" },
      { ...message(5), type: "image", sentAt: "2026-11-09T10:11:00Z", text: "[图片]", mediaUrl: "https://p3.douyinpic.com/pic.jpg" },
      { ...message(6), type: "sticker", sentAt: "2026-11-09T10:12:00Z", text: "[表情包]", mediaUrl: "https://p3.douyinpic.com/sticker.png" },
      { ...message(7), type: "share", sentAt: "2026-11-09T10:13:00Z", text: "[分享]", share: { title: "风景视频", author: "摄影师", coverUrl: "https://p3.douyinpic.com/cover.jpg", url: "https://www.douyin.com/video/123" } },
      { ...message(8), type: "share", sentAt: "2026-11-09T10:14:00Z", text: "纯文本伪分享", share: { title: "纯文本伪分享", author: null, coverUrl: null, url: null } },
      { ...message(9), type: "comment", sentAt: "2026-11-09T10:15:00Z", text: "评论正文", comment: { id: "c1", author: "热评人", text: "说得好", mediaUrl: null, mediaType: null, sourceType: "video" }, share: { title: "原视频标题", author: null, coverUrl: "https://p3.douyinpic.com/v.jpg", url: "https://www.douyin.com/video/456" } },
      { ...message(10), type: "voice", sentAt: "2026-11-09T10:16:00Z", text: "语音转文字结果", callDurationSeconds: 12, voiceTranscription: { status: "done" } },
      { ...message(11), type: "call", sentAt: "2026-11-09T10:17:00Z", text: "[通话]", callDurationSeconds: 95 },
    ];
    const data = buildConversationExport(richFriend, messages);
    const html = conversationHtml(data, "self", { sparkDays: 42, status: "在线", now: new Date("2026-11-09T12:00:00Z") });

    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("--cs-mine-top: #6f6ff7");
    expect(html).toContain("--cs-mine-bottom: #398df7");
    expect(html).toContain('class="cs-phone"');
    expect(html).toContain('class="cs-spark"');
    expect(html).toContain("42");
    expect(html).toContain('class="cs-status">在线</div>');
    expect(html).toContain('class="cs-row is-folded"');
    expect(html).toContain('class="cs-row is-mine"');
    expect(html).toContain('class="cs-system">你们已成为好友</div>');
    expect(html).toContain('class="cs-inline-emoji"');
    expect(html).toContain("早安[未知码]");
    expect(html).toContain('class="cs-card"');
    expect(html).toContain("https://www.douyin.com/video/123");
    expect(html).toContain("纯文本伪分享");
    expect(html).toContain("分享 @热评人 的评论");
    expect(html).toContain("来自视频");
    expect(html).toContain('class="cs-voice"');
    expect(html).toContain('12"');
    expect(html).toContain("语音转文字结果");
    expect(html).toContain("通话时长 01:35");
    expect(conversationExportName(friend.name, "html")).toMatch(/^抖音聊天_同名好友_\d{4}-\d{2}-\d{2}\.html$/u);
  });

  it("renders group tabs, member names/tags, quotes, and escapes untrusted HTML/URLs", () => {
    const html = studioConversationHtml({
      id: "g1",
      type: "group",
      title: "<script>alert(1)</script>",
      avatar: "",
      status: "",
      sparkDays: 0,
      selfId: "me",
      members: [
        { id: "me", name: "我", avatar: "", tag: "" },
        { id: "m1", name: "<b>群友</b>", avatar: "javascript:alert(1)", tag: "群主" },
      ],
      messages: [
        { id: "1", senderId: "m1", timestamp: "2026-11-09T10:00:00Z", type: "text", text: "<img src=x onerror=alert(1)>", quote: { text: "被引用内容" } },
        { id: "2", senderId: "me", timestamp: "2026-11-09T10:01:00Z", type: "share", text: "", share: { kind: "profile", title: "名片", subtitle: "简介", author: null, coverUrl: null, url: "javascript:alert(2)", buttonText: "已关注" } },
      ],
    });
    expect(html).toContain('class="cs-phone is-group"');
    expect(html).toContain('class="cs-tabs"');
    expect(html).toContain('<span class="cs-tag">群主</span>');
    expect(html).toContain('class="cs-quote"');
    expect(html).toContain('class="cs-profile"');
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;群友&lt;/b&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("javascript:");
  });

  it("downloads HTML with text/html MIME type", async () => {
    const created: { blob?: Blob; download?: string; clicked?: boolean } = {};
    const origDoc = globalThis.document;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const link = {
      href: "",
      download: "",
      click: () => { created.clicked = true; created.download = link.download; },
      remove: () => {},
    };
    vi.stubGlobal("document", {
      createElement: () => link,
      body: { append: () => {} },
    });
    URL.createObjectURL = ((blob: Blob) => { created.blob = blob; return "blob:test"; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    try {
      saveConversationExport(buildConversationExport(friend, [message(1)]), "self", "html", { sparkDays: 7 });
      expect(created.clicked).toBe(true);
      expect(created.download).toMatch(/\.html$/u);
      expect(created.blob?.type).toBe("text/html;charset=utf-8");
      const content = await created.blob!.text();
      expect(content).toContain('class="cs-phone"');
      expect(content).toContain("7");
    } finally {
      vi.stubGlobal("document", origDoc);
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
