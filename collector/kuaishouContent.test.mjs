import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KuaishouError } from "./kuaishouApi.mjs";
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

  it("exports likes, favorites, and history with cursor deduplication and partial fault tolerance", async () => {
    const dir = await makeTempDir();
    const api = {
      session: { uid: "3xme", nickname: "小明" },
      cookie: () => "3xme",
      graphql: async (op, vars) => {
        if (op === "visionProfileLikePhotoList") {
          if (vars.pcursor === "") {
            return { visionProfileLikePhotoList: { pcursor: "p2", feeds: [SAMPLE_FEED] } };
          }
          return {
            visionProfileLikePhotoList: {
              pcursor: "no_more",
              feeds: [{ ...SAMPLE_FEED, photo: { ...SAMPLE_FEED.photo, id: "3xphoto002", caption: "第二条" } }],
            },
          };
        }
        if (op === "visionProfileCollectPhotoList") {
          return { visionProfileCollectPhotoList: { pcursor: "no_more", feeds: [] } };
        }
        if (op === "visionWatchHistory") {
          throw new KuaishouError("schema_changed", "历史接口暂不可用", 502);
        }
        throw new Error(`unexpected ${op}`);
      },
    };

    const exported = await exportKuaishouRecords(api, { dataDirectory: dir, lists: ["likes", "favorites", "history"] });
    expect(exported.lists.likes?.count).toBe(2);
    expect(exported.lists.favorites?.count).toBe(0);
    expect(exported.lists.history?.count).toBe(0);
    expect(exported.warnings).toHaveLength(1);

    const onDisk = JSON.parse(await readFile(exported.file, "utf8"));
    expect(onDisk.lists.likes.videos.map((v) => v.photo_id)).toEqual(["3xphoto001", "3xphoto002"]);
  });
});
