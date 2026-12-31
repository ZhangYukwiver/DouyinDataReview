import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => {
  const Component = () => null;
  return {
    FlatList: Component,
    Image: Component,
    Platform: { OS: "web" },
    Pressable: Component,
    ScrollView: Component,
    StyleSheet: { create: <T,>(value: T) => value, hairlineWidth: 1 },
    Text: Component,
    TextInput: Component,
    View: Component,
  };
});

vi.mock("lucide-react-native", () => {
  const Component = () => null;
  return Object.fromEntries([
    "ChevronLeft", "EyeOff", "FileText", "Image", "LockKeyhole", "MessageCircle", "Mic", "MoreHorizontal", "Phone", "Pause", "Play", "RefreshCw", "Search", "Send", "ShieldCheck", "Smile", "UsersRound", "Video", "X",
  ].map((name) => [name, Component]));
});

import type { ChatMessage } from "../../domain/chatRecords";
import { buildChatConversationRows, chatMessageLayout, chatReportMenuItems, formatChatTimeTip, isOwnMessage, MessageContent, voiceBubbleWidth } from "./ChatWorkspace";

it("offers exactly the two friend reports and selects the requested style", () => {
  const select = vi.fn();
  const entries = chatReportMenuItems(select);
  expect(entries.map(entry => entry.label)).toEqual(["导出《限定闪卡》", "导出《23:00》"]);
  entries.forEach(entry => entry.onSelect());
  expect(select.mock.calls).toEqual([["holo"], ["vinyl"]]);
});

describe("isOwnMessage", () => {
  it("uses the logged-in UID even when a friend sends more messages", () => {
    expect(isOwnMessage({ senderId: "self", senderName: null } as ChatMessage, "self")).toBe(true);
    expect(isOwnMessage({ senderId: "friend", senderName: "我" } as ChatMessage, "self")).toBe(false);
  });
  it("does not mistake the local account directory ID for a Douyin UID", () => {
    expect(isOwnMessage({ senderId: "123456789", senderName: null } as ChatMessage, "abcdef123456")).toBe(false);
  });
  it("retains explicit self labels for older snapshots without a UID", () => {
    expect(isOwnMessage({ senderId: null, senderName: "我" } as ChatMessage, null)).toBe(true);
    expect(isOwnMessage({ senderId: "friend", senderName: "好友" } as ChatMessage, null)).toBe(false);
  });
});

function message(id: string, conversationId: string, sentAt: string, text: string | null, type: ChatMessage["type"] = "text"): ChatMessage {
  return {
    id,
    conversationId,
    conversationType: "friend",
    conversationName: null,
    senderId: "friend",
    senderName: "小伙伴",
    sentAt,
    type,
    text,
    mediaUrl: null,
    share: type === "share" ? { title: text, author: null, coverUrl: null, url: null } : null,
    callDurationSeconds: null,
  };
}

describe("buildChatConversationRows", () => {
  it("opens the exact comment author even when a namesake has history or the target only has a system notice", () => {
    const recipient = { uid: "7654321000000000001", id: "0:1:123:7654321000000000001", name: "同名用户", avatarUrl: null };
    const conversations = [{ id: "0:1:123:456", kind: "friend" as const, name: recipient.name, messageCount: 0, ownMessageCount: 0 }];
    expect(buildChatConversationRows([], conversations, recipient).find(row => row.id === recipient.id)).toMatchObject({ name: recipient.name, messageCount: 0 });
    const notice = message("notice", recipient.id, "2026-08-01T10:00:00Z", "只能发一条文字消息", "system");
    const rows = buildChatConversationRows([notice], conversations, recipient);
    expect(rows.filter(row => row.id === recipient.id)).toHaveLength(1);
    expect(rows.find(row => row.id === recipient.id)?.messages).toEqual([notice]);
  });
  it("merges friend messages, keeps a useful preview, and sorts by latest time", () => {
    const rows = buildChatConversationRows([
      message("a-1", "a", "2026-08-01T10:00:00Z", "早安"),
      message("a-2", "a", "2026-08-01T11:00:00Z", null, "unknown"),
      message("b-1", "b", "2026-08-02T10:00:00Z", "晚安"),
    ], [
      { id: "a", kind: "friend", name: null, messageCount: 2, ownMessageCount: 1 },
      { id: "b", kind: "friend", name: "小明", avatarUrl: "https://p3.douyinpic.com/x.jpg", messageCount: 1, ownMessageCount: 0 },
    ]);

    expect(rows.map((row) => row.id)).toEqual(["b", "a"]);
    expect(rows[0]).toMatchObject({ name: "小明", avatarUrl: "https://p3.douyinpic.com/x.jpg", messageCount: 1, preview: "晚安" });
    expect(rows[1]).toMatchObject({ name: "好友会话 02", messageCount: 2, preview: "早安" });
  });

  it("does not expose group bodies and still renders a summary row", () => {
    const rows = buildChatConversationRows([
      { ...message("group-body", "g", "2026-08-01T10:00:00Z", "群正文"), conversationType: "group" },
    ], [{ id: "g", kind: "group", name: "测试群", messageCount: 12, ownMessageCount: 3 }]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "group", name: "测试群", messageCount: 12, messages: [], preview: "群聊 · 已采集 12 条消息" });
  });

  it("leaves out chats that only hold Douyin's own notice, keeps real chats that also have one", () => {
    const notice = (id: string, conversationId: string) => ({ ...message(id, conversationId, "2026-09-26T12:41:49Z", "对方回复或关注你之前，只能发送一条文字消息。"), type: "system" as const });
    const rows = buildChatConversationRows([notice("n-1", "phantom"), notice("n-2", "real"), message("r-1", "real", "2026-09-20T10:00:00Z", "早")], [
      { id: "phantom", kind: "friend", name: "没聊过的人", messageCount: 1, ownMessageCount: 0 },
      { id: "real", kind: "friend", name: "老朋友", messageCount: 2, ownMessageCount: 1 },
      { id: "not-loaded", kind: "friend", name: "消息还没读", messageCount: 5, ownMessageCount: 2 },
    ]);
    expect(rows.map((row) => row.id).sort()).toEqual(["not-loaded", "real"]);
  });

  it("names the chat with yourself instead of numbering it", () => {
    const rows = buildChatConversationRows([message("s-1", "0:1:607:607", "2026-09-26T12:41:47Z", "疯狂陀螺", "share")], [
      { id: "0:1:607:607", kind: "friend", name: null, messageCount: 1, ownMessageCount: 1 },
    ]);
    expect(rows[0]?.name).toBe("我自己");
  });

  it("uses a sender avatar when the conversation catalog has no avatar", () => {
    const rows = buildChatConversationRows([{
      ...message("avatar-message", "avatar-conversation", "2026-08-03T10:00:00Z", "你好"),
      senderAvatarUrl: "https://p3.douyinpic.com/contact.jpg",
    }], [{ id: "avatar-conversation", kind: "friend", name: "联系人", messageCount: 1, ownMessageCount: 0 }]);

    expect(rows[0]?.avatarUrl).toBe("https://p3.douyinpic.com/contact.jpg");
  });
});

describe("MessageContent", () => {
  it("renders a title-only legacy share as a normal text message", () => {
    const element = MessageContent({
      message: {
        ...message("plain-share-1", "conversation-1", "2026-08-03T10:00:00Z", "把手伸模型佬的钱包里就算了", "share"),
        share: { title: "把手伸模型佬的钱包里就算了", author: null, coverUrl: null, url: null },
      },
      onOpenRecord: vi.fn(),
    });

    const shown = JSON.stringify(element);
    expect(shown).toContain("把手伸模型佬的钱包里就算了");
    expect(shown).not.toContain("打开分享的视频");
  });

  it("keeps a share card when share metadata contains a real link", () => {
    const element = MessageContent({
      message: {
        ...message("real-share-1", "conversation-1", "2026-08-03T10:00:00Z", "真正的分享", "share"),
        share: {
          title: "真正的分享",
          author: "作者",
          coverUrl: "https://p3.douyinpic.com/cover.jpg",
          url: "https://www.douyin.com/video/123",
        },
      },
      onOpenRecord: vi.fn(),
    });

    expect(element).toMatchObject({ props: { accessibilityLabel: "打开分享的视频：真正的分享", accessibilityRole: "link" } });
    // 抖音的分享卡只有封面、作者和播放键，不写标题
    expect(JSON.stringify((element as { props: { children: unknown } }).props.children)).toContain("作者");
  });

  it("renders a sticker media URL instead of replacing it with the label", () => {
    const sticker = {
      ...message("sticker-1", "conversation-1", "2026-08-03T10:00:00Z", "[表情包]", "sticker"),
      mediaUrl: "https://p3.douyinpic.com/sticker.png",
    };

    const element = MessageContent({ message: sticker, onOpenRecord: vi.fn() });

    expect(element).toMatchObject({ props: { label: "聊天表情包", uri: sticker.mediaUrl, sticker: true, max: 110 } });
  });

  it("labels a video message as a video and never invents a missing call duration", () => {
    const shown = (type: "video" | "call", callDurationSeconds: number | null) => JSON.stringify(MessageContent({
      message: { ...message(`${type}-1`, "conversation-1", "2026-08-03T10:00:00Z", null, type), callDurationSeconds },
      onOpenRecord: vi.fn(),
    }));
    expect(shown("video", null)).toContain("视频消息");
    expect(shown("video", null)).not.toMatch(/视频通话|时长未提供/u);
    expect(shown("call", null)).toContain("时长未提供");
    expect(shown("call", 75)).toContain("1:15");
  });

  it("sizes the voice bar like Douyin: 54px up to two seconds, 2.4px per second after, 200px at most", () => {
    expect([1, 2, 3, 12, 60, null].map(voiceBubbleWidth)).toEqual([54, 54, 61.2, 82.8, 198, 54]);
    expect(voiceBubbleWidth(120)).toBe(200);
  });

  it("shows a placeholder for view-once messages but leaves the same words typed by a person alone", () => {
    const shown = (type: "image" | "video" | "unknown" | "text", text: string) => JSON.stringify(MessageContent({
      message: message("once-1", "conversation-1", "2026-08-03T10:00:00Z", text, type), onOpenRecord: vi.fn(),
    }));
    expect(shown("image", "[仅看一次图片]")).toContain("仅看一次图片");
    expect(shown("video", "[仅看一次视频]")).not.toContain("视频消息");
    expect(shown("unknown", "[仅看一次消息]")).toContain("请在抖音里查看");
    expect(shown("text", "[仅看一次消息]")).not.toContain("请在抖音里查看");
  });

  it("keeps the text fallback when a sticker has no media URL", () => {
    const element = MessageContent({
      message: message("sticker-2", "conversation-1", "2026-08-03T10:00:00Z", "比心", "sticker"),
      onOpenRecord: vi.fn(),
    });

    expect(JSON.stringify(element)).toContain("比心");
  });

  it("renders Douyin emoji codes as inline images and keeps unknown codes as text", () => {
    const element = MessageContent({
      message: message("text-emoji", "conversation-1", "2026-08-03T10:00:00Z", "[宕机]哈哈[自创代码]"),
      onOpenRecord: vi.fn(),
    }) as { props: { children: Array<string | { props: { accessibilityLabel: string; source: { uri: string } } }> } };

    const text = (element as unknown as { props: { children: { props: { children: typeof element.props.children } } } }).props.children;
    const [emoji, ...rest] = text.props.children;
    expect(emoji).toMatchObject({ props: { accessibilityLabel: "[宕机]", source: { uri: expect.stringMatching(/^https:\/\//u) } } });
    expect(rest).toEqual(["哈哈", "[自创代码]"]);
  });
});

describe("Douyin message timeline", () => {
  const at = (id: string, time: string, sender = "friend", type: ChatMessage["type"] = "text") => ({ ...message(id, "c", time, id, type), senderId: sender });

  it("puts a time line only when five minutes passed, and an avatar only on the first of a run", () => {
    const a = at("a", "2026-08-03T10:00:00Z"), b = at("b", "2026-08-03T10:04:59Z"), c = at("c", "2026-08-03T10:10:00Z"), d = at("d", "2026-08-03T10:10:30Z", "self");
    expect(chatMessageLayout(undefined, a, b)).toEqual({ showTime: true, showAvatar: true, largeMargin: false });
    expect(chatMessageLayout(a, b, c)).toEqual({ showTime: false, showAvatar: false, largeMargin: true });
    expect(chatMessageLayout(b, c, d)).toEqual({ showTime: true, showAvatar: true, largeMargin: true });
    expect(chatMessageLayout(c, d, undefined)).toEqual({ showTime: false, showAvatar: true, largeMargin: false });
    expect(chatMessageLayout(at("s", "2026-08-03T10:00:00Z", "friend", "system"), b, undefined).showAvatar).toBe(true);
  });

  it("writes times the way Douyin's chat does", () => {
    const now = new Date(2026, 11, 1, 18, 0).getTime();
    const local = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString();
    expect(formatChatTimeTip(local(2026, 11, 1, 17, 58), now)).toBe("刚刚");
    expect(formatChatTimeTip(local(2026, 11, 1, 17, 30), now)).toBe("30分钟前");
    expect(formatChatTimeTip(local(2026, 11, 1, 9, 5), now)).toBe("09:05");
    expect(formatChatTimeTip(local(2026, 10, 30, 23, 1), now)).toBe("昨天 23:01");
    expect(formatChatTimeTip(local(2026, 10, 29, 12, 0), now)).toBe("前天");
    expect(formatChatTimeTip(local(2026, 10, 26, 12, 0), now)).toBe("周四");
    expect(formatChatTimeTip(local(2026, 9, 3, 12, 0), now)).toBe("10/03");
    expect(formatChatTimeTip(local(2025, 0, 9, 12, 0), now)).toBe("2025/01/09");
    expect(formatChatTimeTip(null, now)).toBe("");
  });
});
