import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { chatImageResource, fetchChatImage } from "./chatMedia.mjs";
import { DirectChatClient } from "./directChat.mjs";
import { normalizeChatPayload } from "./chatNormalizer.mjs";
import { DouyinCollector } from "./douyinCollector.mjs";
import { decodeProto, protoChild, protoInteger, protoMessage as m, protoNumber as n, protoString as s } from "./directProto.mjs";
import { imConversation, imResponse } from "./fixtures/directClient.mjs";

const key = randomBytes(32);
const image = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const preview = "https://p3-sign.douyinpic.com/example~tplv-x-get:large.image";
const original = "https://p3-sign.douyinpic.com/example~tplv-x-get:.image";
const resource = { large_url_list: [preview], origin_url_list: [original], skey: key.toString("hex") };
const messageId = "7654321098765432101";
const body = (id, code = 27) => [s(1, id), n(2, id === "group" ? 2 : 1), n(3, messageId), n(6, code), n(7, 456),
  s(8, JSON.stringify({ aweType: 2702, resource_url: resource }))];
function sealed() {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, cipher.update(image), cipher.final(), cipher.getAuthTag()]);
}
function response(cmd, fields) {
  const buffer = imResponse(cmd, fields);
  return { buffer, body: protoChild(decodeProto(buffer), 6) };
}
afterEach(() => vi.unstubAllGlobals());

it.each([["heic", "image/heic"], ["mif1", "image/heif"]])("exports %s original bytes and keeps a browser-readable preview", async (brand, type) => {
  const full = Buffer.from("\0\0\0\x18ftyp" + brand + "\0\0\0\0mif1heic");
  const fetch = async url => new Response(url === original ? full : image);
  const source = chatImageResource({ ...resource, skey: "" });
  expect(await fetchChatImage(source, { originalOnly: true, fetch })).toEqual({ type, data: full });
  expect((await fetchChatImage(source, { original: true, fetch })).data).toEqual(image);
});

it("never substitutes preview bytes for original files during export", async () => {
  const fetch = vi.fn(async url => url === original ? new Response(null, { status: 403 }) : new Response(image));
  const source = chatImageResource({ ...resource, skey: "" });
  await expect(fetchChatImage(source, { originalOnly: true, fetch })).rejects.toMatchObject({ code: "chat_image_unavailable" });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([original]);
  expect((await fetchChatImage(source, { original: true, fetch })).data).toEqual(image);
});

it("uses stored group membership and the exact message to export originals while reception is paused", async () => {
  const client = new DirectChatClient({});
  client.request = vi.fn(async (_path, cmd) => cmd === 610
    ? response(610, [m(1, imConversation("group", 2))]) : response(211, [m(1, [m(2, body("group"))])]));
  const collector = new DouyinCollector({ dataDirectory: "/unused-images" });
  collector.snapshot = { chatMessages: [] };
  collector.groupHistory.message = (room, id) => room === "group" && id === messageId
    ? { type: "image", conversationType: "group" } : undefined;
  collector.ensureDirectApi = async () => ({ chatClient: client });
  const fetch = vi.fn(async () => new Response(sealed()));
  vi.stubGlobal("fetch", fetch);
  await expect(collector.chatImage({ conversationId: "elsewhere", messageId }, { originalOnly: true })).rejects.toMatchObject({ code: "media_not_found" });
  expect(client.request).not.toHaveBeenCalled();
  expect((await collector.chatImage({ conversationId: "group", messageId }, { originalOnly: true })).data).toEqual(image);
  expect(fetch.mock.calls.map(args => args[0])).toEqual([original]);
});

it("only streams a saved video file for the exact conversation, never a caller URL, poster or once-only video", async () => {
  const collector = new DouyinCollector({ dataDirectory: "/unused-images" });
  const input = { messageId, conversationId: "room", url: "https://v.douyinvod.com/wrong.mp4" };
  const video = { id: messageId, conversationId: "room", type: "video", mediaUrl: "https://v.douyinvod.com/clip.mp4" };
  collector.snapshot = { chatMessages: [video] };
  collector.groupHistory.message = () => undefined;
  const read = (request = input) => collector.chatVideo(request, { signal: new AbortController().signal });
  await expect(read()).resolves.toMatchObject({url:video.mediaUrl});
  await expect(read({ ...input, conversationId: "different" })).rejects.toMatchObject({ code: "media_not_found" });
  const chatVideoResource = vi.fn().mockRejectedValue(new Error("no file"));
  collector.chat = { client: { chatVideoResource } };
  collector.snapshot.chatMessages = [{ ...video, text: "[仅看一次视频]" }];
  await expect(read()).rejects.toMatchObject({ code: "media_not_found" });
  expect(chatVideoResource).not.toHaveBeenCalled();
  for (const override of [{ mediaUrl: "https://untrusted.example/clip.mp4" }, { posterUrl: video.mediaUrl }]) {
    collector.snapshot.chatMessages = [{ ...video, ...override }];
    await expect(read()).rejects.toThrow("no file");
    expect(chatVideoResource).toHaveBeenCalledWith("room", messageId, expect.objectContaining({ local: true }));
  }
});

it("refreshes poster-only group videos by exact ID, keeps playback material out of exports and rejects once-only replies", async () => {
  const row = (room, type = 30) => [s(1, room), n(2, 2), n(3, messageId), n(6, type), n(7, 456),
    s(8, JSON.stringify({ poster: { origin_url_list: [preview] }, video: { tkey: "file-id", skey: "private-material" } }))];
  const url = "https://v.douyinvod.com/file.mp4";
  const api = { request: vi.fn().mockResolvedValue({data:{play_infos:[{encrypted_url:{main_url:url}}]}}) };
  const client = new DirectChatClient(api);
  client.conversations.set("group", { id: "group", type: 2, shortId: "99" });
  for (const reply of [row("elsewhere"), row("group", 92)]) {
    client.request = async () => response(211, [m(1, [m(2, reply)])]);
    await expect(client.chatVideoResource("group",messageId,{local:false})).rejects.toMatchObject({code:"video_unavailable"});
  }
  expect(api.request).not.toHaveBeenCalled();
  const reply = response(211, [m(1, [m(2, row("group"))])]);
  const data = normalizeChatPayload(reply.buffer, {endpoint:{kind:"chat_messages",pathname:"/v1/message/get_by_id"}});
  expect(data.messages[0]).toMatchObject({ type: "video", posterUrl: preview, mediaUrl: null });
  expect(JSON.stringify(data.messages)).not.toMatch(/file-id|private-material/u);
  client.request = async () => reply;
  const resource = await client.chatVideoResource("group",messageId,{local:false});
  expect(resource.urls[0]).toBe(url);
  const [path, request] = api.request.mock.calls[0];
  expect(path).toBe("/aweme/v1/web/maya/story/batch_play_info/v1/");
  expect(JSON.parse(request.body).req_infos).toEqual([{ item_id: 0, tos_key: "file-id", type: 2 }]);
  expect(client.messagePages.size).toBe(0);
});

it("keeps group image secrets out of messages and uses the original only on demand", async () => {
  const client = new DirectChatClient({ session: { uid: "123" } });
  client.conversations.set("group", { id: "group", shortId: "77", type: 2, kind: "group" });
  client.request = vi.fn(async () => response(301, [m(1, body("group")), n(3, 0)]));
  const collector = new DouyinCollector({ dataDirectory: "/unused-images" });
  collector.snapshot = { chatMessages: [] };
  collector.chat = { active: true, historyReady: true, client };
  collector.updateChat({ state: "observing" });
  const page = await collector.readChatMessages({ conversationId: "group" });
  expect(page.messages[0]).toMatchObject({ type: "image", mediaUrl: preview });
  expect(JSON.stringify(page)).not.toContain(resource.skey);
  const fetch = vi.fn(async () => new Response(sealed()));
  vi.stubGlobal("fetch", fetch);
  for (const original of [false, true]) {
    const result = await collector.chatImage({ conversationId: "group", messageId, original });
    expect(result).toEqual({ type: "image/png", data: image });
  }
  expect(fetch.mock.calls.map(args => args[0])).toEqual([preview, original]);
  expect(collector.snapshot.chatMessages).toEqual([]);
});

it("refreshes an old friend image by exact server ID without loading history", async () => {
  const id = "0:1:123:456", client = new DirectChatClient({});
  client.request = vi.fn(async (_path, cmd, fields) => {
    if (cmd === 610) return response(610, [m(1, imConversation(id, 1))]);
    expect(cmd).toBe(211);
    expect(protoInteger(protoChild(fields, 211), 4)).toBe(messageId);
    return response(211, [m(1, [m(2, body(id))])]);
  });
  const collector = new DouyinCollector({ dataDirectory: "/unused-images" });
  collector.snapshot = { chatMessages: [{ id: messageId, conversationId: id, type: "image", conversationType: "friend" }] };
  collector.ensureDirectApi = async () => ({ chatClient: client });
  vi.stubGlobal("fetch", async () => new Response(sealed()));
  expect((await collector.chatImage({ conversationId: id, messageId })).data).toEqual(image);
  expect(client.messagePages.size).toBe(0);
  expect(JSON.stringify(collector.snapshot)).not.toContain(resource.skey);
});

it("rejects a once-only photo and a result from a different conversation before touching the CDN", async () => {
  const client = new DirectChatClient({});
  client.conversations.set("group", { id: "group", shortId: "77", type: 2 });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const row of [body("group", 91), body("other")]) {
    client.request = async () => response(211, [m(1, [m(2, row)])]);
    await expect(client.chatImage("group", messageId, { local: false })).rejects.toMatchObject({ code: "image_not_found" });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects unrelated hosts, tampered data and non-images while allowing alternate CDN links", async () => {
  expect(chatImageResource({ large_url_list: ["https://p.douyinpic.com.example.org/file", "http://127.0.0.1/"] })).toBeNull();
  const broken = sealed();
  broken[12] ^= 1;
  await expect(fetchChatImage(chatImageResource(resource), { fetch: async () => new Response(broken) }))
    .rejects.toMatchObject({ code: "chat_image_unavailable" });
  const fetch = vi.fn(async url => new Response(url === original ? image : Buffer.from("<html>")));
  expect((await fetchChatImage(chatImageResource({ ...resource, skey: "" }), { fetch })).data).toEqual(image);
  expect(fetch).toHaveBeenCalledTimes(2);
});
