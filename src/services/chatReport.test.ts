import { afterEach, describe, expect, it, vi } from "vitest";
import { parse, type DefaultTreeAdapterTypes as Html } from "parse5";
import fixture from "../../test-fixtures/chat-share-export.redacted.json";
import type { ChatConversationSummary, ChatMessage } from "../domain/chatRecords";
import { buildChatReport, renderChatReport, saveChatReport, type ChatReportInput } from "./conversationExport";
import { compressImage } from "./compressImage";
import { reportCoreSource } from "./chatReportHtml";
import { holoBody, holoCss, holoScript } from "./chatReportHolo";
import { holoLogicSource } from "./chatReportHoloLogic";
import { vinylBeatSource } from "./chatReportBeat";
import { vinylCss, vinylScript } from "./chatReportVinyl";

vi.mock("./compressImage", () => ({ compressImage: vi.fn(async () => "data:image/webp;base64,QQ==") }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
const conversation: ChatConversationSummary = { kind: "friend", id: "fixture-chat", name: "会话别称", messageCount: 0, ownMessageCount: 0 };
const msg = (id: string, sentAt: string | null, senderId: string | null, patch: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, sentAt, senderId, conversationId: conversation.id, senderName: null, conversationName: null, type: "text", text: id,
    mediaUrl: null, share: null, callDurationSeconds: null, ...patch });
const input = (messages: ChatMessage[], patch?: Partial<ChatReportInput>): ChatReportInput =>
  ({ conversation: { ...conversation }, messages, selfId: "a", spark: null, ...patch });
const options = { embedMedia: false };
const work = { author: "作品作者", title: "作品名字", url: "https://www.douyin.com/video/1234", coverUrl: null };

function reportScripts(html: string) {
  const scripts: string[] = [];
  function visit(node: Html.ParentNode) {
    for (const child of node.childNodes) {
      if (!("tagName" in child)) continue;
      if (child.tagName !== "script") { visit(child); continue; }
      expect(child.sourceCodeLocation?.endTag).toBeDefined();
      expect(child.attrs.some(attr => attr.name === "src")).toBe(false);
      scripts.push(child.childNodes.map(part => "value" in part ? part.value : "").join(""));
    }
  }
  visit(parse(html, { sourceCodeLocationInfo: true }));
  expect(scripts).toHaveLength(2);
  return { payload: JSON.parse(scripts[0]!), runtime: scripts[1]! };
}

describe("friend report", () => {
  it.each([[0, 0], [-480, 480], [300, -300]])("preserves timezone offset %i across an HTML round trip", async (offset, expected) => {
    const now = new Date("2026-03-01T12:00:00Z");
    vi.spyOn(now, "getTimezoneOffset").mockReturnValue(offset);
    const data = await buildChatReport(input([]), { ...options, now });
    expect(data.meta.timezoneOffsetMinutes).toBe(expected);
    for (const style of ["holo", "vinyl"] as const) {
      expect(reportScripts(renderChatReport(data, style)).payload.meta).toEqual(data.meta);
    }
  });
  it("filters the redacted fixture by conversation and preserves both report formats", async () => {
    const [friend] = fixture.chatConversations as ChatConversationSummary[];
    const rows = fixture.chatMessages as ChatMessage[];
    const report = await buildChatReport(input([...rows, { ...rows[0]!, conversationId: "same-name" },
      { ...rows[0]!, conversationType: "group" }], { conversation: friend!, selfId: "10" }), options);
    expect(report.stats).toMatchObject({ total: 3, shares: { count: 3, bySender: { peer: 3, peerRatio: 1 } }, calls: { count: 0, knownSeconds: 0 } });
    expect(report.meta).toMatchObject({ peer: { name: "样例成员" }, activeDays: 1, spanDays: 1 });
    expect(report.dateIndex).toEqual([{ date: report.meta.startDate, start: 0, end: 3 }]);
    const { wordCloud, firstMessageIds, ...legacyStats } = report.stats;
    expect(wordCloud).toEqual([]);
    expect(firstMessageIds).toEqual({ call: null, sharedWork: report.messages[0]!.id });
    for (const style of ["holo", "vinyl"] as const) {
      const html = renderChatReport(report, style);
      expect(html).toContain('class="'+style+'"');
      const expected = style === "holo" ? report : { ...report, stats: legacyStats };
      expect(reportScripts(html).payload).toEqual(JSON.parse(JSON.stringify(expected)));
    }
  });
  it("represents empty, untimed and unreadable conversations without synthesizing dates or ratios", async () => {
    const empty = await buildChatReport(input([]), options);
    expect(empty.stats).toMatchObject({ total: 0, peakHour: null, peakCount: 0, hours: Array(24).fill(0), nightRatio: null,
      firstLine: null, latest: null, shares: { count: 0, bySender: { peerRatio: null } }, replies: { self: { samples: 0, medianSeconds: null } } });
    expect(empty.meta).toMatchObject({ startDate: null, spanDays: null, activeDays: 0 });
    expect(empty.chapters).toEqual([]);
    expect(empty.stats).toMatchObject({ wordCloud: [], firstMessageIds: { call: null, sharedWork: null } });
    const one = await buildChatReport(input([msg("lonely", "bad time", null, { type: "call" })]), options);
    expect(one.dateIndex).toEqual([{ date: null, start: 0, end: 1 }]);
    expect(one.stats.calls).toEqual({ count: 1, known: 0, knownSeconds: null, longest: null });
    expect(one.messages[0]).toMatchObject({ role: "unknown", sentAt: null, localTime: null });
    const only = await buildChatReport(input([msg("one", null, "a")]), options);
    expect(only.stats.firstLine).toMatchObject({ messageId: "one", sentAt: null, text: "one" });
    expect((await buildChatReport(input([msg("b", null, "a"), msg("a", null, "a")]), options)).stats.firstLine).toBeNull();
    await expect(buildChatReport(input([], { conversation: { ...conversation, kind: "group" } }))).rejects.toThrow("单聊");
  });
  it("reuses resolveSelf and preserves uncertainty with identical names, missing IDs and explicit overrides", async () => {
    const same = ["x","a","x","a",null].map((id,i) => msg("row"+i, null, id, { senderName: "同名" }));
    const data = input(same, { selfId: null, conversation: { ...conversation, ownMessageCount: 2 } });
    expect((await buildChatReport(data, options)).stats.bySender).toMatchObject({ known: 0, unknown: 5, selfRatio: null });
    expect((await buildChatReport(data, { ...options, selfIdOverride: "x" })).stats.bySender).toMatchObject({ self: 2, peer: 2, unknown: 1 });
    const inferred = { ...data, messages: [...same, msg("another", null, "a")] };
    expect((await buildChatReport(inferred, options)).messages.find(m=>m.senderId==="x")?.role).toBe("self");
    expect((await buildChatReport(inferred, { ...options, selfIdOverride: null })).stats.bySender.known).toBe(0);
  });
  it("uses civil dates, midnight for active days and 05:00 for night rank and opening speakers", async () => {
    const messages = [
      msg("begin","2025-03-01T20:59:59","a"), msg("night","2025-03-01T21:00:00","b"),
      msg("latest","2025-03-02T04:59:59","b"), msg("opening","2025-03-02T05:00:00","a"),
      msg("undated",null,"b"), msg("third","2025-03-03T13:00:00",null), msg("last","2025-03-03T13:10:00","b"),
    ];
    const data = await buildChatReport(input(messages, { spark: { id: conversation.id, days: 8, state: "pending", official: "8", recent: [], today: "none", brokeOn: null } }), options);
    expect(data.stats).toMatchObject({ timed: 6, night: 2, nightRatio: 2/6, latest: { messageId: "latest", localTime: "2025-03-02 04:59:59.000" },
      firstLine: { messageId: "begin", role: "self" }, peakHour: 13, peakCount: 2, busiestDay: { date: "2025-03-01", count: 2 },
      openers: { self: 2, peer: 0, unknown: 1, known: 2 }, longestRun: { days: 3 }, spark: { days: 8, source: "official" } });
    expect(data.meta).toMatchObject({ spanDays: 3, activeDays: 3 });
    expect(data.dateIndex.at(-1)).toEqual({ date: null, start: 6, end: 7 });
    const wrongSpark = input(messages, { spark: { id: "other", days: 3, state: "done", recent: [], today: "both", brokeOn: null } });
    expect((await buildChatReport(wrongSpark, options)).stats.spark).toBeNull();
  });
  it("takes medians of adjacent speaker changes and treats system and unknown as barriers", async () => {
    const seq = ["a","a","b","a","b",null,"a","system","b","a"];
    const times = [0,1,3,7,13,14,15,16,19,27];
    const data = await buildChatReport(input(seq.map((id,i)=>msg("r"+i, new Date(1700000000000+times[i]!*1000).toISOString(),id,
      id === "system" ? { type: "system" } : {}))), options);
    expect(data.stats.replies).toEqual({ self: { samples: 2, medianSeconds: 6 }, peer: { samples: 2, medianSeconds: 4 } });
    expect(data.stats).toMatchObject({ total: 10, system: 1, timed: 9, bySender: { self: 5, peer: 3, unknown: 1 } });
  });
  it("caps ranked vocabulary and dictionary emoji, and distinguishes an unlit local streak from missing data", async () => {
    const words = "alpha bravo charlie delta echo foxtrot golf hotel india";
    const symbols = "[微笑][宕机][笑哭][捂脸][困][赞][比心][不是表情]";
    const report = await buildChatReport(input([msg("row", null, "a", { text: words+" "+words+" "+symbols }),
      msg("literal", null, "a", { text: "constructor" })], { spark: {
      id: conversation.id, days: 2, state: "done", recent: [], today: "both", brokeOn: null,
    } }), options);
    expect(report.stats.topWords).toHaveLength(8);
    expect(report.stats.topEmoji).toHaveLength(6);
    expect(report.stats.topEmoji.every(e=>e.code.startsWith("[") && e.code !== "[不是表情]")).toBe(true);
    expect(report.stats.spark).toEqual({ days: 0, runDays: 2, state:"done", source:"local" });
  });
  it("uses separated real days when the specific moments all point to the same message", async () => {
    const records = [1,2,3,4,5].map(day=>msg("id"+day,"2026-01-0"+day+"T12:00:00","a"));
    const data=await buildChatReport(input(records), options);
    expect(data.chapters).toHaveLength(3);
    expect(data.chapters.every(ch=>records.some(r=>r.id===ch.messageId))).toBe(true);
    expect((await buildChatReport(input(records.slice(0,1)),options)).chapters).toHaveLength(1);
  });
  it("ranks at most 60 repeated text words, retaining the same top eight and an empty anonymous cloud", async () => {
    const vocab = Array.from({ length: 64 }, (_, i) => "word" + String(i).padStart(2, "0"));
    const text = [...vocab, ...vocab, "WORD63", "word63", "word62", "就是 就是", "https://example.org/path https://example.org/path",
      "[微笑][微笑]", "123 123", "singleton"].join(" ");
    const source = input([msg("line", null, "a", { text }), msg("notice", null, null, { type: "system", text: "ignore ignore ignore" })]);
    const { stats } = await buildChatReport(source, options);
    const expected = [{ word: "word63", count: 4 }, { word: "word62", count: 3 },
      ...vocab.slice(0, 58).map(word => ({ word, count: 2 }))];
    expect(stats.wordCloud).toEqual(expected);
    expect(stats.topWords).toEqual(expected.slice(0, 8));
    expect((await buildChatReport(source, { ...options, anonymize: true })).stats).toMatchObject({ topWords: [], wordCloud: [] });
    const sparse = await buildChatReport(input([msg("short", null, "a", { text: "海风 海风 晚霞 就是 就是" })]), options);
    expect(sparse.stats.wordCloud).toEqual([{ word: "海风", count: 2 }]);
  });
  it("links call and work counters to actual messages even when chapters merge and call duration is missing", async () => {
    const minute = (n: number) => "2026-03-01T18:0" + n + ":00";
    const source = input([msg("opener", minute(0), "a"), msg("profile", minute(1), "b", { type: "share", share: { ...work, kind: "profile" } }),
      msg("shared", minute(2), "a", { type: "share", share: work }), msg("ring", minute(3), "b", { type: "call" }),
      msg("later", null, "a", { type: "call" })]);
    for (const anonymize of [false, true]) {
      const report = await buildChatReport(source, { ...options, anonymize });
      expect(report.stats.calls).toMatchObject({ count: 2, longest: null });
      expect(report.stats.shares.count).toBe(1);
      expect(report.chapters.map(c => c.kind)).not.toContain("share");
      expect(report.stats.firstMessageIds).toEqual(anonymize ? { call: "msg-4", sharedWork: "msg-3" } : { call: "ring", sharedWork: "shared" });
      expect(report.messages.find(m => m.id === report.stats.firstMessageIds.sharedWork)?.share?.work).toBe(true);
      expect(report.messages.find(m => m.id === report.stats.firstMessageIds.call)?.type).toBe("call");
      expect(report.dateIndex.map(g => [g.date, g.end - g.start])).toEqual([["2026-03-01", 4], [null, 1]]);
    }
  });
  it("names both report downloads using the selected identity mode", async () => {
    const source = input([msg("peer", null, "b", { senderName: "笔/友" })]);
    const now = new Date(2026, 2, 1, 12);
    const named = await buildChatReport(source, { ...options, selfIdOverride: "a", now });
    const hidden = await buildChatReport(source, { ...options, selfIdOverride: "a", anonymize: true, now });
    const link = { download: "", click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link, body: { append: vi.fn() } });
    vi.useFakeTimers();
    try {
      for (const [data, style, filename] of [
        [named, "holo", "限定闪卡_笔_友_2026-03-01.html"], [hidden, "holo", "限定闪卡_好友_2026-03-01.html"],
        [named, "vinyl", "23点00_会话别称_2026-03-01.html"], [hidden, "vinyl", "23点00_双人聊天_2026-03-01.html"],
      ] as const) {
        expect(saveChatReport(data, style)).toEqual({ filename, bytes: new Blob([renderChatReport(data, style)]).size });
        expect(link.download).toBe(filename);
      }
      expect(link.click).toHaveBeenCalledTimes(4);
    } finally { vi.runAllTimers(); vi.useRealTimers(); }
  });
  it("retains all ten types and picks real non-overlapping fragments and only work shares", async () => {
    const types: ChatMessage["type"][] = ["share","comment","image","sticker","text","system","voice","video","call","unknown"];
    const messages = types.map((type,i)=>msg("row"+i,"2025-03-"+String(10+i).padStart(2,"0")+"T18:00:00", i%2 ? "b" : "a", { type,
      ...(type==="share" || type==="comment" ? { share: work } : {}),
      ...(type==="comment" ? { comment: { id: "cmt", author: "评论者", text: "回复", mediaUrl: null, mediaType:"video" } } : {}),
      ...(type==="voice" || type==="call" ? { callDurationSeconds: type==="call" ? 0 : 63 } : {}),
      ...(type==="text" ? { text:"山谷 山谷 [捂脸][捂脸][假代码]" } : {}) }));
    messages.push(msg("absent",null,"a",{ type:"call" }));
    for (const kind of ["profile","unavailable"] as const) messages.push(msg(kind,null,"a",{ type:"share",share:{...work,kind} }));
    const data=await buildChatReport(input(messages),options);
    expect(data.messages.slice(0,10).map(m=>m.type)).toEqual(types);
    expect(data.stats).toMatchObject({ shares:{count:1,authors:[{name:"作品作者",count:1}]}, calls:{count:2,known:1,knownSeconds:0,longest:{messageId:"row8",seconds:0}},
      firstLine:{messageId:"row0",text:"作品名字"},voices:1,stickers:1,images:1,topEmoji:[{code:"[捂脸]",count:2}],topWords:[{word:"山谷",count:2}] });
    expect(data.chapters.length).toBeGreaterThanOrEqual(2);
    expect(data.chapters.map(c=>c.messageId)).toEqual([...new Set(data.chapters.map(c=>c.messageId))]);
    data.chapters.forEach((c,i)=>{ expect(data.messages.slice(c.start,c.end).some(m=>m.id===c.messageId)).toBe(true);
      if(i) expect(data.chapters[i-1]!.end).toBeLessThanOrEqual(c.start); });
  });
  it("scrubs aliases, IDs and repeated sensitive values before deriving or serializing anything", async () => {
    const secrets = ["真名甲","之前昵称","会话别称","成员古名","13512345678","alias@private.example","private.example","orig-msg-88","原作者",
      "原评论者","private-cmt","real-peer","real-self","fixture-chat","private-token","/mnt/synthetic","blob:","voice-secret"];
    const text = secrets.slice(0,13).join(" ")+" https://private.example/?private-token file:///mnt/synthetic/foo blob:https://private.example/42";
    const row = { ...msg("orig-msg-88","2025-01-01T12:15:00","real-peer",{ senderName:"真名甲", text, conversationName:"之前昵称",type:"comment",
      share:{...work,title:text,author:"原作者",coverUrl:"https://p3.douyinpic.com/private-token", subtitle:text,location:text,buttonText:text},
      comment:{id:"private-cmt",author:"原评论者",text,mediaUrl:null,mediaType:null} }), voiceResource:{skey:"voice-secret"} };
    const data = await buildChatReport(input([row,msg("next",null,"real-self",{senderName:"成员古名",text})],{selfId:"real-self"}),{anonymize:true});
    for (const secret of secrets) expect(JSON.stringify(data)).not.toContain(secret);
    for (const style of ["holo", "vinyl"] as const) expect(renderChatReport(data, style)).not.toContain("private-token");
    expect(data.messages[0]).toMatchObject({id:"msg-1",role:"peer",senderId:"peer",share:{url:null,cover:null},comment:{id:"comment-1"}});
    expect(data.stats.topWords).toEqual([]);
    expect(data.media.total).toBe(0);
  });
  it("escapes closing tags, markup and JS separators in each standalone JSON block", async () => {
    const hostile = "</script><img src=x onerror=boom()>&\u2028\u2029</ScRiPt><SCRIPT>bad()</SCRIPT>";
    const data = await buildChatReport(input([msg("one",null,"a",{text:hostile})]),options);
    for(const style of ["holo", "vinyl"] as const){
      const html=renderChatReport(data,style);
      expect(html).not.toContain(hostile);
      expect(reportScripts(html).payload.messages[0].text).toBe(hostile);
      expect(html).toContain("\\u003c/script\\u003e");
      expect(html).toContain("\\u2028\\u2029");
    }
  });
  it("keeps public links as plain text in original mode while removing device and temporary references", async () => {
    const original = "链接 https://example.org/share?id=abc 邮箱 a@example.org 文件 X:\\fixture\\file.jpg blob:https://example.org/opaque";
    const data = input([msg("localref",null,"a",{text:original})]);
    expect((await buildChatReport(data, options)).messages[0]?.text)
      .toBe("链接 https://example.org/share?id=abc 邮箱 a@example.org 文件 〔本地资源〕 〔本地资源〕");
    const anonymous = (await buildChatReport(data, { ...options, anonymize:true })).messages[0]?.text;
    expect(anonymous).not.toContain("example.org");
    expect(anonymous).not.toContain("http");
  });
  it("embeds unique referenced images at the largest needed size and never fetches video bytes", async () => {
    const cover = "https://p3.douyinpic.com/shared.png", fail = "https://p3.douyinpic.com/missing.png";
    const video = "https://p3.douyinpic.com/movie.mp4";
    const rows = [msg("photo",null,"a",{type:"image",mediaUrl:cover,senderAvatarUrl:cover}),
      msg("film",null,"b",{type:"video",posterUrl:cover,mediaUrl:video}), msg("sticker",null,"a",{type:"sticker",mediaUrl:fail}),
      msg("face",null,"b",{text:"[捂脸][捂脸]"})];
    const fetched = vi.fn(async (url:string)=>new Response("bytes",{status:url===fail ? 404 : 200,headers:{"content-type":"image/png"}}));
    vi.stubGlobal("fetch",fetched);
    const data=input(rows);
    const report = await buildChatReport(data, { onProgress: () => { data.conversation.name="切号"; rows[0]!.text="后来修改"; } });
    expect(report.meta.name).toBe("会话别称");
    expect(report.messages.find(m=>m.id==="photo")?.text).toBe("photo");
    expect(report.media).toEqual({total:3,completed:3,embedded:2,missing:1});
    expect(fetched.mock.calls.map(([url])=>url)).not.toContain(video);
    expect(vi.mocked(compressImage).mock.calls.map(([,size])=>size).sort()).toEqual([128,600]);
    expect(JSON.stringify(report)).not.toContain("douyinpic");
    expect(report.meta.self.avatar).toBe(report.messages.find(m=>m.id==="film")?.poster);
    fetched.mockClear();
    expect((await buildChatReport(data,options)).media.total).toBe(0);
    expect(fetched).not.toHaveBeenCalled();
  });
  it("renders both reports offline with only the selected conversation's messages and statistics", async () => {
    const rows = [msg("a1","2025-03-10T23:10:00","a",{text:"山谷 山谷 [捂脸]"}),msg("b1","2025-03-10T23:11:00","b",{text:"山谷"}),
      msg("c1","2025-03-11T01:00:00","b",{type:"call",callDurationSeconds:75})];
    const named = await buildChatReport(input(rows), options), hidden = await buildChatReport(input(rows), { ...options, anonymize: true });
    for (const style of ["holo", "vinyl"] as const) {
      const html = renderChatReport(named, style);
      expect(html).toContain("default-src 'none'");
      expect(html).not.toMatch(/(?:src|href|action)\s*=\s*["']?(?:https?:)?\/\/|url\(\s*["']?(?:https?:)?\/\/|@import|<link|<iframe|fetch\(|XMLHttpRequest|WebSocket|sendBeacon/u);
      const { payload, runtime } = reportScripts(html);
      expect(payload.messages).toEqual(JSON.parse(JSON.stringify(named.messages)));
      expect(payload.stats).toMatchObject({ total: rows.length, peakHour: 23, calls: { count: 1, knownSeconds: 75 } });
      expect(payload.meta).toEqual(named.meta);
      expect(() => new Function(runtime)).not.toThrow();
      const anonymous = renderChatReport(hidden, style);
      for (const secret of ["会话别称","fixture-chat"]) expect(anonymous.split("</style>")[1]).not.toContain(secret);
      expect(hidden.stats.topWords).toEqual([]);
    }
  });
  it("searches, pages and locates every line of a ten-thousand-message report in the shared runtime", async () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => msg("m"+String(i).padStart(5,"0"), i === 9_999 ? null : new Date(Date.UTC(2025,0,1,0,i*7)).toISOString(),
      i % 3 ? "a" : "b", { text: i === 9_998 ? "CrossPageNeedle [捂脸]" : "合成 "+i }));
    const data = await buildChatReport(input(rows), options);
    const core = new Function(reportCoreSource+";return createReportCore")()(JSON.parse(JSON.stringify(data)));
    expect(core.pages(core.search("", null))).toBe(200);
    expect(core.page(core.search("", null), 199)).toHaveLength(50);
    const [hit] = core.search("crosspageneedle", null) as number[];
    expect(data.messages[hit!]?.id).toBe("m09998");
    expect(Math.floor(hit! / core.PAGE)).toBe(199);
    expect(core.indexOf("m09998")).toBe(hit);
    const undated = data.dateIndex.length - 1;
    expect(data.dateIndex[undated]?.date).toBeNull();
    expect(core.groupOf(9_999)).toBe(undated);
    expect(core.search("合成", undated)).toEqual([9_999]);
    expect(core.search("没有这句话", null)).toEqual([]);
    expect(core.chapters.every((c: { index: number; start: number; end: number }) => c.index >= c.start && c.index < c.end)).toBe(true);
    expect(core.line({ type: "call", durationSeconds: 3725, text: null })).toBe("〔通话 1:02:05〕");
    expect(core.dayLabel(null)).toBe("时间未知");
  });
  it("derives the flash card's trait, grade, serial, cells and jump targets from real data only", async () => {
    const logic = (payload: unknown) => { const core = new Function(reportCoreSource+";return createReportCore")()(JSON.parse(JSON.stringify(payload)));
      return { core, L: new Function(holoLogicSource+";return createHoloLogic")()(core) }; };
    const now = new Date(2026, 11, 10, 9);
    const at = (day: number, hour: number, minute = 0) => new Date(2026, 2, day, hour, minute).toISOString();
    const rows = [msg("first", at(1, 22), "a", { text: "海风 海风" }), msg("reply", at(1, 22, 1), "b", { text: "海风 晚霞 晚霞" }),
      msg("pic", at(1, 23), "a", { type: "image" }), msg("ring", at(2, 23), "b", { type: "call" }), msg("long", at(2, 23, 30), "b", { type: "call", callDurationSeconds: 900 }),
      msg("shared", at(3, 12), "a", { type: "share", share: work }), msg("busy1", at(4, 3), "a"), msg("busy2", at(4, 3, 1), "b"), msg("busy3", at(4, 4, 59), "a"),
      msg("undated", null, "a")];
    const full = await buildChatReport(input(rows), { ...options, now });
    const { core, L } = logic(full);
    // 每个直跳目标都要落到对应的那条消息。
    const idOf = (i: number) => full.messages[i]?.id;
    expect({ busiest: idOf(L.jumps.busiest), latest: idOf(L.jumps.latest), first: idOf(L.jumps.first), run: idOf(L.jumps.run), call: idOf(L.jumps.call), share: idOf(L.jumps.share) })
      .toEqual({ busiest: full.stats.busiestDay!.messageId, latest: "busy3", first: "first", run: "first", call: "long", share: "shared" });
    expect(full.dateIndex[core.groupOf(L.jumps.run)]!.date).toBe(full.stats.longestRun!.start);
    for (const cell of L.cells()) { expect(cell.value).not.toMatch(/^0(?:\D|$)/u); if (cell.jump >= 0) expect(full.messages[cell.jump]).toBeDefined(); }
    expect(L.cells().map((c: { key: string }) => c.key)).toEqual(["days", "run", "busiest", "call", "share", "latest"]);
    // 没有时长的通话退到第一通；0 通话、0 分享时那两格直接不出现，也没有「0 次」。
    const bare = await buildChatReport(input([rows[0]!, rows[1]!, msg("ring", at(2, 23), "b", { type: "call" })]), { ...options, now });
    expect(bare.messages[logic(bare).L.jumps.call]?.id).toBe("ring");
    const plain = logic(await buildChatReport(input(rows.filter(r => r.type === "text")), { ...options, now })).L;
    expect(plain.jumps).toMatchObject({ call: -1, share: -1 });
    expect(plain.cells().map((c: { key: string }) => c.key)).not.toEqual(expect.arrayContaining(["call", "share"]));
    for (const html of [renderChatReport(full, "holo")]) expect(html).not.toMatch(/No\.001|SECRET RARE|夜猫子属性 ·|Math\.random/u);
    // 卡号：同一份导出永远同一个号；换会话、换导出日、换条数都会变。不是随机数。
    const serial = L.serial();
    expect(serial).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/u);
    expect(logic(await buildChatReport(input(rows), { ...options, now })).L.serial()).toBe(serial);
    expect(logic(await buildChatReport(input(rows), { ...options, now: new Date(2026, 11, 10, 23) })).L.serial()).toBe(serial);
    expect(logic(await buildChatReport(input(rows), { ...options, now: new Date(2026, 11, 11, 9) })).L.serial()).not.toBe(serial);
    expect(logic(await buildChatReport(input(rows.slice(1)), { ...options, now })).L.serial()).not.toBe(serial);
    expect(logic({ ...full, meta: { ...full.meta, conversationId: "another" } }).L.serial()).not.toBe(serial);
    // 属性标签：每条规则的阈值，按顺序判，标签旁边是对应的真实数字。
    const zero = { self: 0, peer: 0, unknown: 0, known: 0, selfRatio: null, peerRatio: null };
    const base = { ...full, meta: { ...full.meta, spanDays: 20, activeDays: 4 }, stats: { ...full.stats, total: 1000, system: 0, timed: 1000, night: 0, nightRatio: 0, hours: Array(24).fill(0),
      stickers: 0, shares: { ...full.stats.shares, count: 0 }, calls: { count: 0, known: 0, knownSeconds: 0, longest: null }, openers: zero,
      replies: { self: { samples: 0, medianSeconds: null }, peer: { samples: 0, medianSeconds: null } } } };
    const trait = (stats: object, meta: object = {}) => logic({ ...base, meta: { ...base.meta, ...meta }, stats: { ...base.stats, ...stats } }).L.trait();
    expect(L.RULES).toEqual({ night: { ratio: .5, timed: 20 }, instant: { seconds: 60, samples: 10 }, calls: { count: 10, seconds: 3600 }, shares: { ratio: .1, count: 20 },
      stickers: { ratio: .15, count: 20 }, opener: { ratio: .7, days: 10 }, daily: { ratio: .8, span: 30 }, early: { ratio: .35, timed: 20 } });
    expect(trait({})).toMatchObject({ id: "plain", label: "日常属性", metric: "有聊天的日子日均 250 条" });
    expect(trait({ night: 500, nightRatio: .5 })).toEqual({ id: "night", label: "夜猫子属性", metric: "夜里的话 50%", meter: .5 });
    expect(trait({ night: 499, nightRatio: .499 }).id).toBe("plain");
    expect(trait({ timed: 19, night: 19, nightRatio: 1 }).id).toBe("plain");
    const replies = (a: number, b: number, n = 10) => ({ replies: { self: { samples: n, medianSeconds: a }, peer: { samples: n, medianSeconds: b } } });
    expect(trait(replies(12, 60))).toMatchObject({ id: "instant", label: "秒回属性", metric: "回复中位数 1 分钟" });
    expect(trait(replies(12, 61)).id).toBe("plain");
    expect(trait(replies(5, 5, 9)).id).toBe("plain");
    const calls = (count: number, knownSeconds: number) => ({ calls: { count, known: count, knownSeconds, longest: null } });
    expect(trait(calls(10, 3600))).toMatchObject({ id: "calls", label: "电话粥属性", metric: "通话 10 次 · 共 1 小时" });
    expect([trait(calls(9, 99999)).id, trait(calls(10, 3599)).id]).toEqual(["plain", "plain"]);
    const shares = (count: number) => ({ shares: { ...full.stats.shares, count } });
    expect(trait(shares(100))).toMatchObject({ id: "shares", label: "分享欲属性", metric: "分享作品 100 条 · 占 10%" });
    expect([trait(shares(99)).id, trait({ ...shares(19), total: 100 }).id]).toEqual(["plain", "plain"]);
    expect(trait({ stickers: 150 })).toMatchObject({ id: "stickers", label: "斗图属性", metric: "表情包 150 张 · 占 15%" });
    expect(trait({ stickers: 149 }).id).toBe("plain");
    const openers = (self: number, peer: number) => ({ openers: { self, peer, unknown: 0, known: self + peer, selfRatio: self / (self + peer), peerRatio: peer / (self + peer) } });
    expect(trait(openers(3, 7))).toMatchObject({ id: "opener", label: "主动属性", metric: core.names.peer + " 先开口 70%" });
    expect(trait(openers(7, 3)).metric).toBe("我 先开口 70%");
    expect([trait(openers(6, 4)).id, trait(openers(1, 8)).id]).toEqual(["plain", "plain"]);
    expect(trait({}, { spanDays: 30, activeDays: 24 })).toMatchObject({ id: "daily", label: "日更属性", metric: "30 天里聊了 24 天" });
    expect([trait({}, { spanDays: 30, activeDays: 23 }).id, trait({}, { spanDays: 29, activeDays: 29 }).id]).toEqual(["plain", "plain"]);
    const hours = (early: number) => ({ hours: Array.from({ length: 24 }, (_, h) => h === 6 ? early : h === 14 ? 1000 - early : 0) });
    expect(trait(hours(350))).toMatchObject({ id: "early", label: "早鸟属性", metric: "清早的话 35%" });
    expect(trait(hours(349)).id).toBe("plain");
    // 多条同时命中时取排在前面的那条。
    expect(trait({ night: 900, nightRatio: .9, stickers: 500, ...calls(50, 99999) }).id).toBe("night");
    // 稀有度只按发言条数分档。
    const grade = (total: number, system = 0) => logic({ ...base, stats: { ...base.stats, total, system } }).L.rarity().grade;
    expect([0, 99, 100, 999, 1000, 9999, 10000, 49999, 50000].map(n => grade(n))).toEqual(["N", "N", "R", "R", "SR", "SR", "SSR", "SSR", "UR"]);
    expect(grade(100, 1)).toBe("N");
  });
  it("fills empty days, merges long spans into weeks and swaps in a heat grid when there is no word cloud", async () => {
    const logic = (payload: unknown) => new Function(holoLogicSource+";return createHoloLogic")()(new Function(reportCoreSource+";return createReportCore")()(JSON.parse(JSON.stringify(payload))));
    const day = (n: number, hour = 12) => new Date(2025, 0, 1 + n, hour).toISOString();
    const short = await buildChatReport(input([msg("a", day(0), "a"), msg("b", day(0, 13), "b"), msg("c", day(9), "a")]), options);
    expect(logic(short).strip()).toMatchObject({ size: 1, bins: [2, 0, 0, 0, 0, 0, 0, 0, 0, 1], max: 2, peak: 0 });
    expect(logic(short).stripJump(logic(short).strip(), 3)).toBe(2);
    // 不足一周不画条带，改成消息构成。
    const tiny = logic(await buildChatReport(input([msg("a", day(0), "a"), msg("b", day(1), "b", { type: "sticker" })]), options));
    expect(tiny.strip()).toBeNull();
    expect(tiny.mix()).toEqual([{ type: "text", label: "文字", count: 1 }, { type: "sticker", label: "表情包", count: 1 }]);
    const years = logic(await buildChatReport(input([msg("a", day(0), "a"), msg("b", day(8), "b"), msg("z", day(1460), "a")]), options)).strip();
    expect(years).toMatchObject({ size: 7, max: 1 });
    expect(years.bins).toHaveLength(Math.ceil(1461 / 7));
    expect([years.bins[0], years.bins[1], years.bins.at(-1)]).toEqual([1, 1, 1]);
    expect(logic({ ...short, meta: { ...short.meta, spanDays: 4201 } }).strip().size).toBe(28);
    // 2025-01-06 是周一：周一在第 0 行，按钟点落格。
    const rows = [msg("m1", new Date(2025, 0, 6, 23).toISOString(), "a", { text: "山谷 山谷" }), msg("m2", new Date(2025, 0, 6, 23, 5).toISOString(), "b", { text: "山谷" }),
      msg("s", new Date(2025, 0, 12, 8).toISOString(), "a"), msg("sys", new Date(2025, 0, 12, 9).toISOString(), null, { type: "system" }), msg("u", null, "a")];
    const hidden = await buildChatReport(input(rows), { ...options, anonymize: true });
    const heat = logic(hidden).heat();
    expect(hidden.stats.wordCloud).toEqual([]);
    expect([heat.grid[0][23], heat.grid[6][8], heat.grid[6][9], heat.max, heat.topDay]).toEqual([2, 1, 0, 2, 0]);
    expect(heat.grid.flat().reduce((a: number, b: number) => a + b, 0)).toBe(hidden.stats.timed);
    // 匿名文件里没有任何编出来的词：背面只用数量，原文里的名字和 ID 也不在。
    const html = renderChatReport(hidden, "holo");
    for (const leak of ["会话别称", "fixture-chat", '"m1"']) expect(html.split("</style>")[1]).not.toContain(leak);
    expect(html).toContain("匿名导出不带词云");
    expect(logic(await buildChatReport(input([msg("u", null, "a")]), options)).heat().max).toBe(0);
    // 词云的字号区间和外形跟着词数变。
    const spec = logic(short).cloudSpec;
    expect([spec(60).min, spec(20).min, spec(8).min, spec(5).min]).toEqual([30, 42, 66, 100]);
    expect(spec(5).max).toBeGreaterThan(spec(60).max);
    expect(spec(5).power).toBeLessThan(spec(60).power);
  });
  it("ships the flash card as one offline file with tearing, tilting, flipping and a full transcript reader", async () => {
    const hostile = "</script><img src=x onerror=boom()>";
    const report = await buildChatReport(input([msg("a1","2025-03-10T23:10:00","a",{text:hostile, senderName: hostile}),msg("b1","2025-03-10T23:11:00","b",{type:"sticker"})],
      { conversation: { ...conversation, name: hostile } }), options);
    const html = renderChatReport(report, "holo");
    expect(html).not.toContain(hostile);
    const { payload, runtime } = reportScripts(html);
    expect(payload.messages[0].text).toBe(hostile);
    expect(html).not.toMatch(/https?:\/\/|@font-face|url\((?!#)|<audio|<link|@import|fetch\(|XMLHttpRequest|localStorage/u);
    for (const part of ["createHoloLogic(core)", "deviceorientation", "prefers-reduced-motion", 'matchMedia("(prefers-reduced-motion:reduce)")', "function setTear(", "function skip(", "function turnPack(",
      "function flipTo(", "function endDrag(", "function openReader(", "function closeReader(", "function dock(", "core.search(query.value", "core.page(view.list,view.p)", "core.asset(", "showImage(",
      'class="edge l"', '{class:"fx a"}', '{class:"fx c"}', 'id="dates"', 'id="query"', "font-variant-numeric:tabular-nums"]) expect(html).toContain(part);
    // 用户文字只经 textContent / 文本节点进页面：拼 HTML 的地方只有程序自己画的 SVG 和星点。
    expect(holoScript.match(/innerHTML/gu)).toHaveLength(2);
    expect(holoScript).not.toMatch(/insertAdjacentHTML|document\.write|eval\(/u);
    // 阅读界面覆盖全部十类消息。
    for (const type of ["image", "sticker", "video", "voice", "call", "unknown", "share"]) expect(holoScript).toContain('"'+type+'"');
    expect(holoScript).toContain("m.comment");
    expect(holoCss + holoBody).not.toMatch(/No\.001|SECRET RARE|夜猫子/u);
    // 没有头像时标题里不能冒出 null；跳到的那一条不会被后加载的图片顶出屏幕。
    expect(holoScript).toContain('avatar("peer")||"",avatar("self")||""');
    expect(holoScript).not.toContain('loading:"lazy"');
    // 跳到某条原文只能滚原文列表自己：scrollIntoView 会把外层舞台一起卷走，回到卡片时卡片顶部被裁。舞台本身也不能成为滚动容器。
    expect(holoScript).not.toMatch(/scrollIntoView|scrollTo\(|scrollBy\(/u);
    expect(holoScript).toMatch(/function reveal\(n\)\{[^}]*rows\.scrollTop\+=/u);
    expect(holoCss).toMatch(/\.stage\{[^}]*overflow:hidden;overflow:clip/u);
    expect(holoCss).toMatch(/body\{[^}]*overflow:hidden/u);
    expect(() => new Function(runtime)).not.toThrow();
  });
  it("keeps lyric advances, sweeps and rests on the beat grid and estimates the tempo of a local track", () => {
    const beat = new Function(vinylBeatSource+";return createBeat")()();
    expect(beat.beatTime(2, 120, 8)).toBe(6);
    expect(beat.beatPos(2, 120, 6)).toBe(8);
    expect(beat.beatPos(1.5, 84, beat.beatTime(1.5, 84, 37))).toBeCloseTo(37, 9);
    // 手动切句后从下一个整拍接上；正好在拍点上就用这一拍。
    expect([beat.nextGrid(3.01, 1), beat.nextGrid(4, 1), beat.nextGrid(4.0000001, 1), beat.nextGrid(5.2, 4), beat.nextGrid(-.4, 1)]).toEqual([4, 4, 4, 8, -0]);
    expect(beat.stepTime(0, 120, 4)).toBe(.5);
    expect(beat.stepTime(0, 120, 5)).toBeCloseTo(.625 + beat.SWING * .125, 9);
    expect([0, 1, 6, 7, 30, 500].map(n => beat.holdBeats("text", n))).toEqual([2, 2, 2, 4, 10, 16]);
    expect(["call", "image", "sticker", "share", "voice", "system"].map(t => beat.holdBeats(t, 0))).toEqual([8, 4, 4, 4, 4, 2]);
    expect([null, 60, 1799, 1800, 21599, 21600].map(beat.restBeats)).toEqual([0, 0, 0, 2, 2, 4]);
    for (const hold of [2, 4, 8, 16]) {
      let last = 0;
      for (let pos = -1; pos <= hold + 1; pos += .05) { const v = beat.sweep(hold, pos); expect(v).toBeGreaterThanOrEqual(last); expect(v).toBeLessThanOrEqual(1); last = v; }
      expect(beat.sweep(hold, 0)).toBe(0);
      expect(beat.sweep(hold, hold - 1)).toBe(1);
      // 拍点上亮到的位置不变：第 n 拍正好是 n/(hold-1)。
      expect(beat.sweep(hold, 1) * (hold - 1) * 2).toBeCloseTo(2, 9);
      // 扫光在拍子之间连续前进，不再一格一格跳：一帧（60 帧、78 BPM 约 0.022 拍）最多走这么多。
      for (let pos = 0; pos < hold; pos += .022) expect(beat.sweep(hold, pos + .022) - beat.sweep(hold, pos)).toBeLessThanOrEqual(.022 / Math.max(1, hold - 1) + 1e-9);
    }
    const v = beat.variant("23:00 样例");
    expect(beat.variant("23:00 样例")).toEqual(v);
    expect(v.prog).toBeLessThan(beat.PROG.length);
    const at = (step: number, mode: string) => (beat.pattern(step, v, mode) as { i: string; m?: number }[]).map(n => n.i);
    expect(at(0, "full")).toEqual(expect.arrayContaining(["kick", "hat", "keys", "bass"]));
    expect(at(4, "full")).toContain("snare");
    expect(at(0, "intro")).toEqual(["keys", "keys", "keys", "keys"]);
    expect(at(4, "rest")).toEqual(["hat"]);
    expect(at(3, "inter")).toContain("lead");
    expect(JSON.stringify(beat.pattern(62, v, "full"))).toBe(JSON.stringify(beat.pattern(62, v, "full")));
    for (let step = 0; step < 64; step++) for (const n of beat.pattern(step, v, "inter") as { m?: number; d: number }[]) {
      expect(n.d).toBeGreaterThan(0); if (n.m != null) { expect(n.m).toBeGreaterThan(20); expect(n.m).toBeLessThan(100); }
    }
    for (const [bpm, offset] of [[120, .25], [92, .4], [140, .1]] as const) {
      const rate = 8000, samples = new Float32Array(rate * 20);
      for (let t = offset; t < 20; t += 60 / bpm) for (let i = 0; i < 240; i++) samples[Math.round(t * rate) + i] = Math.sin(i * .6) * (1 - i / 240);
      const found = beat.estimateTempo(beat.onsetEnvelope(samples, rate, 100), 100);
      expect(found.bpm).toBeGreaterThan(bpm - 1.5); expect(found.bpm).toBeLessThan(bpm + 1.5);
      const period = 60 / bpm, drift = ((found.offset - offset) % period + period) % period;
      expect(Math.min(drift, period - drift)).toBeLessThan(.03);
    }
    expect(beat.estimateTempo(new Float32Array(50), 100)).toBeNull();
    expect(beat.estimateTempo(new Float32Array(4000), 100)).toBeNull();
  });
  it("ships the vinyl player and beat-synced lyrics without external audio", async () => {
    const rows = [msg("a1","2025-03-10T23:10:00","a",{text:"山谷"}),msg("b1","2025-03-10T23:11:00","b",{type:"sticker"})];
    const report = await buildChatReport(input(rows), options);
    const vinyl = renderChatReport(report, "vinyl");
    for (const part of ["createBeat()","window.AudioContext||window.webkitAudioContext","decodeAudioData",'id="mute"','type="file" accept="audio/*"',"dy2.vinyl.mute",'id="vLate" data-full',"BT.nextGrid(au.bt,1)"])
      expect(vinyl).toContain(part);
    // 播放器的字平滑变化：换句是量位置再用 transform 滑过去，数字逐位滚动，扫光位置是能过渡的注册属性；减弱动态效果时只淡不动。
    for (const part of ["function flap(", "function glide(", "function swapIn(", "function snap(", "function prog(", "@property --p{syntax:'<percentage>'", "transition:--p .45s", 'matchMedia("(prefers-reduced-motion:reduce)")',
      "RM.matches", "@media (prefers-reduced-motion:reduce)", "an.startTime=document.timeline.currentTime", 'flap($("#clk")', "flap(C,", "flap(S2,", 'flap($("#bpm")', 'flap($("#wm")', 'flap($("#dnD")', "st.lb+st.hold"])
      expect(vinyl).toContain(part);
    // 不再有整块替换和每帧改版面的写法：弹出动画、歌词带的 transform 过渡、按宽度走的进度条、直接写时间码。
    expect(vinylScript).not.toMatch(/\$\("#(clk|tpC|tpT|tpS|tpN|bpm|wm|bigts|dnD|dnN|clkd|wt|w0|w1)"\)\.textContent=|"\)\.style\.width=|style\.display=cur/u);
    expect(vinylCss).not.toMatch(/@keyframes pop|\.lyr\{[^}]*transition/u);
    // 过渡只动合成层友好的属性。
    for (const frames of vinylScript.match(/\.animate\(\[[^\]]*\]/gu) ?? []) expect(frames).not.toMatch(/\b(top|left|width|height|fontSize|margin)\b/u);
    // 星期用完整的中文，不再拼英文缩写后被截成「M…」。
    expect(vinyl).not.toContain("dayLabelEn(S.latest");
    expect(vinyl).not.toMatch(/<audio|<source|data:audio|new Audio\(/u);
    const { runtime } = reportScripts(vinyl);
    expect(() => new Function(runtime)).not.toThrow();
  });
});
