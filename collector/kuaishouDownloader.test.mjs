import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  downloadKuaishouAnalysisSource,
  KuaishouDownloader,
  isAllowedKuaishouMediaUrl,
  pickKuaishouQuality,
} from "./kuaishouDownloader.mjs";

const tempDirs = [];
async function makeTempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "ks-dl-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

async function waitDone(downloader, id) {
  for (let i = 0; i < 60; i += 1) {
    const job = downloader.get(id);
    if (job.status === "complete" || job.status === "failed") return job;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("download job timed out");
}

describe("kuaishouDownloader", () => {
  it("enforces HTTPS Kuaishou CDN allowlist and picks quality correctly", () => {
    expect(isAllowedKuaishouMediaUrl("https://v2.kwaicdn.com/upic/video.mp4")).toBe(true);
    expect(isAllowedKuaishouMediaUrl("https://tx2.a.kwimgs.com/img.jpg")).toBe(true);
    expect(isAllowedKuaishouMediaUrl("http://v2.kwaicdn.com/upic/video.mp4")).toBe(false);
    expect(isAllowedKuaishouMediaUrl("https://evil.example.com/video.mp4")).toBe(false);

    const qualities = [
      { key: "h265", label: "2160P", height: 2160, bitrate: 6000, codecs: "hev1", url: "https://v2.kwaicdn.com/4k.mp4" },
      { key: "fhd", label: "1080P", height: 1080, bitrate: 3000, codecs: "avc1", url: "https://v2.kwaicdn.com/1080.mp4" },
      { key: "hd", label: "720P", height: 720, bitrate: 1500, codecs: "avc1", url: "https://v2.kwaicdn.com/720.mp4" },
    ];
    expect(pickKuaishouQuality(qualities, "auto")?.url).toBe("https://v2.kwaicdn.com/1080.mp4");
    expect(pickKuaishouQuality(qualities, "highest")?.url).toBe("https://v2.kwaicdn.com/4k.mp4");
    expect(pickKuaishouQuality(qualities, "720p")?.url).toBe("https://v2.kwaicdn.com/720.mp4");
    expect(pickKuaishouQuality(qualities, "smallest")?.url).toBe("https://v2.kwaicdn.com/720.mp4");
  });

  it("downloads watermark-free MP4 stream and packages atlas images into ZIP", async () => {
    const dir = await makeTempDir();
    let mode = "video";
    const api = {
      session: { userAgent: "Mozilla/5.0 Test" },
      resolveVideoId: async (input) => ({ type: "photo", photoId: input, url: `https://www.kuaishou.com/short-video/${input}` }),
      graphql: async () => ({
        visionVideoDetail: mode === "video"
          ? {
            author: { id: "3xa", name: "作者A" },
            photo: { id: "3xvid1", caption: "无水印测试", photoUrl: "https://v2.kwaicdn.com/test.mp4" },
          }
          : {
            author: { id: "3xa", name: "作者A" },
            photo: {
              id: "3ximg1",
              caption: "图文合集",
              ext_params: { atlas: { cdn: ["tx2.a.kwimgs.com"], list: ["/p1.jpg", "/p2.jpg"] } },
            },
          },
      }),
    };

    const fakeFetch = async (url) => {
      const payload = Buffer.from(`bytes-of-${url}`);
      return new Response(payload, {
        status: 200,
        headers: { "content-type": url.endsWith(".mp4") ? "video/mp4" : "image/jpeg", "content-length": String(payload.length) },
      });
    };

    const savedCopies = [];
    const downloader = new KuaishouDownloader({
      dataDirectory: dir,
      getApi: async () => api,
      fetchImpl: fakeFetch,
      saveCopy: async (files) => {
        savedCopies.push(...files);
        return files.map((f) => `/saved/${f.fileName}`);
      },
    });

    const videoJob = downloader.start("3xvid1", { quality: "auto" });
    const doneVideo = await waitDone(downloader, videoJob.id);
    expect(doneVideo.status).toBe("complete");
    expect(doneVideo.saved_path).toContain("3xvid1.mp4");
    const fileInfo = await downloader.getFile(videoJob.id);
    expect((await readFile(fileInfo.filePath, "utf8"))).toBe("bytes-of-https://v2.kwaicdn.com/test.mp4");

    mode = "atlas";
    const atlasJob = downloader.start("3ximg1");
    const doneAtlas = await waitDone(downloader, atlasJob.id);
    expect(doneAtlas.status).toBe("complete");
    expect(doneAtlas.is_atlas).toBe(true);
    expect(doneAtlas.file_name).toMatch(/\.zip$/u);

    await downloader.close();
  });

  it("downloads Kuaishou analysis source directly while enforcing CDN allowlist and redirect safety", async () => {
    const dir = await makeTempDir();
    const destination = path.join(dir, "video-analysis", "ks1", "source.mp4");

    await expect(downloadKuaishouAnalysisSource("https://evil.example.com/a.mp4", destination)).rejects.toMatchObject({
      code: "unsafe_media_url",
    });

    const badRedirectFetch = async () => new Response(null, { status: 302, headers: { Location: "https://evil.example.com/leak.mp4" } });
    await expect(downloadKuaishouAnalysisSource("https://v2.kwaicdn.com/start.mp4", destination, { fetchImpl: badRedirectFetch }))
      .rejects.toMatchObject({ code: "unsafe_media_url" });

    let hop = 0;
    const okFetch = async () => {
      hop += 1;
      if (hop === 1) return new Response(null, { status: 302, headers: { Location: "https://tx2.a.kwimgs.com/final.mp4" } });
      return new Response("ks-video-bytes", { status: 200, headers: { "content-type": "video/mp4", "content-length": "14" } });
    };
    const info = await downloadKuaishouAnalysisSource("https://v2.kwaicdn.com/start.mp4", destination, { fetchImpl: okFetch });
    expect(info.size).toBe(14);
    expect(await readFile(destination, "utf8")).toBe("ks-video-bytes");
  });
});
