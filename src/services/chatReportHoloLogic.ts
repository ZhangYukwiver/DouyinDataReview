/** 《限定闪卡》里所有「从真实数据算出来」的部分。不碰 DOM，测试直接拿 payload 跑。 */
export const holoLogicSource = String.raw`
function createHoloLogic(core){
  var meta=core.meta,S=core.stats,M=core.messages,D=core.dates,N=core.names,num=core.num;
  var said=S.total-S.system;
  /* 属性标签的阈值。按这个顺序判，第一条命中的就是这张卡的属性。 */
  var RULES={
    night:{ratio:.5,timed:20},        /* 21:00–05:00 的消息占一半以上，且有时间的消息不少于 20 条 */
    instant:{seconds:60,samples:10},  /* 双方回复中位数都不超过 60 秒，且各自至少 10 次回复 */
    calls:{count:10,seconds:3600},    /* 通话 10 次以上，且已知时长合计满 1 小时 */
    shares:{ratio:.1,count:20},       /* 分享作品 20 条以上，且占全部发言的 10% 以上 */
    stickers:{ratio:.15,count:20},    /* 表情包 20 张以上，且占全部发言的 15% 以上 */
    opener:{ratio:.7,days:10},        /* 分得清谁先开口的日子不少于 10 天，且一方占 70% 以上 */
    daily:{ratio:.8,span:30},         /* 跨度满 30 天，且 80% 以上的日子都聊了 */
    early:{ratio:.35,timed:20}        /* 05:00–10:00 的消息占 35% 以上 */
  };
  /* 稀有度只按发言条数分档。 */
  var TIERS=[[50000,"UR"],[10000,"SSR"],[1000,"SR"],[100,"R"],[0,"N"]];
  function pct(r){return Math.round(r*100)+"%"}
  function shortSpan(sec){return sec<60?Math.round(sec)+" 秒":sec<3600?Math.round(sec/60)+" 分钟":(Math.round(sec/360)/10)+" 小时"}
  function trait(){
    function T(id,label,metric,meter){return {id:id,label:label,metric:metric,meter:meter==null?null:Math.max(0,Math.min(1,meter))}}
    var r=S.replies,c=S.calls,o=S.openers,i,early=0;
    for(i=5;i<10;i++)early+=S.hours[i];
    if(S.timed>=RULES.night.timed&&S.nightRatio>=RULES.night.ratio)return T("night","夜猫子属性","夜里的话 "+pct(S.nightRatio),S.nightRatio);
    if(r.self.samples>=RULES.instant.samples&&r.peer.samples>=RULES.instant.samples){
      var slow=Math.max(r.self.medianSeconds,r.peer.medianSeconds);
      if(slow<=RULES.instant.seconds)return T("instant","秒回属性","回复中位数 "+shortSpan(slow),1-slow/(RULES.instant.seconds*2));
    }
    if(c.count>=RULES.calls.count&&c.knownSeconds>=RULES.calls.seconds)return T("calls","电话粥属性","通话 "+num(c.count)+" 次 · 共 "+shortSpan(c.knownSeconds),null);
    if(S.shares.count>=RULES.shares.count&&S.shares.count/said>=RULES.shares.ratio)return T("shares","分享欲属性","分享作品 "+num(S.shares.count)+" 条 · 占 "+pct(S.shares.count/said),S.shares.count/said);
    if(S.stickers>=RULES.stickers.count&&S.stickers/said>=RULES.stickers.ratio)return T("stickers","斗图属性","表情包 "+num(S.stickers)+" 张 · 占 "+pct(S.stickers/said),S.stickers/said);
    if(o.known>=RULES.opener.days&&Math.max(o.selfRatio,o.peerRatio)>=RULES.opener.ratio){
      var lead=o.selfRatio>=o.peerRatio?"self":"peer";
      return T("opener","主动属性",core.snippet(N[lead],8)+" 先开口 "+pct(o[lead+"Ratio"]),o[lead+"Ratio"]);
    }
    if(meta.spanDays>=RULES.daily.span&&meta.activeDays/meta.spanDays>=RULES.daily.ratio)
      return T("daily","日更属性",num(meta.spanDays)+" 天里聊了 "+num(meta.activeDays)+" 天",meta.activeDays/meta.spanDays);
    if(S.timed>=RULES.early.timed&&early/S.timed>=RULES.early.ratio)return T("early","早鸟属性","清早的话 "+pct(early/S.timed),early/S.timed);
    return T("plain","日常属性",core.perDay?"有聊天的日子日均 "+num(Math.round(core.perDay))+" 条":"共 "+num(S.total)+" 条",null);
  }
  function rarity(){for(var i=0;i<TIERS.length;i++)if(said>=TIERS[i][0])return {grade:TIERS[i][1],min:TIERS[i][0],next:i?TIERS[i-1][0]:null}}
  /* 卡号：会话 ID + 导出当天的本地日期 + 总条数 + 起始日，做 FNV-1a。同一份导出永远是同一个号。 */
  function fnv(text){var x=0x811c9dc5;for(var i=0;i<text.length;i++){x^=text.charCodeAt(i);x=Math.imul(x,0x01000193)>>>0}return x>>>0}
  function exportDay(){var t=Date.parse(meta.exportedAt);return isNaN(t)?"":new Date(t+meta.timezoneOffsetMinutes*60000).toISOString().slice(0,10)}
  function serial(){var x=fnv([meta.conversationId,exportDay(),S.total,meta.startDate||""].join("|")).toString(16).toUpperCase();x=("00000000"+x).slice(-8);return x.slice(0,4)+"-"+x.slice(4)}
  function at(id){return id?core.indexOf(id):-1}
  function groupStart(date){for(var i=0;i<D.length;i++)if(D[i].date===date)return D[i].start;return -1}
  function firstOf(type){for(var i=0;i<M.length;i++)if(M[i].type===type)return i;return -1}
  /* 卡面每一项数据落到原文里的哪一条。-1 表示没有可跳的地方。 */
  var jumps={
    busiest:at(S.busiestDay&&S.busiestDay.messageId),latest:at(S.latest&&S.latest.messageId),first:at(S.firstLine&&S.firstLine.messageId),
    run:S.longestRun?groupStart(S.longestRun.start):-1,call:at(S.calls.longest?S.calls.longest.messageId:S.firstMessageIds.call),
    share:at(S.firstMessageIds.sharedWork),start:M.length?0:-1,sticker:firstOf("sticker"),image:firstOf("image"),voice:firstOf("voice")
  };
  /* 六格数据：有什么放什么，凑不满六格就退到三格，绝不摆「0 次」。 */
  function cells(){
    var out=[],r=S.replies;
    function push(key,value,unit,label,jump){out.push({key:key,value:String(value),unit:unit,label:label,jump:jump==null?-1:jump})}
    if(meta.activeDays>1)push("days",num(meta.activeDays),"天","有聊天的日子",jumps.start);
    if(S.longestRun&&S.longestRun.days>1)push("run",num(S.longestRun.days),"天","最长连续",jumps.run);
    if(S.busiestDay&&meta.activeDays>1)push("busiest",num(S.busiestDay.count),"条","最热闹 "+S.busiestDay.date.slice(5).replace("-","."),jumps.busiest);
    if(S.calls.count)push("call",num(S.calls.count),"次",S.calls.knownSeconds?"通话 · "+shortSpan(S.calls.knownSeconds):"通话",jumps.call);
    if(S.shares.count)push("share",num(S.shares.count),"条","一起看的作品",jumps.share);
    if(S.latest&&S.latest.localTime)push("latest",S.latest.localTime.slice(11,16),"","最晚一句",jumps.latest);
    if(S.stickers)push("sticker",num(S.stickers),"张","表情包",jumps.sticker);
    if(S.images)push("image",num(S.images),"张","图片",jumps.image);
    if(S.voices)push("voice",num(S.voices),"条","语音",jumps.voice);
    if(r.self.samples&&r.peer.samples){var fast=r.self.medianSeconds<=r.peer.medianSeconds?"self":"peer",v=shortSpan(r[fast].medianSeconds).split(" ");
      push("reply",v[0],v[1],core.snippet(N[fast],5)+" 回复中位数")}
    if(S.spark&&S.spark.days)push("spark",num(S.spark.days),"天","火花");
    if(core.perDay&&meta.activeDays>1)push("perday",num(Math.round(core.perDay)),"条","聊天日均");
    return out.slice(0,out.length>=6?6:out.length>=3?3:out.length);
  }
  /* 每日条带：起止日之间的空日补 0；超过三年按周合并，超过十一年半按四周合并。不足一周不画条带。 */
  function strip(){
    if(!meta.startDate||!meta.endDate||meta.spanDays<7)return null;
    var a=Date.parse(meta.startDate),days=meta.spanDays,size=days<=1095?1:days<=4200?7:28,bins=[],i,max=0,peak=0;
    for(i=0;i<Math.ceil(days/size);i++)bins.push(0);
    for(i=0;i<D.length;i++)if(D[i].date)bins[Math.floor((Date.parse(D[i].date)-a)/86400000/size)]+=D[i].end-D[i].start;
    for(i=0;i<bins.length;i++)if(bins[i]>max){max=bins[i];peak=i}
    return {size:size,bins:bins,max:max,peak:peak,start:meta.startDate};
  }
  /* 条带上第 k 格对应的第一条消息。 */
  function stripJump(s,k){
    var from=new Date(Date.parse(s.start)+k*s.size*86400000).toISOString().slice(0,10);
    for(var i=0;i<D.length;i++)if(D[i].date&&D[i].date>=from)return D[i].start;
    return -1;
  }
  /* 各类消息的构成，条带画不出来时顶上。 */
  function mix(){
    var out=[];for(var k in core.typeCounts)if(core.typeCounts[k])out.push({type:k,label:core.TYPE[k],count:core.typeCounts[k]});
    return out.sort(function(a,b){return b.count-a.count});
  }
  /* 星期 × 钟点的热力格（周一在前），只数有时间的发言。匿名或没有词云时的背面。 */
  function heat(){
    var grid=[],d,hh,max=0,days=[0,0,0,0,0,0,0];
    for(d=0;d<7;d++){grid.push([]);for(hh=0;hh<24;hh++)grid[d].push(0)}
    M.forEach(function(m){
      if(!m.localTime||m.role==="system")return;
      var w=(new Date(m.localTime.slice(0,10)+"T00:00:00Z").getUTCDay()+6)%7,v=++grid[w][Number(m.localTime.slice(11,13))];
      days[w]++;if(v>max)max=v;
    });
    return {grid:grid,max:max,days:days,topDay:max?days.indexOf(Math.max.apply(null,days)):null};
  }
  /* 词云的字号区间和外形跟着词数走：词少就大而圆，词多就细密地排满圆角方形。 */
  function cloudSpec(n){
    return n>=36?{min:30,max:200,gamma:1.15,power:3}:n>=16?{min:42,max:220,gamma:1.1,power:2.6}:n>=6?{min:66,max:250,gamma:1,power:2}:{min:100,max:280,gamma:1,power:2};
  }
  return {RULES:RULES,TIERS:TIERS,said:said,trait:trait,rarity:rarity,serial:serial,exportDay:exportDay,jumps:jumps,cells:cells,strip:strip,stripJump:stripJump,mix:mix,heat:heat,cloudSpec:cloudSpec,shortSpan:shortSpan,pct:pct};
}
`;
