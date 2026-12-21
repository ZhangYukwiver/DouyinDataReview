import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../domain/chatRecords";
import { createEmptyPersonalRecords } from "../domain/personalRecords";
import type { VideoPassageHit } from "./knowledge";
import { searchTerms } from "./recordSearch";
import { buildVideoLibrary, filterVideos, findVideos, passageTerms, suggestTerms, videoQuery } from "./videoSearch";

const videoId = "7350000012345678910";
const url = `https://www.douyin.com/video/${videoId}`;
const item = { id: "history", title: "运镜教程", author: "小林", occurredAt: "2026-06-03", url };
const share: ChatMessage = { id: "card", type: "share", senderName: "小宋", conversationId: "friend", conversationName: "小宋", senderId: null,
  mediaUrl: null, callDurationSeconds: null, text: null, sentAt: "2026-03-01", share: { title: item.title, author: item.author, url, coverUrl: null } };
const passage: VideoPassageHit = { kind: "transcript", title: item.title, videoId, matches: [{ quote: "透过玻璃，利用光线折射拍出虚影", startMs: 78000 }], count: 1 };

describe("找回抖音作品", () => {
  it("按作品合并，保留所有来源，支持跨来源组合检索和最近观看时间", () => {
    const library = buildVideoLibrary({ watch_history: [item, { ...item, id: "old", occurredAt: "2025-03-01" }],
      favorite_videos: [{ ...item, id: "saved", videoId, url: null, topics: ["拍摄"], occurredAt: "2026-12-01" }],
      liked_videos: [{ ...item, id: "liked", music: { title: "BLUE" } }] }, [share, share]);
    const rows = findVideos(library, searchTerms("小宋 小林 #拍摄 Blue 折射"), [passage]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ watchedAt: item.occurredAt, details: [["BLUE", "音乐"], ["拍摄", "话题"], ["小宋", "分享人"]],
      sources: ["watch_history", "liked_videos", "favorite_videos", "shared", "transcript"], passages: [passage] });
    expect(findVideos(library, ["小林", "反射"], [passage])).toHaveLength(0);
    expect(findVideos(library, [], [passage])).toHaveLength(0);
  });

  it("只接受抖音作品卡，独立分享和解析有可播放地址，不虚构观看时间", () => {
    const library = buildVideoLibrary(createEmptyPersonalRecords(), [share, { ...share, share: { ...share.share!, url: "https://elsewhere.example/video/12345678" } },
      { ...share, conversationType: "group", senderName: "群成员" }, { ...share, share: { ...share.share!, kind: "unavailable" }, senderName: "不可用" }]);
    expect(library.size).toBe(1);
    expect(findVideos(library, ["小宋"], [])).toMatchObject([{ watchedAt: null, sources: ["shared"], record: { url, occurredAt: null } }]);
    expect(findVideos(library, ["群成员"], [])).toEqual([]);
    expect(findVideos(library, ["不可用"], [])).toEqual([]);
    expect(findVideos(new Map(), ["折射"], [passage])).toMatchObject([{ watchedAt: null, sources: ["transcript"], record: { url, videoId } }]);
  });

  it("只有收藏时不标为看过，能按编号补链接，不把直播混进列表", () => {
    const records = { ...createEmptyPersonalRecords(), favorite_videos: [{ ...item, url: null, videoId }], watch_history: [{ ...item, mediaType: "live" as const }] };
    expect(findVideos(buildVideoLibrary(records, []), ["运镜"], [])).toMatchObject([{ watchedAt: null, record: { url }, sources: ["favorite_videos"] }]);
  });

  it("精确结果优先，连写可跨标题和原文，明确指定的作者不能丢", () => {
    const records = { ...createEmptyPersonalRecords(), watch_history: [item] };
    const library = buildVideoLibrary(records, []);
    expect(passageTerms(["运镜折射"])).toEqual(["运镜折射", "运镜", "折射"]);
    const mixed = { ...passage, matches: [...passage.matches, { quote: "不相关的片段", startMs: 20 }] };
    expect(findVideos(library, ["小林", "运镜折射"], [mixed])).toMatchObject([{ related: ["小林", "运镜", "折射"], passages: [passage] }]);
    expect(findVideos(library, ["别的作者", "运镜折射"], [mixed])).toEqual([]);
    const exact = buildVideoLibrary({ ...records, watch_history: [...records.watch_history, { ...item, url: null, id: "other", title: "运镜折射" }] }, []);
    const rows = findVideos(exact, ["运镜折射"], [passage]);
    expect(rows.filter(r => !r.fuzzy).map(r => r.record.id)).toEqual(["other"]);
    expect(rows[0]?.related).toBeUndefined();
    // 原文里有「折射」的另一条只作为「可能相关」排在后面
    expect(rows.slice(1)).toMatchObject([{ record: { id: "history" }, fuzzy: ["折射"] }]);
  });

  it("少字只在相邻正文里找，不能拿标题与作者的单字拼凑", () => {
    const records = { ...createEmptyPersonalRecords(), watch_history: [item, { ...item, url: null, title: "运", author: "教程" }] };
    const library = buildVideoLibrary(records, []);
    expect(findVideos(library, ["运教程"], [])).toMatchObject([{ key: videoId, related: ["运", "教程"] }]);
    expect(findVideos(library, ["运镜的教程"], [])).toMatchObject([{ key: videoId, related: ["运镜", "教程"] }]);
    expect(findVideos(library, ["运镜"], [passage])[0]?.passages).toEqual([]);
  });

  it("按字符串精确定位抖音地址、分享文案、图文、弹窗链接和编号，过滤站外同路径", () => {
    const library = buildVideoLibrary({ ...createEmptyPersonalRecords(), watch_history: [item, { ...item, url: null, title: videoId }] }, []);
    for (const query of [url, videoId, `作品编号：${videoId}`, `分享 ${url}?from=abc 复制打开抖音`,
      `https://www.douyin.com/note/${videoId}。`, `https://www.iesdouyin.com/share/video/${videoId}/`,
      `https://www.douyin.com/user/abc?modal_id=${videoId}`, `https://douyin.com/?item_id=${videoId}`]) {
      expect(findVideos(library, videoQuery(query).terms, []).map(row => row.key)).toEqual([videoId]);
    }
    expect(findVideos(library, videoQuery(`https://douyin.com.invalid/video/${videoId}`).terms, [])).toEqual([]);
    expect(findVideos(library, [videoId.slice(0, -1)], [])).toEqual([]);
    expect(findVideos(new Map(), [videoId], [{ ...passage, count: 0, matches: [] }])).toMatchObject([{ key: videoId, sources: ["transcript"], passages: [] }]);
  });

  it("短链接保留大小写，仅使用相同的已保存地址", () => {
    const link = "https://v.douyin.com/AaBB-x/";
    const library = buildVideoLibrary({ ...createEmptyPersonalRecords(), liked_videos: [{ ...item, url: link, videoId }] }, []);
    const query = videoQuery(`复制 ${link}?x=1 打开抖音`);
    expect(query.shortLink).toBe(link);
    expect(findVideos(library, query.terms, [])).toMatchObject([{ key: videoId }]);
    expect(findVideos(library, videoQuery(link.toLowerCase()).terms, [])).toEqual([]);
  });

  it("区分分享者、会话昵称和联系人资料，不把群聊或无发送人误标为好友发送", () => {
    const saved = { id: "friend", kind: "friend" as const, name: "小于", messageCount: 1, ownMessageCount: 0 };
    const library = buildVideoLibrary(createEmptyPersonalRecords(), [{ ...share, senderName: null }], [saved]);
    for (const name of ["小于", "小宋"]) {
      expect(findVideos(library, [name, "运镜"], [])).toMatchObject([{ key: videoId, details: [[name, "聊天对象"]] }]);
    }
    expect(buildVideoLibrary(createEmptyPersonalRecords(), [share], [{ ...saved, kind: "group" }]).size).toBe(0);
  });

  it("按观看月份和类型交叉筛选，重复观看按月去重，忽略未知时间与收藏日期", () => {
    const watch = { ...item, mediaType: "video" as const };
    const records = { watch_history: [watch, { ...watch, occurredAt: "2025-02-04" }, { ...watch, occurredAt: "2025-02-18" },
      { ...watch, occurredAt: "2025-07-11", occurredAtSource: "unknown" as const },
      { ...item, mediaType: "image" as const, url: null, videoId: "7350000012345678911" }],
      liked_videos: [], favorite_videos: [{ ...watch, occurredAt: "2026-09-15" }] };
    const library = buildVideoLibrary(records, []), rows = findVideos(library, ["运镜"], []);
    expect(filterVideos(library, rows, "2025-02", "video")).toMatchObject({ videos: [{ watchedAt: "2025-02-18" }], counts: { watch_history: 1, favorite_videos: 1 } });
    expect(filterVideos(library, rows, "2026-06", "image").counts).toMatchObject({ watch_history: 1, favorite_videos: 0 });
    for (const month of ["2025-07", "2026-09"]) expect(filterVideos(library, rows, month, "all").videos).toEqual([]);
    expect(filterVideos(library, rows, "", "video").videos[0]?.watchedAt).toBe(watch.occurredAt);
  });

  it("保留前几条正文命中，限制收藏提权，纯配乐命中后移", () => {
    const make = (id: string) => ({ ...item, id, url: null });
    const saved = Array.from({ length: 12 }, (_, i) => make(`saved${i}`));
    const library = buildVideoLibrary({ watch_history: [{ ...make("music"), title: "风景", music: { title: "教程" } },
      { ...make("tag"), title: "#其他 #教程", topics: ["其他", "教程"] }, ...Array.from({ length: 30 }, (_, i) => make(String(i)))],
      favorite_videos: saved, liked_videos: [] }, []);
    const rows = findVideos(library, ["教程"], []);
    expect(rows.slice(0, 5).map(r => r.record.id)).toEqual(["0", "1", "2", "3", "4"]);
    expect(rows.slice(0, 20).filter(r => r.sources.includes("favorite_videos"))).toHaveLength(2);
    expect(rows.slice(-2).map(r => r.record.id)).toEqual(["tag", "music"]);
  });

  it("精确不足时按字补「可能相关」，排在精确结果后，不拿单字乱配", () => {
    const make = (id: string, title: string, topics: string[] = []) => ({ ...item, id, url: null, title, author: "某人", topics });
    const library = buildVideoLibrary({ ...createEmptyPersonalRecords(), watch_history: [
      make("marble", "弹珠小球拉力赛 #弹珠比赛", ["弹珠比赛"]), make("pingpong", "高燃乒乓球比赛", ["乒乓球比赛"]),
      make("scatter", "弹一首歌，球队输了，比完赛再说"), make("exact", "弹球比赛现场")] }, []);
    const rows = findVideos(library, ["弹球比赛"], []);
    expect(rows[0]).toMatchObject({ key: "record:exact" });
    expect(rows[0]?.fuzzy).toBeUndefined();
    const fuzzy = rows.slice(1).map(r => r.key);
    expect(fuzzy[0]).toBe("record:marble");
    expect(rows[1]?.fuzzy).toEqual(expect.arrayContaining(["比赛"]));
    expect(fuzzy).not.toContain("record:scatter");
    // 英文、数字必须原样命中；两个字以内不做模糊
    expect(findVideos(library, ["弹球比赛", "abc"], [])).toEqual([]);
    expect(findVideos(library, ["弹球"], []).every(r => !r.fuzzy)).toBe(true);
  });

  it("「你是不是要找」只从本机话题和作者里找差一个字的词，且要能找到更多作品", () => {
    const make = (id: string, topics: string[], author = "给你邦邦两拳") => ({ ...item, id, url: null, title: "视频", author, topics });
    const library = buildVideoLibrary({ ...createEmptyPersonalRecords(), watch_history: [
      make("a", ["弹珠比赛"]), make("b", ["弹珠比赛"]), make("c", ["健身减脂餐"])] }, []);
    expect(suggestTerms(library, ["弹球比赛"])).toEqual([{ query: "弹珠比赛", count: 2 }]);
    expect(suggestTerms(library, ["健身减肥餐"])).toEqual([{ query: "健身减脂餐", count: 1 }]);
    expect(suggestTerms(library, ["给你邦邦俩拳"])).toEqual([{ query: "给你邦邦两拳", count: 3 }]);
    expect(suggestTerms(library, ["弹珠比赛"])).toEqual([]);
    expect(suggestTerms(library, ["完全无关"])).toEqual([]);
  });
});
