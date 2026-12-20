import { unzipSync } from "fflate";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatMessage } from "../domain/chatRecords";
import { saveChatFiles, type ChatMediaOptions } from "./chatMediaExport";
import { selectChatMessages } from "./chatExportContent";

const image: ChatMessage = { id: "123", conversationId: "room", conversationName: "同学", senderName: null, senderId: "1",
  sentAt: null, type: "image", mediaUrl: null, text: "[图片]", share: null, callDurationSeconds: null };
const url = "https://www.douyin.com/video/1234567890123456789";
const post: ChatMessage = { ...image, id: "124", type: "share", text: "标题", share: { url, title: null, author: null, coverUrl: null } };
const clip: ChatMessage = { ...image, id: "125", type: "video", mediaUrl: "https://v.douyinvod.com/clip.mp4" };
const photo = () => new Response("png bytes", { headers: { "Content-Type": "image/png" } });
const video = () => new Response("0000ftypisomvideo bytes", { headers: { "Content-Type": "video/mp4" } });
const job = { id: "12345678-1234-1234-1234-123456789abc", status: "complete", sourceUrl: url, createdAt: "2026-10-10T00:00:00Z" };
const setup = (downloadVideos = false) => {
  const controller = new AbortController();
  const options: ChatMediaOptions = {
    target: { accountId: "a", connection: { baseUrl: "http://127.0.0.1:4765", token: "example" } },
    downloadVideos, signal: controller.signal, onProgress: vi.fn(),
  };
  const output = { name: "chat.txt", save: vi.fn<(blob: Blob, name: string) => void>() };
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  return { controller, options, output, fetch };
};
const unpack = async (blob: Blob) => unzipSync(new Uint8Array(await blob.arrayBuffer()));
afterEach(() => vi.unstubAllGlobals());

it("saves an original by message ID even without a preview URL, and excludes once-only images", async () => {
  const { options, output, fetch } = setup();
  fetch.mockResolvedValueOnce(photo());
  const rows = selectChatMessages([image, { ...image, id: "999", text: "[仅看一次图片]" }], ["image"]);
  expect(rows).toEqual([image]);
  await saveChatFiles(rows, ["image"], options, output);
  expect(fetch.mock.calls[0]?.[0]).toContain("/v1/chat/image/original?account=a");
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({ messageId: "123", conversationId: "room", original: true });
  expect(output.save.mock.calls[0]?.[1]).toBe("chat_原图_00001.png");
  expect(await output.save.mock.calls[0]?.[0].text()).toBe("png bytes");
});

it("writes links beside original images without making video requests", async () => {
  const { options, output, fetch } = setup();
  fetch.mockResolvedValueOnce(photo());
  await saveChatFiles([image, post, clip], ["image", "video"], options, output);
  expect(fetch).toHaveBeenCalledTimes(1);
  const files = await unpack(output.save.mock.calls[0]![0]);
  expect(Object.keys(files)).toEqual(["原图_00001.png", "视频链接.txt"]);
  expect(new TextDecoder().decode(files["视频链接.txt"])).toBe(url + "\r\n" + clip.mediaUrl);
});

it("preserves an HEIC original without conversion", async () => {
  const { options, output, fetch } = setup();
  const bytes = new Uint8Array([0,0,0,24,102,116,121,112,104,101,105,99]);
  fetch.mockResolvedValueOnce(new Response(bytes, { headers: { "Content-Type": "image/heic" } }));
  await saveChatFiles([image], ["image"], options, output);
  const [blob, name] = output.save.mock.calls[0]!;
  expect(name).toMatch(/\.heic$/u);
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
});

it("downloads a direct video by ID even if the old snapshot only has a poster, and never exports a poster as a link", async () => {
  const { options, output, fetch } = setup(true);
  const poster = "https://p3.douyinpic.com/poster.jpg";
  const message = { ...clip, mediaUrl: poster, posterUrl: poster };
  const rows = [message, { ...message, id: "99", text: "[仅看一次视频]" }];
  expect(selectChatMessages(rows, ["video"])).toEqual([]);
  const selected = selectChatMessages(rows, ["video"], true);
  expect(selected).toHaveLength(1);
  fetch.mockResolvedValueOnce(video());
  await saveChatFiles(selected, ["video"], options, output);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toContain("/v1/chat/video?account=a");
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({messageId:clip.id,conversationId:clip.conversationId});
  expect(fetch.mock.calls[0]?.[1].body).not.toContain(poster);
  expect(output.save.mock.calls[0]?.[1]).toMatch(/\.mp4$/u);
});

it("downloads a shared work and a private video and reports an unavailable original separately", async () => {
  const { options, output, fetch } = setup(true);
  fetch.mockResolvedValueOnce(Response.json({ job })).mockResolvedValueOnce(video()).mockResolvedValueOnce(video())
    .mockResolvedValueOnce(Response.json({ error: "chat_image_unavailable", message: "原图未提供" }, { status: 409 }));
  const result = await saveChatFiles([post, clip, image], ["video", "image"], options, output);
  expect(result).toMatchObject({ saved: 2, failed: 1 });
  expect(fetch.mock.calls[0]?.[0]).toContain("/v1/downloads?account=a");
  expect(fetch.mock.calls[2]?.[0]).toContain("/v1/chat/video?account=a");
  expect(fetch.mock.calls[2]?.[1].body).not.toContain("douyinvod");
  const files = await unpack(output.save.mock.calls[0]![0]);
  expect(Object.keys(files)).toEqual(["视频_00001.mp4", "视频_00002.mp4", "下载失败.txt"]);
  expect(new TextDecoder().decode(files["下载失败.txt"])).toContain("原图未提供");
});

it("does not save a fake video, or save any data after an account change or cancellation", async () => {
  const { options, output, fetch, controller } = setup(true);
  fetch.mockResolvedValueOnce(new Response("<html>error</html>")).mockResolvedValueOnce(photo())
    .mockResolvedValueOnce(Response.json({ error: "account_changed" }, { status: 409 }));
  await expect(saveChatFiles([clip], ["video"], options, output)).rejects.toThrow("可播放");
  await expect(saveChatFiles([image, post], null, options, output)).rejects.toMatchObject({ code: "account_changed" });
  controller.abort();
  await expect(saveChatFiles([image], ["image"], options, output)).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(output.save).not.toHaveBeenCalled();
});

it("cancels an active shared video job and never starts the next file", async () => {
  const { options, controller, output, fetch } = setup(true);
  fetch.mockResolvedValueOnce(Response.json({ job: { ...job, status: "running" } }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const pending = saveChatFiles([post, image], null, options, output);
  await new Promise(resolve => setTimeout(resolve, 5));
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch.mock.calls[1]?.[1].method).toBe("DELETE");
  expect(fetch.mock.calls[1]?.[0]).toContain("/v1/downloads/" + job.id);
  expect(output.save).not.toHaveBeenCalled();
});
