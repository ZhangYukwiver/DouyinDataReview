import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import redactedExport from "../../test-fixtures/chat-share-export.redacted.json";
import { normalizeChatPayload } from "../../collector/chatNormalizer.mjs";
import { CollectorStore } from "../../collector/store.mjs";
import { parseExportedSnapshot } from "./localCollector";
import type { ChatConversationSummary, ChatMessage, ChatMessageType } from "../domain/chatRecords";
import { buildConversationExport, conversationText } from "./conversationExport";
import { douyinWorkId, editStudioMessage, emptyStudioConversation, exportStudioJSON, linkSharesToLibrary, parseStudioImport, shareFromLibrary, studioMessage } from "./chatStudio";

// 除明确标出的脱敏导出外，测试记录均为构造样例。
const friend: ChatConversationSummary = { id: "0:1:10:20", kind: "friend", name: "好友样例", messageCount: 2, ownMessageCount: 1 };
const group: ChatConversationSummary = { ...friend, id: "group-example", kind: "group", name: "群聊样例" };
const time = "2026-11-30T08:00:00.000Z";
function message(c: ChatConversationSummary, id: string, senderId: string, senderName: string, type: ChatMessageType = "text"): ChatMessage {
  return { id, conversationId: c.id, conversationType: c.kind, conversationName: c.name, senderId, senderName,
    senderAvatarUrl: "https://example.org/test.png", sentAt: time, type, text: type === "text" ? "第一行\n第二行" : null,
    mediaUrl: null, share: null, callDurationSeconds: null };
}

describe("本地聊天演绎草稿", () => {
  it("实际好友导出脱敏摘录：两种已知前缀均可使用 /video/ 链接，普通分享封面可没有图片扩展名", () => {
    const c = parseStudioImport(JSON.stringify(redactedExport));
    expect(c.messages.map(m => m.share?.kind)).toEqual(["photo", "video", undefined]);
    expect(c.messages.every(m => m.share?.coverUrl === m.mediaUrl)).toBe(true);
    expect(c.messages[2]?.share?.coverUrl).toContain("~tplv-cover.image");
    expect(parseStudioImport(exportStudioJSON(c))).toEqual(c);
  });

  it("源码派生样例：原始图片列表、视频封面、POI、名片和明确删除状态经存储、界面解析和好友导出传递", async () => {
    const poster = "https://p3.douyinpic.com/fixture/cover";
    const expired = poster + "?x-expires=1600000000";
    const profile = { uid: "30", nickname: "卡片主人", avatar_thumb: { url_list: [poster] }, follower_count: 0 };
    const contents = [
      { share: { item_id: "100", title: "作品", video: { cover: { url_list: [expired, "file:///denied", poster] } }, poi_info: { poi_name: "地点 A" } } },
      { share: { item_id: "101", images: [{ url_list: [expired] }, { url_list: [poster] }], poi_info: { poi_name: "地点 B" } } },
      { user_card: profile },
      { share_user: { ...profile, follow_status: 0 } },
      { aweme_detail: { aweme_id: "103", media_type: "video", status: { is_delete: 1 } } },
      { share: { title: "视频无法查看", item_id: "104" } },
      { share: { item_id: "105", video: { cover: { url_list: [] }, origin_cover: { url_list: [poster] } } } },
    ];
    const msgs = contents.map((content_json, index) => ({ server_id: String(index + 1), type_code: "share", content_json,
      sender_id: "20", conversation_id: friend.id, conversation_type: 1, create_time: 1_786_000_000 }));
    const parsed = normalizeChatPayload({ msgs }, { conversationId: friend.id, conversationType: 1 }).messages;
    const dir = await mkdtemp(join(tmpdir(), "chat-studio-store-"));
    try {
      const store = new CollectorStore(dir);
      await store.save(redactedExport.records, [], { chatMessages: parsed, chatConversations: [friend] });
      const local = parseExportedSnapshot({ ...await store.load(), exportedAt: time })!;
      const c = parseStudioImport(JSON.stringify(buildConversationExport(friend, local.chatMessages)));
      const shares = c.messages.map(m => m.share);
      expect(shares[0]).toMatchObject({ kind: "video", coverUrl: poster, location: "地点 A" });
      expect(shares[1]).toMatchObject({ kind: "photo", coverUrl: poster, location: "地点 B", multiImage: true });
      expect(shares[2]).toMatchObject({ kind: "profile", title: "卡片主人", authorAvatarUrl: poster, subtitle: "粉丝 0", buttonText: "查看主页" });
      expect(shares[3]).toMatchObject({ kind: "profile", buttonText: "关注" });
      expect(shares[4]).toMatchObject({ kind: "unavailable", title: "视频无法查看" });
      expect(shares[5]?.kind).toBeUndefined();
      expect(shares[6]).toMatchObject({ kind: "video", coverUrl: poster });
      expect(parseStudioImport(exportStudioJSON(c))).toEqual(c);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("分享仅以图片型 mediaUrl 补封面，独立视频的源和封面可分别编辑", () => {
    const image = "https://p3.douyinpic.com/fixture/opaque";
    const stream = "https://v.douyinvod.com/stream?mime_type=video_mp4";
    const records = [image, stream].map((mediaUrl, index) => ({ ...message(friend, String(index), "20", "示例", "share"),
      share: { title: "分享", author: "甲", coverUrl: null, url: null }, mediaUrl }));
    const c = parseStudioImport(JSON.stringify(buildConversationExport(friend, [...records,
      { ...message(friend, "video", "20", "示例", "video"), mediaUrl: image }])));
    expect(c.messages[0]?.share?.coverUrl).toBe(image);
    expect(c.messages[1]?.share?.coverUrl).toBeNull();
    const video = c.messages[2]!;
    expect(video.posterUrl).toBe(image);
    expect(video.mediaUrl).toBeUndefined();
    const edited = editStudioMessage(video, { mediaUrl: stream, callDurationSeconds: 2 });
    expect(editStudioMessage(edited, { text: "视频" })).toMatchObject({ mediaUrl: stream, posterUrl: image, callDurationSeconds: 2 });
    expect(editStudioMessage(edited, { posterUrl: undefined }).posterUrl).toBeUndefined();
  });

  it("有明确独立视频播放字段时与封面分别导出；忽略加密资源和普通消息里的卡片字样", () => {
    const poster = "https://p3.douyinpic.com/fixture/poster";
    const stream = "https://v.douyinvod.com/fixture/video.mp4";
    const opaqueImage = "https://p.ibytedtos.com/fixture/still";
    const inputs = [
      { type_code: 30, content_json: { poster: { origin_url_list: [poster] }, video: { play_addr: { url_list: [stream] } } } },
      { type_code: 30, content_json: { resource_url: { url_list: ["https://p.ibytedtos.com/fixture/encrypted"] } } },
      { type_code: "image", content_json: { mediaUrl: opaqueImage } },
      { type_code: 7, content_json: { text: "[分享图文]测试", kind: "profile", nickname: "示例" } },
      { type_code: 105, content_json: { comment: "[分享视频]测试", comment_id: "123", item_id: "101", media_type: 2 } },
      { type_code: "unknown", content_json: { text: "测试", kind: "video", nickname: "示例" } },
      { type_code: 700, content_json: { item_id: "102", video: { origin_cover: { url_list: [poster] } }, poi_info: { poi_name: "地点" } } },
    ];
    const msgs = inputs.map((input, i) => ({ ...input, server_id: String(i + 1), sender_id: "20",
      conversation_id: friend.id, conversation_type: 1, create_time: 1_786_000_000 }));
    const parsed = normalizeChatPayload({ msgs }, { conversationId: friend.id, conversationType: 1 }).messages;
    const local = parseExportedSnapshot({ ...redactedExport, chatMessages: parsed })!;
    const c = parseStudioImport(JSON.stringify(buildConversationExport(friend, local.chatMessages)));
    expect(c.messages.map(m => m.type)).toEqual(["video", "video", "image", "text", "comment", "text", "share"]);
    expect(c.messages[0]).toMatchObject({ mediaUrl: stream, posterUrl: poster });
    expect([c.messages[1]?.mediaUrl, c.messages[1]?.posterUrl]).toEqual([undefined, undefined]);
    expect(c.messages[2]?.mediaUrl).toBe(opaqueImage);
    expect(c.messages.slice(3, 6).every(m => !m.share?.kind)).toBe(true);
    expect(c.messages[6]?.share).toMatchObject({ kind: "video", location: "地点", coverUrl: poster });
  });

  it("所有类型都可新建、切换，清除旧卡字段且保留 ID、发言人、时间与独立引用", () => {
    const types: ChatMessageType[] = ["text", "image", "video", "share", "sticker", "voice", "call", "comment", "system", "unknown"];
    const quote = { text: "先前消息" };
    const initial = studioMessage({ type: "share", senderId: "me", timestamp: time, quote, text: "原卡",
      mediaUrl: "https://example.org/old.png", share: { kind: "photo", location: "旧地点", multiImage: true } }, "same");
    for (const type of types) {
      const input = { type, senderId: "me", timestamp: time };
      expect(studioMessage(input, "new").type).toBe(type);
      const changed = editStudioMessage(initial, type === "share" ? { type, share: { kind: "video" } } : { type });
      expect(changed).toMatchObject({ type, senderId: "me", id: "same", timestamp: time, text: "", quote });
      expect(changed.mediaUrl).toBeUndefined();
      if (type === "share") expect(changed.share).toMatchObject({ kind: "video" });
      else expect(changed.share).toBeUndefined();
    }
    const legacy = studioMessage({ type: "share", senderId: "me", share: { title: "标题" } }, "legacy");
    for (const video of [legacy, studioMessage({ type: "share", senderId: "me" }, "new")]) {
      const withPoi = editStudioMessage(video, { share: { location: "新地点" } });
      expect(withPoi.share?.location).toBe("新地点");
      expect(editStudioMessage(withPoi, { share: { location: undefined } }).share?.location).toBeUndefined();
    }
    expect(editStudioMessage(legacy, { share: { kind: "video", location: "地点" } }).share).toMatchObject({ title: "标题", kind: "video", location: "地点" });
    const comment = studioMessage({ senderId: "me", type: "comment" }, "c");
    expect(comment.comment).toEqual({ id: null, author: null, text: null, mediaUrl: null, mediaType: null });
    const edited = editStudioMessage(comment, { comment: { author: "示例", text: "评论" } });
    expect(editStudioMessage(edited, { comment: { text: "" } }).comment).toMatchObject({ author: "示例", text: null });
  });

  it("单聊不从同名成员推测本人；新 JSON 的 selfId 可准确区分，顶部头像仅保留显式值", () => {
    const records = [message(friend, "1", "10", "我"), message(friend, "2", "20", "我")];
    const old = buildConversationExport(friend, records);
    const c = parseStudioImport(JSON.stringify(old));
    expect([c.selfId, c.avatar]).toEqual(["", ""]);
    expect(parseStudioImport("本人：构造文本\n朋友：回复").selfId).toBe("");
    const known = parseStudioImport(JSON.stringify({ ...old, selfId: "10" }));
    expect(known.selfId).toBe("10");
    const peer = known.members.find(m => m.id === "20")!;
    expect(peer.avatar).toBe(records[1]!.senderAvatarUrl);
    peer.avatar = "https://example.org/new-avatar";
    expect(parseStudioImport(exportStudioJSON(known))).toEqual(known);
    expect(known.avatar).toBe("");
    const custom = { ...known, avatar: "https://example.org/explicit" };
    expect(parseStudioImport(exportStudioJSON(custom)).avatar).toBe(custom.avatar);
  });
  it.each(["direct", "group"] as const)("%s 新建或读取旧草稿时状态为空，手填状态可随 JSON 往返", type => {
    const draft = emptyStudioConversation(type);
    const { status, sparkDays, members, ...legacy } = draft;
    expect(status).toBe("");
    expect(sparkDays).toBe(0);
    expect(members.every(member => member.tag === "")).toBe(true);
    const oldMembers = members.map(({ id, name, avatar }) => ({ id, name, avatar }));
    expect(parseStudioImport(JSON.stringify({ ...legacy, members: oldMembers }), "json")).toEqual(draft);
    const edited = { ...draft, status: "排练中 · 稍后回复", sparkDays: 15, members: members.map(m => ({ ...m, tag: "排练组" })) };
    expect(parseStudioImport(exportStudioJSON(edited))).toEqual(edited);
  });

  it.each([{ text: "上文" }, { text: "参考图", mediaUrl: "https://example.org/thumbnail.jpg" }])(
    "插入引用、普通编辑、替换和显式清空后可往返 JSON：%o", quote => {
      const draft = emptyStudioConversation();
      const message = studioMessage({ senderId: draft.selfId, text: "回复", quote }, "m1");
      expect(message.quote).toEqual(quote);
      const edited = editStudioMessage(message, { text: "改写回复" });
      expect(edited.quote).toEqual(quote);
      expect(parseStudioImport(exportStudioJSON({ ...draft, messages: [edited] })).messages).toEqual([edited]);
      const replaced = editStudioMessage(edited, { quote: { text: "新的引用" } });
      expect(replaced.quote).toEqual({ text: "新的引用" });
      const cleared = editStudioMessage(replaced, { quote: undefined });
      expect(cleared).not.toHaveProperty("quote");
      expect(parseStudioImport(exportStudioJSON({ ...draft, messages: [cleared] })).messages).toEqual([cleared]);
    });

  it("项目 JSON、TXT 和粘贴文本缺省火花和成员标签，引用样式的正文原样保留", () => {
    const text = "回复「你好」";
    const data = buildConversationExport(friend, [{ ...message(friend, "msg", "10", "我"), text }]);
    for (const input of [JSON.stringify(data), conversationText(data, "10"), `我：${text}`]) {
      const imported = parseStudioImport(input);
      expect(imported.sparkDays).toBe(0);
      expect(imported.members.every(m => m.tag === "")).toBe(true);
      expect(imported.messages[0]?.text).toBe(text);
      expect(imported.messages[0]).not.toHaveProperty("quote");
    }
  });

  it("编辑图文分享时保留封面、标题和引用，支持清空地点、取消多图标记", () => {
    const data = emptyStudioConversation();
    const quote = { text: "看这里" };
    const photo = studioMessage({ senderId: data.selfId, type: "share", quote,
      share: { kind: "photo", title: "图文标题", coverUrl: "https://example.org/cover", location: "杭州", multiImage: true } }, "p");
    const changed = editStudioMessage(photo, { share: { title: "新标题" } });
    expect(changed.share).toMatchObject({ kind: "photo", title: "新标题", coverUrl: photo.share?.coverUrl, location: "杭州", multiImage: true });
    const cleared = editStudioMessage(changed, { share: { location: undefined, multiImage: false } });
    expect(cleared.quote).toEqual(quote);
    expect(cleared.share).not.toHaveProperty("location");
    expect(cleared.share?.multiImage).toBe(false);
    const draft = { ...data, messages: [photo, { ...cleared, id: "p2" }] };
    expect(parseStudioImport(exportStudioJSON(draft))).toEqual(draft);
  });

  it("用户名片与无法查看视频卡可以编辑、清空或恢复默认文案", () => {
    const draft = emptyStudioConversation();
    const profile = studioMessage({ senderId: draft.selfId, type: "share",
      share: { kind: "profile", title: "小茜", authorAvatarUrl: "https://example.org/avatar", subtitle: "粉丝 500" } }, "user");
    expect(profile.share?.buttonText).toBe("已关注");
    const updated = editStudioMessage(profile, { share: { buttonText: "关注", subtitle: "", authorAvatarUrl: undefined } });
    expect(updated.share).toMatchObject({ kind: "profile", title: "小茜", buttonText: "关注" });
    expect(updated.share).not.toHaveProperty("subtitle");
    expect(updated.share).not.toHaveProperty("authorAvatarUrl");
    expect(editStudioMessage(updated, { share: { buttonText: "" } }).share?.buttonText).toBe("已关注");
    const video = studioMessage({ senderId: draft.selfId, type: "share", share: { kind: "unavailable" } }, "video");
    expect(video.share).toMatchObject({ title: "视频无法查看", subtitle: "视频无法查看，请浏览其他精彩内容吧" });
    const custom = editStudioMessage(video, { share: { title: "作品已下架", subtitle: "稍后再来" } });
    const unrelated = editStudioMessage(custom, { text: "备注" });
    expect(unrelated.share).toMatchObject({ kind: "unavailable", title: "作品已下架", subtitle: "稍后再来" });
    expect(editStudioMessage(custom, { share: { title: undefined, subtitle: undefined } }).share).toEqual(video.share);
    const cards = [profile, { ...updated, id: "user2" }, video, { ...unrelated, id: "video2" }];
    expect(parseStudioImport(exportStudioJSON({ ...draft, messages: cards })).messages).toEqual(cards);
  });

  it("仅按显式分享类型还原卡片，旧分享和普通图片、视频继续按原类型导入", () => {
    const plain = { ...message(friend, "s", "10", "我", "share"), text: "[分享图文] 视频无法查看",
      share: { title: "用户名片", author: "甲", coverUrl: null, url: null } };
    const typed = { ...plain, id: "s2", share: { ...plain.share, kind: "photo", location: "附近" } };
    const old = buildConversationExport(friend, [plain, typed, message(friend, "im", "10", "我", "image"), message(friend, "vid", "10", "我", "video")]);
    const imported = parseStudioImport(JSON.stringify(old));
    expect(imported.messages.map(m => m.type)).toEqual(["share", "share", "image", "video"]);
    expect(imported.messages[0]?.share).toEqual(plain.share);
    expect(imported.messages[1]?.share).toMatchObject({ kind: "photo", location: "附近" });
    expect(imported.messages[2]?.share).toBeUndefined();
    expect(imported.messages[3]?.share).toBeUndefined();
    expect(parseStudioImport(conversationText(old, "10")).messages.every(m => !m.share?.kind)).toBe(true);
  });

  it("显示基准独立于消息时间，兼容旧草稿并仅接受带时区的时间", () => {
    const old = parseStudioImport("我：原消息");
    expect(old).not.toHaveProperty("referenceTime");
    const timestamp = old.messages[0]!.timestamp;
    for (const referenceTime of ["2020-06-01T15:30:00+08:00", "2030-01-01T00:00:00.000Z"]) {
      const imported = parseStudioImport(exportStudioJSON({ ...old, referenceTime }));
      expect(imported.referenceTime).toBe(referenceTime);
      expect(imported.messages[0]?.timestamp).toBe(timestamp);
    }
    expect(() => parseStudioImport(JSON.stringify({ ...old, referenceTime: "2020-06-01T15:30" }))).toThrow(/时区/u);
  });

  it("按项目好友导出还原独立发言人、UTC 时间和多行正文，不从昵称或条数猜账号", () => {
    const records = [message(friend, "a", "10", "同名好友"), message(friend, "b", "20", "同名好友")];
    const data = buildConversationExport(friend, records);
    const original = JSON.stringify(data);
    const imported = parseStudioImport(original);
    expect(imported).toMatchObject({ id: friend.id, type: "direct", title: friend.name, status: "", selfId: "",
      members: [{ id: "10", name: "同名好友" }, { id: "20", name: "同名好友" }],
      messages: [{ id: "a", senderId: "10", timestamp: time, text: "第一行\n第二行" }, { id: "b", senderId: "20" }] });
    expect(JSON.stringify(data)).toBe(original);
    expect(parseStudioImport(exportStudioJSON(imported))).toEqual(imported);
  });

  it("导入单向私聊时保留会话 ID 中未发言的成员", () => {
    const exported = buildConversationExport(friend, [message(friend, "a", "20", "好友")]);
    const draft = parseStudioImport(JSON.stringify(exported));
    expect(draft.members.map(member => member.id)).toEqual(["20", "10"]);
    expect(draft.selfId).toBe("");
  });

  it("保留按成员导出的群聊、各类可显示内容和原始数组顺序", () => {
    const share = { title: "样例作品", author: "作者", coverUrl: "https://example.org/cover", url: "https://example.org/work" };
    const comment = { id: "review", text: "评论文字", author: "评论作者", mediaUrl: null, mediaType: null };
    const types: ChatMessageType[] = ["text", "image", "sticker", "share", "comment", "call", "voice", "system", "video", "unknown"];
    const records = types.map((type, i) => ({ ...message(group, type, String(i % 3), ["我", "小乙", "小丙"][i % 3]!, type),
      sentAt: i === 1 ? "2026-11-25T08:00:00.000Z" : time }));
    Object.assign(records[1]!, { mediaUrl: "https://example.org/photo" });
    Object.assign(records[3]!, { share });
    Object.assign(records[4]!, { share, comment });
    Object.assign(records[5]!, { callDurationSeconds: 0 });
    Object.assign(records[6]!, { text: "语音文字", voiceTranscription: { status: "done" }, voiceResource: { secret: "never-copy" } });
    const imported = parseStudioImport(JSON.stringify(buildConversationExport(group, records, "群消息从抖音现读，本机不存。")));
    expect(imported).toMatchObject({ type: "group", title: "群聊样例", status: "", selfId: "0" });
    expect(imported.members).toHaveLength(3);
    expect(imported.messages.map(m => m.type)).toEqual(types);
    expect(imported.messages[1]).toMatchObject({ text: "[图片]", mediaUrl: "https://example.org/photo" });
    expect(imported.messages[3]).toMatchObject({ text: share.title, share });
    expect(imported.messages[4]).toMatchObject({ text: comment.text, share, comment });
    expect(imported.messages[5]?.callDurationSeconds).toBe(0);
    expect(imported.messages[6]).toMatchObject({ text: "语音文字", voiceTranscription: { status: "done" } });
    expect(exportStudioJSON(imported)).not.toContain("never-copy");
    expect(parseStudioImport(exportStudioJSON(imported))).toEqual(imported);
  });

  it("读取带 BOM 的好友 TXT 和仅一个成员发言的群聊 TXT，保留本地时间和图片链接", () => {
    const first = message(friend, "a", "10", "张三");
    const photo = { ...message(friend, "b", "20", "好友", "image"), mediaUrl: "https://example.org/p" };
    const imported = parseStudioImport("\uFEFF" + conversationText(buildConversationExport(friend, [first, photo]), "10"));
    expect(imported).toMatchObject({ type: "direct", title: friend.name, status: "", selfId: imported.members[0]!.id,
      messages: [{ timestamp: time, text: first.text }, { type: "image", mediaUrl: photo.mediaUrl }] });
    const oneSender = { ...message(group, "g", "x", "群友"), sentAt: null };
    const txt = conversationText(buildConversationExport(group, [oneSender], "群消息从抖音现读，本机不存。范围：近 7 天"), null);
    expect(parseStudioImport(txt)).toMatchObject({ type: "group", messages: [{ timestampInferred: true }] });
    expect(parseStudioImport(txt.replace("群聊样例", "[排班]群聊样例")).title).toBe("[排班]群聊样例");
  });

  it("同一粘贴格式兼容中英文冒号、换行和媒体占位", () => {
    const draft = parseStudioImport("我：开始\nhttps://example.org/info\n小乙: 好\n小丙：[语音]");
    expect(draft).toMatchObject({ type: "group", status: "", selfId: draft.members[0]!.id,
      messages: [{ type: "text", text: "开始\nhttps://example.org/info" }, { text: "好" }, { type: "voice", text: "[语音]" }] });
    expect(parseStudioImport(exportStudioJSON(draft))).toEqual(draft);
  });

  it("拒绝无效 JSON、无发言人的文本、混杂会话、未知发言人和重复消息 ID", () => {
    for (const raw of ["", "{bad json", "未标注发言人", "{}", "[]", "小乙："]) expect(() => parseStudioImport(raw)).toThrow();
    expect(() => parseStudioImport("姓名：正文", "json")).toThrow(/JSON/u);
    const mixed = buildConversationExport(friend, [message(friend, "a", "10", "我")]);
    mixed.chatMessages[0]!.conversationId = "other";
    expect(() => parseStudioImport(JSON.stringify(mixed))).toThrow(/其他会话/u);
    const draft = parseStudioImport("我：测试");
    expect(() => parseStudioImport(JSON.stringify({ ...draft, messages: [{ ...draft.messages[0], senderId: "missing" }] }))).toThrow(/发言人/u);
    expect(() => parseStudioImport(JSON.stringify({ ...draft, messages: [...draft.messages, ...draft.messages] }))).toThrow(/重复/u);
    expect(() => parseStudioImport(JSON.stringify({ ...draft, messages: [{ ...draft.messages[0], timestamp: "无效" }] }))).toThrow(/时间/u);
  });
});

describe("演绎台分享卡关联内容库", () => {
  const library = [
    { key: "douyin:7400000000000000001", platform: "douyin", contentId: "7400000000000000001", title: "布光教程", author: "甲",
      url: "https://www.douyin.com/video/7400000000000000001", coverUrl: "https://p3-sign.douyinpic.com/cover-1.jpeg", mediaType: "video" },
    { key: "douyin:7400000000000000002", platform: "douyin", contentId: "7400000000000000002", title: "穿搭九宫格", author: "乙",
      url: "https://www.douyin.com/note/7400000000000000002", coverUrl: "https://p3-sign.douyinpic.com/cover-2.jpeg", mediaType: "image" },
  ];

  it("识别抖音作品链接里的编号", () => {
    expect(douyinWorkId("https://www.douyin.com/video/7400000000000000001")).toBe("7400000000000000001");
    expect(douyinWorkId("https://www.douyin.com/note/7400000000000000002?x=1")).toBe("7400000000000000002");
    expect(douyinWorkId("https://www.iesdouyin.com/share/video/7400000000000000003/")).toBe("7400000000000000003");
    expect(douyinWorkId("https://example.org/video/7400000000000000001")).toBeNull();
    expect(douyinWorkId(null)).toBeNull();
  });

  it("从内容库选一条：图文变图文卡，封面标题作者链接照搬，手填的地点留着", () => {
    const share = shareFromLibrary(library[1]!, { kind: "video", title: null, author: null, coverUrl: null, url: null, location: "上海" });
    expect(share).toMatchObject({ kind: "photo", libraryKey: "douyin:7400000000000000002", title: "穿搭九宫格", author: "乙",
      coverUrl: "https://p3-sign.douyinpic.com/cover-2.jpeg", url: "https://www.douyin.com/note/7400000000000000002", location: "上海" });
    expect(shareFromLibrary(library[0]!).kind).toBe("video");
  });

  it("带进来的会话按链接自动挂上内容库；聊天里自带的封面优先，名片和已挂上的不动", () => {
    const c = emptyStudioConversation();
    const sender = c.members[1]!.id;
    const shareMsg = (url: string, extra = {}) => studioMessage({ senderId: sender, type: "share", share: { kind: "video", url, ...extra } }, `m-${url.slice(-4)}${Object.keys(extra).join("")}`);
    const withShares = { ...c, messages: [
      shareMsg("https://www.douyin.com/video/7400000000000000001"),
      shareMsg("https://www.douyin.com/note/7400000000000000002", { coverUrl: "https://p3-sign.douyinpic.com/own.jpeg" }),
      shareMsg("https://www.douyin.com/video/7499999999999999999"),
      studioMessage({ senderId: sender, type: "share", share: { kind: "profile", url: "https://www.douyin.com/video/7400000000000000001" } }, "m-profile"),
    ] };
    const { conversation, linked } = linkSharesToLibrary(withShares, library);
    expect(linked).toBe(2);
    expect(conversation.messages.map(m => m.share?.libraryKey ?? null)).toEqual(["douyin:7400000000000000001", "douyin:7400000000000000002", null, null]);
    expect(conversation.messages[0]!.share!.coverUrl).toBe("https://p3-sign.douyinpic.com/cover-1.jpeg");
    expect(conversation.messages[1]!.share!.coverUrl).toBe("https://p3-sign.douyinpic.com/own.jpeg");
    // 聊天里标成视频、内容库里是图文的，按内容库改成图文卡
    expect(conversation.messages.map(m => m.share?.kind)).toEqual(["video", "photo", "video", "profile"]);
    // 关联存进草稿，导出再导入还在
    expect(parseStudioImport(exportStudioJSON(conversation)).messages[0]!.share!.libraryKey).toBe("douyin:7400000000000000001");
    expect(linkSharesToLibrary(conversation, library).linked).toBe(0);
  });
});
