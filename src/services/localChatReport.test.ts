import { afterEach, describe, expect, it, vi } from "vitest";
import { buildChatReport, renderChatReport, saveChatReport } from "./conversationExport";
import { localReportInput, parseLocalChat } from "./localChatReport";

const parse = (name: string, data: string | object) => parseLocalChat(name, new TextEncoder().encode(typeof data === "string" ? data : JSON.stringify(data)));
const time = "2026-05-04 21:03:04";
const header = "localId,TalkerId,Type,SubType,IsSender,CreateTime,Status,StrContent,StrTime,Remark,NickName,Sender";
const text = "今天有风，想喝咖啡 [微笑]";
const qq = {
  metadata: { generator: "QQChatExporter" }, chatInfo: { type: "private", name: "纸风铃", selfUid: "uid_cloud", selfUin: "480002", peerUid: "uid_bell", peerUin: "480001" },
  messages: [
    { id: "q-a", timestamp: 1710000000000, sender: { uid: "uid_bell", uin: "480001", name: "纸风铃", nickname: "风铃旧名", avatarBase64: "avatar-secret" },
      type: "text", content: { text, html: '<img src="https://invalid.example/media">' } },
    { id: "q-b", timestamp: 1710000001000, sender: { uid: "uid_cloud", uin: "480002", name: "云朵罐" }, type: "text",
      content: { text: "咖啡 咖啡 有风 有风 [微笑] 纸风铃 风铃旧名 云朵罐 uid_cloud uid_bell 480001 480002 q-a https://invalid.example/abc 12345678901" } },
    { id: "q-c", timestamp: 1710000002000, sender: { uid: "uid_cloud", uin: "480002", name: "云朵罐" }, type: "image", content: { text: "[图片]", resources: [{ url: "https://invalid.example/media" }] } },
    { id: "q-d", timestamp: 1710000003000, sender: { uid: "sys", name: "提醒" }, system: true, content: { text: "已成为好友" } },
  ],
};
const hostileHtml = `<!DOCTYPE html><html><head><link rel="stylesheet" href="https://invalid.example/css">
  <meta http-equiv="refresh" content="0;url=https://invalid.example"><style>@import "https://invalid.example/import"</style></head>
  <body><iframe src="https://invalid.example/frame"></iframe><img src=x onerror="globalThis.pwned=1">
  <script>globalThis.pwned=2;fetch("https://invalid.example/payload")</script><script>
  const chatMessages = [
    { type:1, text:'咖啡, \\'冰\\' ] ; &amp; &lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;\\n第二行 [微笑]', is_send:0, avatar_path:'https://invalid.example/avatar', timestamp:1710000000, is_chatroom:0, displayname:'纸风铃'},
    { type:0, text:'一条提醒', is_send:0, avatar_path:'', timestamp:1710000001, is_chatroom:0, displayname:''},
    { type:3, text:'./image/secret.jpg', is_send:1, avatar_path:'./avatar/cloud.jpg', timestamp:1710000002, is_chatroom:0, displayname:'云朵罐'},
  ]; globalThis.pwned=3;
  </script></body></html>`;
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("本地好友单聊文件", () => {
  it("读 WeChatMsg 1.0.4 的 12 列表头、9 列单聊，保留 BOM、引号、换行和缺昵称的方向", () => {
    const chat = parse("虚构.CSV", "\uFEFF" + header + '\r\n1,17,1,0,0,1710000000,2,"有风,""好凉快""\r\n第二行",2026-05-02 23:01:01\r\n2,17,1,0,1,1710000001,2,早安,2026-05-03 08:00:02');
    expect(chat).toMatchObject({ source: "微信", self: 1, start: "2026-05-02", end: "2026-05-03" });
    expect(chat.messages[0]!.text).toBe('有风,"好凉快"\n第二行');
    expect(chat.messages.map(m => m.senderId)).toEqual(chat.parties.map(p => p.id));
  });
  it("读后来的 WeChatMsg 12 列单聊和中文 8 列表头，不把昵称当作聊天对象", () => {
    const full = parse("聊天.csv", header + "\n1,17,1,0,1,1710000000,2,晚安,,面包,小面包,wxid_bread\n2,17,1,0,0,1710000001,2,好梦,,南风,小南风,wxid_wind");
    expect(full.parties.map(p => p.name)).toEqual(["面包", "南风"]);
    expect(full.self).toBe(0);
    expect(full.messages[0]!.sentAt).toBe(new Date(1710000000000).toISOString());
    const modern = parse("聊天.csv", "消息ID,类型,发送人,时间,内容,备注,昵称,更多信息\n200001,文本,我,2026/5/4 上午9:00,早安,小饼,云朵,more");
    expect(modern.source).toBe("微信");
    expect(modern.self).toBe(0);
  });
  it("读 WeFlow 详细 JSON 的 session、isSend=0、中文时间和系统行", () => {
    const chat = parse("记录.json", { weflow: { version: "fixture" }, session: { wxid: "wxid_wind", type: "私聊", nickname: "南风" }, messages: [
      { localId: 1, createTime: 1710000000, formattedTime: "2026年5月4日 下午 11:00:05", type: "文本", content: text, isSend: 0, senderUsername: "wxid_wind", senderDisplayName: "南风" },
      { localId: 2, formattedTime: "2026-05-05 凌晨12:35", type: "系统消息", content: "有人撤回了一条消息", isSend: null, senderUsername: "system" },
      { localId: 3, formattedTime: "2026/5/5 8:30", type: "表情包", content: "[表情包]", isSend: 1, senderUsername: "wxid_bread", senderDisplayName: "面包" },
    ] });
    expect(chat).toMatchObject({ source: "微信", self: 1, start: "2026-05-04", end: "2026-05-05" });
    expect(chat.messages.map(m => new Date(m.sentAt!).getHours())).toEqual([23, 0, 8]);
    expect(chat.messages.map(m => m.type)).toEqual(["text", "system", "sticker"]);
  });
  it("读新版留痕的 .html.json 伴随数组，显式标记优先于称呼", () => {
    const chat = parse("晨风.html.json", [{ type: "1", is_send: false, timestamp: 1710000000, server_id: "wx-msg-1", display_name: "我", text },
      { type: "1", is_send: true, timestamp: 1710000001, server_id: "wx-msg-2", display_name: "海鸥", text: "走吧" }]);
    expect(chat).toMatchObject({ self: 1, source: "微信" });
  });
  it("按普通数据读取留痕 HTML 单引号数组，忽略脚本、图片来源与系统发言人", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("pwned", 0);
    vi.stubGlobal("DOMParser", class { constructor() { throw new Error("不允许接触浏览器 DOM"); } });
    const chat = parse("云朵罐.html", hostileHtml);
    expect(chat).toMatchObject({ source: "微信", self: 1 });
    expect(chat.messages[0]!.text).toBe("咖啡, '冰' ] ; & </script><img src=x onerror=alert(1)>\n第二行 [微笑]");
    const data = await buildChatReport(localReportInput(chat, 1, "微信"), { embedMedia: true });
    expect(data.stats).toMatchObject({ total: 3, system: 1, images: 1, bySender: { self: 1, peer: 1, unknown: 0 } });
    for (const style of ["holo", "vinyl"] as const) {
      const html = renderChatReport(data, style);
      expect(html).not.toMatch(/抖音|invalid\.example|secret\.jpg|<img src=x|cloud\.jpg|pwned/u);
      expect(html).toContain("\\u003c/script\\u003e");
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(Reflect.get(globalThis, "pwned")).toBe(0);
    expect(() => parse("表达式.html", hostileHtml.replace("type:1", "type:alert(1)"))).toThrow(/聊天数据/u);
  });
  it("也读 HTML 的 JSON 数据块和静态气泡，保留换行及表情替代文字", () => {
    const html = '<script type="application/json">{"messages":[{"isSelf":false,"text":"小船","time":"2026-05-04T12:34:00Z"}]}</script>';
    expect(parse("文件.html", html).messages[0]!.text).toBe("小船");
    const chat = parse("静态.html", '<div class="message right" data-sender="面包" data-time="2026-05-04 11:00"><span class="bubble">海边<br>散步<img src="https://invalid.example" alt="[眨眼]"></span></div>');
    expect(chat.messages[0]!.text).toBe("海边\n散步[眨眼]");
    expect(chat.self).toBe(0);
  });
  it("读微信 TXT 的时间、昵称、跨行正文和无昵称的系统提示，不把首条当作本人", () => {
    const chat = parse("单聊.txt", "2026-05-01 21:30:00 晚风\n第一行\n\n第二行\n\n2026-05-01 21:31:00\n新的系统提醒\n\n2026-05-01 21:33:00 小桥\n来了");
    expect(chat.self).toBeNull();
    expect(chat.messages[0]!.text).toBe("第一行\n\n第二行");
    expect(chat.messages[1]!.type).toBe("system");
    expect(chat.parties.map(p => p.name)).toEqual(["晚风", "小桥"]);
  });
  it.each([":", "："])("QQ 消息管理器 TXT 消息对象%s 识别本人，过滤分隔符与分组", separator => {
    const chat = parse("消息.txt", ["消息记录（此消息记录为文本格式，不支持重新导入）", "=====================================",
      "消息分组:我的好友", "消息对象" + separator + "纸风铃(480001)", "=====================================", "", "2026-05-04 09:03:20 纸风铃(480001)",
      "街口新开了一家小店", "明天早起吧", "", "日期: 2026-05-05", "8:05:00 云朵罐<480002>", "来了", "===================="].join("\r\n"));
    expect(chat).toMatchObject({ source: "QQ", self: 1, start: "2026-05-04", end: "2026-05-05" });
    expect(chat.messages.map(m => m.text)).toEqual(["街口新开了一家小店\n明天早起吧", "来了"]);
  });
  it("读 GB18030 和 UTF-16LE 编码，单方发言时可指定沉默的一方为本人", async () => {
    const gb = Buffer.from("cffbcfa2b6d4cff33a20d0c7d0c70a323032362d30312d30312030383a30303a303020d0c7d0c7283132333435290ad4e7b0b2", "hex");
    const chat = parseLocalChat("好友.txt", gb);
    expect(chat.messages[0]!.text).toBe("早安");
    expect(chat.self).toBe(1);
    expect((await buildChatReport(localReportInput(chat, 1, "QQ"))).stats.bySender).toMatchObject({ self: 0, peer: 1 });
    const utf16 = Buffer.from("\uFEFF消息对象: 星星\n2026-01-01 08:00:00 星星(12345)\n早安", "utf16le");
    expect(parseLocalChat("好友.txt", utf16)).toEqual(chat);
  });
  it("读 QQ Chat Exporter JSON 的嵌套账号与纯文字，换人后数量和角色一并更新", async () => {
    const chat = parse("云朵罐.json", qq);
    expect(chat).toMatchObject({ self: 1, source: "QQ" });
    const normal = await buildChatReport(localReportInput(chat, 1, "QQ"));
    expect(normal.stats.bySender).toMatchObject({ self: 2, peer: 1, unknown: 0 });
    expect(normal.messages[0]!.text).toBe(text);
    const swapped = await buildChatReport(localReportInput(chat, 0, "QQ"));
    expect(swapped.stats.bySender).toMatchObject({ self: 1, peer: 2 });
    expect(swapped.meta).toMatchObject({ self: { name: "纸风铃" }, peer: { name: "云朵罐" } });
    expect(swapped.messages.map(m => m.role)).toEqual(["self", "peer", "peer", "system"]);
  });
  it("读 QQ Chat Exporter 聊天记录工作表另存的 CSV，重名用 QQ 号区分", () => {
    const csv = "序号,时间,发送者,发送者QQ号,消息类型,消息内容,是否撤回,资源数量\n1,2026-04-03 12:25:32,麦子,480001,文本,吃饭,否,0\n2,2026-04-03 12:25:33,麦子,480002,表情,[表情],否,1";
    const chat = parse("单聊.csv", csv);
    expect(chat).toMatchObject({ source: "QQ", self: null });
    expect(chat.messages.map(m => m.type)).toEqual(["text", "sticker"]);
    expect(chat.parties.map(p => p.count)).toEqual([1, 1]);
  });
  it("QQ 的同名好友以消息对象账号为准，只有同名提示时交给用户确认", () => {
    const lines = "\n2026-05-04 18:00:12 麦子(480001)\n出发\n\n2026-05-04 18:00:20 麦子(480002)\n好";
    expect(parse("记录.txt", "消息对象:麦子(480001)" + lines).self).toBe(1);
    expect(parse("记录.txt", "消息对象:麦子" + lines).self).toBeNull();
  });
  it("无账号的同名双方能用 is_send 区分，交换后不把原文件的“我”误标成好友姓名", async () => {
    const chat = parse("同名.json", [true, false, false].map(is_send => ({ is_send, display_name: "一片云", text, time })));
    expect(chat.parties.map(p => p.count)).toEqual([1, 2]);
    const labeled = parse("称呼.txt", time + " 我\n到家了\n\n" + time + " 星辰\n晚安");
    const data = await buildChatReport(localReportInput(labeled, 1, "微信"));
    expect(data.meta).toMatchObject({ self: { name: "星辰" }, peer: { name: "好友" } });
    expect(data.messages[0]).toMatchObject({ role: "peer", senderName: null, text: "到家了" });
  });
  it("QQ 的纯图片、表情和结构化内容仅保留类型与正文", async () => {
    const chat = parse("问候.json", { metadata: { generator: "QQChatExporter" }, chatInfo: { type: "private", selfUid: "rc_self" },
      messages: [{ time, type: "type_1", sender: { uid: "rc_self", name: "小熊" },
        content: { text: "", resources: [{ type: "image", url: "https://invalid.example/picture", localPath: "secret-picture" }] } },
      { time, type: "type_1", sender: { uid: "rc_friend", name: "小猫" },
        content: { text: "", elements: [{ type: "market_face", data: { path: "secret-sticker" } }] } }] });
    expect(chat.source).toBe("QQ");
    const payload = await buildChatReport(localReportInput(chat, 0, "QQ"));
    expect(payload.stats).toMatchObject({ stickers: 1, images: 1, bySender: { self: 1, peer: 1 } });
    expect(JSON.stringify(payload)).not.toMatch(/secret-|invalid\.example/u);
  });
  it("时间和日期分列、制表符和毫秒时间戳都按原始时刻读取", () => {
    const chat = parse("聊天.csv", "日期\t时间\t发送者\t内容\n2026年5月4日\t晚上8：18\t小熊\t一起吃饭吗？\n2026年5月4日\t20:26:07.256\t小猫\t好");
    expect(chat.messages[0]!.sentAt).toBe(new Date(2026, 4, 4, 20, 18).toISOString());
    expect(chat.messages[1]!.sentAt).toBe(new Date(2026, 4, 4, 20, 26, 7, 256).toISOString());
    expect(parse("记录.json", qq).messages[0]!.sentAt).toBe(new Date(1710000000000).toISOString());
  });
  it("留痕保留可读表情、通话和视频号标题，合并转发不展开；匿名也处理元数据里的长账号", async () => {
    const rows = [
      { type: "47", desc: "[微笑]", path: "https://invalid.example/sticker" },
      { type: "50", display_content: "通话时长 06:21" },
      { type: "219043332145", title: "海边散步", publisher_nickname: "小驼铃", cover_url: "https://invalid.example/art" },
      { type: "81604378673", title: "其他会话", messages: [{ display_name: "第三方", text: "不导入转发正文" }] },
      { type: "1", text: "我在抖音看到小驼铃了，我的微信是 wxid_hidden_12345678。" },
    ].map((item, i) => ({ ...item, display_name: "旧朋友", is_send: true, timestamp: 1710000000 + i }));
    const chat = parse("留痕.json", { selfWxid: "wxid_hidden_12345678", messages: rows });
    const input = localReportInput(chat, 0, "微信");
    const data = await buildChatReport(input);
    expect(data.stats).toMatchObject({ calls: { count: 1, knownSeconds: 381 }, shares: { count: 1 }, stickers: 1 });
    expect(data.messages[0]!.text).toBe("[微笑]");
    expect(data.messages[2]!.share).toMatchObject({ title: "海边散步", url: null, cover: null });
    expect(data.messages[3]!.text).toBe("[合并转发]");
    expect(renderChatReport(data, "vinyl")).toContain("我在抖音看到小驼铃了");
    const hidden = await buildChatReport(input, { anonymize: true });
    expect(JSON.stringify(hidden)).not.toMatch(/wxid_hidden|小驼铃|第三方|不导入转发正文|invalid\.example/u);
  });
  it.each([["qq", "QQ"], ["wechat", "微信"]])("读 ChatLab v0.0.2 %s 私聊并优先用 ownerId", (platform, source) => {
    const chat = parse("记录.json", { chatlab: { version: "0.0.2" }, meta: { platform, type: "private", ownerId: "b" },
      members: [{ platformId: "a", accountName: "微风" }, { platformId: "b", accountName: "茶花" }],
      messages: [{ sender: "a", timestamp: 1710000000, type: 0, content: "下午好" }, { sender: "b", timestamp: 1710000001, type: 1, content: "[图片]" },
        { sender: "notice", timestamp: 1710000002, type: 80, content: "提示" }] });
    expect(chat).toMatchObject({ source, self: 1 });
    expect(chat.parties.map(p => p.name)).toEqual(["微风", "茶花"]);
    expect(chat.messages.map(m => m.type)).toEqual(["text", "image", "system"]);
  });
});

describe("拒绝群聊、混合和损坏的输入", () => {
  const row = { time, sender: "风铃", text };
  it.each([
    { chatInfo: { type: "group" }, messages: [row] },
    { meta: { type: "群聊" }, messages: [row] },
    { session: { wxid: "test@chatroom", type: "私聊" }, messages: [row] },
    { chatType: 2, messages: [row] },
    { groupName: "天气", messages: [row] },
    [row, { ...row, sender: "云朵" }, { ...row, sender: "石头" }],
    [row, { ...row, is_chatroom: 1 }],
    [{ ...row, StrTalker: "weather@chatroom" }],
  ])("群聊信号 %#", data => {
    expect(() => parse("记录.json", data)).toThrow(/群聊/u);
  });
  it.each([
    ["混合.json", { messages: [{ ...row, conversationId: "a" }, { ...row, conversationId: "b" }] }],
    ["混合.json", { messages: [{ ...row, conversationName: "白云" }, { ...row, conversationName: "晚风" }] }],
    ["混合.json", [{ messages: [row] }, { messages: [row] }]],
    ["混合.csv", header + "\n1,27,1,0,1,1710000000,2,晚安,\n2,28,1,0,0,1710000001,2,好梦,"],
    ["混合.txt", "消息对象:风铃\n" + time + " 我\n早安\n消息对象：云朵\n" + time + " 我\n晚上好"],
    ["群.txt", "消息分组:多人聊天\n消息对象：天气\n" + time + " 我\n早安"],
    ["群.html", hostileHtml.replace("is_chatroom:0", "is_chatroom:1")],
    ["群.html", hostileHtml.replace("<body>", '<body data-chat-type="group">')],
    ["空.csv", "\uFEFF   "], ["坏.json", "{"], ["空.json", []], ["坏.txt", "不是聊天"],
    ["空.json", [{ time, isSelf: true, text: "  " }]], ["无本人.json", [{ time, text }]],
    ["系统.json", [{ time, type: "system", text }]], ["日期.json", [{ ...row, time: "2026-02-30 22:10:00" }]],
    ["外部.html", "<script src='https://invalid.example/load.js'></script>"],
  ])("不导出 %s #%#", (file, value) => {
    const expected = file.startsWith("群") ? /群聊/u : file.startsWith("混合") ? /多个会话/u : /聊天|文件|格式|消息|日期/u;
    expect(() => parse(file, value)).toThrow(expected);
  });
});

describe("本地导出隔离", () => {
  it.each(["holo", "vinyl"] as const)("%s 署名和匿名均不解析媒体，匿名不泄漏别名、账号、文件名或链接", async style => {
    const chat = parse("云朵罐-uid_bell.json", qq);
    const input = localReportInput(chat, 1, "QQ");
    input.selfAvatarUrl = "https://p3.douyinpic.com/avatar.png";
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("document", { createElement: () => ({ click() {}, remove() {} }), body: { append() {} } });
    vi.useFakeTimers();
    for (const anonymize of [false, true]) {
      const payload = await buildChatReport(input, { anonymize, embedMedia: true });
      expect(payload).toMatchObject({ meta: { source: "QQ", embedMedia: false }, assets: {}, emojiAssets: {}, media: { total: 0, embedded: 0 } });
      const html = renderChatReport(payload, style);
      const { filename } = saveChatReport(payload, style);
      expect(html).not.toMatch(/抖音|Douyin|DY2|avatar-secret|invalid\.example\/media/u);
      expect(html).toContain("QQ 聊天报告");
      expect(html).toContain("connect-src 'none'");
      if (anonymize) {
        expect(filename + html).not.toMatch(/纸风铃|云朵罐|风铃旧名|480001|480002|uid_cloud|uid_bell|q-a|invalid\.example|12345678901/u);
        expect(payload.stats).toMatchObject({ topWords: [], wordCloud: [] });
      } else {
        expect(html).toContain("云朵罐");
        expect(payload.stats.wordCloud).toContainEqual({ word: "咖啡", count: 3 });
      }
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
