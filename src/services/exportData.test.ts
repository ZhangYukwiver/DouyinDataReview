import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyPersonalRecords } from "../domain/personalRecords";
import { buildDataExport, buildDataExportWithVoice, type DataExportSelection } from "./exportData";
import { parseExportedSnapshot, type CollectorSnapshot } from "./localCollector";

const snapshot: CollectorSnapshot = {
  schemaVersion: 2, updatedAt: "2026-10-14T01:00:00Z", records: {
    watch_history: [{ id: "watch-1", title: "watch-title", author: null, occurredAt: null, url: null }],
    liked_videos: [{ id: "like-1", title: "like-title", author: null, occurredAt: null, url: null }],
    favorite_videos: [{ id: "favorite-1", title: "favorite-title", author: null, occurredAt: null, url: null }],
  },
  chatMessages: [{ id: "message", conversationId: "friend", conversationType: "friend", conversationName: "好友", senderId: "friend", senderName: "好友",
    sentAt: "2026-10-14T01:00:00Z", type: "text", text: "private message", mediaUrl: null, share: null, callDurationSeconds: null }],
  chatConversations: [{ id: "friend", kind: "friend", name: "好友", messageCount: 1, ownMessageCount: 0, avatarUrl: null }],
  warnings: ["warning about private message"],
};
const none: DataExportSelection = { watch_history: false, liked_videos: false, favorite_videos: false, chat: false };
afterEach(() => vi.unstubAllGlobals());

describe("selected data export", () => {
  it("excludes chat contents, conversation metadata and collection warnings from video-only exports", () => {
    const data = buildDataExport(snapshot, { ...none, watch_history: true });
    expect(data.parts).toEqual(["watch_history"]);
    expect(data.chatMessages).toEqual([]); expect(data.chatConversations).toEqual([]);
    expect(data.records.watch_history).toEqual(snapshot.records.watch_history);
    expect(data.records.liked_videos).toEqual([]); expect(data.records.favorite_videos).toEqual([]);
    expect(JSON.stringify(data)).not.toContain("private message");
    expect(parseExportedSnapshot(data)).not.toBeNull();
    expect(snapshot.chatMessages).toHaveLength(1);
  });
  it("exports chat-only backups that can be imported again", () => {
    const data = buildDataExport(snapshot, { ...none, chat: true });
    expect(data.records).toEqual(createEmptyPersonalRecords());
    expect(parseExportedSnapshot(data)?.chatMessages[0]?.text).toBe("private message");
    expect(data.chatConversations).toEqual(snapshot.chatConversations);
  });
  it("tags filed records with their folder name and lists every folder of the exported parts", () => {
    const folders = {
      watch_history: { folders: [{ id: "w", name: "看过的教程" }], items: { "watch-1": "w" } },
      liked_videos: { folders: [{ id: "l", name: "不导出" }], items: { "like-1": "l" } },
      // 按 videoId 归档；指向已删文件夹的旧归档不算；空文件夹也列出来
      favorite_videos: { folders: [{ id: "a", name: "菜谱" }, { id: "b", name: "空的" }], items: { "7600000000000000001": "a", "favorite-1": "gone" } },
    };
    const favorites = [{ ...snapshot.records.favorite_videos[0]!, id: "favorite_videos:1", videoId: "7600000000000000001" }, snapshot.records.favorite_videos[0]!];
    const data = buildDataExport({ ...snapshot, records: { ...snapshot.records, favorite_videos: favorites } },
      { ...none, watch_history: true, favorite_videos: true }, { folders });
    expect(data.records.watch_history[0]).toMatchObject({ id: "watch-1", folder: "看过的教程" });
    expect(data.records.favorite_videos.map(record => "folder" in record ? record.folder : null)).toEqual(["菜谱", null]);
    expect(data.folders).toEqual({ watch_history: ["看过的教程"], favorite_videos: ["菜谱", "空的"] });
    // 导出文件照样能导回来；没给文件夹时不多出 folders 字段
    expect(parseExportedSnapshot(data)?.records.favorite_videos).toHaveLength(2);
    expect(buildDataExport(snapshot, { ...none, liked_videos: true })).not.toHaveProperty("folders");
  });
  it("rejects an empty selection", () => {
    expect(() => buildDataExport(snapshot, none)).toThrow("至少选择");
  });
  it.each(["liked_videos", "favorite_videos"] as const)("exports only the selected video category %s", part => {
    const data = buildDataExport(snapshot, { ...none, [part]: true });
    expect(data.records[part]).toEqual(snapshot.records[part]);
    expect(data.records.watch_history).toEqual([]);
    expect(data.chatMessages).toEqual([]);
    expect(parseExportedSnapshot(data)?.records[part]).toHaveLength(1);
  });
  it("keeps only watch history and chat from the chosen time on, but likes and favorites in full", () => {
    const dated: CollectorSnapshot = { ...snapshot, records: { ...snapshot.records, watch_history: [
      { ...snapshot.records.watch_history[0]!, id: "new", occurredAt: "2026-10-10T00:00:00.000Z" },
      { ...snapshot.records.watch_history[0]!, id: "old", occurredAt: "2026-09-01T00:00:00Z" },
      { ...snapshot.records.watch_history[0]!, id: "undated", occurredAt: null },
    ] }, chatMessages: [
      { ...snapshot.chatMessages[0]!, id: "late", sentAt: "2026-10-14T09:00:00+08:00" },
      { ...snapshot.chatMessages[0]!, id: "early", sentAt: "2026-10-09T23:59:59Z" },
    ] };
    const all = { watch_history: true, liked_videos: true, favorite_videos: true, chat: true };
    const data = buildDataExport(dated, all, { since: "2026-10-10T00:00:00Z" });
    expect(data.records.watch_history.map(record => record.id)).toEqual(["new"]);
    expect(data.chatMessages.map(message => message.id)).toEqual(["late"]);
    expect(data.records.liked_videos).toHaveLength(1);
    expect(data.records.favorite_videos).toHaveLength(1);
    expect(data.since).toBe("2026-10-10T00:00:00Z");
    expect(parseExportedSnapshot(data)?.records.watch_history).toHaveLength(1);
    expect(buildDataExport(dated, all).records.watch_history).toHaveLength(3);
  });
});

describe("voice export", () => {
  const voiceSnapshot = (): CollectorSnapshot => ({ ...snapshot, chatMessages: [
    { ...snapshot.chatMessages[0]!, id: "123", type: "voice", text: null },
    { ...snapshot.chatMessages[0]!, id: "456", type: "voice", text: null },
  ] });
  const options = () => ({ connection: { baseUrl: "http://127.0.0.1:4765", token: "test-token" }, accountId: "account-a", signal: new AbortController().signal });
  it("filters a chat backup by date and content before voice processing and recounts only matched friends", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const input = voiceSnapshot();
    input.chatConversations = [
      { ...snapshot.chatConversations[0]!, messageCount: 50, ownMessageCount: 20 },
      { ...snapshot.chatConversations[0]!, id: "other", name: "未选中的会话" },
    ];
    const image = { ...snapshot.chatMessages[0]!, type: "image" as const, text: "[图片]", mediaUrl: "https://p3.douyinpic.com/pic.jpg" };
    input.chatMessages.push({ ...image, id: "image", senderId: "me" }, { ...image, id: "old", conversationId: "other", sentAt: "2026-09-01T00:00:00Z" });
    const data = await buildDataExportWithVoice(input, { ...none, chat: true, liked_videos: true }, {
      ...options(), since: "2026-10-01T00:00:00Z", chatContent: ["image", "video"], selfId: "me",
    });
    expect(data.parts).toEqual(["liked_videos", "chat"]);
    expect(data.records.liked_videos).toHaveLength(1);
    expect(data.chatMessages.map(m => m.id)).toEqual(["image"]);
    expect(data.chatConversations).toEqual([{ ...snapshot.chatConversations[0]!, ownMessageCount: 1 }]);
    expect(parseExportedSnapshot(data)?.chatMessages[0]?.mediaUrl).toBe(image.mediaUrl);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("exports native text, preserves failures, strips resource keys and round-trips long transcripts", async () => {
    const input = voiceSnapshot(), text = "这是转写的完整文字。".repeat(100);
    Object.assign(input.chatMessages[0]!, { voiceResource: { skey: "do-not-export" } });
    const fetch = vi.fn(async (url, init) => {
      expect(String(url)).toContain("/v1/chat/voice/transcribe?account=account-a");
      expect(JSON.parse(init.body).messageIds).toEqual(["123", "456"]);
      return new Response(JSON.stringify({ results: [{ id: "456", error: "voice_text_unavailable", message: "暂未返回文字" }, { id: "123", text }] }));
    });
    vi.stubGlobal("fetch", fetch);
    const progress = vi.fn();
    const result = await buildDataExportWithVoice(input, { ...none, chat: true }, { ...options(), onProgress: progress });
    expect(result.chatMessages[0]).toMatchObject({ type: "voice", text, voiceTranscription: { status: "done" } });
    expect(result.chatMessages[1]).toMatchObject({ text: "[语音未转写]", voiceTranscription: { status: "unavailable", reason: "暂未返回文字" } });
    expect(result.warnings).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("do-not-export");
    expect(input.chatMessages[0]?.text).toBeNull();
    expect(parseExportedSnapshot(result)?.chatMessages.find(message => message.id === "123")).toMatchObject({ text, voiceTranscription: { status: "done" } });
    expect(progress).toHaveBeenLastCalledWith({ completed: 2, total: 2 });
  });
  it("does not contact Douyin when chat is unselected or text is already available", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await buildDataExportWithVoice(voiceSnapshot(), { ...none, liked_videos: true }, options());
    const input = voiceSnapshot();
    input.chatMessages = [{ ...input.chatMessages[0]!, text: "已有文字", voiceTranscription: { status: "done" } }];
    expect((await buildDataExportWithVoice(input, { ...none, chat: true }, options())).chatMessages[0]?.text).toBe("已有文字");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("stops the export on cancellation or an account change", async () => {
    const controller = new AbortController(); controller.abort();
    await expect(buildDataExportWithVoice(voiceSnapshot(), { ...none, chat: true }, { ...options(), signal: controller.signal })).rejects.toThrow();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "account_changed", message: "账号已切换" }), { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    await expect(buildDataExportWithVoice(voiceSnapshot(), { ...none, chat: true }, options())).rejects.toMatchObject({ code: "account_changed" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("sends voices ten per request, the first batch alone and the rest together", async () => {
    const input = voiceSnapshot();
    input.chatMessages = Array.from({ length: 33 }, (_, index) => ({ ...input.chatMessages[0]!, id: String(100 + index) }));
    let active = 0, peak = 0;
    const fetch = vi.fn(async (_url, init) => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      const ids: string[] = JSON.parse(init.body).messageIds;
      return new Response(JSON.stringify({ results: ids.map(id => ({ id, text: `文字${id}` })) }));
    });
    vi.stubGlobal("fetch", fetch);
    const progress = vi.fn();
    const result = await buildDataExportWithVoice(input, { ...none, chat: true }, { ...options(), onProgress: progress });
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body).messageIds.length)).toEqual([10, 10, 10, 3]);
    expect(peak).toBe(3);
    expect(result.chatMessages.map(message => message.text)).toEqual(input.chatMessages.map(message => `文字${message.id}`));
    expect(progress).toHaveBeenLastCalledWith({ completed: 33, total: 33 });
  });
  it("does not retry every remaining voice when credentials have expired", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "browser_reconnect_required", message: "请重新导入登录凭据" }), { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    const result = await buildDataExportWithVoice(voiceSnapshot(), { ...none, chat: true }, options());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.chatMessages.every(message => message.voiceTranscription?.status === "failed")).toBe(true);
    expect(result.warnings[0]).toContain("2 条语音未转写");
  });
});
