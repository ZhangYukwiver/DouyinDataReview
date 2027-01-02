import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  collectDouyinMediaCandidates,
  discoverDouyinVideo,
  downloadDouyinVideo,
  downloadMediaFile,
  fetchMediaStream,
  isAllowedMediaUrl,
  makeVideoFileName,
  normalizeDouyinVideoUrl,
  rankDouyinMediaCandidates,
  resolveDouyinStream,
  selectDouyinMediaCandidate,
  VideoDownloadError,
} from "./videoDownloader.mjs";

const temporaryDirectories = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("normalizeDouyinVideoUrl", () => {
  it("accepts canonical and short HTTPS Douyin video links", () => {
    expect(normalizeDouyinVideoUrl("https://www.douyin.com/video/1234567890#comment")).toBe(
      "https://www.douyin.com/video/1234567890",
    );
    expect(normalizeDouyinVideoUrl("https://v.douyin.com/abc123/?enter_from=share")).toBe(
      "https://v.douyin.com/abc123/?enter_from=share",
    );
  });

  it("rejects non-Douyin and non-video URLs", () => {
    expect(() => normalizeDouyinVideoUrl("https://example.com/video/1")).toThrowError(VideoDownloadError);
    expect(() => normalizeDouyinVideoUrl("https://www.douyin.com/user/abc")).toThrowError(VideoDownloadError);
    expect(() => normalizeDouyinVideoUrl("http://www.douyin.com/video/1")).toThrowError(VideoDownloadError);
    expect(() => normalizeDouyinVideoUrl("https://user:pass@www.douyin.com/video/1")).toThrowError(VideoDownloadError);
    expect(() => normalizeDouyinVideoUrl("https://www.douyin.com:8443/video/1")).toThrowError(VideoDownloadError);
  });
});

describe("direct audio downloads", () => {
  const sourceUrl = "https://www.douyin.com/video/12345678";
  const video = "https://v11-weba.douyinvod.com/combined.mp4";
  const main = "https://v11-weba.douyinvod.com/audio";
  const backup = "https://v26-web.douyinvod.com/audio";
  const original = "https://sf11-cdn-tos.douyinstatic.com/original";
  const track = { audio_meta: { media_type: "audio", url_list: { main_url: main, backup_url: backup } } };
  const music = { is_original_sound: true, duration: 2, play_url: { url_list: [original] } };
  async function download(tracks, sound) {
    const outputDirectory = await mkdtemp(path.join(tmpdir(), "direct-audio-"));
    temporaryDirectories.push(outputDirectory);
    const context = { directApi: true, request: async () => ({ aweme_detail: {
      aweme_id: "12345678", music: sound, video: { duration: 2000, play_addr: { url_list: [video] }, bit_rate_audio: tracks },
    } }) };
    return downloadDouyinVideo({ context, sourceUrl, outputDirectory, mode: "audio" });
  }

  it("never requests the video, borrowed music or a truncated original when audio is missing", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(download(null, { ...music, is_original_sound: false })).rejects.toMatchObject({ code: "track_missing" });
    await expect(download([], { ...music, duration: 30 })).rejects.toMatchObject({ code: "track_missing" });
    await expect(download([{ audio_meta: { media_type: "video", url_list: { main_url: video } } }])).rejects.toMatchObject({ code: "track_missing" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops after the audio URLs fail even if a full video is available", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    await expect(download([track], music)).rejects.toMatchObject({ code: "media_http_error" });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([main, backup, original]);
  });

  const tools = ["ffmpeg", "ffprobe"].every(tool => spawnSync(tool, ["-version"], { stdio: "ignore" }).status === 0);
  it.runIf(tools)("rejects mixed media and saves the backup AAC or the original MP3 with its actual extension", async () => {
    const fixture = fileURLToPath(new URL("./fixtures/video-analysis/cut-and-tone.mp4", import.meta.url));
    const mixed = await readFile(fixture);
    const audio = args => execFileSync("ffmpeg", ["-v", "error", "-i", fixture, "-vn", ...args, "pipe:1"]);
    const aac = audio(["-c:a", "copy", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"]);
    const mp3 = audio(["-f", "mp3"]);
    const fetch = vi.fn(async url => new Response(url === main ? mixed : url === backup ? aac : mp3));
    vi.stubGlobal("fetch", fetch);
    const first = await download([track], music);
    expect(first.fileName).toMatch(/-音频\.m4a$/u);
    expect(await readFile(first.filePath)).toEqual(aac);
    const second = await download([], music);
    expect(second.fileName).toMatch(/-音频\.mp3$/u);
    expect(await readFile(second.filePath)).toEqual(mp3);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([main, backup, original]);
  });
});

describe("media candidate selection", () => {
  it("closes only the playback page and stops discovery when switching during navigation", async () => {
    const controller = new AbortController();
    let failNavigation;
    const page = {
      addInitScript: vi.fn(async () => {}),
      context: () => ({ newCDPSession: async () => ({ on() {}, send: async () => {} }) }),
      on: vi.fn(), off: vi.fn(),
      goto: vi.fn(() => new Promise((_resolve, reject) => { failNavigation = reject; })),
      close: vi.fn(async () => failNavigation?.(new Error("page closed"))),
    };
    const pending = discoverDouyinVideo({ newPage: async () => page }, "https://www.douyin.com/video/1234567890", { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(page.goto).toHaveBeenCalled());
    expect(page.addInitScript.mock.invocationCallOrder[0]).toBeLessThan(page.goto.mock.invocationCallOrder[0]);
    controller.abort();
    await rejected;
    expect(page.close).toHaveBeenCalled();
    expect(page.off).toHaveBeenCalledWith("response", expect.any(Function));
  });
  it("extracts playable streams while ignoring cover URLs", () => {
    const candidates = collectDouyinMediaCandidates({
      aweme_detail: {
        aweme_id: "123",
        video: {
          width: 720,
          height: 1280,
          cover: { url_list: ["https://p3.douyinvod.com/cover.jpg"] },
          play_addr: { url_list: ["https://p3.douyinvod.com/aweme/v1/play/video.mp4"] },
          bit_rate: [{ bit_rate: 2_000_000, play_addr: { url_list: ["https://p3.douyinvod.com/media-video-hd.mp4"] } }],
        },
      },
    });
    expect(candidates.map((candidate) => candidate.url)).toEqual([
      "https://p3.douyinvod.com/aweme/v1/play/video.mp4",
      "https://p3.douyinvod.com/media-video-hd.mp4",
    ]);
    expect(selectDouyinMediaCandidate(candidates)).toMatchObject({
      url: "https://p3.douyinvod.com/aweme/v1/play/video.mp4",
      type: "video+audio",
    });
  });

  it("selects the requested short edge across orientations and falls back within streams with sound", () => {
    const clip = (name, width, height, type = "video+audio") => ({ url: `https://p3.douyinvod.com/${name}.mp4`, width, height, type });
    const clips = [clip("portrait", 720, 1280), clip("landscape", 1920, 1080), clip("small", 540, 960),
      clip("unknown", 0, 0), clip("silent", 2560, 1440, "video"), clip("soundtrack", 480, 640, "audio")];
    const choose = quality => selectDouyinMediaCandidate(clips, quality);
    expect(choose("720p")).toBe(clips[0]);
    expect(choose("1080p")).toBe(clips[1]);
    expect(choose("1440p")).toBe(clips[1]);
    expect(selectDouyinMediaCandidate(clips, "1440p", "video")).toBe(clips[4]);
    expect(choose("480p")).toBe(clips[2]);
    expect(choose()).toBe(clips[1]);
    expect(selectDouyinMediaCandidate([clips[3]], "1080p")).toBe(clips[3]);
  });

  it("uses the rendition metadata when play_addr repeats a lower-quality URL with inherited work dimensions", () => {
    const low = "https://p3.douyinvod.com/low.mp4", high = "https://p3.douyinvod.com/high.mp4";
    const candidates = collectDouyinMediaCandidates({ video: {
      width: 1920, height: 1080, play_addr: { url_list: [low] },
      bit_rate: [
        { gear_name: "normal_540_0", bit_rate: 3000, play_addr: { url_list: [low] } },
        { gear_name: "normal_1080_0", bit_rate: 2000, play_addr: { url_list: [high] } },
      ],
    } });
    expect(selectDouyinMediaCandidate(candidates).url).toBe(high);
    expect(selectDouyinMediaCandidate(candidates, "720p").url).toBe(low);
  });

  it("saves distinct bytes for automatic and manual downloads of the same work, naming a fallback by its actual resolution", async () => {
    const videoId = "1234567890";
    const mediaUrl = name => `https://p3.douyinvod.com/${name}.mp4`;
    const context = { directApi: true, request: async () => ({ aweme_detail: { aweme_id: videoId, desc: "示例", video: {
      width: 1920, height: 1080, play_addr: { url_list: [mediaUrl("high")] }, bit_rate: [
        { gear_name: "normal_540_0", play_addr: { url_list: [mediaUrl("low")] } },
        { play_addr: { url_list: [mediaUrl("unknown")] } },
      ],
    } } }) };
    const bytes = name => Buffer.from("\x00\x00\x00\x18ftypisom" + name);
    vi.stubGlobal("fetch", vi.fn(async url => new Response(bytes(new URL(url).pathname))));
    const outputDirectory = await mkdtemp(path.join(tmpdir(), "download-quality-"));
    temporaryDirectories.push(outputDirectory);
    const options = { context, sourceUrl: `https://www.douyin.com/video/${videoId}`, outputDirectory };
    const high = await downloadDouyinVideo(options);
    const low = await downloadDouyinVideo({ ...options, quality: "720p" });
    expect(high.fileName).toBe(`示例-${videoId}.mp4`);
    expect(low.fileName).toBe(`示例-${videoId}-540p.mp4`);
    expect(await readFile(high.filePath)).toEqual(bytes("/high.mp4"));
    expect(await readFile(low.filePath)).toEqual(bytes("/low.mp4"));
  });

  it("plays a Douyin article (/article/<id>, aweme_type 163) as its Markdown text with the background music", async () => {
    // 真实文章的形状：没有画面，video.play_addr 是背景音乐，正文在 article_info.article_content 这段 JSON 字符串里
    const music = "https://sf11-cdn-tos.douyinstatic.com/obj/tos-cn-ve-2774/bgm";
    const request = vi.fn(async () => ({ aweme_detail: { aweme_id: "7714138905959877923", aweme_type: 163, desc: "压缩极限", video: { duration: 0, play_addr: { url_list: [music] } },
      article_info: { article_title: "压缩极限 当知识成为密码本", read_time: 6, article_content: JSON.stringify({ markdown: "第一段\n\n<br/>\n\n# 小标题\n\n**重点**" }) } } }));
    const context = { directApi: true, request };
    const sourceUrl = "https://www.douyin.com/article/7714138905959877923";
    expect(await resolveDouyinStream({ context, sourceUrl })).toEqual({
      article: { title: "压缩极限 当知识成为密码本", markdown: "第一段\n\n\n\n\n# 小标题\n\n**重点**", minutes: 6 }, music,
    });
    expect(request).toHaveBeenCalledWith("/aweme/v1/web/aweme/detail/", expect.objectContaining({ query: { aweme_id: "7714138905959877923" } }));
    await expect(downloadDouyinVideo({ context, sourceUrl, outputDirectory: tmpdir() })).rejects.toMatchObject({ code: "not_video" });
  });

  it("rejects albums before fetching any pictures and preserves existing ZIP and MP4 files", async () => {
    const outputDirectory = await mkdtemp(path.join(tmpdir(), "backup-conflict-"));
    temporaryDirectories.push(outputDirectory);
    const detail = { aweme_id: "12345678", desc: "测试", images: [{ url_list: ["https://p3.douyinpic.com/1.jpg"] }] };
    const context = { directApi: true, request: async () => ({ aweme_detail: detail }) };
    const options = { context, sourceUrl: "https://www.douyin.com/video/12345678", outputDirectory, backup: true };
    const media = vi.fn(async () => new Response(Buffer.from("\0\0\0\u0018ftypisom-video")));
    vi.stubGlobal("fetch", media);
    const zip = path.join(outputDirectory, "测试-12345678.zip");
    const mp4 = path.join(outputDirectory, "测试-12345678.mp4");
    await writeFile(zip, "mine");
    await expect(downloadDouyinVideo(options)).rejects.toMatchObject({ code: "not_video" });
    expect(media).not.toHaveBeenCalled();
    expect(await readFile(zip, "utf8")).toBe("mine");
    delete detail.images;
    detail.video = { play_addr: { url_list: ["https://p3.douyinvod.com/1.mp4"] } };
    await writeFile(mp4, "\0\0\0\u0018ftypisom-mine");
    const saved = await downloadDouyinVideo(options);
    expect(saved.filePath).not.toBe(mp4);
    expect(await readFile(mp4, "utf8")).toContain("mine");
    expect(await readFile(saved.filePath, "utf8")).toContain("video");
  });

  it("takes an image post as all of its pictures and zips every one, live clips included", async () => {
    // 真实图文的形状：video.play_addr 是配乐，实况照片各带一段短视频，页面还会顺带请求这些短视频
    const picture = (n) => `https://p3-pc-sign.douyinpic.com/tos/p${n}~tplv-dy-aweme-images:q75`;
    const payload = {
      aweme_detail: {
        aweme_id: "7562882230080818489",
        desc: "图鉴",
        aweme_type: 68,
        images: [1, 2].map((n) => ({
          url_list: [`${picture(n)}.webp`, `${picture(n)}.jpeg`],
          download_url_list: [`https://p3-pc-sign.douyinpic.com/tos/p${n}~tplv-dy-water-v2.jpeg`],
          ...(n === 1 ? { video: { play_addr: { url_list: ["https://v11-weba.douyinvod.com/live1/", "https://www.douyin.com/aweme/v1/play/?video_id=x"] } } } : {}),
        })),
        video: { play_addr: { url_list: ["https://sf6-cdn-tos.douyinstatic.com/obj/ies-music/1.mp3"] } },
        music: { play_url: { url_list: ["https://sf6-cdn-tos.douyinstatic.com/obj/ies-music/1.mp3"] } },
      },
    };
    let responseHandler;
    const page = {
      addInitScript: async () => {},
      context: () => ({ newCDPSession: async () => ({ on() {}, send: async () => {} }) }),
      on: (_event, handler) => { responseHandler = handler; },
      off: () => undefined,
      goto: async () => {
        await responseHandler({
          url: () => "https://www.douyin.com/aweme/v1/web/aweme/detail/",
          headers: () => ({ "content-type": "application/json" }),
          ok: () => true,
          json: async () => payload,
        });
      },
      url: () => "https://www.douyin.com/note/7562882230080818489",
      title: async () => "图鉴 - 抖音",
      evaluate: async () => [{ url: "https://v11-weba.douyinvod.com/live1/", source: "video-current-src" }],
      locator: () => null,
      close: async () => undefined,
    };
    const context = { newPage: async () => page };
    // 默认要等 25 秒视频地址；图文拿到详情就该返回，否则这里会超时
    const parsed = await discoverDouyinVideo(context, "https://www.douyin.com/video/7562882230080818489");
    expect(parsed).toMatchObject({
      media: null,
      images: [{ url: `${picture(1)}.jpeg`, live: "https://v11-weba.douyinvod.com/live1/" }, { url: `${picture(2)}.jpeg` }],
      music: "https://sf6-cdn-tos.douyinstatic.com/obj/ies-music/1.mp3",
    });

    const fetch = vi.fn(async (url) => new Response(new TextEncoder().encode(new URL(url).pathname)));
    vi.stubGlobal("fetch", fetch);
    const outputDirectory = await mkdtemp(path.join(tmpdir(), "album-download-"));
    temporaryDirectories.push(outputDirectory);
    const result = await downloadDouyinVideo({ context, sourceUrl: "https://www.douyin.com/video/7562882230080818489", outputDirectory });
    expect(result.fileName).toBe("图鉴-7562882230080818489.zip");
    const entries = unzipSync(await readFile(result.filePath));
    expect(Object.fromEntries(Object.entries(entries).map(([name, data]) => [name, new TextDecoder().decode(data)]))).toEqual({
      "01.jpg": "/tos/p1~tplv-dy-aweme-images:q75.jpeg",
      "01.mp4": "/live1/",
      "02.jpg": "/tos/p2~tplv-dy-aweme-images:q75.jpeg",
    });
    expect(fetch.mock.calls.every(([, init]) => init.headers.Referer === "https://www.douyin.com/note/7562882230080818489")).toBe(true);
  });

  it("resolves a playable stream from a Douyin detail response", async () => {
    let responseHandler;
    const payload = {
      aweme_detail: {
        aweme_id: "1234567890",
        desc: "测试详情",
        author: { nickname: "测试作者" },
        create_time: 1_735_689_600,
        video: {
          duration: 12_000,
          play_addr: { url_list: ["https://p3.douyinvod.com/aweme/v1/play/detail.mp4"] },
        },
      },
    };
    const page = {
      addInitScript: async () => {},
      context: () => ({ newCDPSession: async () => ({ on() {}, send: async () => {} }) }),
      on: (_event, handler) => { responseHandler = handler; },
      off: () => undefined,
      goto: async () => {
        await responseHandler({
          url: () => "https://www.douyin.com/aweme/v1/web/aweme/detail/",
          headers: () => ({ "content-type": "application/json" }),
          ok: () => true,
          json: async () => payload,
        });
      },
      url: () => "https://www.douyin.com/video/1234567890",
      title: async () => "测试详情 - 抖音",
      evaluate: async () => [],
      locator: () => null,
      close: async () => undefined,
    };
    const result = await discoverDouyinVideo({ newPage: async () => page }, "https://www.douyin.com/video/1234567890", {
      mediaWaitMs: 1_700,
    });
    expect(result).toMatchObject({
      videoId: "1234567890",
      title: "测试详情",
      author: "测试作者",
      durationSeconds: 12,
      media: { url: "https://p3.douyinvod.com/aweme/v1/play/detail.mp4" },
    });
  });

  it("keeps media hosts narrow", () => {
    expect(isAllowedMediaUrl("https://p3.douyinvod.com/aweme/v1/play/1")).toBe(true);
    expect(isAllowedMediaUrl("https://evil.example/aweme/v1/play/1")).toBe(false);
    expect(isAllowedMediaUrl("https://p3.douyinvod.com:8443/aweme/v1/play/1")).toBe(false);
    expect(isAllowedMediaUrl("https://v3-dy-o.zjcdn.com/video/1.mp4")).toBe(true);
    expect(isAllowedMediaUrl("https://zjcdn.com.example.com/video/1.mp4")).toBe(false);
    expect(isAllowedMediaUrl("https://video-web-cn.douyin.com/a.mp4")).toBe(true);
    expect(isAllowedMediaUrl("https://www.douyin.com/aweme/v1/play/?video_id=x")).toBe(false);
    expect(isAllowedMediaUrl("https://creator.douyin.com/a.mp4")).toBe(false);
  });

  it("picks the video-web-cn.douyin.com address when the detail has no CDN address", () => {
    const candidates = collectDouyinMediaCandidates({
      aweme_detail: {
        aweme_id: "7693381400807935267",
        video: {
          play_addr: { url_list: ["https://video-web-cn.douyin.com/v1/a.mp4", "https://www.douyin.com/aweme/v1/play/?video_id=x"] },
          bit_rate: [{ bit_rate: 1_000_000, play_addr: { url_list: ["https://video-web-cn.douyin.com/v1/b.mp4"] } }],
        },
      },
    });
    expect(candidates.map((candidate) => candidate.url)).toEqual(["https://video-web-cn.douyin.com/v1/a.mp4", "https://video-web-cn.douyin.com/v1/b.mp4"]);
    expect(selectDouyinMediaCandidate(candidates)?.url).toMatch(/^https:\/\/video-web-cn\.douyin\.com\//u);
  });

  it("resolves the current CDN through HTTP without opening a page and rejects another video's detail", async () => {
    const context = { directApi: true, newPage: vi.fn(() => { throw new Error("browser must not launch"); }), request: vi.fn(async () => ({
      status_code: 0, aweme_detail: { aweme_id: "1234567890", desc: "作品", video: { play_addr: { url_list: ["https://v3-dy-o.zjcdn.com/video/1.mp4"] } } },
    })) };
    const result = await discoverDouyinVideo(context, "https://www.douyin.com/video/1234567890");
    expect(result.media.url).toBe("https://v3-dy-o.zjcdn.com/video/1.mp4"); expect(context.newPage).not.toHaveBeenCalled();
    await expect(discoverDouyinVideo(context, "https://www.douyin.com/video/2345678901")).rejects.toMatchObject({ code: "content_unavailable" });
  });

  it("stops on a private detail response instead of using a media URL observed on that page", async () => {
    let responseHandler;
    const evidence = vi.fn();
    const oldSignedUrl = "https://p3.douyinvod.com/aweme/v1/play/video.mp4?expire=1790682605&signature=secret";
    const page = {
      addInitScript: async () => {},
      context: () => ({ newCDPSession: async () => ({ on() {}, send: async () => {} }) }),
      on: (_event, handler) => { responseHandler = handler; },
      off: () => undefined,
      goto: async () => {
        await responseHandler({
          url: () => "https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=1234567890",
          status: () => 200,
          headers: () => ({ "content-type": "application/json" }),
          ok: () => true,
          json: async () => ({ aweme_detail: null, filter_reason: "status_self_see" }),
        });
        await responseHandler({
          url: () => oldSignedUrl,
          status: () => 206,
          headers: () => ({ "content-type": "video/mp4" }),
          ok: () => true,
          json: async () => null,
        });
      },
      url: () => "https://www.douyin.com/video/1234567890",
      title: async () => "测试作品",
      evaluate: async () => [{ url: oldSignedUrl, source: "performance-resource" }],
      locator: () => null,
      close: async () => undefined,
    };

    await expect(discoverDouyinVideo({ newPage: async () => page }, "https://www.douyin.com/video/1234567890", { onEvidence: evidence }))
      .rejects.toMatchObject({ code: "content_unavailable" });
    expect(evidence).toHaveBeenCalledWith(expect.objectContaining({ kind: "detail", accessible: false, reason: "visibility_restricted" }));
    expect(JSON.stringify(evidence.mock.calls)).not.toContain("signature");
  });

  it.each([["status_deleted", "content_removed"], ["", "content_unavailable"]])("reports an empty detail with filter reason %j as %s", async (filter_reason, code) => {
    const context = { directApi: true, request: async () => ({ status_code: 0, aweme_detail: null, filter_detail: { filter_reason } }) };
    await expect(discoverDouyinVideo(context, "https://www.douyin.com/video/1234567890")).rejects.toMatchObject({ code });
  });

  it("records a denied direct detail lookup and does not fall back to cached media", async () => {
    const evidence = vi.fn();
    const context = {
      directApi: true,
      request: vi.fn(async () => ({ aweme_detail: null, filter_reason: "status_self_see", status_code: 0 })),
      newPage: vi.fn(),
    };
    await expect(discoverDouyinVideo(context, "https://www.douyin.com/video/1234567890", { onEvidence: evidence }))
      .rejects.toMatchObject({ code: "content_unavailable" });
    expect(evidence).toHaveBeenCalledWith(expect.objectContaining({ kind: "detail", accessible: false }));
    expect(context.newPage).not.toHaveBeenCalled();
  });
});

describe("fetchMediaStream", () => {
  const stream = { url: "https://v3-web.douyinvod.com/a.mp4", referer: "https://www.douyin.com/video/1", cookie: "a=1" };

  it("forwards the range with the page's referer and cookies using manual redirects", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("part", { status: 206, headers: { "Content-Range": "bytes 0-3/10" } }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await fetchMediaStream({ ...stream, range: "bytes=0-3" });
    expect(response.status).toBe(206);
    expect(fetchMock.mock.calls[0][1].redirect).toBe("manual");
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ Range: "bytes=0-3", Referer: stream.referer, Cookie: "a=1" });
  });

  it("refuses hosts, protocols, ports, and userinfo outside the media allowlist before sending redirected requests", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchMediaStream({ ...stream, url: "https://example.com/a.mp4" })).rejects.toMatchObject({ code: "invalid_media_url" });
    expect(fetchMock).not.toHaveBeenCalled();

    for (const location of [
      "https://example.com/evil.mp4",
      "http://v3-web.douyinvod.com/downgraded.mp4",
      "https://v3-web.douyinvod.com:8443/alt-port.mp4",
      "https://user:pass@v3-web.douyinvod.com/auth.mp4",
    ]) {
      fetchMock.mockReset().mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: location } }));
      await expect(fetchMediaStream(stream), location).rejects.toMatchObject({ code: "media_redirect_blocked" });
      expect(fetchMock, location).toHaveBeenCalledTimes(1);
    }

    const redirected = new Response("x");
    Object.defineProperty(redirected, "url", { value: "https://example.com/a.mp4" });
    fetchMock.mockReset().mockResolvedValue(redirected);
    await expect(fetchMediaStream(stream)).rejects.toMatchObject({ code: "media_redirect_blocked" });
    fetchMock.mockReset().mockResolvedValue(new Response("expired", { status: 403 }));
    await expect(fetchMediaStream(stream)).rejects.toMatchObject({ code: "media_http_error" });
  });

  it("validates each redirect hop, follows allowed redirects, and strips cookies across origins", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: "/hop-1.mp4" } }))
      .mockResolvedValueOnce(new Response(null, { status: 307, headers: { Location: "https://v3-dy-o.zjcdn.com/final.mp4" } }))
      .mockResolvedValueOnce(new Response("ok", { status: 206, headers: { "Content-Range": "bytes 0-1/2" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchMediaStream({ ...stream, range: "bytes=0-1" });
    expect(response.status).toBe(206);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://v3-web.douyinvod.com/a.mp4",
      "https://v3-web.douyinvod.com/hop-1.mp4",
      "https://v3-dy-o.zjcdn.com/final.mp4",
    ]);
    expect(fetchMock.mock.calls[0][1].headers.Cookie).toBe("a=1");
    expect(fetchMock.mock.calls[1][1].headers.Cookie).toBe("a=1");
    expect(fetchMock.mock.calls[2][1].headers.Cookie).toBeUndefined();
    expect(fetchMock.mock.calls[2][1].headers.Range).toBe("bytes=0-1");
  });

  it("stops excessive redirect chains on allowed hosts", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, {
      status: 302,
      headers: { Location: "https://v3-web.douyinvod.com/loop.mp4" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchMediaStream(stream)).rejects.toMatchObject({ code: "media_redirect_blocked" });
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });
});

describe("downloadMediaFile", () => {
  it.each([true, false])("超过上限时停止写入并清理临时文件（有大小声明 %s）", async declared => {
    const outputDirectory = await mkdtemp(path.join(tmpdir(), "download-size-"));
    temporaryDirectories.push(outputDirectory);
    const headers = declared ? { "Content-Length": String(2 * 1024 ** 3 + 1) } : {};
    vi.stubGlobal("fetch", vi.fn(async () => new Response("0000ftypisomvideo", { headers })));
    const options = { media: { url: "https://p3.douyinvod.com/video.mp4" }, outputDirectory, fileName: "测试.mp4" };
    await expect(downloadMediaFile({ ...options, maxBytes: declared ? 2 * 1024 ** 3 : 12 }))
      .rejects.toMatchObject({ code: "media_too_large", message: expect.stringContaining(declared ? "2 GB" : "上限") });
    expect(await readdir(outputDirectory)).toEqual([]);
  });

  it("图文按实际流量累计限制，超限不留下半个 ZIP", async () => {
    const outputDirectory = await mkdtemp(path.join(tmpdir(), "album-size-"));
    temporaryDirectories.push(outputDirectory);
    const context = { directApi: true, request: async () => ({ aweme_detail: {
      aweme_id: "12345678", images: [1, 2].map(n => ({ url_list: [`https://p3.douyinpic.com/${n}.jpg`] })),
    } }) };
    vi.stubGlobal("fetch", vi.fn(async () => new Response("1234")));
    await expect(downloadDouyinVideo({ context, sourceUrl: "https://www.douyin.com/video/12345678", outputDirectory, maxBytes: 7 }))
      .rejects.toMatchObject({ code: "media_too_large", message: expect.stringContaining("图文") });
    expect(await readdir(outputDirectory)).toEqual([]);
  });

  it.each(["video", "split"])("%s 模式也会在首选原片超限时换用更小的可用档位", async mode => {
    const outputDirectory = await mkdtemp(path.join(tmpdir(), "track-fallback-"));
    temporaryDirectories.push(outputDirectory);
    const mp4 = await readFile(new URL("./fixtures/video-analysis/cut-and-tone.mp4", import.meta.url));
    const high = "https://p3.douyinvod.com/high.mp4", low = "https://p3.douyinvod.com/low.mp4";
    const context = { directApi: true, request: async () => ({ aweme_detail: {
      aweme_id: "12345678", video: { bit_rate: [
        { gear_name: "normal_1080_0", play_addr: { url_list: [high] } },
        { gear_name: "normal_720_0", play_addr: { url_list: [low] } },
      ] },
    } }) };
    const fetch = vi.fn(async url => url === high
      ? new Response("big", { headers: { "Content-Length": String(mp4.length + 1) } }) : new Response(mp4));
    vi.stubGlobal("fetch", fetch);
    const result = await downloadDouyinVideo({ context, sourceUrl: "https://www.douyin.com/video/12345678",
      outputDirectory, maxBytes: mp4.length, quality: "1080p", mode });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([high, low]);
    expect(result.files).toHaveLength(mode === "split" ? 2 : 1);
    expect(result.files.every(f => f.fileName.includes("720p") && f.bytes > 0)).toBe(true);
    expect(await readdir(outputDirectory)).toHaveLength(1);
  });

  it("streams a video to a private file and atomically renames it", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "douyin-video-download-"));
    temporaryDirectories.push(directory);
    const mp4 = Buffer.concat([Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00"), Buffer.from("video-bytes")]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(mp4, {
      status: 200,
      headers: { "Content-Type": "video/mp4", "Content-Length": String(mp4.length) },
    })));
    const progress = vi.fn();
    const result = await downloadMediaFile({
      context: { cookies: vi.fn().mockResolvedValue([]) },
      media: { url: "https://p3.douyinvod.com/aweme/v1/play/1" },
      outputDirectory: directory,
      fileName: "示例视频-123.mp4",
      onProgress: progress,
    });
    await expect(readFile(result.filePath)).resolves.toEqual(mp4);
    expect(result.fileName).toBe("示例视频-123.mp4");
    expect(result.evidence).toMatchObject({
      kind: "media",
      status: 200,
      outcome: "downloaded",
      bytes: mp4.length,
      declaredBytes: mp4.length,
      sha256: createHash("sha256").update(mp4).digest("hex"),
      headers: { "content-type": "video/mp4", "content-length": String(mp4.length) },
    });
    // 进度回调带上响应头声明的总大小，界面才能算百分比
    expect(progress).toHaveBeenLastCalledWith(mp4.length, mp4.length);
  });

  it("rejects a partial 206 response instead of saving it as a complete video", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "douyin-video-partial-"));
    temporaryDirectories.push(directory);
    const evidence = vi.fn();
    const partial = Buffer.from("\x00\x00\x00\x18ftypisompartial");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(partial, {
      status: 206,
      headers: { "Content-Type": "video/mp4", "Content-Length": String(partial.length), "Content-Range": `bytes 0-${partial.length - 1}/1000` },
    })));

    await expect(downloadMediaFile({
      context: { cookies: vi.fn().mockResolvedValue([]) },
      media: { url: "https://p3.douyinvod.com/aweme/v1/play/partial.mp4?signature=secret" },
      outputDirectory: directory,
      fileName: "partial.mp4",
      onEvidence: evidence,
    })).rejects.toMatchObject({ code: "media_incomplete_response" });
    expect(evidence).toHaveBeenCalledWith(expect.objectContaining({ kind: "media", status: 206, outcome: "incomplete_response" }));
    await expect(readFile(path.join(directory, "partial.mp4"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.stringify(evidence.mock.calls)).not.toContain("signature");
  });

  it("accepts a full-file 206 response when Content-Range declares the entire object", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "douyin-video-full-range-"));
    temporaryDirectories.push(directory);
    const mp4 = Buffer.from("\x00\x00\x00\x18ftypisomfull");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(mp4, {
      status: 206,
      headers: { "Content-Type": "video/mp4", "Content-Length": String(mp4.length), "Content-Range": `bytes 0-${mp4.length - 1}/${mp4.length}` },
    })));

    const result = await downloadMediaFile({
      context: { cookies: vi.fn().mockResolvedValue([]) },
      media: { url: "https://p3.douyinvod.com/aweme/v1/play/full.mp4" },
      outputDirectory: directory,
      fileName: "full.mp4",
    });
    expect(result.bytes).toBe(mp4.length);
    expect(result.evidence).toMatchObject({ status: 206, outcome: "downloaded", declaredBytes: mp4.length });
  });

  it("reuses a valid existing file without another network request", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "douyin-video-download-"));
    temporaryDirectories.push(directory);
    const mp4 = Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00existing");
    const firstFetch = vi.fn().mockResolvedValue(new Response(mp4, { status: 200 }));
    vi.stubGlobal("fetch", firstFetch);
    const args = {
      context: { cookies: vi.fn().mockResolvedValue([]) },
      media: { url: "https://p3.douyinvod.com/aweme/v1/play/2" },
      outputDirectory: directory,
      fileName: "same.mp4",
    };
    await downloadMediaFile(args);
    const second = await downloadMediaFile(args);
    expect(second.skipped).toBe(true);
    expect(firstFetch).toHaveBeenCalledTimes(1);
  });

  it("accepts the binary WebM signature without stripping its high bits", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "douyin-video-download-"));
    temporaryDirectories.push(directory);
    // EBML header declaring the WebM document type.
    const webm = Buffer.from("1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810242858102", "hex");
    const fetchMock = vi.fn().mockResolvedValue(new Response(webm, {
      status: 200,
      headers: { "Content-Type": "video/webm" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const args = {
      context: { cookies: vi.fn().mockResolvedValue([]) },
      media: { url: "https://p3.douyinvod.com/video.webm" },
      outputDirectory: directory,
      fileName: "示例视频-456.mp4",
    };
    const first = await downloadMediaFile(args);
    await expect(readFile(first.filePath)).resolves.toEqual(webm);
    expect((await downloadMediaFile(args)).skipped).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks disallowed redirects in downloadMediaFile before contacting the target host", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "douyin-video-redirect-block-"));
    temporaryDirectories.push(directory);
    const evidence = vi.fn();
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, {
      status: 302,
      headers: { Location: "https://evil.example/leak.mp4" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(downloadMediaFile({
      context: { cookies: vi.fn().mockResolvedValue([{ name: "sessionid", value: "secret" }]) },
      media: { url: "https://video-web-cn.douyin.com/aweme/v1/play/1" },
      outputDirectory: directory,
      fileName: "blocked.mp4",
      onEvidence: evidence,
    })).rejects.toMatchObject({ code: "media_redirect_blocked", retryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].redirect).toBe("manual");
    expect(evidence).toHaveBeenCalledWith(expect.objectContaining({ kind: "media", outcome: "redirect_blocked" }));
  });

  it("follows allowed redirects in downloadMediaFile and resolves cookies per hop", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "douyin-video-redirect-ok-"));
    temporaryDirectories.push(directory);
    const mp4 = Buffer.from("\x00\x00\x00\x18ftypisomredirected");
    const cookies = vi.fn(async (url) => (
      url.startsWith("https://video-web-cn.douyin.com/")
        ? [{ name: "sessionid", value: "douyin-only" }]
        : []
    ));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: "https://p3.douyinvod.com/final.mp4" } }))
      .mockResolvedValueOnce(new Response(mp4, { status: 200, headers: { "Content-Type": "video/mp4", "Content-Length": String(mp4.length) } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await downloadMediaFile({
      context: { cookies },
      media: { url: "https://video-web-cn.douyin.com/aweme/v1/play/1" },
      outputDirectory: directory,
      fileName: "redirected.mp4",
    });
    expect(result.bytes).toBe(mp4.length);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].headers.Cookie).toBe("sessionid=douyin-only");
    expect(fetchMock.mock.calls[1][1].headers.Cookie).toBeUndefined();
  });
});

describe("makeVideoFileName", () => {
  it("removes path separators and keeps a deterministic fallback", () => {
    expect(makeVideoFileName({ title: " a/b:c ", videoId: "123" })).toBe("a_b_c-123.mp4");
    expect(makeVideoFileName({ title: "", sourceUrl: "https://v.douyin.com/x" })).toMatch(/^抖音视频-[a-f0-9]{10}\.mp4$/u);
  });

  it("keeps Unicode characters intact when the title reaches the filename limit", () => {
    const atLimit = makeVideoFileName({ title: `${"a".repeat(88)}😀`, videoId: "123" });
    const beyondLimit = makeVideoFileName({ title: `${"a".repeat(89)}😀`, videoId: "123" });
    expect(atLimit).toBe(`${"a".repeat(88)}😀-123.mp4`);
    expect(beyondLimit).toBe(`${"a".repeat(89)}-123.mp4`);
    expect(() => encodeURIComponent(beyondLimit)).not.toThrow();
  });

  it("keeps non-BMP letters intact when limiting a video identifier", () => {
    const fileName = makeVideoFileName({ title: "示例", videoId: `${"a".repeat(39)}𠀀` });
    expect(fileName).toBe(`示例-${"a".repeat(39)}.mp4`);
    expect(() => encodeURIComponent(fileName)).not.toThrow();
  });

  it("repairs malformed Unicode before a filename is used in a response header", () => {
    const fileName = makeVideoFileName({ title: "示例\uD83D", videoId: "123" });
    expect(fileName).toBe("示例\uFFFD-123.mp4");
    expect(() => encodeURIComponent(fileName)).not.toThrow();
  });

  it("ranks candidates below maxBytes first and downgrades automatically on media_too_large", async () => {
    const clips = [
      { url: "https://p3.douyinvod.com/1080.mp4", width: 1920, height: 1080, bitrate: 3000, totalBytes: 1000, type: "video+audio" },
      { url: "https://p3.douyinvod.com/720.mp4", width: 1280, height: 720, bitrate: 1500, totalBytes: 400, type: "video+audio" },
      { url: "https://p3.douyinvod.com/540.mp4", width: 960, height: 540, bitrate: 800, totalBytes: 200, type: "video+audio" },
    ];
    expect(selectDouyinMediaCandidate(clips, "auto", "combined", { maxBytes: 500 })?.url).toBe("https://p3.douyinvod.com/720.mp4");
    expect(rankDouyinMediaCandidates(clips, "auto", "combined", { maxBytes: 500 }).map(c => c.url)).toEqual([
      "https://p3.douyinvod.com/720.mp4",
      "https://p3.douyinvod.com/540.mp4",
      "https://p3.douyinvod.com/1080.mp4",
    ]);

    const videoId = "1234567890";
    const context = {
      directApi: true,
      request: async () => ({
        aweme_detail: {
          aweme_id: videoId,
          desc: "长视频降档",
          video: {
            width: 1920,
            height: 1080,
            bit_rate: [
              { gear_name: "normal_1080_0", bit_rate: 3000, play_addr: { url_list: ["https://p3.douyinvod.com/big.mp4"] } },
              { gear_name: "normal_720_0", bit_rate: 1500, play_addr: { url_list: ["https://p3.douyinvod.com/ok.mp4"] } },
            ],
          },
        },
      }),
    };
    const okBytes = Buffer.from("\x00\x00\x00\x18ftypisomok");
    const fetchCalls = [];
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      fetchCalls.push(url);
      if (url.endsWith("big.mp4")) {
        return new Response("too big", { status: 200, headers: { "Content-Length": "500" } });
      }
      return new Response(okBytes, { status: 200, headers: { "Content-Length": String(okBytes.length) } });
    }));
    const outputDirectory = await mkdtemp(path.join(tmpdir(), "download-downgrade-"));
    temporaryDirectories.push(outputDirectory);
    const evidence = [];
    const result = await downloadDouyinVideo({
      context,
      sourceUrl: `https://www.douyin.com/video/${videoId}`,
      outputDirectory,
      quality: "1080p",
      maxBytes: 100,
      onEvidence: entry => evidence.push(entry),
    });
    expect(evidence.filter(item => item.kind === "media")).toMatchObject([
      { outcome: "media_too_large", limitBytes: 100, declaredBytes: 500, resolution: 1080 },
      { outcome: "downloaded", limitBytes: 100, resolution: 720 },
    ]);
    expect(fetchCalls).toEqual([
      "https://p3.douyinvod.com/big.mp4",
      "https://p3.douyinvod.com/ok.mp4",
    ]);
    expect(result.media.url).toBe("https://p3.douyinvod.com/ok.mp4");
    expect(result.fileName).toBe(`长视频降档-${videoId}-720p.mp4`);
    expect(await readFile(result.filePath)).toEqual(okBytes);
  });
});
