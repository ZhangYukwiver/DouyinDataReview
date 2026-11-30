import { describe, expect, it } from "vitest";
import { bilibiliFeedRecordOf, bilibiliPlaybackUrl } from "./bilibiliFeed";

describe("B 站刷视频适配器", () => {
  it("normalizes recommendation rows into the shared record without a Douyin videoId", () => {
    const record = bilibiliFeedRecordOf({
      bvid: "BV1abCDefGHi",
      cid: 456,
      title: "推荐标题",
      pic: "//i0.hdslb.com/cover.jpg",
      pubdate: 1_700_000_000,
      owner: { mid: 123, name: "UP 主", face: "//i0.hdslb.com/avatar.jpg" },
      duration: "02:07",
      stat: { view: 1200, like: 33, reply: 4, favorite: 5 },
      is_liked: 1,
      is_fav: 0,
    });
    expect(record).toMatchObject({
      id: "bilibili:BV1abCDefGHi",
      nativeId: "BV1abCDefGHi",
      platform: "bilibili",
      title: "推荐标题",
      author: "UP 主",
      authorId: "123",
      authorAvatarUrl: "https://i0.hdslb.com/avatar.jpg",
      coverUrl: "https://i0.hdslb.com/cover.jpg",
      durationSeconds: 127,
      liked: true,
      collected: false,
      stats: { playCount: 1200, diggCount: 33, commentCount: 4, collectCount: 5 },
      biliCid: "456",
    });
    expect(record?.videoId).toBeUndefined();
  });

  it("only returns an allow-listed progressive CDN URL", () => {
    expect(bilibiliPlaybackUrl({ durl: [{ url: "https://xy bilivideo.com/video.mp4" }] })).toBeNull();
    expect(bilibiliPlaybackUrl({ durl: [{ url: "https://xy.bilivideo.com/video.mp4", backup_url: ["https://backup.hdslb.com/video.mp4"] }] }))
      .toBe("https://xy.bilivideo.com/video.mp4");
    expect(bilibiliPlaybackUrl({ dash: { video: [] }, durl: [] })).toBeNull();
  });
});
