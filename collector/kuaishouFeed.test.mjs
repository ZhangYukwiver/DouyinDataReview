import { describe, expect, it } from "vitest";
import { createKuaishouFeedRoutes, kuaishouPlayerAction } from "./kuaishouFeed.mjs";

describe("快手官方播放器互动参数", () => {
  it("uses the official like payload and explicit cancel flag", () => {
    expect(kuaishouPlayerAction({ photoId: "photo-1", authorId: "author-1", expTag: "exp-1", action: "like", desired: true })).toEqual({
      path: "/rest/v/photo/like",
      data: { photo_id: "photo-1", user_id: "author-1", exp_tag: "exp-1", cancel: 0 },
    });
    expect(kuaishouPlayerAction({ photoId: "photo-1", authorId: "author-1", expTag: "exp-1", action: "like", desired: false })).toEqual({
      path: "/rest/v/photo/like",
      data: { photo_id: "photo-1", user_id: "author-1", exp_tag: "exp-1", cancel: 1 },
    });
  });

  it("uses photoId/userId and collect=2 for cancelling a favorite", () => {
    expect(kuaishouPlayerAction({ photoId: "photo-1", authorId: "author-1", action: "collect", desired: false })).toEqual({
      path: "/rest/v/photo/collect",
      data: { photoId: "photo-1", userId: "author-1", collect: 2 },
    });
  });

  it("sends the official comment reply fields, including the target author ID", () => {
    expect(kuaishouPlayerAction({ photoId: "photo-1", authorId: "author-1", expTag: "exp-1", action: "comment", text: "回复", replyTo: "comment-1", replyAuthorId: "reply-author-1" })).toEqual({
      path: "/rest/v/photo/comment/add",
      data: {
        photo_id: "photo-1", user_id: "author-1", content: "回复", exp_tag: "exp-1",
        replyToCommentId: "comment-1", reply_to: "reply-author-1",
      },
    });
  });

  it("keeps the local preview route read-only for actions", async () => {
    const routes = createKuaishouFeedRoutes({ dataDirectory: "/tmp/kuaishou-preview-test", enabled: true, allowActions: false });
    await expect(routes.handle({ method: "POST", pathname: "/v1/kuaishou/player/interact", body: {
      accountId: "ks-a", photoId: "photo-1", authorId: "author-1", action: "like", desired: true,
    } })).resolves.toMatchObject({ status: 403, body: { error: "read_only" } });
  });
});
