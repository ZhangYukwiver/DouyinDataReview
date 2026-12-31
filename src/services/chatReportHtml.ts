import type { ChatReportPayload } from "./chatReport";
import { vinylBeatSource } from "./chatReportBeat";
import { holoBody, holoCss, holoScript } from "./chatReportHolo";
import { vinylBody, vinylCss, vinylScript } from "./chatReportVinyl";

export const reportTitles = { holo: "限定闪卡", vinyl: "23:00" } as const;
export type ChatReportStyle = keyof typeof reportTitles;

/** Safe in a script[type=application/json] raw-text element. Never interpolate user text elsewhere. */
export function embedReportJson(payload: ChatReportPayload, style: ChatReportStyle = "holo"): string {
  // 词云和闪卡跳转索引只用于限定闪卡。
  const data = style === "holo" ? payload : {
    ...payload, stats: { ...payload.stats, wordCloud: undefined, firstMessageIds: undefined },
  };
  return JSON.stringify(data).replace(/[<>&\u2028\u2029]/gu,
    ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
}

/** Data access shared by standalone reports. No DOM access, so tests run it directly on a payload. */
export const reportCoreSource = String.raw`
function createReportCore(report){
  var meta=report.meta,S=report.stats,M=report.messages,A=report.assets||{},D=report.dateIndex,PAGE=50;
  var names={self:meta.self.name||"我",peer:meta.peer.name||meta.name||"好友",system:"系统",unknown:"身份未知"};
  var TYPE={text:"文字",image:"图片",sticker:"表情包",share:"分享",comment:"转发评论",call:"通话",system:"系统提示",voice:"语音",video:"视频",unknown:"未知消息"};
  var KIND={video:"视频作品",photo:"图文作品",profile:"用户名片",unavailable:"作品已失效"};
  var CHAP={first:"第一句",busiest:"最热闹的一天",call:"最长通话",latest:"最晚的一条",share:"第一次分享",recent:"最近的对话",conversation:"那天的对话"};
  var WEEK=["周日","周一","周二","周三","周四","周五","周六"],WEEK_EN=["SUN","MON","TUE","WED","THU","FRI","SAT"];
  function pad(n){return String(n).padStart(2,"0")}
  function num(n){return Number(n).toLocaleString("en-US")}
  function clock(sec){sec=Math.round(sec);var h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=sec%60;return h?h+":"+pad(m)+":"+pad(s):m+":"+pad(s)}
  function span(sec){sec=Math.round(sec);if(sec<60)return sec+" 秒";var m=Math.floor(sec/60);if(m<60)return m+" 分"+(sec%60?" "+sec%60+" 秒":"");
    var h=Math.floor(m/60);if(h<24)return h+" 小时"+(m%60?" "+m%60+" 分":"");return Math.floor(h/24)+" 天"+(h%24?" "+h%24+" 小时":"")}
  function pct(r,d){return r==null?null:(r*100).toFixed(d||0)+"%"}
  function who(m){return m.role==="self"||m.role==="peer"?names[m.role]:m.senderName||(m.role==="unknown"&&m.senderId)||names[m.role]}
  function time(m){return m&&m.localTime?m.localTime.slice(11,16):null}
  function weekday(date){return new Date(date+"T00:00:00Z").getUTCDay()}
  function dayLabel(date){return date?date.replace(/-/g,".")+" "+WEEK[weekday(date)]:"时间未知"}
  function dayLabelEn(date){return date?date.replace(/-/g,".")+" · "+WEEK_EN[weekday(date)]:"UNDATED"}
  function asset(id){return id&&A[id]||null}
  function emoji(code){return asset((report.emojiAssets||{})[code])}
  function shareLabel(v){return KIND[v.kind]||(v.work?"作品":"分享卡片")}
  /** One-line plain text for any of the ten message types. */
  function line(m){
    var t=m.text||"",d=m.durationSeconds;
    if(m.type==="comment"&&m.comment)return "〔转发评论〕"+(m.comment.text||t);
    if(m.type==="share"&&m.share)return "〔"+shareLabel(m.share)+"〕"+(m.share.title||t);
    if(m.type==="image")return "〔图片〕"+t;
    if(m.type==="sticker")return "〔表情包〕"+t;
    if(m.type==="video")return "〔视频〕"+t;
    if(m.type==="voice")return "〔语音"+(d==null?"":" "+clock(d))+"〕"+t;
    if(m.type==="call")return "〔通话"+(d==null?"":" "+clock(d))+"〕"+t;
    if(m.type==="unknown")return "〔未知消息〕"+t;
    return t;
  }
  /** Short human title for a message, without type brackets. */
  function brief(m){
    var d=m.durationSeconds,t=m.text||"";
    if(m.type==="comment"&&m.comment)return m.comment.text||t||"一条评论";
    if(m.type==="share"&&m.share)return m.share.title||t||shareLabel(m.share);
    if(m.type==="call")return "通话"+(d==null?"":" "+clock(d));
    if(m.type==="voice")return t||"语音"+(d==null?"":" "+clock(d));
    if(m.type==="image")return t||"一张图片";
    if(m.type==="sticker")return t||"一个表情包";
    if(m.type==="video")return t||"一段视频";
    return t||TYPE[m.type];
  }
  function snippet(text,n){var a=Array.from(String(text||"").replace(/\s+/g," ").trim());return a.length>n?a.slice(0,n).join("")+"…":a.join("")}
  var ids=null,hay=null;
  function indexOf(id){if(!ids){ids=new Map();for(var i=0;i<M.length;i++)ids.set(M[i].id,i)}var v=ids.get(id);return v==null?-1:v}
  function haystack(){
    if(!hay)hay=M.map(function(m){var s=m.share||{},c=m.comment||{};
      return [m.id,who(m),m.localTime,TYPE[m.type],m.text,s.title,s.author,s.location,s.subtitle,s.buttonText,s.url,c.author,c.text].filter(Boolean).join(" ").toLocaleLowerCase()});
    return hay;
  }
  /** Indices of every message containing the query, optionally inside one date group. */
  function search(query,group){
    var q=String(query||"").trim().toLocaleLowerCase(),g=group==null?null:D[group],out=[],h=q?haystack():null;
    for(var i=g?g.start:0,end=g?g.end:M.length;i<end;i++)if(!q||h[i].indexOf(q)>=0)out.push(i);
    return out;
  }
  function page(list,p){return list.slice(p*PAGE,(p+1)*PAGE)}
  function pages(list){return Math.ceil(list.length/PAGE)}
  function groupOf(i){var lo=0,hi=D.length-1;while(lo<hi){var mid=(lo+hi)>>1;if(D[mid].end<=i)lo=mid+1;else hi=mid}return D.length?lo:-1}
  /** Seconds since the previous record, only when both carry a time. */
  function gap(i){var a=M[i-1],b=M[i];return a&&b&&a.sentAt&&b.sentAt?(Date.parse(b.sentAt)-Date.parse(a.sentAt))/1000:null}
  var typeCounts={};for(var k in TYPE)typeCounts[k]=0;
  var lastTimed=null;
  for(var i=0;i<M.length;i++){typeCounts[M[i].type]=(typeCounts[M[i].type]||0)+1;if(M[i].localTime&&M[i].role!=="system")lastTimed=i}
  var chapters=report.chapters.map(function(c){var index=indexOf(c.messageId),m=M[index]||M[c.start];
    return {kind:c.kind,name:CHAP[c.kind]||"对话",index:index<0?c.start:index,start:c.start,end:c.end,date:m&&m.localTime?m.localTime.slice(0,10):null,title:snippet(m?brief(m):"",14)}});
  return {report:report,meta:meta,stats:S,messages:M,dates:D,names:names,TYPE:TYPE,KIND:KIND,PAGE:PAGE,pad:pad,num:num,clock:clock,span:span,pct:pct,who:who,time:time,
    dayLabel:dayLabel,dayLabelEn:dayLabelEn,asset:asset,emoji:emoji,shareLabel:shareLabel,line:line,brief:brief,snippet:snippet,indexOf:indexOf,search:search,page:page,pages:pages,
    groupOf:groupOf,gap:gap,typeCounts:typeCounts,lastTimed:lastTimed,chapters:chapters,
    perDay:meta.activeDays?S.timed/meta.activeDays:null,peakShare:S.timed?S.peakCount/S.timed:null};
}
`;

// Standalone file runtime. All user content reaches the page through text nodes, canvas text or img.src with embedded data.
const reportDomSource = String.raw`
var report=JSON.parse(document.getElementById("report-data").textContent),core=createReportCore(report);
function h(tag,props){
  var n=document.createElement(tag),k,i;
  if(props)for(k in props){var v=props[k];if(v==null||v===false)continue;
    if(k==="text")n.textContent=v;else if(k==="class")n.className=v;else if(k==="style")n.style.cssText=v;
    else if(k.slice(0,2)==="on")n.addEventListener(k.slice(2),v);else n.setAttribute(k,v)}
  for(i=2;i<arguments.length;i++)if(arguments[i]!=null&&arguments[i]!==false)n.append(arguments[i]);
  return n;
}
var segmenter=typeof Intl!=="undefined"&&Intl.Segmenter?new Intl.Segmenter("zh",{granularity:"grapheme"}):null;
function graphemes(text){if(!segmenter)return Array.from(text);var out=[],it=segmenter.segment(text)[Symbol.iterator](),r;while(!(r=it.next()).done)out.push(r.value.segment);return out}
/** Bracket codes without embedded images stay literal text. */
function richParts(text){
  var out=[],parts=String(text||"").split(/(\[[^\[\]]{1,8}\])/);
  for(var i=0;i<parts.length;i++){if(!parts[i])continue;var src=core.emoji(parts[i]);out.push(src?{emoji:parts[i],src:src}:{text:parts[i]})}
  return out;
}
function rich(parent,text){
  richParts(text).forEach(function(p){parent.append(p.src?h("img",{class:"emo",alt:p.emoji,src:p.src}):p.text)});
  return parent;
}
function lightbox(content){
  var box=h("div",{class:"lightbox",role:"dialog","aria-label":"查看原文",tabindex:"-1"},content,h("button",{class:"lightbox-x","aria-label":"关闭",text:"×"}));
  function close(){box.remove();removeEventListener("keydown",key,true)}
  function key(e){if(e.key==="Escape"){e.stopPropagation();e.preventDefault();close()}}
  box.addEventListener("click",function(e){if(e.target===box||e.target.className==="lightbox-x")close()});
  addEventListener("keydown",key,true);document.body.append(box);box.focus();
}
function showImage(src,label){lightbox(h("img",{src:src,alt:label||"图片"}))}
function showText(title,text){lightbox(h("article",null,h("h2",{text:title}),rich(h("p"),text)))}
document.title=core.names.peer+" & "+core.names.self+" · "+document.title;
`;

const sharedCss = String.raw`
.lightbox{position:fixed;inset:0;z-index:999;display:grid;place-items:center;padding:24px;background:rgba(4,4,8,.86);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);outline:0;-webkit-user-select:text;user-select:text}
.lightbox>img{max-width:min(92vw,900px);max-height:86vh;border-radius:6px;box-shadow:0 30px 80px rgba(0,0,0,.7);background:#111}
.lightbox>article{width:min(92vw,640px);max-height:80vh;overflow:auto;padding:26px 28px;border-radius:10px;background:#16161b;color:#f1eee6;font:16px/1.75 "PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 30px 80px rgba(0,0,0,.7);border:1px solid rgba(255,255,255,.1)}
.lightbox h2{margin:0 0 12px;font-size:13px;font-weight:600;letter-spacing:.08em;opacity:.6}
.lightbox p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.lightbox .emo{width:1.4em;height:1.4em;vertical-align:-.3em}
.lightbox-x{position:absolute;right:18px;top:14px;width:40px;height:40px;border:0;border-radius:50%;background:rgba(255,255,255,.12);color:#fff;font:26px/1 sans-serif;cursor:pointer}
`;

function page(payload: ChatReportPayload, style: ChatReportStyle, css: string, body: string, script: string) {
  const { source } = payload.meta;
  const label = source === "微信" ? "微信" : source === "QQ" ? "QQ " : "";
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>${reportTitles[style]} · ${label}聊天报告</title><style>${css}${sharedCss}</style></head><body class="${style}">${body}
<script id="report-data" type="application/json">${embedReportJson(payload, style)}</script><script>${reportCoreSource}${reportDomSource}${script}</script></body></html>`;
}

export const chatReportRenderers: Record<ChatReportStyle, (payload: ChatReportPayload) => string> = {
  vinyl: payload => page(payload, "vinyl", vinylCss, vinylBody(payload.meta.source), vinylBeatSource + vinylScript),
  holo: payload => page(payload, "holo", holoCss, holoBody, holoScript),
};
export function renderChatReport(payload: ChatReportPayload, style: ChatReportStyle): string {
  return chatReportRenderers[style](payload);
}
