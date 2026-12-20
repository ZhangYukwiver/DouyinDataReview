import { describe, expect, it, vi } from "vitest";
import { buildVideoLibrary, findVideos, filterVideos, videoQuery } from "./videoSearch";
import { indexVideos, mergeVideoMatches, scoreVideos, semanticQuery, similarVideos, videoClips, videoDescription, type VideoVectors } from "./videoSemantic";

const record = { id: "one", videoId: "7350000012345678910", title: "秋季果园 #水果", topics: ["水果", "丰收"],
  author: "果农", occurredAt: "2026-10-10", mediaType: "video" as const, url: null };
const other = { ...record, id: "two", videoId: "7350000012345678911", title: "修理机械表" };
const library = buildVideoLibrary({ watch_history: [record, other], liked_videos: [record], favorite_videos: [] }, []);
const vector = Float32Array.of(1, 0);

describe("按大意找回作品", () => {
  it("按账号库和来源分段，保留零时间和无时间的区别，字幕改动只重算变更的内容", async () => {
    const image = { ...other, videoId: "7350000012345678912", mediaType: "image" as const };
    const current = buildVideoLibrary({ watch_history: [record, image], liked_videos: [], favorite_videos: [] }, []);
    const tracks = (text: string) => videoClips(current, [
      ...[record.videoId, image.videoId, "missing"].map(videoId => ({ videoId, kind: "subtitle" as const, lines: [
        { text: "开场", startMs: 0 }, { text: "第一句", startMs: 4000 }, { text, startMs: 22000 }, { text: "无时间", startMs: null },
      ] })),
      { videoId: record.videoId, kind: "transcript", lines: [{ text: "开场\n第一句", startMs: 900 }] },
    ]);
    const clips = tracks("原字幕");
    expect([...clips.keys()]).toEqual([record.videoId]);
    expect(clips.get(record.videoId)).toEqual([
      { kind: "subtitle", text: "开场\n第一句", startMs: 0 }, { kind: "subtitle", text: "原字幕", startMs: 22000 },
      { kind: "subtitle", text: "无时间", startMs: null }, { kind: "transcript", text: "开场\n第一句", startMs: 900 },
    ]);
    const stored = new Map<string, Float32Array>();
    const cache = { read: async (keys: string[]) => keys.map(k => stored.get(k) ?? null),
      save: async (rows: { hash: string; vector: Float32Array }[]) => rows.forEach(r => stored.set(r.hash, r.vector)), embed: vi.fn(async () => vector) };
    const run = (parts: typeof clips) => indexVideos(current, cache, new Map(), new AbortController().signal, () => {}, parts);
    await run(clips);
    expect(cache.embed).toHaveBeenCalledTimes(5);
    cache.embed.mockClear();
    await run(tracks("新字幕"));
    expect(cache.embed).toHaveBeenCalledExactlyOnceWith("新字幕");
  });

  it("按内容和关键词重排，每个作品只占一位，两种原文分别可筛选，保留精确时间", () => {
    const title = new Map([[other.videoId, Float32Array.of(0.72, 0.69)]]);
    const clips = videoClips(library, [
      { videoId: record.videoId, kind: "subtitle", lines: [{ text: "春天在果园疏花", startMs: 0 }] },
      { videoId: record.videoId, kind: "transcript", lines: [{ text: "果园疏花的过程", startMs: 3400 }] },
    ]);
    for (const clip of clips.get(record.videoId)!) clip.vector = Float32Array.of(0.70, 0.714);
    const dense = similarVideos(library, scoreVideos(library, title, vector, "果园疏花", clips));
    expect(dense.map(row => row.key)).toEqual([record.videoId, other.videoId]);
    expect(filterVideos(library, dense, "", "video").counts).toMatchObject({ transcript: 1, subtitle: 1 });
    const exact = findVideos(library, ["疏花"], [{ videoId: record.videoId, title: "", kind: "transcript", count: 1, matches: [{ quote: "疏花", startMs: 6000 }] }]);
    expect(mergeVideoMatches(exact, dense)[0]?.passages).toMatchObject([
      { kind: "transcript", matches: [{ quote: "疏花", startMs: 6000 }] },
      { kind: "subtitle", semantic: true, matches: [{ quote: "春天在果园疏花", startMs: 0 }] },
    ]);
  });

  it("只编码标题和未重复的话题，编号、地址与空查询直接走原搜索", () => {
    expect(videoDescription(record)).toBe("秋季果园 水果 丰收");
    expect(videoDescription({ ...record, title: "未命名视频", topics: [] })).toBe("");
    for (const q of ["", "###", "XYZ123abc", "zzzzzzzzzz", record.videoId, `复制 https://www.douyin.com/video/${record.videoId} 打开`, "https://v.douyin.com/AbC/", "https://example.org/"]) {
      expect(semanticQuery(videoQuery(q).terms)).toBe("");
    }
    expect(semanticQuery(videoQuery("收获 苹果").terms)).toBe("收获 苹果");
  });

  it("相似度过低时不补充，整片结果都难以区分时只列少量候选", () => {
    const records = Array.from({ length: 120 }, (_, i) => ({ ...record, videoId: String(10000000 + i), occurredAt: i === 119 ? "2026-09-10" : record.occurredAt }));
    const corpus = buildVideoLibrary({ watch_history: records, liked_videos: [], favorite_videos: [] }, []);
    const scores = (score: number) => new Map(records.map(row => [row.videoId, Float32Array.of(score, Math.sqrt(1 - score * score))]));
    expect(similarVideos(corpus, scoreVideos(corpus, scores(0.45), vector))).toHaveLength(0);
    const ranked = scoreVideos(corpus, scores(0.61), vector);
    expect(similarVideos(corpus, ranked)).toHaveLength(5);
    expect(similarVideos(corpus, ranked, "2026-09", "video")).toMatchObject([{ key: "10000119" }]);
  });

  it("相同描述只编码一次，重进后复用已存向量，文案变化后增量重建", async () => {
    const stored = new Map<string, Float32Array>();
    const cache = {
      read: async (hashes: string[]) => hashes.map(hash => stored.get(hash) ?? null),
      save: async (items: { hash: string; vector: Float32Array }[]) => items.forEach(item => stored.set(item.hash, item.vector)),
      embed: vi.fn(async () => vector),
    };
    const group = buildVideoLibrary({ watch_history: [record, { ...other, title: record.title }], liked_videos: [], favorite_videos: [] }, []);
    const signal = new AbortController().signal;
    const results: VideoVectors = new Map();
    await indexVideos(group, cache, results, signal, () => {});
    expect(cache.embed).toHaveBeenCalledTimes(1);
    expect(results.size).toBe(2);
    await indexVideos(library, cache, new Map(), signal, () => {});
    expect(cache.embed).toHaveBeenCalledTimes(2);
    expect([...stored.keys()]).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/), expect.stringMatching(/^[a-f0-9]{64}$/)]);
    const reloaded = new Map();
    await indexVideos(library, cache, reloaded, signal, () => {});
    expect(cache.embed).toHaveBeenCalledTimes(2);
    expect(reloaded).toEqual(results);
  });

  it("取消后不再写入正在计算的批次", async () => {
    const controller = new AbortController();
    const save = vi.fn();
    const call = indexVideos(library, { read: async () => [], embed: async () => { controller.abort(); return vector; }, save }, new Map(), controller.signal, () => {});
    await expect(call).rejects.toMatchObject({ name: "AbortError" });
    expect(save).not.toHaveBeenCalled();
  });

  it("按相似度推荐当前库的作品，保留真实来源及时间，精确结果顺序和原文不被覆盖", () => {
    const candidates = similarVideos(library, scoreVideos(library, new Map([[other.videoId, Float32Array.of(0.92, 0.39)], [record.videoId, vector], ["foreign", vector]]), vector));
    expect(candidates.map(r => r.key)).toEqual([record.videoId, other.videoId]);
    expect(filterVideos(library, candidates, "2026-10", "video").counts).toMatchObject({ watch_history: 2, liked_videos: 1, transcript: 0 });
    const original = findVideos(library, ["手表"], [{ videoId: other.videoId, title: other.title, kind: "transcript", count: 1, matches: [{ quote: "手表坏了", startMs: 2000 }] }]);
    const combined = mergeVideoMatches(original, candidates);
    expect(combined.map(r => r.key)).toEqual([other.videoId, record.videoId]);
    expect(combined[0]).toBe(original[0]);
    expect(combined[1]).toMatchObject({ semantic: true, watchedAt: record.occurredAt, passages: [], details: [] });
    expect(scoreVideos(library, new Map([[record.videoId, Float32Array.of(0, 1)]]), vector)).toEqual([]);
  });
});
