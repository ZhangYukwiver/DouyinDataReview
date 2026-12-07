// 多平台合计的两张页面（story-all-board.html 多平台总览看板 / story-all-canvas.html 多平台年度报告）共用：
// 读工作台算好的合计、隐私换名、和工作台互通消息。页面只展示，不算数。
//   localStorage["content-insights.all"] = { version: 1, generatedAt, all, masked }   （all 的字段见 .report-work/CONTRACT.md；masked = 隐私开着时显示的那份）
//   工作台 → 页面：{ type: "all:privacy", on }
//   页面 → 工作台：all:ready、all:open-canvas、trace:open-dashboard { view: "reportAll" }
(function () {
  "use strict";
  var KEY = "content-insights.all";
  var params = new URLSearchParams(location.search);
  var embedded = window.parent !== window;
  var privacy = params.get("privacy") === "1";
  var subs = [];
  function emit(change) { for (var i = 0; i < subs.length; i++) try { subs[i](change); } catch (e) { console.error(e); } }

  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "null");
      return v && v.version === 1 && v.all && typeof v.all === "object" ? v : null;
    } catch (e) { return null; }
  }

  // 隐私：作者、作品标题、会话、聊天里的词、话题换成占位名（和工作台原来那面卡片墙一样，话题也换成「话题 N」）。
  // 工作台写快照时已经带一份换好的 masked（allTotals.ts 的 scrubAll）；这里是同一套规则的兜底（顶层打开的演示、老快照），
  // 换名顺序和 scrubAll 一样，两边给同一个名字的占位号一致。同一个名字在各处换成同一个占位
  function scrub(all) {
    if (!all) return all;
    var c = JSON.parse(JSON.stringify(all));
    function as(prefix, keyOf) {
      var seen = new Map();
      return function (name) {
        if (name == null || name === "") return name;
        var key = keyOf ? keyOf(name) : name;
        if (!seen.has(key)) seen.set(key, prefix + " " + (seen.size + 1));
        return seen.get(key);
      };
    }
    // 话题按「不分大小写、去开头 #、去空白」比
    var tagKey = function (v) { return String(v).normalize("NFKC").replace(/^#+/, "").replace(/\s+/g, "").toLowerCase(); };
    var person = as("博主"), title = as("作品"), friend = as("会话"), word = as("词"), topic = as("话题", tagKey);
    if (c.topics && c.topics.top) c.topics.top.forEach(function (x) { x.name = topic(x.name); });
    if (c.sign && c.sign.basis && c.sign.basis.topTopic) c.sign.basis.topTopic.name = topic(c.sign.basis.topTopic.name);
    if (c.creators && c.creators.top) c.creators.top.forEach(function (x) { x.name = person(x.name); });
    if (c.recent) c.recent.forEach(function (x) { x.title = title(x.title); x.author = person(x.author); });
    if (c.heat && c.heat.hottest) c.heat.hottest.title = title(c.heat.hottest.title);
    if (c.chat) {
      if (c.chat.top) c.chat.top.forEach(function (x) { x.name = friend(x.name); });
      if (c.chat.share) { c.chat.share.title = title(c.chat.share.title); c.chat.share.author = person(c.chat.share.author); }
      if (c.chat.words && c.chat.words.top) c.chat.words.top.forEach(function (x) { x.name = word(x.name); });
      if (c.chat.sharedWords && c.chat.sharedWords.top) c.chat.sharedWords.top.forEach(function (x) { x.name = topic(x.name); });
      var ct = c.chat.contrast;
      if (ct) c.chat.contrast = { both: (ct.both || []).map(topic), sharedOnly: (ct.sharedOnly || []).map(topic), likedOnly: (ct.likedOnly || []).map(topic) };
    }
    return c;
  }

  if (embedded) addEventListener("message", function (e) {
    if (e.origin !== location.origin || e.source !== window.parent) return;
    var d = e.data || {};
    if (d.type === "all:privacy" && !!d.on !== privacy) { privacy = !!d.on; emit({ privacy: privacy }); }
  });
  addEventListener("storage", function (e) { if (e.key === KEY || e.key === null) emit({ data: true }); });

  function post(type, extra) {
    if (!embedded) return;
    var msg = { type: type };
    if (extra) for (var k in extra) msg[k] = extra[k];
    window.parent.postMessage(msg, location.origin);
  }

  window.AllBridge = {
    KEY: KEY,
    embedded: embedded,
    params: params,
    read: read,
    // 当前该显示的合计：隐私开着就是换过名的
    data: function () { var v = read(); return v ? (privacy ? (v.masked || scrub(v.all)) : v.all) : null; },
    get privacy() { return privacy; },
    scrub: scrub,
    on: function (fn) { subs.push(fn); },
    ready: function () { post("all:ready"); },
    openCanvas: function () { post("all:open-canvas"); },
    back: function () { post("trace:open-dashboard", { view: "reportAll" }); },
  };
})();
