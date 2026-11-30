import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchBilibiliMediaStream, isBilibiliMediaUrl } from "./bilibiliProtocol.mjs";

afterEach(() => vi.unstubAllGlobals());

describe("B 站媒体流代理", () => {
  it("allows the signed B 站 edge hosts and rejects unrelated addresses", () => {
    expect(isBilibiliMediaUrl("https://upos-sz-estghw.bilivideo.com/a.mp4")).toBe(true);
    expect(isBilibiliMediaUrl("https://v9e169o.edge.mountaintoys.cn:4483/a.mp4")).toBe(true);
    expect(isBilibiliMediaUrl("https://example.com/a.mp4")).toBe(false);
    expect(isBilibiliMediaUrl("http://upos-sz-estghw.bilivideo.com/a.mp4")).toBe(false);
  });

  it("forwards only the Bilibili referer and browser range, never login cookies", async () => {
    const fetchMock = vi.fn(async (_url, init) => new Response("part", {
      status: 206,
      headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-3/10", "Content-Length": "4" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await fetchBilibiliMediaStream({
      url: "https://upos-sz-estghw.bilivideo.com/a.mp4", bvid: "BV1abCDefGHi", range: "bytes=0-3",
      signal: new AbortController().signal,
    });
    expect(response.status).toBe(206);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("bilivideo.com"), expect.objectContaining({
      redirect: "manual",
      headers: expect.objectContaining({
        Referer: "https://www.bilibili.com/video/BV1abCDefGHi",
        Range: "bytes=0-3",
      }),
    }));
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty("Cookie");
  });
});
