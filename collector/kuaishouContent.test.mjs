import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KuaishouError } from "./kuaishouApi.mjs";
import { fakeProfileBrowser } from "./fixtures/kuaishouProfileBrowser.mjs";
import {
  exportKuaishouRecords,
  extractKuaishouMedia,
  mergeKuaishouSnapshot,
  normalizeKuaishouSnapshot,
  readKuaishouComments,
  readKuaishouDetail,
  readKuaishouFeed,
  readKuaishouProfile,
  searchKuaishou,
} from "./kuaishouContent.mjs";

const tempDirs = [];
async function makeTempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "ks-content-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

const SAMPLE_FEED = {
  author: { id: "3xauthor1", name: "阿手", headerUrl: "http://tx2.a.kwimgs.com/avatar.jpg" },
  photo: {
    id: "3xphoto001",
    caption: "快手测试作品 #科技",
    duration: 45_000,
    likeCount: "1.2万",
    realLikeCount: 12345,
    viewCount: "5.6万",
    commentCount: 88,
    coverUrl: "https://tx2.a.kwimgs.com/cover.jpg",
    photoUrl: "https://v2.kwaicdn.com/default.mp4",
    timestamp: 1_760_000_000_000,
    manifest: {
      adaptationSet: [{
        representation: [
          { id: "720", qualityType: "HD", qualityLabel: "720P", height: 720, width: 1280, avgBitrate: 1200, codecs: "avc1", url: "https://v2.kwaicdn.com/720.mp4" },
          { id: "1080", qualityType: "FHD", qualityLabel: "1080P", height: 1080, width: 1920, avgBitrate: 2800, codecs: "avc1", url: "https://v2.kwaicdn.com/1080.mp4" },
        ],
      }],
    },
  },
  tags: [{ name: "科技" }],
};

it("retains the account's explicit like time through snapshot refreshes until the like is removed", () => {
  const likes = [{ ...SAMPLE_FEED, likeTime: 1774440000 }];
  const favorites = [SAMPLE_FEED];
  const sync = (prev, videos) => mergeKuaishouSnapshot(prev, {
    syncedLists: { likes: videos, favorites }, replacedSources: ["likes", "favorites"],
  }).snapshot;
  let snapshot = normalizeKuaishouSnapshot(sync(null, likes));
  const time = new Date(1774440000000).toISOString();
  expect(snapshot.items[0].likedAt).toBe(time);
  expect(snapshot.items[0].published_at).not.toBe(time);
  snapshot = sync(snapshot, favorites);
  expect(snapshot.items[0].likedAt).toBe(time);
  snapshot = sync(snapshot, []);
  expect(snapshot.items[0].likedAt).toBeNull();
  expect(sync(snapshot, favorites).items[0].likedAt).toBeNull();
});

describe("kuaishouContent", () => {
  it("extracts multi-quality video URLs and atlas image URLs", () => {
    const videoMedia = extractKuaishouMedia(SAMPLE_FEED.photo);
    expect(videoMedia.isAtlas).toBe(false);
    expect(videoMedia.playUrl).toBe("https://v2.kwaicdn.com/1080.mp4");
    expect(videoMedia.qualities.map((q) => q.height)).toEqual([1080, 720, 0]);

    const atlasMedia = extractKuaishouMedia({
      ext_params: { atlas: { cdn: ["tx2.a.kwimgs.com"], list: ["/img/1.jpg", "/img/2.jpg"] } },
    });
    expect(atlasMedia.isAtlas).toBe(true);
    expect(atlasMedia.images).toEqual([
      "https://tx2.a.kwimgs.com/img/1.jpg",
      "https://tx2.a.kwimgs.com/img/2.jpg",
    ]);
  });

  it("reads feed, search, detail, profile, and comments with REST->GraphQL fallback", async () => {
    const api = {
      session: { uid: "3xme", nickname: "我" },
      cookie: () => "3xme",
      signer: null,
      resolveVideoId: async () => ({ type: "photo", photoId: "3xphoto001", url: "https://www.kuaishou.com/short-video/3xphoto001" }),
      graphql: async (op, vars) => {
        if (op === "brilliantTypeDataQuery") return { brilliantTypeData: { pcursor: "c2", feeds: [SAMPLE_FEED] } };
        if (op === "visionSearchPhoto") return { visionSearchPhoto: { pcursor: "no_more", searchSessionId: "s1", feeds: [SAMPLE_FEED] } };
        if (op === "visionVideoDetail") return { visionVideoDetail: { ...SAMPLE_FEED, commentLimit: { canAddComment: true } } };
        if (op === "visionProfile") {
          return {
            visionProfile: {
              userProfile: {
                ownerCount: { fan: "2.5万", follow: 12, photo_public: 34 },
                profile: { user_id: vars.userId, user_name: "阿手", headurl: "https://tx2.a.kwimgs.com/avatar.jpg", user_text: "简介" },
                isFollowing: true,
              },
            },
          };
        }
        if (op === "visionProfilePhotoList") return { visionProfilePhotoList: { pcursor: "no_more", feeds: [SAMPLE_FEED] } };
        if (op === "commentListQuery") {
          return {
            visionCommentList: {
              commentCount: 1,
              pcursor: "no_more",
              rootComments: [{ commentId: "c100", authorName: "路人甲", content: "GraphQL 评论", realLikedCount: 9, subCommentCount: 1 }],
            },
          };
        }
        if (op === "visionSubCommentList") {
          return {
            visionSubCommentList: {
              pcursor: "no_more",
              subComments: [{ commentId: "r200", authorName: "作者", content: "谢谢支持", replyToUserName: "路人甲", realLikedCount: 2 }],
            },
          };
        }
        throw new Error(`unexpected op ${op}`);
      },
      restV2: async (pathname) => {
        if (pathname === "/rest/v/photo/comment/list") {
          throw new KuaishouError("platform_rejected", "fallback test");
        }
        if (pathname === "/rest/v/photo/comment/sublist") {
          return {
            result: 1,
            pcursorV2: "no_more",
            subCommentsV2: [{ comment_id: 901, author_name: "楼中楼", content: "REST V2 回复", realLikedCount: 5 }],
          };
        }
        throw new Error(`unexpected rest ${pathname}`);
      },
    };

    const feed = await readKuaishouFeed(api, { hotChannelId: "00" });
    expect(feed.has_more).toBe(true);
    expect(feed.videos[0]?.photo_id).toBe("3xphoto001");

    const searched = await searchKuaishou(api, { keyword: "科技" });
    expect(searched.search_session_id).toBe("s1");
    expect(searched.has_more).toBe(false);

    const detail = await readKuaishouDetail(api, { url: "3xphoto001" });
    expect(detail.qualities[0]?.url).toBe("https://v2.kwaicdn.com/1080.mp4");

    const profile = await readKuaishouProfile(api, { url: "3xauthor1" });
    expect(profile.profile?.followers).toBe(25_000);
    expect(profile.videos).toHaveLength(1);

    const rootComments = await readKuaishouComments(api, { url: "3xphoto001" });
    expect(rootComments.comments[0]?.content).toBe("GraphQL 评论");

    const subComments = await readKuaishouComments(api, { url: "3xphoto001", rootCommentId: "100" });
    expect(subComments.comments[0]?.content).toBe("REST V2 回复");
  });
});

const feedOf = (id) => ({ ...SAMPLE_FEED, photo: { ...SAMPLE_FEED.photo, id, caption: id } });
const pageOf = (ids, pcursor = "no_more") => ({ result: 1, pcursor, feeds: ids.map(feedOf) });
const fakeApi = (likes) => {
  const pages = likes ? [...likes] : null;
  return {
    session: { uid: "100", eid: "3xme", nickname: "小明", userAgent: "UA", cookies: [] }, cookie: () => "100",
    graphql: async (operation) => {
      if (operation !== "visionProfileLikePhotoList" || !pages) throw new KuaishouError("schema_changed", "列表不可用", 502);
      const page = pages.shift();
      if (page instanceof Error) throw page;
      return { visionProfileLikePhotoList: page };
    },
  };
};
const idsOf = (snapshot, source) => snapshot.items.filter((item) => item.sources.includes(source)).map((item) => item.photo_id).sort();

describe("exportKuaishouRecords", () => {
  it("按游标跨过中间空页，缺游标时保留旧记录，换号拒绝合并", async () => {
    const dataDirectory = await makeTempDir();
    const options = { dataDirectory, pace: 0, lists: ["likes"], writeExportFile: false };
    const full = await exportKuaishouRecords(fakeApi([pageOf(["a"], "p2"), pageOf([], "p3"), pageOf(["c"])]), options);
    expect(idsOf(full.snapshot, "likes")).toEqual(["a", "c"]);
    const broken = await exportKuaishouRecords(fakeApi([{ ...pageOf(["d"]), pcursor: undefined }]), options);
    expect(broken.snapshot.complete.likes).toBe(false);
    expect(broken.snapshot.fetchedAt).toBe(full.snapshot.fetchedAt);
    expect(idsOf(broken.snapshot, "likes")).toEqual(["a", "c", "d"]);
    const unreadable = await exportKuaishouRecords(fakeApi([{ ...pageOf([]), feeds: [{}] }]), options);
    expect(unreadable.snapshot.complete.likes).toBe(false);
    expect(idsOf(unreadable.snapshot, "likes")).toEqual(["a", "c", "d"]);
    const other = fakeApi([pageOf(["b"])]);
    other.session.uid = "200";
    await expect(exportKuaishouRecords(other, { ...options, incremental: true })).rejects.toMatchObject({ code: "kuaishou_account_mismatch" });
  });
  it("补全昵称时不能覆盖已经绑定的快手主页编号", async () => {
    const api = fakeApi();
    api.usesDefaultRequestFactory = true;
    api.session.nickname = null;
    api.graphql = async () => ({ visionOwnerInfo: { id: "3xother", name: "其他账号" } });
    await expect(exportKuaishouRecords(api, { dataDirectory: await makeTempDir(), lists: ["likes"] }))
      .rejects.toMatchObject({ code: "kuaishou_account_mismatch" });
    expect(api.session).toMatchObject({ uid: "100", eid: "3xme", nickname: null });
  });
  it("完整读取翻到底后整份替换，取消的会消失；老页面多带的观看历史跳过", async () => {
    const dir = await makeTempDir();
    const run = (replies) => exportKuaishouRecords(fakeApi(), { dataDirectory: dir, pace: 0.02, lists: ["likes", "favorites", "history"], ...fakeProfileBrowser(replies) });
    const first = await run({ likes: [pageOf(["a", "b"], "p2"), pageOf(["c"])], favorites: [pageOf(["b"])] });
    expect(first.warnings).toEqual([]);
    expect(first.added).toEqual({ likes: 3, favorites: 1 });
    expect(JSON.parse(await readFile(first.file, "utf8")).lists.likes.videos.map((video) => video.photo_id)).toEqual(["a", "b", "c"]);
    const second = await run({ likes: [pageOf(["b", "d"])], favorites: [pageOf([])] });
    expect(idsOf(second.snapshot, "likes")).toEqual(["b", "d"]);
    expect(idsOf(second.snapshot, "favorites")).toEqual([]);
    expect(second.snapshot.complete).toEqual({ likes: true, favorites: true });
    await expect(exportKuaishouRecords(fakeApi(), { dataDirectory: dir, pace: 0.02, lists: ["history"] })).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("增量碰到整页都见过就停，只并不删；没读到过底的要翻到底", async () => {
    const dir = await makeTempDir();
    const run = (replies, options) => exportKuaishouRecords(fakeApi(), { dataDirectory: dir, pace: 0.02, lists: ["likes"], writeExportFile: false, ...options, ...fakeProfileBrowser(replies) });
    await run({ likes: [pageOf(["b", "a"])] });
    const pages = [pageOf(["c", "b"], "p2"), pageOf(["b", "a"], "p3"), pageOf(["old"])];
    const next = await run({ likes: pages }, { incremental: true });
    expect(idsOf(next.snapshot, "likes")).toEqual(["a", "b", "c"]);
    expect(next.added).toEqual({ likes: 1 });
    // 没翻到底（后面没有回复了）：不替换，也不算读到过底，下次增量就不能提前停
    const broken = await run({ likes: [pageOf(["z"], "p2")] });
    expect(idsOf(broken.snapshot, "likes")).toEqual(["a", "b", "c", "z"]);
    expect(broken.warnings[0]).toContain("没有读到底");
    const again = await run({ likes: pages }, { incremental: true });
    expect(idsOf(again.snapshot, "likes")).toContain("old");
  });

  it("登录失效说清楚要重新登录，不再报成采到 0 条", async () => {
    const dir = await makeTempDir();
    const expired = fakeProfileBrowser({ favorites: [] }, { profile: { result: 109 } });
    await expect(exportKuaishouRecords(fakeApi(), { dataDirectory: dir, pace: 0.02, ...expired })).rejects.toMatchObject({ code: "kuaishou_login_required", sessionExpired: true });
    expect(expired.state.closed).toBe(1);
    await expect(exportKuaishouRecords(fakeApi(), { dataDirectory: dir, pace: 0.02, ...fakeProfileBrowser({}) })).rejects.toMatchObject({ code: "kuaishou_records_unavailable" });
    await expect(exportKuaishouRecords(fakeApi(), { dataDirectory: dir, pace: 0.02, launchBrowser: async () => { throw new KuaishouError("kuaishou_browser_unavailable", "没有 Chrome", 503); } })).rejects.toMatchObject({ code: "kuaishou_browser_unavailable" });
  });

  it("中途停下：读到的并进快照，旧的不动", async () => {
    const dir = await makeTempDir();
    const controller = new AbortController();
    await exportKuaishouRecords(fakeApi(), { dataDirectory: dir, pace: 0.02, lists: ["likes"], writeExportFile: false, ...fakeProfileBrowser({ likes: [pageOf(["a"])] }) });
    const stopped = await exportKuaishouRecords(fakeApi(), { dataDirectory: dir, pace: 0.02, lists: ["likes"], signal: controller.signal,
      ...fakeProfileBrowser({ likes: [pageOf(["new"], "p2"), pageOf(["later"])] }, { onPage: () => controller.abort() }) });
    expect(stopped).toMatchObject({ aborted: true, file: null });
    expect(idsOf(stopped.snapshot, "likes")).toEqual(["a", "new"]);
    expect(stopped.snapshot.complete.likes).toBe(false);
  });

  it("喜欢直接请求接口：只要喜欢就不开浏览器，碰到见过的整页就停", async () => {
    const dir = await makeTempDir();
    const noBrowser = { launchBrowser: async () => { throw new Error("不该开浏览器"); } };
    const run = (likes, options) => exportKuaishouRecords(fakeApi(likes), { dataDirectory: dir, pace: 0.02, lists: ["likes"], writeExportFile: false, ...noBrowser, ...options });
    const full = await run([pageOf(["a", "b"], "p2"), pageOf(["c"])]);
    expect(idsOf(full.snapshot, "likes")).toEqual(["a", "b", "c"]);
    const next = await run([pageOf(["new", "a"], "p2"), pageOf(["b", "c"], "p3"), new Error("不该读到这页")], { incremental: true });
    expect(next.added).toEqual({ likes: 1 });
    expect(next.warnings).toEqual([]);
    // 第二页断了：读到的并进去，不当成全部
    const broken = await run([pageOf(["z"], "p2"), new KuaishouError("request_failed", "断了")]);
    expect(idsOf(broken.snapshot, "likes")).toEqual(["a", "b", "c", "new", "z"]);
    expect(broken.warnings[0]).toContain("没有读到底");
  });

  it("接口第一页读不到或是空的，喜欢退回页面去读", async () => {
    for (const likes of [[{}], [pageOf([])]]) {
      const dir = await makeTempDir();
      const result = await exportKuaishouRecords(fakeApi(likes), { dataDirectory: dir, pace: 0.02, lists: ["likes"], writeExportFile: false, ...fakeProfileBrowser({ likes: [pageOf(["a"])] }) });
      expect(idsOf(result.snapshot, "likes")).toEqual(["a"]);
    }
  });

  it("遇到限流、验证或登录失效就停止，不启动页面采集", async () => {
    const dir = await makeTempDir();
    for (const [reply, code] of [[{ result: 2 }, "rate_limited"], [{ result: 109 }, "kuaishou_login_required"], [new KuaishouError("verification_required", "需要验证"), "verification_required"]]) {
      await expect(exportKuaishouRecords(fakeApi([reply]), { dataDirectory: dir, launchBrowser: () => { throw new Error("意外的页面请求"); } })).rejects.toMatchObject({ code });
    }
  });

  it("喜欢读到了、收藏开不了浏览器：喜欢照样存，收藏说明原因", async () => {
    const dir = await makeTempDir();
    const result = await exportKuaishouRecords(fakeApi([pageOf(["a"])]), { dataDirectory: dir, pace: 0.02, writeExportFile: false,
      launchBrowser: async () => { throw new KuaishouError("kuaishou_browser_unavailable", "没有 Chrome。", 503); } });
    expect(idsOf(result.snapshot, "likes")).toEqual(["a"]);
    expect(result.warnings).toEqual(["收藏没有读到：没有 Chrome"]);
  });
});
