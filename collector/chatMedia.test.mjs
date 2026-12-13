import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { chatImageResource, fetchChatImage } from "./chatMedia.mjs";
import { DirectChatClient } from "./directChat.mjs";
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
