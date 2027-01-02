import { describe, expect, it } from "vitest";
import { createEmptyPersonalRecords } from "../domain/personalRecords";
import type { MyComment, MyCommentReply } from "./localCollector";
import { commentsBlob, commentThreads } from "./myCommentsExport";

const now = new Date("2026-12-20T12:00:00Z");
const videoId = "7000000000000000001";
const url = `https://www.douyin.com/video/${videoId}`;
const records = createEmptyPersonalRecords();
records.favorite_videos.push({ id: "favorite", videoId, title: "标题 <&>", author: "作者", coverUrl: "https://example.com/private-cover", occurredAt: null, url: null });
const comment: MyComment = { id: "1", text: "我说的第一条\n很喜欢", at: now.toISOString(), source: "app", likes: 0, videoId, video: null, replies: [] };
const reply: MyCommentReply = {
  id: "11", at: null, text: "回复一", label: "朋友",
  user: { name: "小林", id: "123", secUid: "private-id", avatarUrl: "https://example.com/private-avatar" },
};
const threads = commentThreads([
  { ...comment, replies: [reply, { ...reply, id: "12", text: "回复二" }, { ...reply, id: "13", text: "回复三" },
    { ...reply, id: "14", text: "折叠的第四条", replyToName: "小陈", quote: "<script>引用</script>" }] },
  { ...comment, id: "2", text: "同一视频的另一条评论" },
  { ...comment, id: "3", source: "notice", text: null, videoId: null, at: null, replies: [{ ...reply, id: "15", text: "只剩回复" }] },
], records);

describe("我的评论导出", () => {
  it("保留同一视频下每条评论自己的回复和引用，不泄露签名地址和用户标识", async () => {
    const json = await commentsBlob(threads, "json", now).text();
    const { comments } = JSON.parse(json);
    expect(comments).toHaveLength(3);
    expect(comments[0]).toMatchObject({ videoId, videoUrl: url, video: { title: "标题 <&>", author: "作者" }, text: comment.text, likes: 0 });
    expect(comments[0].replies).toHaveLength(4);
    expect(comments[0].replies[3]).toMatchObject({ user: { name: "小林" }, replyToName: "小陈", quote: "<script>引用</script>" });
    expect(comments[1]).toMatchObject({ id: "2", videoUrl: url, replies: [] });
    expect(comments[2]).toMatchObject({ videoUrl: null, text: null, replies: [{ text: "只剩回复" }] });
    expect(json).not.toMatch(/private-|avatarUrl|secUid|coverUrl/);
  });

  it.each(["html", "txt"] as const)("%s 保留完整分组、缺失说明和视频地址", async format => {
    const blob = commentsBlob(threads, format, now);
    const text = await blob.text();
    const groups = text.split(format === "html" ? "<article>" : "\r\n\r\n").slice(1);
    expect(groups).toHaveLength(3);
    expect(groups[0]).toMatch(/我说的第一条\n很喜欢.*小林.*回复 @小陈.*折叠的第四条/su);
    expect(groups[1]).toContain("同一视频的另一条评论");
    expect(groups[1]).toContain("0 条回复");
    expect(groups[1]).not.toContain("小林");
    expect(groups[2]).toMatch(/视频链接不可用.*未读到评论原文.*只剩回复/su);
    expect(text).not.toMatch(/video\/null|private-|undefined/);
    if (format === "html") {
      expect(text.split(`href="${url}"`)).toHaveLength(3);
      expect(text).toContain("标题 &lt;&amp;&gt;");
      expect(text).toContain("&lt;script&gt;引用&lt;/script&gt;");
      expect(text).not.toContain("<script>");
    } else {
      expect(text.split(url)).toHaveLength(3);
      expect([...new Uint8Array(await blob.slice(0, 3).arrayBuffer())]).toEqual([0xef, 0xbb, 0xbf]);
    }
  });
});
