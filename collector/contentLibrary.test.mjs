import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { ContentLibraryStore, contentKey, normalizeContentLibrarySnapshot } from "./contentLibrary.mjs";

async function directory() {
  return mkdtemp(path.join(tmpdir(), "content-library-"));
}

const douyin = {
  platform: "douyin", contentId: "100", contentType: "video", title: "运镜教程", body: "手机运镜和布光技巧", url: "https://www.douyin.com/video/100",
  accountId: "dy-main", accountName: "主号", signals: ["watched", "favorited"],
};

describe("contentKey and snapshot normalization", () => {
  it("keeps safe historical storage keys and rejects malformed or mismatched entries", () => {
    expect(contentKey("douyin", "100")).toBe("douyin:100");
    expect(contentKey("other", "100")).toBeNull();
    const snapshot = normalizeContentLibrarySnapshot({ entries: {
      "douyin:100": douyin,
      "archived-source:101": { platform: "archived-source", contentId: "101", title: "笔记" },
      "../../bad:101": { platform: "../../bad", contentId: "101", title: "坏" },
      "another-source:101": { platform: "archived-source", contentId: "101", title: "编号不符" },
      "bad": { platform: "douyin", contentId: "../bad", title: "坏" },
    } });
    expect(Object.keys(snapshot.entries)).toEqual(["douyin:100", "archived-source:101"]);
    expect(snapshot.entries["douyin:100"].sourceAccounts[0].signals).toEqual(["watched", "favorited"]);
  });
});

describe("ContentLibraryStore", () => {
  it("keeps paging scoped to the current account, watch order and topic after edits", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.upsertMany([
        { ...douyin, watchedAt: "2026-04-01" },
        { ...douyin, contentId: "101", watchedAt: "2026-04-02" },
        { ...douyin, accountId: "alt", watchedAt: "2026-04-03" },
      ]);
      const filter = { signal: "watched", accountId: "dy-main", limit: 1 };
      expect((await store.read(filter)).items[0].contentId).toBe("101");
      expect((await store.read({ ...filter, offset: 1, includeText: true })).items[0])
        .toMatchObject({ contentId: "100", body: douyin.body, watchedAt: "2026-04-01T00:00:00.000Z" });
      expect((await store.read({ ...filter, accountId: "alt" })).items[0].contentId).toBe("100");
      expect((await store.read(filter)).total).toBe(2);
      await store.recordSeen(douyin, { now: "2026-04-04T00:00:00.000Z" });
      expect((await store.read(filter)).items[0].contentId).toBe("100");
      const topic = await store.createTopic({ name: "镜头", items: ["douyin:100", "douyin:101"] });
      const scoped = { ...filter, topicId: topic.id };
      expect((await store.read(scoped)).total).toBe(2);
      await store.removeFromTopic(topic.id, "douyin:100");
      expect((await store.read(scoped)).items.map(item => item.contentId)).toEqual(["101"]);
      await store.detachAccount("dy-main", { deleteOrphans: true });
      expect((await store.read(scoped)).total).toBe(0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("reads new on-disk notes without mixing accounts or retaining them in ordinary pages", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      const analysis = path.join(root, "analysis");
      store.registerAccountDirectory("dy-main", analysis);
      const rows = [douyin, { ...douyin, contentId: "101" }];
      await store.upsertMany([...rows, ...rows.map(item => ({ ...item, accountId: "alt" }))]);
      expect((await store.read()).total).toBe(2);
      expect((await store.search("折射")).total).toBe(0);
      const results = path.join(analysis, "101", "results");
      await mkdir(results, { recursive: true });
      await writeFile(path.join(results, "transcript.json"), JSON.stringify({
        kind: "transcript", key: "t", entries: [{ startMs: 0, text: "光线折射" }],
      }));
      expect((await store.search("折射")).items.map(item => item.contentId)).toEqual(["101"]);
      await writeFile(path.join(results, "transcript.json"), JSON.stringify({
        kind: "transcript", key: "t", entries: [{ startMs: 0, text: "镜面反射" }],
      }));
      expect((await store.search("折射")).total).toBe(0);
      expect((await store.search("反射")).items.map(item => item.contentId)).toEqual(["101"]);
      expect((await store.read({ includeText: true })).items.every(item => !item.materials.length)).toBe(true);
      expect((await store.search("反射", { accountId: "alt" })).total).toBe(0);
      expect((await store.questionSources({ query: "反射", accountId: "dy-main" }))[0].quote).toContain("镜面反射");
      await rm(path.join(results, "transcript.json"));
      expect((await store.search("反射")).total).toBe(0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("preserves watch order and full-word matches across searches and title edits", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      const filter = { signal: "watched" };
      const ids = async query => (await store.read({ ...filter, query })).items.map(item => item.contentId);
      await store.upsertMany([
        { ...douyin, title: "布光", watchedAt: "2026-04-01" },
        { ...douyin, contentId: "101", title: "ＣＡＭＥＲＡ", watchedAt: "2026-04-02" },
        { ...douyin, contentId: "102", title: "光圈", body: null, watchedAt: "2026-04-03" },
      ]);
      expect(await ids("布光")).toEqual(["101", "100"]);
      expect(await ids("")).toEqual(["102", "101", "100"]);
      expect(await ids("布光")).toEqual(["101", "100"]);
      expect(await ids("camera")).toEqual(["101"]);
      expect(await ids("光")).toEqual(["102", "101", "100"]);
      await store.upsert({ ...douyin, contentId: "101", title: "换镜头" });
      expect(await ids("camera")).toEqual([]);
      expect(await ids("镜头")).toEqual(["101"]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("pages watched works by the watch event even when favorites arrived later or progress was absent", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      const item = { ...douyin, signals: ["favorited"], lastSeenAt: "2026-11-29" };
      await store.upsert(item);
      await store.upsert({ ...item, contentId: "favorite-only" });
      await store.upsert({ ...item, signals: ["watched"], watchedAt: "2026-09-02" });
      await store.upsert({ ...item, contentId: "newer", signals: ["watched"], watchedAt: "2026-10-05" });
      const first = await store.read({ signal: "watched", limit: 1 });
      expect(first.total).toBe(2);
      expect(first.items[0].contentId).toBe("newer");
      expect((await store.read({ signal: "watched", offset: 1 })).items[0]).toMatchObject({
        contentId: item.contentId, watchedAt: "2026-09-02T00:00:00.000Z",
      });
      expect((await store.read({ signal: "favorited" })).items.map(entry => entry.contentId)).toContain("favorite-only");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("merges the same platform item while keeping account relationships", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.upsert(douyin);
      await store.upsert({ ...douyin, accountId: "dy-alt", accountName: "副号", signals: ["liked"], body: null });
      const item = await store.get("douyin:100");
      expect(item.sourceAccounts.map((account) => account.accountId)).toEqual(["dy-alt", "dy-main"]);
      expect(item.sourceAccounts.find((account) => account.accountId === "dy-main").signals).toEqual(["watched", "favorited"]);
      expect(item.sourceAccounts.find((account) => account.accountId === "dy-alt").signals).toEqual(["liked"]);
      expect(item.body).toContain("运镜");
      expect((await store.read({ accountId: "dy-alt" })).items).toHaveLength(1);
      expect((await store.read({ signal: "favorited" })).items).toHaveLength(1);
      const scoped = await store.read({ accountId: "dy-alt", includeText: true });
      expect(scoped.items[0].sourceAccounts).toEqual([expect.objectContaining({ accountId: "dy-alt" })]);
      expect((await store.get("douyin:100", { accountId: "dy-alt" })).sourceAccounts).toEqual([expect.objectContaining({ accountId: "dy-alt" })]);
      expect(await store.get("douyin:100", { accountId: "missing" })).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("retains card metadata and keeps watch progress with the account that watched", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      const record = { videoId: "100", title: "图文作品", mediaType: "image", coverUrl: "https://example.com/photo.jpg",
        durationSeconds: 167, occurredAt: "2026-01-02", watchProgress: { percent: 75 } };
      await store.rebuildFromSnapshots([
        { platform: "douyin", accountId: "a", records: { watch_history: [record], favorite_videos: [{ videoId: "100" }] } },
        { platform: "douyin", accountId: "b", records: { liked_videos: [record] } },
      ]);
      const reopened = new ContentLibraryStore(root);
      const [a] = (await reopened.read({ accountId: "a" })).items;
      expect(a).toMatchObject({ coverUrl: record.coverUrl, durationSeconds: 167, mediaType: "image", sourceAccounts: [{ watchPercent: 75 }] });
      expect((await reopened.read({ accountId: "b" })).items[0].sourceAccounts[0].watchPercent).toBeNull();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("records Bilibili and Kuaishou watch timelines per account, survives rebuild, and recovers", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.recordSeen({ platform: "bilibili", accountId: "bili-a", contentId: "BV1WATCHAAA", title: "B站视频", url: "https://www.bilibili.com/video/BV1WATCHAAA", positionSeconds: 6, durationSeconds: 60 }, { now: "2026-11-29T10:00:00Z" });
      await store.upsert({ platform: "bilibili", accountId: "bili-a", contentId: "BVofficial", signals: ["watched"],
        watchedAt: "2026-11-20T10:00:00Z" });
      await store.recordSeen({ platform: "bilibili", accountId: "bili-a", contentId: "BV1WATCHAAA", positionSeconds: 45, durationSeconds: 60 }, { now: "2026-11-29T10:03:00Z" });
      await store.recordSeen({ platform: "bilibili", accountId: "bili-b", contentId: "BV1WATCHAAA", positionSeconds: 12, durationSeconds: 60 }, { now: "2026-11-29T10:02:00Z" });
      await store.upsert({ platform: "bilibili", contentId: "BV1WATCHAAA", stats: { diggCount: 30, commentCount: 8, collectCount: 9, shareCount: 4 } });
      await store.upsert({ platform: "bilibili", contentId: "BV1WATCHAAA", stats: { diggCount: 31, commentCount: null, collectCount: 0 } });
      await store.recordSeen({ platform: "kuaishou", accountId: "ks-a", contentId: "3xwatch-local", title: "快手视频", url: "https://www.kuaishou.com/short-video/3xwatch-local", positionSeconds: 12, durationSeconds: 48 }, { now: "2026-11-29T10:01:00Z" });

      const biliA = await store.get("bilibili:BV1WATCHAAA", { accountId: "bili-a" });
      expect(biliA.stats).toEqual({ diggCount: 31, commentCount: 8, collectCount: 0, shareCount: 4 });
      const biliB = await store.get("bilibili:BV1WATCHAAA", { accountId: "bili-b" });
      expect(biliA.sourceAccounts[0]).toMatchObject({ accountId: "bili-a", signals: ["watched"], watchPercent: 75, watchedAt: "2026-11-29T10:03:00.000Z" });
      expect(biliB.sourceAccounts[0]).toMatchObject({ accountId: "bili-b", signals: ["watched"], watchPercent: 20, watchedAt: "2026-11-29T10:02:00.000Z" });
      expect((await store.read({ signal: "watched", accountId: "bili-a" })).items[0].watchedAt).toBe("2026-11-29T10:03:00.000Z");

      await store.rebuildFromSnapshots([
        { platform: "bilibili", accountId: "bili-a", records: { history: [], favorites: [] } },
        { platform: "kuaishou", accountId: "ks-a", records: { history: [], favorites: [] } },
      ]);
      expect((await store.get("bilibili:BV1WATCHAAA", { accountId: "bili-a" })).sourceAccounts[0].watchPercent).toBe(75);
      expect((await store.read({ platform: "bilibili", accountId: "bili-a", signal: "watched" })).items.map(x => x.contentId)).not.toContain("BVofficial");
      expect((await store.get("kuaishou:3xwatch-local", { accountId: "ks-a" })).sourceAccounts[0].watchPercent).toBe(25);

      await rm(path.join(root, "content-library.json"));
      const recovered = new ContentLibraryStore(root);
      expect((await recovered.get("bilibili:BV1WATCHAAA", { accountId: "bili-a" })).sourceAccounts[0].watchedAt).toBe("2026-11-29T10:03:00.000Z");
      expect((await recovered.get("kuaishou:3xwatch-local", { accountId: "ks-a" })).sourceAccounts[0].watchPercent).toBe(25);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("supports mixed-platform topics and removes only a detached account", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.upsertMany([douyin, {
        platform: "kuaishou", contentId: "note-1", contentType: "note", title: "布光笔记", body: "柔光和侧光", url: "https://example.test/note-1", accountId: "ks-main", signals: ["saved"],
      }]);
      const topic = await store.createTopic({ name: "拍摄参考" });
      await store.addToTopic(topic.id, "douyin:100");
      await store.addToTopic(topic.id, "kuaishou:note-1");
      expect(new Set((await store.read({ topicId: topic.id })).items.map((item) => item.platform))).toEqual(new Set(["kuaishou", "douyin"]));
      expect((await store.accountImpact("dy-main")).topicCount).toBe(1);
      const result = await store.detachAccount("dy-main");
      expect(result.removed).toEqual([]);
      expect((await store.get("douyin:100")).sourceAccounts).toEqual([]);
      expect((await store.get("kuaishou:note-1")).sourceAccounts[0].accountId).toBe("ks-main");
      expect((await store.listTopics())[0].items).toEqual(["douyin:100", "kuaishou:note-1"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns scoped question sources with stable citations and a fenced prompt", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.upsert(douyin);
      const sources = await store.questionSources({ query: "布光", scope: "item", key: "douyin:100" });
      expect(sources[0].citation).toBe("C1");
      expect(sources[0].entryKey).toBe("douyin:100");
      expect(sources[0].quote).toContain("布光");
      expect(store.buildQuestionPrompt("怎么布光？", sources)).toContain("[C1]");
      expect((await store.questionSources({ query: "总结一下", scope: "item", key: "douyin:100" })).map(source => source.entryKey)).toEqual(["douyin:100"]);
      const topic = await store.createTopic({ name: "另一个范围" });
      expect(await store.questionSources({ query: "布光", scope: "item", key: "douyin:100", topicId: topic.id })).toEqual([]);
      expect(await store.questionSources({ query: "布光", scope: "item", key: "douyin:100", accountId: "missing" })).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("can detach and delete orphaned entries and topic references", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.upsert({ ...douyin, accountId: "dy-only" });
      const topic = await store.createTopic({ name: "临时" });
      await store.addToTopic(topic.id, "douyin:100");
      const result = await store.detachAccount("dy-only", { deleteOrphans: true });
      expect(result.removed).toEqual(["douyin:100"]);
      expect(await store.get("douyin:100")).toBeNull();
      expect((await store.listTopics())[0].items).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rebuilds from account records without removing topics or manual items", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.manualSave({ platform: "bilibili", contentId: "manual-1", title: "手动保存", url: "https://www.bilibili.com/video/BVmanual" });
      const topic = await store.createTopic({ name: "长期专题" });
      await store.addToTopic(topic.id, "bilibili:manual-1");
      const snapshot = { records: {
        watch_history: [{ videoId: "100", title: "运镜教程", url: "https://www.douyin.com/video/100", occurredAt: "2026-01-01" }],
        liked_videos: [], favorite_videos: [],
      } };
      const first = await store.rebuildFromSnapshots([{ platform: "douyin", accountId: "dy-main", accountName: "主号", records: snapshot }]);
      expect(first.added).toBe(1);
      expect((await store.get("douyin:100")).sourceAccounts[0].accountId).toBe("dy-main");
      const second = await store.rebuildFromSnapshots([{ platform: "douyin", accountId: "dy-main", accountName: "主号", records: { watch_history: [], liked_videos: [], favorite_videos: [] } }]);
      expect(second.detached).toBe(1);
      expect(await store.get("douyin:100")).toBeNull();
      expect(await store.get("bilibili:manual-1")).not.toBeNull();
      expect((await store.listTopics())[0].items).toEqual(["bilibili:manual-1"]);

      const image = { photoId: "note-1", title: "布光笔记", mediaType: "image", url: "https://example.test/note-1" };
      await store.rebuildFromSnapshots([{ platform: "kuaishou", accountId: "ks-main", records: { lists: {
        favorites: { items: [image] },
        likes: { records: [image] },
      } } }]);
      expect(new Set((await store.get("kuaishou:note-1")).sourceAccounts[0].signals)).toEqual(new Set(["liked", "favorited"]));
      expect((await store.get("kuaishou:note-1")).mediaType).toBe("image");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("loads existing Douyin analysis with the shared document parser", async () => {
    const root = await directory();
    try {
      const analysis = path.join(root, "video-analysis");
      await mkdir(path.join(analysis, "100", "results"), { recursive: true });
      await writeFile(path.join(analysis, "100", "results", "notes-demo.json"), JSON.stringify({
        kind: "notes", key: "notes-demo", createdAt: "2026-01-01T00:00:00.000Z", article: { title: "布光笔记", overview: "先用柔光", summary: "再调角度" }, entries: [{ title: "步骤", text: "从侧面补光" }],
      }));
      const store = new ContentLibraryStore(root);
      store.registerAccountDirectory("dy-main", analysis);
      await store.upsert(douyin);
      const sources = await store.questionSources({ query: "侧面补光", accountId: "dy-main" });
      expect(sources).toHaveLength(1);
      expect(sources[0].quote).toContain("侧面补光");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("indexes an analysis result even when the platform sync record is absent", async () => {
    const root = await directory();
    try {
      const analysis = path.join(root, "account-analysis");
      await mkdir(path.join(analysis, "100", "results"), { recursive: true });
      await writeFile(path.join(analysis, "100", "results", "transcript-demo.json"), JSON.stringify({
        kind: "transcript", key: "transcript-demo", createdAt: "2026-01-01T00:00:00.000Z", entries: [{ startMs: 0, text: "没有同步记录也要能检索到这段逐字稿" }],
      }));
      const store = new ContentLibraryStore(root);
      const result = await store.rebuildFromSnapshots([{ platform: "douyin", accountId: "dy-main", accountName: "主号", records: { watch_history: [], liked_videos: [], favorite_videos: [] }, analysisDirectory: analysis }]);
      expect(result.added).toBe(1);
      const item = await store.get("douyin:100", { accountId: "dy-main" });
      expect(item.sourceAccounts[0].accountId).toBe("dy-main");
      expect(item.materials[0].text).toContain("没有同步记录");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps account-local analysis out of another account projection", async () => {
    const root = await directory();
    try {
      const analysis = path.join(root, "account-a-analysis");
      await mkdir(path.join(analysis, "100", "results"), { recursive: true });
      await writeFile(path.join(analysis, "100", "results", "notes-private.json"), JSON.stringify({
        kind: "notes", key: "notes-private", article: { title: "账号 A 私密笔记", overview: "账号 A 私密材料", summary: "仅供 A 使用" }, entries: [],
      }));
      const store = new ContentLibraryStore(root);
      await store.rebuildFromSnapshots([
        { platform: "douyin", accountId: "dy-a", records: { watch_history: [], liked_videos: [], favorite_videos: [] }, analysisDirectory: analysis },
        { platform: "douyin", accountId: "dy-b", records: { watch_history: [{ videoId: "100", title: "同一视频", url: "https://www.douyin.com/video/100" }], liked_videos: [], favorite_videos: [] } },
      ]);
      expect((await store.get("douyin:100", { accountId: "dy-a" })).materials[0].text).toContain("账号 A 私密材料");
      expect((await store.get("douyin:100", { accountId: "dy-b" })).materials).toEqual([]);
      expect((await store.search("私密材料", { accountId: "dy-a" })).items[0].materials[0].text).toContain("账号 A 私密材料");
      expect((await store.search("私密材料", { accountId: "dy-b" })).items).toEqual([]);
      expect(await store.questionSources({ query: "私密材料", accountId: "dy-b" })).toEqual([]);
      expect((await store.questionSources({ query: "私密材料", accountId: "dy-a" }))[0].quote).toContain("账号 A 私密材料");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("removes a deleted account's manual relation without removing another account's source", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.manualSave({ platform: "douyin", accountId: "dy-a", contentId: "100", title: "共同内容", url: "https://www.douyin.com/video/100" });
      await store.upsert({ platform: "douyin", accountId: "dy-b", contentId: "100", title: "共同内容", url: "https://www.douyin.com/video/100", signals: ["watched"] });
      await store.detachAccount("dy-a", { platform: "douyin", deleteOrphans: true });
      const item = await store.get("douyin:100");
      expect(item.sourceAccounts).toEqual([expect.objectContaining({ accountId: "dy-b", signals: ["watched"] })]);
      expect(item.savedAt).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("repairs Bilibili refresh dates and orders mixed platforms by actual activity", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      const accountId = "default";
      const unknown = { bvid: "BV1ABCDEFGHI", publishedAt: "2026-11-29T02:00:00Z" };
      const both = { bvid: "BV2ABCDEFGHI", favoritedAt: "2026-11-22T01:00:00Z", watchedAt: "2026-11-26T01:00:00Z" };
      await store.upsert({ platform: "bilibili", accountId, contentId: unknown.bvid, signals: ["favorited"], lastSeenAt: "2026-11-29T03:00:00Z" });
      const snapshots = [
        { platform: "bilibili", accountId, updatedAt: "2026-11-30T00:00:00Z", records: { favorites: [unknown, both], history: [both] } },
        { platform: "douyin", accountId, records: { watch_history: [{ videoId: "100", occurredAt: "2026-11-25T01:00:00Z" }] } },
      ];
      for (const revision of ["2026-11-30", "2026-12-01"]) {
        await store.rebuildFromSnapshots([{ ...snapshots[0], updatedAt: revision }, snapshots[1]]);
        const { items } = await store.read();
        expect(items.map(item => item.contentId)).toEqual([both.bvid, "100", unknown.bvid]);
        expect(items[0].lastSeenAt).toBe("2026-11-26T01:00:00.000Z");
        expect(items[2].lastSeenAt).toBe("1970-01-01T00:00:00.000Z");
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("keeps rebuild ordering stable and treats saved/manual as the same filter", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      const snapshot = { records: {
        watch_history: [
          { videoId: "b", title: "B", url: "https://www.douyin.com/video/b" },
          { videoId: "a", title: "A", url: "https://www.douyin.com/video/a" },
        ], liked_videos: [], favorite_videos: [],
      } };
      await store.rebuildFromSnapshots([{ platform: "douyin", accountId: "dy-main", records: snapshot }]);
      const first = (await store.read({ limit: 10 })).items.map(item => item.key);
      await store.rebuildFromSnapshots([{ platform: "douyin", accountId: "dy-main", records: snapshot }]);
      expect((await store.read({ limit: 10 })).items.map(item => item.key)).toEqual(first);
      await store.manualSave({ platform: "kuaishou", accountId: "ks-main", contentId: "note-saved", title: "保存", url: "https://example.test/note-saved" });
      expect((await store.read({ signal: "saved" })).items.map(item => item.key)).toContain("kuaishou:note-saved");
      expect((await store.read({ signal: "manual" })).items.map(item => item.key)).toContain("kuaishou:note-saved");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps a broken file recoverable and writes valid JSON atomically", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.upsert(douyin);
      const raw = await readFile(path.join(root, "content-library.json"), "utf8");
      expect(JSON.parse(raw).entries["douyin:100"].platform).toBe("douyin");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("recovers topics and manual saves from metadata when the derived index is deleted", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      const historical = { platform: "archived-source", contentId: "note-1", contentType: "note", title: "本地保存", body: "历史正文",
        url: "https://example.test/note-1", savedAt: "2026-10-01", sourceAccounts: [{ accountId: "old", accountName: "原账号", signals: ["saved", "manual"] }] };
      const key = "archived-source:note-1";
      const indexedOnlyKey = "archived-source:note-2";
      await writeFile(store.filePath, JSON.stringify({ entries: { [indexedOnlyKey]: {
        platform: historical.platform, contentId: "note-2", title: "已在索引中的资料",
      } } }));
      const metadata = { revision: 1, manualEntries: { [key]: historical },
        topics: [{ id: "recovered", name: "可恢复专题", items: [{ platform: historical.platform, contentId: historical.contentId }] }] };
      await writeFile(store.metaFilePath, JSON.stringify(metadata));

      await expect(store.manualSave({ ...historical, contentId: "new" })).rejects.toMatchObject({ code: "invalid_content" });
      await store.rebuildFromSnapshots([{ platform: "douyin", accountId: "dy-main", records: {} },
        { platform: historical.platform, accountId: "old", records: { saved: [{ contentId: "new" }] } }]);
      expect(await store.get("archived-source:new")).toBeNull();
      expect(await store.get(indexedOnlyKey)).toMatchObject({ title: "已在索引中的资料" });
      await rm(path.join(root, "content-library.json"));

      const recovered = new ContentLibraryStore(root);
      expect(await recovered.get(key)).toMatchObject({ platform: historical.platform, key, title: "本地保存", body: "历史正文",
        url: historical.url, sourceAccounts: [{ accountId: "old", accountName: "原账号" }] });
      expect((await recovered.listTopics())[0].items).toEqual([key]);
      expect((await recovered.search("历史正文")).items.map(item => item.key)).toContain(key);
      await recovered.deleteTopic("recovered");
      await rm(path.join(root, "content-library.json"));
      expect(await new ContentLibraryStore(root).listTopics()).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("recovers a topic-only entry even after its platform relation disappears", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.rebuildFromSnapshots([{ platform: "douyin", accountId: "dy-main", records: { watch_history: [{ videoId: "100", title: "专题视频", url: "https://www.douyin.com/video/100" }], liked_videos: [], favorite_videos: [] } }]);
      const topic = await store.createTopic({ name: "保留条目" });
      await store.addToTopic(topic.id, "douyin:100");
      await rm(path.join(root, "content-library.json"));
      const recovered = new ContentLibraryStore(root);
      expect((await recovered.get("douyin:100")).title).toBe("专题视频");
      await recovered.rebuildFromSnapshots([{ platform: "douyin", accountId: "dy-main", records: { watch_history: [], liked_videos: [], favorite_videos: [] } }]);
      expect(await recovered.get("douyin:100")).not.toBeNull();
      expect((await recovered.listTopics())[0].items).toEqual(["douyin:100"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not resurrect deleted entries or topics on restart when recovery file replacement fails after primary commit", async () => {
    const root = await directory();
    try {
      const store = new ContentLibraryStore(root);
      await store.manualSave({ platform: "kuaishou", accountId: "ks-only", contentId: "note-1", title: "私密保存", url: "https://example.test/note-1" });
      const topic = await store.createTopic({ name: "临时专题" });
      await store.addToTopic(topic.id, "kuaishou:note-1");

      const originalCommit = store.commitFile.bind(store);
      let metaFailed = false;
      vi.spyOn(store, "commitFile").mockImplementation(async (temporaryPath, targetPath) => {
        if (targetPath === store.metaFilePath && !metaFailed) {
          metaFailed = true;
          throw new Error("simulated_meta_write_failure");
        }
        return originalCommit(temporaryPath, targetPath);
      });

      await expect(store.detachAccount("ks-only", { platform: "kuaishou", deleteOrphans: true }))
        .rejects.toThrow("simulated_meta_write_failure");

      const mainOnDisk = JSON.parse(await readFile(store.filePath, "utf8"));
      const metaOnDisk = JSON.parse(await readFile(store.metaFilePath, "utf8"));
      expect(mainOnDisk.entries["kuaishou:note-1"]).toBeUndefined();
      expect(metaOnDisk.recoveryEntries["kuaishou:note-1"]).toBeDefined();
      expect(mainOnDisk.revision).toBeGreaterThan(metaOnDisk.revision);

      // A fresh instance after restart must trust the newer primary commit and
      // never restore the deleted item or topic membership from the stale meta file.
      const restarted = new ContentLibraryStore(root);
      expect(await restarted.get("kuaishou:note-1")).toBeNull();
      expect((await restarted.listTopics())[0].items).toEqual([]);

      // Topic deletion interrupted before meta replacement must also stay deleted on restart.
      const topicCommit = restarted.commitFile.bind(restarted);
      vi.spyOn(restarted, "commitFile").mockImplementation(async (temporaryPath, targetPath) => {
        if (targetPath === restarted.metaFilePath) throw new Error("simulated_topic_meta_failure");
        return topicCommit(temporaryPath, targetPath);
      });
      await expect(restarted.deleteTopic(topic.id)).rejects.toThrow("simulated_topic_meta_failure");
      expect(await new ContentLibraryStore(root).listTopics()).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

