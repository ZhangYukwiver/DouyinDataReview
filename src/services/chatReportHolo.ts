// 《限定闪卡》：卡包 → 撕开 → 全息闪卡（正面数据 / 背面词云）→ 缩到一角当书签读全部原文。
// 共用内核提供数据、分页、检索、跳转和媒体；这里只管卡面、仪式和阅读界面。
import { holoLogicSource } from "./chatReportHoloLogic";

export const holoCss = String.raw`
:root{
  --ink:#15121c;--ink2:#5d5870;--ink3:#8d88a0;--vio:#5b3df5;--line:rgba(21,18,28,.11);
  --ch:min(calc(100svh - 168px),900px);--cw:calc(var(--ch)*.716);--u:calc(var(--cw)/63);
  --num:"Avenir Next","SF Pro Display","Helvetica Neue","PingFang SC",sans-serif;
  --zh:"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Heiti SC",sans-serif;
  --s0:max(9px,calc(var(--u)*1.05));--s1:max(10px,calc(var(--u)*1.22));--s2:max(11px,calc(var(--u)*1.46));
  --rainbow:linear-gradient(125deg,#ff9ad5 0%,#ffd36e 18%,#9dffc4 36%,#7ad7ff 54%,#b69bff 72%,#ff9ad5 90%);
  --spectrum:#ff9ad5,#ffd36e,#9dffc4,#7ad7ff,#b69bff,#ff9ad5;
  --dots:radial-gradient(circle at 50% 50%,#000 0 .7px,transparent 1.3px) 0 0/7px 7px,radial-gradient(circle at 50% 50%,#000 0 .9px,transparent 1.5px) 3.5px 3.5px/14px 14px;
}
@media (max-width:720px){:root{--cw:min(92vw,calc((100svh - 150px)*.62));--ch:calc(var(--cw)/.62);--u:calc(var(--cw)/63)}}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%}
body{background:#0c0a14;overflow:hidden;font-family:var(--zh);color:var(--ink);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;font-variant-numeric:tabular-nums;font-feature-settings:"tnum"}
button,input,select{font:inherit;color:inherit}
button{background:none;border:0;cursor:pointer}
:focus-visible{outline:2px solid #b69bff;outline-offset:2px}

.stage{position:fixed;inset:0;display:grid;place-items:center;overflow:hidden;overflow:clip;padding:42px 0 104px;-webkit-user-select:none;user-select:none;
  background:radial-gradient(60% 55% at 50% 44%,#2b2447 0%,#151126 55%,#09070f 100%);--rs:.74;--ry0:2%;--cy:0%;--pk:0%;--po:1}
.stage::before{content:"";position:absolute;left:50%;bottom:-30%;width:140vmax;height:70vmax;transform:translateX(-50%);background:radial-gradient(closest-side,rgba(140,110,255,.22),transparent);pointer-events:none}
.stars{position:absolute;inset:0;pointer-events:none}
.stars i{position:absolute;width:var(--s);height:var(--s);background:#fff;opacity:0;clip-path:polygon(50% 0,58% 42%,100% 50%,58% 58%,50% 100%,42% 58%,0 50%,42% 42%);animation:tw var(--d) ease-in-out var(--dl) infinite}
@keyframes tw{0%,100%{opacity:0;transform:scale(.4)}50%{opacity:var(--o);transform:scale(1)}}
.top{position:absolute;top:max(16px,env(safe-area-inset-top));left:16px;right:16px;text-align:center;z-index:20;transition:opacity .4s}
.t1{font:700 12px/1 var(--num);letter-spacing:.46em;padding-left:.46em;background:var(--rainbow);-webkit-background-clip:text;background-clip:text;color:transparent}
.t2{margin:8px auto 0;max-width:min(92vw,560px);font:500 12px/1.3 var(--zh);letter-spacing:.16em;color:rgba(230,224,255,.55);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ctrl{position:absolute;bottom:max(16px,env(safe-area-inset-bottom));left:12px;right:12px;display:flex;flex-direction:column;align-items:center;gap:11px;z-index:20;transition:opacity .4s}
.hint{font:500 13px/1.4 var(--zh);letter-spacing:.18em;color:rgba(236,230,255,.8);text-align:center;min-height:1.4em}
.btns{display:flex;gap:9px;flex-wrap:wrap;justify-content:center}
.btns button{font:600 13px/1 var(--zh);letter-spacing:.1em;color:#efeaff;padding:11px 17px;border-radius:999px;border:1px solid rgba(200,185,255,.32);background:rgba(255,255,255,.06);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);transition:background .25s,opacity .3s}
.btns button:hover{background:rgba(255,255,255,.14)}
.btns .pri{background:var(--rainbow);color:#15121c;border-color:transparent}
.btns [data-on]{display:none}
.stage[data-s=sealed] .btns [data-on~=sealed],.stage[data-s=open] .btns [data-on~=open],.stage:is([data-s=tear],[data-s=rise],[data-s=out]) .btns [data-on~=busy]{display:block}
.stage.reading :is(.top,.ctrl){opacity:0;pointer-events:none}

.scene{position:relative;width:var(--cw);height:var(--ch);z-index:5;--mx:34;--my:28;--bx:66;transform:translate(var(--dx,0px),var(--dy,0px)) scale(var(--ds,1));transition:transform .62s cubic-bezier(.5,0,.15,1)}
.rig{position:absolute;inset:0;transform:translateY(var(--ry0)) scale(var(--rs));transition:transform .7s cubic-bezier(.6,0,.2,1)}
.stage[data-s=rise]{--ry0:20%;--cy:-54%}
.stage:is([data-s=out],[data-s=open]){--rs:1;--ry0:0%;--cy:0%;--pk:78%;--po:0}
.stage.snap :is(.rig,.cardwrap,.packwrap,.pack,.leak,.slit,.strip){transition:none!important}

/* ---------- 卡包 ---------- */
.packwrap{position:absolute;inset:-6% -9% -7%;z-index:3;perspective:1800px;transform:translateY(var(--pk));opacity:var(--po);transition:transform .75s cubic-bezier(.5,0,.3,1),opacity .55s;--pu:calc(var(--cw)*1.18/63);--tear:13%;--tooth:calc(var(--pu)*.9)}
.stage:is([data-s=out],[data-s=open]) .packwrap{pointer-events:none}
.pshadow{position:absolute;inset:6% 4% -3%;background:rgba(0,0,0,.6);filter:blur(26px);border-radius:8px}
.pack{position:absolute;inset:0;transform-style:preserve-3d;transition:transform .7s cubic-bezier(.6,-.1,.2,1.1);cursor:pointer;touch-action:pan-y}
.pack.turned{transform:rotateY(180deg)}
.pside{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden}
.pside.pb{transform:rotateY(180deg)}
.foilbg{background:
    linear-gradient(115deg,transparent calc(var(--mx)*1% - 16%),rgba(255,255,255,.34) calc(var(--mx)*1%),transparent calc(var(--mx)*1% + 16%)),
    repeating-linear-gradient(90deg,rgba(255,255,255,.04) 0 1.5px,transparent 1.5px 5px),
    radial-gradient(90% 60% at 30% 22%,rgba(182,155,255,.55),transparent 60%),
    radial-gradient(80% 60% at 82% 86%,rgba(255,154,213,.34),transparent 60%),
    linear-gradient(160deg,#2c2059,#150f2d 55%,#0e0a1f)}
.pbody{position:absolute;left:0;right:0;top:var(--tear);bottom:0;overflow:hidden;
  -webkit-mask:conic-gradient(from 135deg at 50% 0,transparent 0 90deg,#000 0) top/calc(100%/64) var(--tooth) repeat-x,linear-gradient(#000 0 0) center/100% calc(100% - var(--tooth)*2 + 1px) no-repeat,conic-gradient(from -45deg at 50% 100%,transparent 0 90deg,#000 0) bottom/calc(100%/36) var(--tooth) repeat-x;
  mask:conic-gradient(from 135deg at 50% 0,transparent 0 90deg,#000 0) top/calc(100%/64) var(--tooth) repeat-x,linear-gradient(#000 0 0) center/100% calc(100% - var(--tooth)*2 + 1px) no-repeat,conic-gradient(from -45deg at 50% 100%,transparent 0 90deg,#000 0) bottom/calc(100%/36) var(--tooth) repeat-x}
.pside.pb .pbody{top:0;-webkit-mask-image:conic-gradient(from 135deg at 50% 0,transparent 0 90deg,#000 0),linear-gradient(#000 0 0),conic-gradient(from -45deg at 50% 100%,transparent 0 90deg,#000 0);-webkit-mask-size:calc(100%/36) var(--tooth),100% calc(100% - var(--tooth)*2 + 1px),calc(100%/36) var(--tooth);mask-size:calc(100%/36) var(--tooth),100% calc(100% - var(--tooth)*2 + 1px),calc(100%/36) var(--tooth)}
.pfx{position:absolute;inset:0;pointer-events:none;mix-blend-mode:color-dodge;opacity:.75;
  background:repeating-linear-gradient(115deg,var(--spectrum)) calc(var(--mx)*2%) 0/260% 100%;
  -webkit-mask:var(--dots),radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),#000,transparent 62%);-webkit-mask-composite:source-in;mask:var(--dots),radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),#000,transparent 62%);mask-composite:intersect}
.crimp{position:absolute;left:0;right:0;height:5.5%;background:repeating-linear-gradient(90deg,rgba(255,255,255,.3) 0 1px,rgba(0,0,0,.2) 1px 3px,transparent 3px 5px),linear-gradient(90deg,var(--spectrum)) calc(var(--mx)*1%) 0/200% 100%;opacity:.82}
.crimp.b{bottom:0}.crimp.t{top:0}
.plabel{position:absolute;left:6%;right:6%;top:8%;bottom:10%;display:flex;flex-direction:column;align-items:center;color:#fff;text-align:center}
.plabel .s{font:700 calc(var(--pu)*1.15)/1 var(--num);letter-spacing:.5em;padding-left:.5em;color:rgba(255,255,255,.7)}
.plabel .w{margin-top:calc(var(--pu)*2);font:italic 800 calc(var(--pu)*7)/.92 var(--num);letter-spacing:-.02em;background:var(--rainbow);background-size:200% 100%;background-position:calc(var(--mx)*1%) 0;-webkit-background-clip:text;background-clip:text;color:transparent;padding:0 .1em}
.plabel .n{margin-top:calc(var(--pu)*1.6);max-width:100%;font:600 calc(var(--pu)*2.1)/1.3 var(--zh);letter-spacing:.12em;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.emblem{margin-top:calc(var(--pu)*2.4);width:calc(var(--pu)*15);aspect-ratio:1;flex:none}
.plabel .f{margin-top:auto;font:600 calc(var(--pu)*1.25)/1.7 var(--zh);letter-spacing:.16em;color:rgba(255,255,255,.72)}
.bar{display:block;margin-top:calc(var(--pu)*.9);height:calc(var(--pu)*3.2)}
/* 封条：八节首尾相接，撕到哪一节，哪一节就翘起来 */
.strip{position:absolute;left:0;top:0;width:12.5%;height:calc(var(--tear) + var(--tooth));transform-origin:0 100%;transition:transform .5s cubic-bezier(.3,0,.7,.4),opacity .45s .05s}
.seg{position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:0 100%;transform:rotate(var(--b,0deg))}
.seg .seg{left:100%}
.seg::before{content:"";position:absolute;inset:0 -.5px;
  background:linear-gradient(#0000 0 46%,rgba(255,255,255,.5) 46% 47.5%,#0000 0),repeating-linear-gradient(90deg,rgba(255,255,255,.28) 0 1px,rgba(0,0,0,.2) 1px 3px,transparent 3px 5px),
    linear-gradient(180deg,#0000 46%,rgba(20,14,45,.82) 46%),linear-gradient(90deg,var(--spectrum)) calc(var(--k)*100%/7) 0/800% 100%;
  -webkit-mask:conic-gradient(from 135deg at 50% 0,transparent 0 90deg,#000 0) top/12.5% var(--tooth) repeat-x,linear-gradient(#000 0 0) center/100% calc(100% - var(--tooth)*2 + 1px) no-repeat,conic-gradient(from -45deg at 50% 100%,transparent 0 90deg,#000 0) bottom/12.5% var(--tooth) repeat-x;
  mask:conic-gradient(from 135deg at 50% 0,transparent 0 90deg,#000 0) top/12.5% var(--tooth) repeat-x,linear-gradient(#000 0 0) center/100% calc(100% - var(--tooth)*2 + 1px) no-repeat,conic-gradient(from -45deg at 50% 100%,transparent 0 90deg,#000 0) bottom/12.5% var(--tooth) repeat-x}
.strip.gone{transform:translate(-60%,-190%) rotate(-34deg);opacity:0}
.tearline{position:absolute;left:3%;right:5%;top:calc(var(--tear) + var(--tooth)*.4);border-top:1.5px dashed rgba(255,255,255,.6);transition:opacity .25s;pointer-events:none}
.tearline span{position:absolute;right:0;top:calc(var(--pu)*.9);font:600 calc(var(--pu)*1.25)/1 var(--zh);letter-spacing:.18em;color:rgba(255,255,255,.78);white-space:nowrap}
.stage[data-s=sealed] .tearline span{animation:nudge 1.8s ease-in-out infinite}
@keyframes nudge{0%,100%{transform:translateX(0)}50%{transform:translateX(-7px)}}
.notch{position:absolute;right:-1px;top:calc(var(--tear) - .6%);width:2.6%;height:2.6%;background:#0c0a14;clip-path:polygon(100% 0,0 50%,100% 100%)}
.stage:not([data-s=sealed]) :is(.tearline,.notch){opacity:0}
/* 卡包背面 */
.fin{position:absolute;left:50%;top:5.5%;bottom:5.5%;width:9%;transform:translateX(-50%);background:linear-gradient(90deg,rgba(0,0,0,.34),rgba(255,255,255,.16) 18%,rgba(255,255,255,.05) 50%,rgba(255,255,255,.16) 82%,rgba(0,0,0,.34)),repeating-linear-gradient(0deg,rgba(255,255,255,.1) 0 1px,transparent 1px 4px)}
.pbk{position:absolute;left:8%;right:8%;top:10%;bottom:10%;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto 1fr auto;gap:calc(var(--pu)*3.4) 17%;color:rgba(255,255,255,.86)}
.pbk h3{grid-column:1/-1;display:flex;justify-content:space-between;font:700 calc(var(--pu)*1.25)/1 var(--num);letter-spacing:.3em;color:rgba(255,255,255,.62)}
.pbk dl{display:grid;gap:calc(var(--pu)*2.6);align-content:start}
.pbk dt{font:500 calc(var(--pu)*1.3)/1 var(--zh);letter-spacing:.2em;color:rgba(255,255,255,.52)}
.pbk dd{margin-top:calc(var(--pu)*.8);font:700 calc(var(--pu)*2.3)/1.25 var(--num);overflow-wrap:anywhere}
.pbk dd.sm{font-size:calc(var(--pu)*1.7);line-height:1.4}
.pbk p{font:500 calc(var(--pu)*1.3)/1.7 var(--zh);letter-spacing:.06em;color:rgba(255,255,255,.58);align-self:end}
.pbk .code{align-self:end;text-align:right}
.pbk .code b{display:block;margin-top:calc(var(--pu)*.7);font:700 calc(var(--pu)*1.25)/1 var(--num);letter-spacing:.3em}
.pbk .bar{margin-left:auto;width:100%;height:calc(var(--pu)*4.6)}
.leak{position:absolute;left:-40%;right:-40%;top:-52%;height:120%;z-index:0;pointer-events:none;opacity:calc(var(--tp,0)*.6);transition:opacity .45s;
  background:radial-gradient(50% 50% at 50% 50%,#fff,rgba(226,212,255,.85) 18%,rgba(150,200,255,.4) 40%,transparent 70%)}
.leak::after{content:"";position:absolute;inset:0;background:repeating-conic-gradient(from 0deg at 50% 50%,rgba(255,255,255,.5) 0 2.5deg,transparent 2.5deg 11deg);-webkit-mask:radial-gradient(50% 50% at 50% 50%,#000 10%,transparent 66%);mask:radial-gradient(50% 50% at 50% 50%,#000 10%,transparent 66%)}
.slit{position:absolute;left:-14%;right:-14%;top:calc(7% - var(--u)*2.2);height:calc(var(--u)*4.4);z-index:4;pointer-events:none;opacity:calc(var(--tp,0)*.7);transition:opacity .45s;mix-blend-mode:screen;
  background:radial-gradient(50% 50% at 50% 50%,#fff,rgba(220,205,255,.75) 30%,rgba(122,215,255,.2) 62%,transparent 76%)}
.stage[data-s=rise] :is(.leak,.slit){opacity:1}
.stage:is([data-s=out],[data-s=open]) :is(.leak,.slit){opacity:0}

/* ---------- 卡 ---------- */
.cardwrap{position:absolute;inset:0;z-index:1;perspective:2200px;transform:translateY(var(--cy));transition:transform .7s cubic-bezier(.6,0,.2,1)}
.card{position:absolute;inset:0;transform-style:preserve-3d;--t:calc(var(--u)*.62);touch-action:pan-y}
.stage[data-s=open]:not(.reading) .card{cursor:grab}
.card.drag{cursor:grabbing}
.cshadow{position:absolute;inset:6% 7% -5%;background:rgba(0,0,0,.66);filter:blur(30px);border-radius:20px}
.cglow{position:absolute;inset:-5%;border-radius:calc(var(--u)*6);background:radial-gradient(closest-side,rgba(170,140,255,.5),transparent);filter:blur(26px)}
.edge{position:absolute;top:calc(var(--u)*2.6);bottom:calc(var(--u)*2.6);width:var(--t);background:linear-gradient(90deg,#cfc7e6,#fff 22%,#b9a6ff 44%,#8fe3ff 56%,#fff 78%,#d8d2ea)}
.edge.l{left:0;transform:translateX(-50%) rotateY(90deg)}.edge.r{right:0;transform:translateX(50%) rotateY(90deg)}
.face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:calc(var(--u)*3.1);padding:calc(var(--u)*1.75);overflow:hidden;transform:translateZ(calc(var(--t)/2));
  background:
    repeating-linear-gradient(118deg,rgba(255,255,255,0) 0 1.1px,rgba(255,255,255,.3) 1.1px 1.7px,rgba(255,255,255,0) 1.7px 3.2px),
    linear-gradient(115deg,transparent calc(var(--mx)*1% - 15%),rgba(255,255,255,.78) calc(var(--mx)*1%),transparent calc(var(--mx)*1% + 15%)),
    conic-gradient(from calc(var(--mx)*2.4deg + var(--my)*1.2deg) at 50% 50%,#ff9ad5,#ffd36e,#9dffc4,#7ad7ff,#b69bff,#ff9ad5,#ffd36e,#9dffc4,#7ad7ff,#b69bff,#ff9ad5);
  box-shadow:inset 0 0 0 1px rgba(255,255,255,.4),inset 0 0 calc(var(--u)*1.2) rgba(255,255,255,.35)}
.back{transform:rotateY(180deg) translateZ(calc(var(--t)/2));--mx:var(--bx)}
/* 薄亮边：沿倾斜方向扫过的一圈细高光 */
.face::after{content:"";position:absolute;inset:0;border-radius:inherit;padding:1.5px;pointer-events:none;
  background:linear-gradient(calc(var(--mx)*3.6deg),rgba(255,255,255,0) 20%,#fff 48%,rgba(255,255,255,0) 76%);
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0)}
.panel{position:relative;height:100%;border-radius:calc(var(--u)*1.55);overflow:hidden;display:flex;flex-direction:column;padding:calc(var(--u)*2.3) calc(var(--u)*2.5) calc(var(--u)*1.7);box-shadow:0 0 0 1px rgba(255,255,255,.55),0 0 0 calc(var(--u)*.28) rgba(40,20,90,.16)}
.front .panel{background:radial-gradient(120% 70% at 20% 0%,#fff 0%,#f6f4fb 50%,#ebe8f4 100%)}
.panel>*{position:relative;z-index:1}
/* 箔面三层：镭射纹（点阵 + 斜纹，只在高光附近亮起、颜色跟角度走）→ 箔面色带 → 表层 glare */
.panel>.fx{position:absolute;inset:0;z-index:2;pointer-events:none;border-radius:inherit}
.front .fx.a{mix-blend-mode:multiply;opacity:.8;background:repeating-linear-gradient(115deg,var(--spectrum)) calc(var(--mx)*2.2%) calc(var(--my)*1%)/240% 240%;
  -webkit-mask:var(--dots),radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),#000 10%,rgba(0,0,0,.25) 55%,transparent 85%);-webkit-mask-composite:source-in;mask:var(--dots),radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),#000 10%,rgba(0,0,0,.25) 55%,transparent 85%);mask-composite:intersect}
.front .fx.b{mix-blend-mode:multiply;opacity:.3;z-index:0;background:linear-gradient(115deg,transparent calc(var(--mx)*1% - 34%),rgba(255,170,225,.75) calc(var(--mx)*1% - 12%),rgba(255,232,150,.5) calc(var(--mx)*1%),rgba(140,220,255,.75) calc(var(--mx)*1% + 12%),transparent calc(var(--mx)*1% + 34%))}
.fx.c{background:radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),rgba(255,255,255,.5),rgba(255,255,255,.12) 22%,transparent 46%),
  repeating-linear-gradient(62deg,rgba(255,255,255,.28) 0 .6px,transparent .6px 5px);-webkit-mask:radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),#000,transparent 52%);mask:radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),#000,transparent 52%);opacity:.55}
.dark .fx.a,.art .fx.a{mix-blend-mode:color-dodge;opacity:.85;background:repeating-linear-gradient(115deg,var(--spectrum)) calc(var(--mx)*2.2%) calc(var(--my)*1%)/240% 240%;
  -webkit-mask:var(--dots),radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),#000 8%,rgba(0,0,0,.3) 50%,rgba(0,0,0,.08) 100%);-webkit-mask-composite:source-in;mask:var(--dots),radial-gradient(circle at calc(var(--mx)*1%) calc(var(--my)*1%),#000 8%,rgba(0,0,0,.3) 50%,rgba(0,0,0,.08) 100%);mask-composite:intersect}
.dark .fx.c,.art .fx.c{mix-blend-mode:screen;opacity:.32}
.art>.fx{position:absolute;inset:0;pointer-events:none}

.hdr{display:flex;justify-content:space-between;align-items:flex-start;gap:calc(var(--u)*1.4)}
.hdr>div:first-child{min-width:0;flex:1}
.nm{display:flex;align-items:baseline;font:700 calc(var(--u)*3.3)/1.18 var(--zh);letter-spacing:.01em;min-width:0}
.nm span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nm i{flex:none;font:italic 500 .78em/1 var(--num);color:var(--vio);margin:0 .22em}
.nm.m{font-size:calc(var(--u)*2.6)}
.nm.l{flex-direction:column;align-items:stretch;font-size:max(13px,calc(var(--u)*2.1));line-height:1.3}
.nm.l i{display:none}.nm.l span+i+span::before{content:"× ";font:italic 500 .9em/1 var(--num);color:var(--vio)}
.dt{margin-top:calc(var(--u)*.7);font:600 var(--s1)/1 var(--num);letter-spacing:.1em;color:var(--ink2);white-space:nowrap}
.rar{text-align:right;flex:none}
.rar b{display:block;font:italic 800 calc(var(--u)*3.3)/1 var(--num);letter-spacing:-.01em;padding-right:.08em;background:linear-gradient(120deg,#5b3df5,#d14fb4 55%,#ff9a3d);-webkit-background-clip:text;background-clip:text;color:transparent}
.rar span{display:block;margin-top:calc(var(--u)*.7);font:700 var(--s0)/1 var(--num);letter-spacing:.12em;color:var(--ink2);white-space:nowrap}
.art{position:relative;margin-top:calc(var(--u)*1.6);flex:1 1 calc(var(--u)*20);min-height:calc(var(--u)*15);border-radius:calc(var(--u)*1.2);overflow:hidden;
  background:radial-gradient(circle at 20% 30%,rgba(255,255,255,.5) 0 .6px,transparent 1.2px) 0 0/23px 29px,radial-gradient(circle at 70% 60%,rgba(255,255,255,.35) 0 .5px,transparent 1px) 0 0/17px 19px,radial-gradient(70% 80% at 50% 55%,#2e2658 0%,#161129 60%,#0e0b1c 100%);
  box-shadow:0 0 0 1px rgba(255,255,255,.7),0 0 0 calc(var(--u)*.32) rgba(91,61,245,.2),inset 0 0 calc(var(--u)*3) rgba(0,0,0,.5)}
.art svg{position:absolute;inset:0;width:100%;height:100%;display:block}
.tag{position:absolute;font:700 var(--s0)/1 var(--num);letter-spacing:.14em;color:rgba(255,255,255,.72);white-space:nowrap}
.tag.tl{left:calc(var(--u)*1.3);top:calc(var(--u)*1.3)}.tag.br{right:calc(var(--u)*1.3);bottom:calc(var(--u)*1.3);color:#ffd36e}
.tag.bl{left:calc(var(--u)*1.3);bottom:calc(var(--u)*1.3)}
.type{margin-top:calc(var(--u)*1.4);display:flex;align-items:center;gap:calc(var(--u)*.9);padding:calc(var(--u)*.75) calc(var(--u)*1.3) calc(var(--u)*.75) calc(var(--u)*1);border-radius:999px;background:linear-gradient(90deg,rgba(91,61,245,.11),rgba(255,154,213,.13));box-shadow:inset 0 0 0 1px rgba(91,61,245,.1);font:600 var(--s2)/1.1 var(--zh);white-space:nowrap}
.type svg{width:calc(var(--u)*2.1);height:calc(var(--u)*2.1);flex:none}
.type .mt{margin-left:auto;min-width:0;display:flex;align-items:center;gap:calc(var(--u)*.9);font:500 var(--s1)/1.1 var(--zh);color:var(--ink2)}
.type .mt span{overflow:hidden;text-overflow:ellipsis}
.type .mt i{flex:none;display:block;width:calc(var(--u)*6.5);height:calc(var(--u)*.55);border-radius:99px;background:rgba(21,18,28,.12);overflow:hidden}
.type .mt i::after{content:"";display:block;height:100%;width:var(--w);border-radius:99px;background:linear-gradient(90deg,#b69bff,#5b3df5)}
.hero{margin-top:calc(var(--u)*1.5);display:flex;align-items:flex-end;gap:calc(var(--u)*1.8)}
.big{flex:none;display:flex;align-items:baseline;font:800 calc(var(--u)*6)/.86 var(--num);letter-spacing:-.03em;text-align:left;padding:0}
.big small{font:600 calc(var(--u)*1.6)/1 var(--zh);margin-left:calc(var(--u)*.5);letter-spacing:0;color:var(--ink2)}
.split{flex:1;min-width:0;padding-bottom:calc(var(--u)*.15)}
.split .r{display:flex;justify-content:space-between;gap:calc(var(--u)*1);font:500 var(--s1)/1.2 var(--zh);color:var(--ink2)}
.split .r span{display:flex;align-items:baseline;min-width:0}
.split .r u{text-decoration:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.split .r b{flex:none;font:700 var(--s1)/1.2 var(--num);color:var(--ink);margin-left:.45em}
.split .sb{margin-top:calc(var(--u)*.65);height:calc(var(--u)*.7);border-radius:99px;display:flex;gap:2px;overflow:hidden}
.split .sb i:first-child{background:linear-gradient(90deg,#ff9ad5,#ff6fae)}.split .sb i:last-child{background:linear-gradient(90deg,#7ad7ff,#5b3df5)}
.split .one{font:500 var(--s1)/1.5 var(--zh);color:var(--ink2);text-align:right}
.grid{margin-top:calc(var(--u)*1.5);display:grid;grid-template-columns:repeat(var(--n,3),1fr);border-top:1px solid var(--line)}
.grid>*{display:block;text-align:left;padding:calc(var(--u)*1.05) calc(var(--u)*.4) calc(var(--u)*.95) calc(var(--u)*1.2);border-bottom:1px solid var(--line);border-left:1px solid var(--line);min-width:0;border-radius:0}
.grid>*:nth-child(3n+1){padding-left:calc(var(--u)*.3);border-left:0}
.grid b{display:flex;align-items:baseline;font:700 calc(var(--u)*2.55)/1 var(--num);letter-spacing:-.01em;white-space:nowrap}
.grid b small{font:500 var(--s1)/1 var(--zh);margin-left:.3em;color:var(--ink3)}
.grid span{display:block;margin-top:calc(var(--u)*.6);font:500 var(--s1)/1.2 var(--zh);color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.front button[data-go]{transition:background .2s}
.front button[data-go]:hover{background:rgba(91,61,245,.07)}
.grid button b::after{content:"›";margin-left:auto;font:500 var(--s2)/1 var(--num);color:rgba(91,61,245,.5)}
.days{margin-top:calc(var(--u)*1.3);flex:none}
.dk{display:flex;justify-content:space-between;font:600 var(--s0)/1 var(--zh);letter-spacing:.14em;color:var(--ink2)}
.dk b{font:700 var(--s0)/1 var(--num);color:var(--vio);letter-spacing:.06em}
.days svg{display:block;height:calc(var(--u)*4.6);width:100%;margin-top:calc(var(--u)*.8);cursor:pointer}
.mixbar{margin-top:calc(var(--u)*.8);display:flex;gap:2px;height:calc(var(--u)*.9);border-radius:99px;overflow:hidden}
.mixbar i{background:var(--c)}
.mixkey{margin-top:calc(var(--u)*.8);display:flex;flex-wrap:wrap;gap:calc(var(--u)*.4) calc(var(--u)*1.4);font:500 var(--s1)/1.2 var(--zh);color:var(--ink2);max-height:2.6em;overflow:hidden}
.mixkey i{display:inline-block;width:.6em;height:.6em;border-radius:50%;background:var(--c);margin-right:.4em}
.mixkey b{font:700 var(--s1)/1 var(--num);color:var(--ink);margin-left:.35em}
.emos{margin-top:calc(var(--u)*1.1);display:flex;gap:calc(var(--u)*.7);overflow:hidden}
.emos button{flex:none;display:flex;align-items:center;gap:.42em;padding:calc(var(--u)*.45) calc(var(--u)*1.05) calc(var(--u)*.45) calc(var(--u)*.7);border-radius:999px;background:rgba(91,61,245,.08);box-shadow:inset 0 0 0 1px rgba(91,61,245,.1);font:600 var(--s1)/1.3 var(--zh);white-space:nowrap}
.emos img{width:1.5em;height:1.5em;display:block}
.emos button.txt{padding-left:calc(var(--u)*1.05)}
.emos b{font:600 var(--s1)/1 var(--num);color:var(--ink3)}
.flavor{margin-top:calc(var(--u)*1.15);display:flex;align-items:baseline;gap:calc(var(--u)*1.2);text-align:left;width:100%;padding:0}
.flavor q{flex:1;min-width:0;font:600 calc(var(--u)*1.85)/1.3 var(--zh);quotes:"「" "」";overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.flavor q .emo{width:1.2em;height:1.2em;vertical-align:-.22em}
.flavor span{flex:none;max-width:48%;font:500 var(--s1)/1.3 var(--zh);color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.foot{margin-top:calc(var(--u)*1.1);padding-top:calc(var(--u)*.9);border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:1em;font:700 var(--s0)/1 var(--num);letter-spacing:.16em;color:rgba(21,18,28,.46);white-space:nowrap}
.blank{margin:auto 0;padding:calc(var(--u)*2) 0;text-align:center}
.blank b{display:block;font:700 calc(var(--u)*2.4)/1.3 var(--zh)}
.blank span{display:block;margin-top:calc(var(--u)*1);font:500 var(--s2)/1.7 var(--zh);color:var(--ink2)}

/* 背面 */
.back .panel{color:#f3efff;background:radial-gradient(circle at 20% 30%,rgba(255,255,255,.42) 0 .6px,transparent 1.2px) 0 0/23px 29px,radial-gradient(circle at 70% 60%,rgba(255,255,255,.3) 0 .5px,transparent 1px) 0 0/17px 19px,radial-gradient(100% 60% at 50% 40%,#2a2150 0%,#17122d 60%,#0f0b1f 100%)}
.bh .k{font:700 var(--s0)/1 var(--num);letter-spacing:.42em;background:var(--rainbow);-webkit-background-clip:text;background-clip:text;color:transparent}
.bh h2{margin-top:calc(var(--u)*1.2);font:700 calc(var(--u)*2.9)/1.2 var(--zh)}
.bh h2 b{font:800 1.14em/1 var(--num);margin:0 .12em;background:var(--rainbow);-webkit-background-clip:text;background-clip:text;color:transparent}
.bh p{margin-top:calc(var(--u)*.8);font:500 var(--s1)/1.5 var(--zh);color:rgba(243,239,255,.6)}
.cloudbox{position:relative;margin-top:calc(var(--u)*1.5);flex:1;min-height:0;border-radius:calc(var(--u)*1.4);background:rgba(255,255,255,.035);box-shadow:inset 0 0 0 1px rgba(255,255,255,.09)}
.cloud{position:absolute;inset:calc(var(--u)*1);container-type:inline-size}
.cw{position:absolute;line-height:1;white-space:nowrap;font-family:var(--zh);cursor:pointer}
.cw.v{writing-mode:vertical-rl}
.cw.hl{background:var(--rainbow);background-size:180% 180%;-webkit-background-clip:text;background-clip:text;color:transparent}
.top3{margin-top:calc(var(--u)*1.3);display:flex;gap:calc(var(--u)*.8)}
.top3>*{flex:1;min-width:0;padding:calc(var(--u)*.85) calc(var(--u)*1.1);border-radius:calc(var(--u)*.9);background:rgba(255,255,255,.07);box-shadow:inset 0 0 0 1px rgba(255,255,255,.06);display:flex;align-items:baseline;gap:calc(var(--u)*.7);white-space:nowrap;text-align:left}
.top3 em{flex:none;font:italic 800 var(--s1)/1 var(--num);color:#ffd36e}
.top3 b{min-width:0;overflow:hidden;text-overflow:ellipsis;font:700 var(--s2)/1.2 var(--zh)}
.top3 span{flex:none;margin-left:auto;font:600 var(--s1)/1 var(--num);color:rgba(243,239,255,.6)}
.readall{flex:none;margin-top:calc(var(--u)*1.2);display:flex;justify-content:center;align-items:center;gap:.5em;padding:calc(var(--u)*1.15);min-height:40px;border-radius:999px;background:var(--rainbow);color:#15121c;font:700 var(--s2)/1 var(--zh);letter-spacing:.06em;box-shadow:0 calc(var(--u)*.5) calc(var(--u)*2) rgba(160,130,255,.4),inset 0 1px 0 rgba(255,255,255,.7)}
.readall b{font:700 1em/1 var(--num)}
.back .foot{color:rgba(243,239,255,.42);border-top-color:rgba(255,255,255,.1)}
/* 替代背面：星期 × 钟点热力格 */
.heatbox{margin-top:calc(var(--u)*1.5);flex:1;min-height:0;display:flex;flex-direction:column;justify-content:center;gap:calc(var(--u)*.9);--line:rgba(255,255,255,.1);padding:calc(var(--u)*1.6) calc(var(--u)*1.5);border-radius:calc(var(--u)*1.4);background:rgba(255,255,255,.035);box-shadow:inset 0 0 0 1px rgba(255,255,255,.09)}
.heat{flex:1;min-height:0;display:grid;grid-template-columns:auto repeat(24,1fr);grid-template-rows:repeat(7,1fr);gap:calc(var(--u)*.36);align-items:stretch}
.heat u{align-self:center;text-decoration:none;font:500 var(--s0)/1 var(--zh);color:rgba(243,239,255,.55);padding-right:calc(var(--u)*.7)}
.heat i{border-radius:calc(var(--u)*.3);background:rgba(255,255,255,.055)}
.heat i[style]{background:hsl(calc(300 - var(--v)*130) 90% calc(40% + var(--v)*34%)/calc(.3 + var(--v)*.7))}
.heat i.pk{box-shadow:0 0 0 1px #fff,0 0 calc(var(--u)*1) rgba(255,255,255,.8)}
.hx{display:grid;grid-template-columns:auto repeat(24,1fr);gap:calc(var(--u)*.32);font:600 var(--s0)/1 var(--num);color:rgba(243,239,255,.45)}
.hx u{visibility:hidden;text-decoration:none;font:500 var(--s0)/1 var(--zh);padding-right:calc(var(--u)*.7)}
.hx span{grid-column:span 6}
.heatbox .dk{margin-top:calc(var(--u)*1);color:rgba(243,239,255,.6)}.heatbox .dk b{color:#ffd36e}.heatbox .mixkey{color:rgba(243,239,255,.7)}.heatbox .mixkey b{color:#fff}
.mixlist{display:grid;gap:calc(var(--u)*2.2)}
.mixlist div{display:grid;grid-template-columns:5.5em 1fr auto;align-items:center;gap:calc(var(--u)*1);font:500 var(--s2)/1 var(--zh)}
.mixlist i{height:calc(var(--u)*1.3);border-radius:99px;background:rgba(255,255,255,.08);overflow:hidden}
.mixlist i::after{content:"";display:block;height:100%;width:var(--w);border-radius:99px;background:var(--rainbow)}
.mixlist b{font:700 var(--s2)/1 var(--num)}
.back .blank span{color:rgba(243,239,255,.6);max-width:22em;margin-left:auto;margin-right:auto}
.blank .mark{display:block;width:calc(var(--u)*22);margin:0 auto calc(var(--u)*3)}

/* ---------- 读原文 ---------- */
.dockhit{position:absolute;inset:0;z-index:9;display:none;border-radius:calc(var(--u)*3)}
.stage.reading .dockhit{display:block}
.stage.reading .scene{z-index:40}
.reader{position:absolute;inset:0;z-index:30;display:flex;flex-direction:column;color:#efeaff;background:linear-gradient(180deg,rgba(17,13,32,.96),rgba(10,8,20,.98));backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  opacity:0;visibility:hidden;transform:translateY(18px);transition:opacity .4s,transform .45s cubic-bezier(.3,0,.2,1),visibility 0s .45s;-webkit-user-select:text;user-select:text}
.stage.reading .reader{opacity:1;visibility:visible;transform:none;transition:opacity .4s .1s,transform .45s .1s cubic-bezier(.3,0,.2,1)}
.rh{flex:none;display:flex;align-items:center;justify-content:center;gap:12px;padding:max(12px,env(safe-area-inset-top)) 20px 12px 200px;border-bottom:1px solid rgba(255,255,255,.08)}
.rh .av{flex:none;width:34px;height:34px;border-radius:50%;object-fit:cover;background:var(--rainbow);box-shadow:0 0 0 1.5px rgba(255,255,255,.5)}
.rh .av+.av{margin-left:-20px}
.rh div{min-width:0;flex:0 1 700px}
.rh b{display:block;font:700 15px/1.3 var(--zh);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rh span{display:block;margin-top:2px;font:500 12px/1.3 var(--zh);color:rgba(239,234,255,.55);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rows{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:8px 20px 24px 200px}
.rows>*{max-width:760px;margin-left:auto;margin-right:auto}
.day{position:sticky;top:0;z-index:2;display:flex;justify-content:center;padding:10px 0 8px;pointer-events:none}
.day span{padding:5px 12px;border-radius:99px;background:rgba(36,29,66,.92);box-shadow:inset 0 0 0 1px rgba(255,255,255,.08);font:600 12px/1 var(--zh);letter-spacing:.08em;color:rgba(239,234,255,.72)}
.msg{display:flex;flex-direction:column;align-items:flex-start;margin-top:10px;scroll-margin:70px 0}
.msg.self{align-items:flex-end}
.msg.system{align-items:center}
.msg .meta{display:flex;gap:.6em;align-items:baseline;max-width:86%;font:500 11px/1.4 var(--zh);color:rgba(239,234,255,.5);padding:0 4px 3px}
.msg .meta b{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.msg .meta u{flex:none;text-decoration:none;color:#b69bff}
.msg .meta time{flex:none;font-family:var(--num)}
.bub{max-width:min(86%,560px);padding:9px 13px;border-radius:16px 16px 16px 5px;background:rgba(255,255,255,.08);box-shadow:inset 0 0 0 1px rgba(255,255,255,.06);font:400 15px/1.6 var(--zh);overflow-wrap:anywhere;white-space:pre-wrap;text-align:left}
.msg.self .bub{border-radius:16px 16px 5px 16px;background:linear-gradient(135deg,#5b3df5,#8a5cf6);box-shadow:none}
.msg.system .bub{padding:4px 12px;border-radius:99px;background:none;box-shadow:none;font-size:12px;color:rgba(239,234,255,.55);text-align:center}
.msg.unknown .bub{border:1px dashed rgba(255,255,255,.22);background:none}
.bub p+p,.bub p+.pic,.bub .pic+p,.bub .ph+p,.bub p+.ph{margin-top:6px}
.bub .sub{font-size:12.5px;line-height:1.5;color:rgba(239,234,255,.7)}
.bub .card2{display:block;padding:8px 10px;border-radius:10px;background:rgba(0,0,0,.22)}
.bub .emo{width:1.35em;height:1.35em;vertical-align:-.3em}
.pic{display:block;max-width:min(100%,240px);max-height:280px;border-radius:10px;cursor:zoom-in;background:rgba(0,0,0,.3)}
.msg.sticker .bub,.msg.image .bub.bare{padding:0;background:none;box-shadow:none}
.msg.sticker .pic{max-width:140px;max-height:140px}
.ph{display:inline-block;padding:5px 10px;border-radius:8px;border:1px dashed rgba(255,255,255,.25);font-size:12.5px;color:rgba(239,234,255,.6)}
.msg.hit .bub{animation:hit 1.6s ease-out}
.msg.hit .bub{outline:2px solid #ffd36e;outline-offset:3px}
@keyframes hit{0%{box-shadow:0 0 0 0 rgba(255,211,110,.9)}100%{box-shadow:0 0 0 18px rgba(255,211,110,0)}}
.ctx{margin-top:3px;padding:2px 6px;font:500 11px/1.4 var(--zh);color:#b69bff}
.none{margin-top:18vh;text-align:center;font:500 14px/1.8 var(--zh);color:rgba(239,234,255,.6)}
.rbar{flex:none;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;padding:10px 20px max(10px,env(safe-area-inset-bottom)) 200px;border-top:1px solid rgba(255,255,255,.08);background:rgba(14,11,27,.9)}
.rbar :is(input,select,button){height:42px;border-radius:12px;border:1px solid rgba(200,185,255,.24);background:rgba(255,255,255,.06);color:#efeaff;font:500 14px/1 var(--zh);padding:0 12px}
.rbar input{flex:1 1 180px;min-width:0;max-width:340px}
.rbar input::placeholder{color:rgba(239,234,255,.4)}
.rbar select{flex:0 1 170px;min-width:0;color-scheme:dark}
.rbar button:disabled{opacity:.35;cursor:default}
.rbar .pg{flex:none;min-width:9.5em;text-align:center;font:600 12px/1.3 var(--num);color:rgba(239,234,255,.7);white-space:nowrap}
.rbar .bk{background:var(--rainbow);color:#15121c;font-weight:700;border-color:transparent}
.holo .lightbox{-webkit-user-select:text;user-select:text}

@media (max-width:720px){
  .stage{padding:40px 0 100px;--rs:.8}
  .t1{font-size:11px;letter-spacing:.34em}.t2{font-size:11px}
  .hint{font-size:12px;letter-spacing:.1em}
  .btns button{padding:11px 14px;font-size:12.5px}
  .type .mt i{display:none}
  .flavor{flex-direction:column;gap:calc(var(--u)*.5)}
  .flavor q{width:100%;flex:none}
  .flavor span{max-width:100%}
  .top3 span{display:none}
  .rh{padding:max(10px,env(safe-area-inset-top)) 78px 10px 14px}
  .rows{padding:4px 12px 18px}
  .rbar{padding:8px 10px max(8px,env(safe-area-inset-bottom));gap:7px}
  .rbar input{flex:1 1 52%;max-width:none}
  .rbar select{flex:1 1 34%}
  .rbar .pg{flex:1 1 0;min-width:0;font-size:11px}
  .rbar #prev,.rbar #next{padding:0 9px}
  .rh div{flex:1}
  .rbar :is(input,select,button){height:44px}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:.01ms!important;transition-delay:0s!important;animation:none!important}}
`;

export const holoBody = `<div class="stage" id="stage" data-s="sealed">
  <div class="stars" id="stars" aria-hidden="true"></div>
  <header class="top"><p class="t1" id="t1"></p><p class="t2" id="t2"></p></header>
  <div class="scene" id="scene"><div class="rig">
    <i class="leak"></i><div class="cardwrap"><i class="cshadow"></i><i class="cglow"></i><div class="card" id="card">
      <i class="edge l"></i><i class="edge r"></i>
      <section class="face front" data-face="front" aria-label="闪卡正面"><div class="panel" id="front"></div></section>
      <section class="face back" data-face="back" aria-label="闪卡背面"><div class="panel dark" id="back"></div></section>
    </div></div>
    <div class="packwrap"><i class="pshadow"></i><div class="pack" id="pack" role="button" tabindex="0" aria-label="卡包，撕开它">
      <div class="pside pf">
        <div class="pbody foilbg"><i class="pfx"></i><i class="crimp b"></i><div class="plabel" id="plabel"></div></div>
        <div class="strip" id="strip"></div>
        <div class="tearline"><span>✂ 沿虚线撕开</span></div><i class="notch"></i>
      </div>
      <div class="pside pb"><div class="pbody foilbg"><i class="pfx"></i><i class="crimp t"></i><i class="crimp b"></i><i class="fin"></i><div class="pbk" id="pbk"></div></div></div>
    </div></div><i class="slit"></i>
  </div><button class="dockhit" id="dock" aria-label="回到卡片"></button></div>
  <nav class="ctrl"><p class="hint" id="hint" aria-live="polite"></p>
    <div class="btns"><button id="bPack" data-on="sealed">看卡包背面</button><button id="bSkip" data-on="sealed busy">跳过</button>
      <button id="bFlip" data-on="open">↻ 翻面</button><button id="bRead" class="pri" data-on="open">读全部原文</button><button id="bReset" data-on="open">重新封包</button></div></nav>
  <section class="reader" id="reader" aria-label="全部聊天原文" inert>
    <header class="rh" id="rh"></header>
    <div class="rows" id="rows" tabindex="-1"></div>
    <footer class="rbar"><input id="query" type="search" placeholder="搜索全部原文" aria-label="搜索全部原文" autocomplete="off"><select id="dates" aria-label="按日期筛选"></select>
      <button id="prev" aria-label="上一页">‹ 上一页</button><span class="pg" id="page"></span><button id="next" aria-label="下一页">下一页 ›</button><button class="bk" id="bBack">回到卡片</button></footer>
  </section>
</div>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  <linearGradient id="holo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff9ad5"/><stop offset=".25" stop-color="#ffd36e"/><stop offset=".5" stop-color="#9dffc4"/><stop offset=".75" stop-color="#7ad7ff"/><stop offset="1" stop-color="#b69bff"/></linearGradient>
  <linearGradient id="holoH" x1="0" x2="1"><stop offset="0" stop-color="#b69bff"/><stop offset=".5" stop-color="#7ad7ff"/><stop offset="1" stop-color="#5b3df5"/></linearGradient>
  <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
</defs></svg>`;

export const holoScript = holoLogicSource + String.raw`
(function(){
var L=createHoloLogic(core),S=core.stats,meta=core.meta,M=core.messages,D=core.dates,N=core.names,num=core.num;
function $(s){return document.querySelector(s)}
var stage=$("#stage"),scene=$("#scene"),card=$("#card"),pack=$("#pack"),hint=$("#hint");
var RM=matchMedia("(prefers-reduced-motion:reduce)"),TOUCH=matchMedia("(hover:none)");
function ymd(s){return s.slice(0,10).replace(/-/g,".")}
function svg(html,cls){var d=h("div");d.innerHTML=html;var n=d.firstChild;if(cls)n.setAttribute("class",cls);return n}
var serial=L.serial(),rare=L.rarity(),trait=L.trait(),J=L.jumps;
var years=meta.startDate?meta.startDate.slice(0,4)+(meta.endDate.slice(0,4)!==meta.startDate.slice(0,4)?"—"+meta.endDate.slice(0,4):""):"";
$("#t1").textContent="LIMITED CARD · "+rare.grade;
$("#t2").textContent=N.peer+" × "+N.self+(years?" · "+years:"");

/* ---------- 卡包 ---------- */
function barcode(){
  var bits=parseInt(serial.replace("-",""),16).toString(3)+String(S.total),x=0,bars="";
  for(var i=0;i<bits.length;i++){var w=1+ +bits[i]%3;bars+='<rect x="'+x+'" width="'+w+'" height="30" fill="#fff"/>';x+=w+1+ +bits[i]%2}
  return svg('<svg viewBox="0 0 '+x+' 30" preserveAspectRatio="none">'+bars+'</svg>',"bar");
}
(function(){
  var emblem='<svg viewBox="-50 -50 100 100"><circle r="47" fill="none" stroke="url(#holo)" stroke-width="1.4"/><circle r="42" fill="none" stroke="url(#holo)" stroke-width=".6" stroke-dasharray="1.5 2.5"/>'+
    '<path d="M0 -34 L7 -7 L34 0 L7 7 L0 34 L-7 7 L-34 0 L-7 -7Z" fill="url(#holo)" filter="url(#glow)"/><circle r="4" fill="#fff"/>'+
    '<text y="27" text-anchor="middle" font-family="Avenir Next,sans-serif" font-weight="700" font-size="6" letter-spacing="1.2" fill="#fff" opacity=".85">'+serial+'</text></svg>';
  var facts=[num(S.total)+" 条"];if(meta.spanDays)facts.push(num(meta.spanDays)+" 天");
  var bc=barcode();bc.style.width="calc(var(--pu)*17)";
  $("#plabel").append(h("p",{class:"s",text:"MEMORY PACK"}),h("p",{class:"w"},"TWO",h("br"),"OF US"),h("p",{class:"n",text:N.peer+" × "+N.self}),svg(emblem,"emblem"),
    h("p",{class:"f"},"内含 1 张 · "+rare.grade+" 级",h("br"),facts.join(" · ")),bc);
  var strip=$("#strip"),parent=strip;
  for(var k=0;k<8;k++){var seg=h("i",{class:"seg",style:"--k:"+k});parent.append(seg);parent=seg}
  function row(dt,dd,sm){return h("div",null,h("dt",{text:dt}),h("dd",{class:sm?"sm":"",text:dd}))}
  var left=h("dl",null,row("内含","闪卡 1 张"),row("消息",num(S.total)+" 条"),meta.startDate&&row("起止",ymd(meta.startDate)+(meta.endDate!==meta.startDate?" — "+ymd(meta.endDate):""),true)),
    right=h("dl",null,row("稀有度",rare.grade+(rare.min?" · 满 "+num(rare.min)+" 条":"")),row("属性",trait.label.replace("属性","")),row("封包日期",ymd(L.exportDay()||"")||"—"));
  $("#pbk").append(h("h3",null,h("span",{text:"MEMORY PACK"}),h("span",{text:rare.grade})),left,right,h("p",{text:"沿正面虚线撕开。单个文件，离线可看，不联网。"}),h("div",{class:"code"},barcode(),h("b",{text:serial})));
})();

/* ---------- 正面 ---------- */
function guilloche(){
  var out="";for(var k=0;k<18;k++)out+='<ellipse cx="180" cy="112" rx="172" ry="62" transform="rotate('+k*10+' 180 112)"/>';
  return '<g fill="none" stroke="url(#holo)" stroke-width=".35" opacity=".34">'+out+'</g>';
}
function bloom(){
  var W=360,H=220,cx=W/2,cy=H/2+2,r0=25,R=90,max=Math.max.apply(null,S.hours),has=S.peakHour!=null,out="";
  function pt(a,r){return [(cx+Math.cos(a)*r).toFixed(2),(cy+Math.sin(a)*r).toFixed(2)]}
  for(var hh=0;hh<24;hh++){
    var v=has?S.hours[hh]/max:0,a=hh/24*Math.PI*2-Math.PI/2,w=Math.PI/24*.78,r=has?r0+(v?16:6)+Math.pow(v,.42)*(R-r0-16):r0+16,
      p1=pt(a-w,r0),p2=pt(a-w,r),p3=pt(a+w,r),p4=pt(a+w,r0),t=pt(a,r+6),peak=has&&hh===S.peakHour;
    out+='<path d="M'+p1[0]+' '+p1[1]+' L'+p2[0]+' '+p2[1]+' Q'+t[0]+' '+t[1]+' '+p3[0]+' '+p3[1]+' L'+p4[0]+' '+p4[1]+' Z" fill="'+(peak?"#fff":"url(#holo)")+'" opacity="'+(peak?1:has?(v?(.32+.63*v).toFixed(2):.1):.16)+'"'+(peak?' filter="url(#glow)"':"")+'/>';
  }
  var ring="";[0,6,12,18].forEach(function(hh){var p=pt(hh/24*Math.PI*2-Math.PI/2,R+13);ring+='<text x="'+p[0]+'" y="'+(+p[1]+3)+'" text-anchor="middle" font-family="Avenir Next,sans-serif" font-weight="600" font-size="8" fill="rgba(255,255,255,.45)">'+core.pad(hh)+'</text>'});
  return '<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="xMidYMid slice" role="img" aria-label="24 小时分布">'+
    '<circle cx="'+cx+'" cy="'+cy+'" r="'+(R+4)+'" fill="none" stroke="rgba(255,255,255,.14)" stroke-dasharray="1 3"/>'+guilloche()+out+ring+
    '<circle cx="'+cx+'" cy="'+cy+'" r="'+(r0-3)+'" fill="#120e24" stroke="url(#holo)" stroke-width=".8"/>'+
    (has?'<text x="'+cx+'" y="'+(cy+1)+'" text-anchor="middle" font-family="Avenir Next,sans-serif" font-weight="800" font-size="13" fill="#fff">'+core.pad(S.peakHour)+':00</text>'+
      '<text x="'+cx+'" y="'+(cy+11)+'" text-anchor="middle" font-family="PingFang SC,sans-serif" font-weight="500" font-size="5.6" letter-spacing="1" fill="rgba(255,255,255,.62)">最常相见</text>'
    :'<text x="'+cx+'" y="'+(cy-1)+'" text-anchor="middle" font-family="Avenir Next,sans-serif" font-weight="800" font-size="12" fill="rgba(255,255,255,.75)">--:--</text>'+
      '<text x="'+cx+'" y="'+(cy+10)+'" text-anchor="middle" font-family="PingFang SC,sans-serif" font-weight="500" font-size="5.6" letter-spacing="1" fill="rgba(255,255,255,.55)">时间未知</text>')+'</svg>';
}
var ICONS={night:"M15.5 3.2A9 9 0 1 0 20.8 15 7.2 7.2 0 0 1 15.5 3.2Z",instant:"M13 2 4 14h6l-1 8 9-12h-6z",calls:"M6.5 3h3l1.5 4.5-2 1.5a12 12 0 0 0 6 6l1.5-2 4.5 1.5v3A2.5 2.5 0 0 1 18.5 20 15.5 15.5 0 0 1 4 5.500 2.5 2.5 0 0 1 6.500 3Z",
  shares:"M4 12 20 4l-4 16-4-6zM12 14l8-10",stickers:"M12 3a9 9 0 1 0 9 9c-3 0-9-3-9-9ZM8.500 11a1 1 0 1 0 0-.01ZM8 15q3 3 7 .5",opener:"M4 5h16v10H10l-5 4v-4H4z",daily:"M5 5h14v15H5zM5 9h14M9 3v4M15 3v4M9 13l2 2 4-4",early:"M12 8a5 5 0 0 1 5 5H7a5 5 0 0 1 5-5ZM12 2v3M4 13H2M22 13h-2M5 6l2 2M19 6l-2 2M3 17h18M6 21h12",plain:"M12 3l2.5 6.500L21 12l-6.500 2.500L12 21l-2.500-6.500L3 12l6.500-2.500z"};
function goBtn(cls,index,label){return index>=0?h("button",{class:cls,"data-go":index,"aria-label":label+"，跳到原文"}):h("div",{class:cls})}
var MIXC=["#7a5cff","#ff6fae","#2bb7e8","#f5a623","#3ecf8e","#b69bff","#ff8a5a","#8d88a0","#d14fb4","#5d5870"];
function mixInto(parent){
  var bar=h("p",{class:"mixbar"}),key=h("p",{class:"mixkey"});
  L.mix().forEach(function(x,i){bar.append(h("i",{style:"flex:"+x.count+";--c:"+MIXC[i]}));if(i<5)key.append(h("span",null,h("i",{style:"--c:"+MIXC[i]}),x.label,h("b",{text:num(x.count)})))});
  parent.append(bar,key);
}
function renderFront(){
  var el=$("#front"),b=S.bySender,total=graphemes(N.peer+N.self).length,box=h("div",{class:"fbox",style:"display:contents"});
  var hdr=h("div",{class:"hdr"},h("div",null,h("p",{class:"nm"+(total>18?" l":total>9?" m":""),title:N.peer+" × "+N.self},h("span",{text:N.peer}),h("i",{text:"×"}),h("span",{text:N.self})),
      h("p",{class:"dt",text:meta.startDate?(meta.startDate===meta.endDate?ymd(meta.startDate):ymd(meta.startDate)+" — "+ymd(meta.endDate)):"日期未知"})),
    h("div",{class:"rar"},h("b",{text:rare.grade}),h("span",{text:rare.min?"满 "+num(rare.min)+" 条":"不足 "+num(rare.next)+" 条"})));
  var art=h("div",{class:"art"},svg(bloom()),h("i",{class:"fx a"}),h("i",{class:"fx c"}),h("span",{class:"tag tl",text:"24H"}),
    meta.spanDays?h("span",{class:"tag bl",text:num(meta.spanDays)+" DAYS"}):null,
    S.peakHour!=null?h("span",{class:"tag br",text:core.pad(S.peakHour)+" 点 · "+num(S.peakCount)+" 条"}):null);
  var type=h("div",{class:"type"},svg('<svg viewBox="0 0 24 24"><path d="'+ICONS[trait.id]+'" fill="none" stroke="url(#holoH)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>'),
    h("span",{text:trait.label}),h("span",{class:"mt"},h("span",{text:trait.metric}),trait.meter!=null?h("i",{style:"--w:"+Math.round(trait.meter*100)+"%"}):null));
  var big=goBtn("big",J.start,"全部 "+num(S.total)+" 条");big.append(num(S.total),h("small",{text:"条"}));
  var split=h("div",{class:"split"});
  if(b.known)split.append(h("p",{class:"r"},h("span",null,h("u",{text:N.peer}),h("b",{text:num(b.peer)})),h("span",null,h("u",{text:N.self}),h("b",{text:num(b.self)}))),
    h("p",{class:"sb"},b.peer?h("i",{style:"flex:"+b.peer}):null,b.self?h("i",{style:"flex:"+b.self}):null));
  else if(S.total)split.append(h("p",{class:"one",text:"分不清是谁说的，只按总数算"}));
  el.append(hdr,art);
  if(!S.total){art.after(h("div",{class:"blank"},h("b",{text:"这张卡还是空白的"}),h("span",{text:"这个会话里还没有保存下来的消息。聊过几句、在工作台读取之后再导出，卡面上就有数字了。"})));
    el.append(h("div",{class:"foot"},h("span",{text:"MEMORY PACK"}),h("span",{text:"No."+serial})),h("i",{class:"fx b"}),h("i",{class:"fx a"}),h("i",{class:"fx c"}));return}
  el.append(type,h("div",{class:"hero"},big,split));
  var cells=L.cells();
  if(cells.length){
    var grid=h("div",{class:"grid",style:"--n:"+Math.min(3,cells.length)});
    cells.forEach(function(c){var n=goBtn("cell",c.jump,c.label);n.append(h("b",null,c.value,c.unit?h("small",{text:c.unit}):null),h("span",{text:c.label}));grid.append(n)});
    el.append(grid);
  }
  var st=L.strip(),days=h("div",{class:"days"});
  if(st){
    var bars="";st.bins.forEach(function(v,i){if(v){var hgt=Math.max(4,Math.sqrt(v/st.max)*100);bars+='<rect x="'+(i+.15)+'" y="'+(100-hgt).toFixed(1)+'" width=".7" height="'+hgt.toFixed(1)+'" fill="'+(i===st.peak?"#ff5fa2":"url(#holoH)")+'"/>'}});
    var chart=svg('<svg viewBox="0 0 '+st.bins.length+' 100" preserveAspectRatio="none" role="img" aria-label="每天的消息数，点一下跳到那天"><rect width="100%" height="100" fill="transparent"/><rect y="99" width="100%" height="1" fill="rgba(21,18,28,.12)"/>'+bars+'</svg>');
    chart.addEventListener("click",function(e){e.stopPropagation();var r=chart.getBoundingClientRect(),k=Math.max(0,Math.min(st.bins.length-1,Math.floor((e.clientX-r.left)/r.width*st.bins.length)));
      for(var d=0;d<st.bins.length;d++){if(st.bins[k+d]){k+=d;break}if(st.bins[k-d]){k-=d;break}}
      if(!suppress())openReader(L.stripJump(st,k))});
    days.append(h("p",{class:"dk"},h("span",{text:st.size===1?"每一天":st.size===7?"每一周":"每四周"}),h("span",null,h("b",{text:num(meta.activeDays)})," / "+num(meta.spanDays)+" 天有聊天")),chart);
  }else{
    days.append(h("p",{class:"dk"},h("span",{text:"这些消息里有"}),meta.activeDays?h("span",null,h("b",{text:num(meta.activeDays)})," 天有聊天"):h("span",null,h("b",{text:num(L.said)})," 条发言")));mixInto(days);
  }
  el.append(days);
  if(S.topEmoji.length){
    var emos=h("div",{class:"emos"});
    S.topEmoji.slice(0,3).forEach(function(e){var src=core.emoji(e.code),name=e.code.replace(/^\[|\]$/g,"");
      emos.append(h("button",{class:src?"":"txt","data-q":e.code,"aria-label":"搜索 "+name},src?h("img",{src:src,alt:""}):null,name,h("b",{text:"×"+num(e.count)})))});
    el.append(emos);
  }
  if(S.firstLine&&S.firstLine.text){
    var f=S.firstLine,fl=goBtn("flavor",J.first,"第一句");
    fl.append(rich(h("q"),core.snippet(f.text,40)),h("span",{text:"第一句 · "+core.snippet(N[f.role]||core.who(f),8)+(f.localTime?" · "+ymd(f.localTime):"")}));
    el.append(fl);
  }
  el.append(h("div",{class:"foot"},h("span",{text:"MEMORY PACK"+(L.exportDay()?" · "+ymd(L.exportDay()):"")}),h("span",{text:"No."+serial})),h("i",{class:"fx b"}),h("i",{class:"fx a"}),h("i",{class:"fx c"}));
}

/* ---------- 背面 ---------- */
/* 词云排版：阿基米德螺线 + 矩形碰撞 + 形状遮罩，在 1000 宽的虚拟坐标里排，输出 % 和 cqw，卡片缩放时不重排。
 * ponytail: O(n²) 矩形碰撞，60 个词以内毫秒级；要排几百个词再换四叉树。 */
function cloudLayout(el,words,o){
  var W=1000,H=Math.round(W*o.ratio),ctx=document.createElement("canvas").getContext("2d"),seed=o.seed,boxes=[];
  function rnd(){return (seed=(seed*16807)%2147483647)/2147483647}
  var lo=Math.log(words[words.length-1].count),hi=Math.log(words[0].count);
  function inShape(x,y){return o.shape(x/W*2-1,y/H*2-1)}
  function fits(x,y,w,hh){
    var pts=[[x,y],[x+w,y],[x,y+hh],[x+w,y+hh],[x+w/2,y],[x+w/2,y+hh],[x,y+hh/2],[x+w,y+hh/2]];
    for(var i=0;i<pts.length;i++)if(!inShape(pts[i][0],pts[i][1]))return false;
    for(i=0;i<boxes.length;i++){var b=boxes[i];if(x<b.x+b.w&&b.x<x+w&&y<b.y+b.h&&b.y<y+hh)return false}
    return true;
  }
  el.textContent="";
  words.forEach(function(w,i){
    var t=hi>lo?(Math.log(w.count)-lo)/(hi-lo):words.length>1?1-i/(words.length-1)*.45:1,size=o.min+(o.max-o.min)*Math.pow(t,o.gamma),vert=o.vertical(i),weight=o.weight(i,t),a0=rnd()*Math.PI*2;
    for(var shrink=0;shrink<14&&size>=o.min*.6;shrink++,size*=.9){
      ctx.font=weight+" "+size+"px "+o.font;
      var len=ctx.measureText(w.word).width,pad=size*o.pad,bw=(vert?size:len)+pad*2,bh=(vert?len:size)+pad*2;
      for(var th=0,r=0;r<W;th+=Math.min(.35,5/Math.max(r,1))){
        r=3.2*th;
        var x=W/2+r*Math.cos(a0+th)-bw/2,y=H/2+r*Math.sin(a0+th)*o.ratio-bh/2;
        if(!fits(x,y,bw,bh))continue;
        boxes.push({x:x,y:y,w:bw,h:bh});
        var s=h("span",{class:"cw"+(vert?" v":""),text:w.word,title:w.word+" · "+num(w.count)+" 次","data-q":w.word,
          style:"left:"+(x+pad)/W*100+"%;top:"+(y+pad)/H*100+"%;font-size:"+size/W*100+"cqw;font-weight:"+weight});
        o.decorate(s,i,t);el.append(s);return;
      }
    }
  });
  var x0=W,x1=0,y0=H,y1=0;boxes.forEach(function(b){x0=Math.min(x0,b.x);x1=Math.max(x1,b.x+b.w);y0=Math.min(y0,b.y);y1=Math.max(y1,b.y+b.h)});
  el.style.translate=boxes.length?((W-x0-x1)/2/W*100).toFixed(2)+"% "+((H-y0-y1)/2/H*100).toFixed(2)+"%":"";
  return boxes.length;
}
var TINTS=["#ffc2e2","#c6f6dc","#bfe6ff","#dccfff","#ffe9a8"],words=S.wordCloud||[];
function layoutCloud(){
  var el=$("#cloud");if(!el||!el.offsetWidth)return;
  var w=el.offsetWidth,hh=el.offsetHeight,spec=L.cloudSpec(words.length),hot=Math.min(8,Math.ceil(words.length/3));
  for(var k=1,placed=0;placed<words.length&&k>.5;k*=.88)placed=cloudLayout(el,words,{ratio:hh/w,seed:9,font:'"PingFang SC","Hiragino Sans GB",sans-serif',min:Math.max(spec.min*k,11/w*1000),max:spec.max*k,gamma:spec.gamma,pad:.1,
    shape:function(x,y){return Math.pow(Math.abs(x),spec.power)+Math.pow(Math.abs(y),spec.power)<.97},
    vertical:function(i){return words.length>=16&&i>2&&i%4===2},
    weight:function(i,t){return i<hot?800:t>.4?600:500},
    decorate:function(s,i,t){if(i<hot){s.classList.add("hl");s.style.backgroundPosition=(i*37)%100+"% "+(i*53)%100+"%"}else{s.style.color=TINTS[i%5];s.style.opacity=(.6+.4*t).toFixed(2)}}});
  $("#wn").textContent=placed;
}
function renderBack(){
  var el=$("#back"),read=h("button",{class:"readall",id:"readall"},"打开全部 ",h("b",{text:num(S.total)})," 条聊天 →"),heat=L.heat();
  if(!S.total){
    el.append(h("div",{class:"bh"},h("p",{class:"k",text:"REVERSE"}),h("h2",{text:"还没有可以读的原文"})),h("div",{class:"blank"},svg('<svg viewBox="-50 -50 100 100"><circle r="47" fill="none" stroke="url(#holo)" stroke-width="1"/><circle r="40" fill="none" stroke="url(#holo)" stroke-width=".5" stroke-dasharray="1.5 2.5"/><path d="M0 -30 L6 -6 L30 0 L6 6 L0 30 L-6 6 L-30 0 L-6 -6Z" fill="url(#holo)" filter="url(#glow)"/><circle r="3.5" fill="#fff"/></svg>',"mark"),
      h("span",{text:"等这个会话里有了消息，背面会排出你们说得最多的词，还能从这里打开全部聊天。"})));
  }else if(words.length){
    el.append(h("div",{class:"bh"},h("p",{class:"k",text:"WORDS WE SAID"}),h("h2",null,"说得最多的",h("b",{id:"wn",text:words.length}),"个词"),h("p",{text:"字越大，说得越多 · 点一个词，看它出现在哪些话里"})),
      h("div",{class:"cloudbox"},h("div",{class:"cloud",id:"cloud"})));
    var top=h("div",{class:"top3"});
    words.slice(0,3).forEach(function(w,i){top.append(h("button",{"data-q":w.word,"aria-label":"搜索 "+w.word},h("em",{text:"#"+(i+1)}),h("b",{text:w.word}),h("span",{text:num(w.count)})))});
    el.append(top,read);
  }else if(heat.max){
    var WK=["周一","周二","周三","周四","周五","周六","周日"],grid=h("div",{class:"heat",role:"img","aria-label":"星期和钟点的消息分布"});
    heat.grid.forEach(function(row,d){grid.append(h("u",{text:WK[d]}));row.forEach(function(v,hh){grid.append(h("i",{class:v===heat.max?"pk":"",style:v?"--v:"+Math.sqrt(v/heat.max).toFixed(3):null,title:WK[d]+" "+core.pad(hh)+" 点 · "+num(v)+" 条"}))})});
    var axis=h("div",{class:"hx"},h("u",{text:"周一"}));["00","06","12","18"].forEach(function(t){axis.append(h("span",{text:t}))});
    el.append(h("div",{class:"bh"},h("p",{class:"k",text:"WHEN WE TALK"}),h("h2",{text:"一周里，话都落在哪些钟点"}),
        h("p",{text:meta.anonymized?"匿名导出不带词云，背面换成每个钟点的消息数 · 越亮越多":"重复说过的词还排不成词云，背面换成每个钟点的消息数 · 越亮越多"})),
      (function(){var box=h("div",{class:"heatbox"},grid,axis,h("p",{class:"dk"},h("span",{text:"这些消息里有"}),h("span",null,h("b",{text:num(L.said)})," 条发言")));mixInto(box);return box})());
    var chips=h("div",{class:"top3"});
    chips.append(h("div",null,h("em",{text:"最常"}),h("b",{text:WK[heat.topDay]}),h("span",{text:num(heat.days[heat.topDay])})),
      h("div",null,h("em",{text:"钟点"}),h("b",{text:core.pad(S.peakHour)+":00"}),h("span",{text:num(S.peakCount)})),
      h("div",null,h("em",{text:"夜里"}),h("b",{text:L.pct(S.nightRatio)}),h("span",{text:num(S.night)})));
    el.append(chips,read);
  }else{
    var list=h("div",{class:"mixlist"}),mix=L.mix();
    mix.forEach(function(x){list.append(h("div",null,h("span",{text:x.label}),h("i",{style:"--w:"+Math.max(3,x.count/mix[0].count*100)+"%"}),h("b",{text:num(x.count)})))});
    el.append(h("div",{class:"bh"},h("p",{class:"k",text:"WHAT WE SENT"}),h("h2",null,"这",h("b",{text:num(S.total)}),"条都是什么"),
        h("p",{text:meta.anonymized?"匿名导出不带词云，这些消息也没有时间，背面只列各类消息的数量":"这些消息没有可用的词和时间，背面只列各类消息的数量"})),
      h("div",{class:"heatbox"},list),read);
  }
  el.append(h("div",{class:"foot"},h("span",{text:"REVERSE · "+rare.grade}),h("span",{text:"No."+serial})),h("i",{class:"fx a"}),h("i",{class:"fx c"}));
}
renderFront();renderBack();
requestAnimationFrame(layoutCloud);
var lastW=0;addEventListener("resize",function(){var c=$("#cloud");if(c&&Math.abs(c.offsetWidth-lastW)>4){lastW=c.offsetWidth;layoutCloud()}if(reading)dock()});
(function(){var out="";for(var i=0;i<40;i++){var r=function(n){return (Math.sin(i*77.3+n*11.9)+1)/2};
  out+='<i style="left:'+r(1)*100+'%;top:'+r(2)*78+'%;--s:'+(4+r(3)*9)+'px;--o:'+(.3+r(4)*.7)+';--d:'+(2.5+r(5)*4)+'s;--dl:'+(-r(6)*6)+'s"></i>'}$("#stars").innerHTML=out})();

/* ---------- 倾斜、箔面、翻面 ---------- */
var pose={a:0,target:0,v:0,rx:0,ry:0,trx:0,try:0,mx:34,my:28,tmx:34,tmy:28},raf=0,oriented=false,beta0=null,reading=false,dragged=0;
function flipped(){return Math.round(pose.target/180)%2!==0}
function suppress(){return performance.now()-dragged<350}
function paint(){
  card.style.transform="rotateX("+pose.rx.toFixed(2)+"deg) rotateY("+(pose.a+pose.ry).toFixed(2)+"deg)";
  var sweep=Math.sin(pose.a*Math.PI/180)*45,mx=Math.max(0,Math.min(100,pose.mx+sweep));
  scene.style.setProperty("--mx",mx.toFixed(1));scene.style.setProperty("--bx",(100-mx).toFixed(1));scene.style.setProperty("--my",pose.my.toFixed(1));
}
function settle(){
  var f=flipped();stage.classList.toggle("flipped",f);
  $("[data-face=front]").inert=f;$("[data-face=back]").inert=!f;
  if(stage.dataset.s==="open")hint.textContent=f?"拖动或点一下，翻回正面":"拖动或点一下卡片翻面 · 点数字直达原文";
}
function frame(now){
  raf=0;
  var drifting=!RM.matches&&!reading&&!drag&&TOUCH.matches&&!oriented&&stage.dataset.s!=="tear"&&!document.hidden;
  if(drifting){pose.tmx=50+36*Math.sin(now/2300);pose.tmy=45+28*Math.cos(now/3100);if(stage.dataset.s==="open"){pose.try=3.2*Math.sin(now/2300);pose.trx=2.2*Math.cos(now/3100)}}
  if(!drag){var d=pose.target-pose.a;pose.v+=(d*.055-pose.v*.3);pose.a+=pose.v;if(Math.abs(d)<.05&&Math.abs(pose.v)<.05){pose.a=pose.target;pose.v=0}}
  pose.rx+=(pose.trx-pose.rx)*.14;pose.ry+=(pose.try-pose.ry)*.14;pose.mx+=(pose.tmx-pose.mx)*.16;pose.my+=(pose.tmy-pose.my)*.16;
  paint();
  var busy=drag||pose.a!==pose.target||Math.abs(pose.trx-pose.rx)>.02||Math.abs(pose.try-pose.ry)>.02||Math.abs(pose.tmx-pose.mx)>.1||Math.abs(pose.tmy-pose.my)>.1;
  if(busy||drifting)kick();
}
function kick(){if(!raf)raf=requestAnimationFrame(frame)}
function flipTo(target){
  pose.target=target;settle();
  if(RM.matches){pose.a=target;pose.v=0;paint()}else kick();
}
function flip(){if(stage.dataset.s==="open"&&!reading)flipTo((Math.round(pose.target/180)+1)*180)}
var drag=null;
card.addEventListener("pointerdown",function(e){
  if(stage.dataset.s!=="open"||reading||e.button)return;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,a0:pose.a,moved:false,lx:e.clientX,lt:e.timeStamp,v:0};
});
addEventListener("pointermove",function(e){
  if(drag&&e.pointerId===drag.id){
    var dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!drag.moved){if(Math.abs(dx)<8||Math.abs(dx)<Math.abs(dy))return;drag.moved=true;card.classList.add("drag");try{card.setPointerCapture(drag.id)}catch(err){}}
    var dt=Math.max(1,e.timeStamp-drag.lt);drag.v=.6*drag.v+.4*(e.clientX-drag.lx)/dt;drag.lx=e.clientX;drag.lt=e.timeStamp;
    pose.a=drag.a0+dx/card.offsetWidth*170;pose.trx=Math.max(-10,Math.min(10,-dy/14));pose.tmy=Math.max(0,Math.min(100,50+dy/3));
    if(RM.matches)return;kick();return;
  }
  if(e.pointerType==="mouse"&&!reading){
    var x=e.clientX/innerWidth,y=e.clientY/innerHeight;pose.tmx=x*100;pose.tmy=y*100;
    if(stage.dataset.s==="open"&&!RM.matches){pose.try=(x-.5)*18;pose.trx=(.5-y)*13}
    kick();
  }
});
function endDrag(e){
  if(!drag||e.pointerId!==drag.id)return;
  var d=drag;drag=null;card.classList.remove("drag");
  if(!d.moved)return;
  dragged=performance.now();pose.trx=0;
  /* 惯性：松手时的速度往前带 160 毫秒，再吸到最近的一面，弹簧带一点回弹 */
  var throwTo=pose.a+d.v*160/card.offsetWidth*170,side=Math.round(throwTo/180);
  side=Math.max(Math.round(d.a0/180)-1,Math.min(Math.round(d.a0/180)+1,side));
  pose.v=RM.matches?0:d.v*16/card.offsetWidth*170;flipTo(side*180);
}
addEventListener("pointerup",endDrag);addEventListener("pointercancel",endDrag);
document.documentElement.addEventListener("pointerleave",function(){pose.trx=pose.try=0;kick()});
card.addEventListener("click",function(e){
  if(suppress()){e.preventDefault();e.stopPropagation();return}
  var go=e.target.closest("[data-go]"),q=e.target.closest("[data-q]");
  if(e.target.closest("#readall"))openReader(-1);
  else if(go)openReader(+go.getAttribute("data-go"));
  else if(q)openReader(-1,q.getAttribute("data-q"));
  else if(!e.target.closest(".days svg"))flip();
},true);
addEventListener("deviceorientation",function(e){
  if(e.gamma==null||e.beta==null||RM.matches)return;
  if(beta0==null)beta0=e.beta;
  oriented=true;
  var gx=Math.max(-1,Math.min(1,e.gamma/28)),gy=Math.max(-1,Math.min(1,(e.beta-beta0)/28));
  pose.tmx=50+gx*46;pose.tmy=50+gy*40;
  if(stage.dataset.s==="open"&&!reading){pose.try=gx*11;pose.trx=-gy*8}
  kick();
});
document.addEventListener("visibilitychange",kick);

/* ---------- 撕包仪式：撕 0.5s → 抽卡 0.65s → 落包放大 0.75s ---------- */
var seq=0,tearP=0,segs=[].slice.call(document.querySelectorAll(".seg")),strip=$("#strip"),HINT0="点一下卡包，或按住封条向左撕开";
function setTear(p){
  tearP=p;
  segs.forEach(function(s,k){var lift=Math.max(0,Math.min(1,p*8-(7-k)));s.style.setProperty("--b",(-lift*(k?13:9)).toFixed(2)+"deg")});
  scene.style.setProperty("--tp",p.toFixed(3));
}
function later(ms,fn){var mine=seq;setTimeout(function(){if(mine===seq)fn()},RM.matches?0:ms)}
function finish(){
  var mine=++seq,from=tearP,t0=performance.now(),dur=RM.matches?0:500*(1-from)+60;
  stage.dataset.s="tear";hint.textContent="";pack.classList.remove("turned");
  (function step(now){
    if(mine!==seq)return;
    var k=dur?Math.min(1,(now-t0)/dur):1;setTear(from+(1-from)*(1-Math.pow(1-k,2)));
    if(k<1)return requestAnimationFrame(step);
    strip.classList.add("gone");stage.dataset.s="rise";
    later(650,function(){stage.dataset.s="out";later(750,opened)});
  })(t0);
  if(typeof DeviceOrientationEvent!=="undefined"&&DeviceOrientationEvent.requestPermission)try{DeviceOrientationEvent.requestPermission().catch(function(){})}catch(e){}
}
function opened(){stage.dataset.s="open";settle();kick()}
function open(){if(stage.dataset.s==="sealed")finish()}
function skip(){
  if(stage.dataset.s==="open")return;
  seq++;stage.classList.add("snap");setTear(1);strip.classList.add("gone");pack.classList.remove("turned");opened();
  requestAnimationFrame(function(){requestAnimationFrame(function(){stage.classList.remove("snap")})});
}
function reset(){
  if(reading)closeReader();
  seq++;pose.target=pose.a=pose.v=0;pose.trx=pose.try=0;paint();settle();
  strip.classList.remove("gone");setTear(0);pack.classList.remove("turned");stage.dataset.s="sealed";hint.textContent=HINT0;kick();
}
function turnPack(){if(stage.dataset.s!=="sealed")return;var t=pack.classList.toggle("turned");$("#bPack").textContent=t?"看卡包正面":"看卡包背面";hint.textContent=t?"卡包背面 · 再点一下卡包翻回来":HINT0}
var tear=null;
pack.addEventListener("pointerdown",function(e){if(stage.dataset.s==="sealed"&&!pack.classList.contains("turned")&&!e.button)tear={id:e.pointerId,x:e.clientX,moved:false}});
addEventListener("pointermove",function(e){
  if(!tear||e.pointerId!==tear.id)return;
  var dx=tear.x-e.clientX;
  if(!tear.moved){if(dx<8)return;tear.moved=true;try{pack.setPointerCapture(tear.id)}catch(err){}}
  setTear(Math.max(0,Math.min(1,dx/(pack.getBoundingClientRect().width*.8))));
  if(tearP>=1){tear=null;dragged=performance.now();finish()}
});
function endTear(e){
  if(!tear||e.pointerId!==tear.id)return;
  var moved=tear.moved;tear=null;
  if(!moved)return;
  dragged=performance.now();
  if(tearP>.3)return finish();
  /* 没撕过三成就松手：封条弹回去 */
  var mine=++seq,from=tearP,t0=performance.now();
  (function back(now){if(mine!==seq)return;var k=Math.min(1,(now-t0)/220);setTear(from*(1-k));if(k<1)requestAnimationFrame(back)})(t0);
}
addEventListener("pointerup",endTear);addEventListener("pointercancel",endTear);
pack.addEventListener("click",function(){if(suppress())return;if(pack.classList.contains("turned"))turnPack();else open()});
$("#bPack").onclick=turnPack;$("#bSkip").onclick=skip;$("#bFlip").onclick=flip;$("#bReset").onclick=reset;$("#bRead").onclick=function(){openReader(-1)};
addEventListener("keydown",function(e){
  if(/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)){if(e.key==="Escape")e.target.blur();return}
  if(e.key==="Escape"){if(reading)closeReader();else if(stage.dataset.s!=="open")skip();return}
  if(reading||document.querySelector(".lightbox"))return;
  if((e.key==="Enter"||e.key===" ")&&(e.target===pack||e.target===document.body)){e.preventDefault();if(stage.dataset.s==="sealed")open();else flip()}
  else if(e.key==="f"||e.key==="F")flip();
  else if(e.key==="r"||e.key==="R")reset();
});

/* ---------- 读原文：卡片缩到一角当书签 ---------- */
var view={list:[],p:0,focus:-1},rows=$("#rows"),query=$("#query"),dates=$("#dates"),reader=$("#reader");
function avatar(role){var src=core.asset(meta[role].avatar);return src?h("img",{class:"av",src:src,alt:""}):null}
$("#rh").append(avatar("peer")||"",avatar("self")||"",h("div",null,h("b",{text:N.peer+" × "+N.self}),h("span",{text:"全部 "+num(S.total)+" 条原文"+(meta.startDate?" · "+ymd(meta.startDate)+" — "+ymd(meta.endDate):"")})));
dates.append(h("option",{value:"all",text:"全部日期"}));
D.forEach(function(g,i){dates.append(h("option",{value:i,text:(g.date||"时间未知")+" · "+(g.end-g.start)+" 条"}))});
function bubble(i){
  var m=M[i],s=m.share,c=m.comment,bub=h("div",{class:"bub"}),bare=true;
  var node=h("div",{class:"msg "+m.role+" "+m.type,id:"row-"+i,"data-i":i},
    m.role!=="system"&&h("div",{class:"meta"},h("b",{text:core.who(m)}),m.type!=="text"&&h("u",{text:core.TYPE[m.type]}),h("time",{text:core.time(m)||"--:--"})),bub);
  function pic(id,label){var src=core.asset(id);bub.append(src?h("img",{class:"pic",src:src,alt:label,onclick:function(e){e.stopPropagation();showImage(src,label)}}):h("span",{class:"ph",text:label+"未内嵌"}))}
  if(m.text&&!(m.type==="share"&&s&&/^\[[^\]]+\]$/.test(m.text))){bub.append(rich(h("p"),m.text));bare=false}
  if(m.type==="image"||m.type==="sticker")pic(m.image,core.TYPE[m.type]);
  if(m.type==="video"){pic(m.poster,"视频封面");bub.append(h("p",{class:"sub",text:"视频本体不随文件导出"}));bare=false}
  if(m.type==="voice"||m.type==="call"){bub.append(h("p",{class:"sub",text:(m.type==="call"?"通话 ":"语音 ")+(m.durationSeconds==null?"时长未知":core.clock(m.durationSeconds))+(m.transcription?" · "+{done:"已转写",unavailable:"暂无转写",failed:"转写失败"}[m.transcription]:"")}));bare=false}
  if(c){bub.append(rich(h("p",{class:"card2"}),"「"+(c.text||"")+"」"+(c.author?" —— "+c.author:"")));bare=false;
    if(c.mediaType==="video")bub.append(h("span",{class:"ph",text:"评论视频未内嵌"}));else if(c.mediaType)pic(c.image,"评论附件")}
  if(s){var box=h("div",{class:"card2"},rich(h("p"),s.title||core.shareLabel(s)),h("p",{class:"sub",text:[core.shareLabel(s),s.author&&"@"+s.author,s.subtitle,s.location,s.buttonText,s.multiImage?"多图":null,s.url].filter(Boolean).join(" · ")}));
    bub.append(box);bare=false;if(s.kind!=="profile"&&(s.cover||s.work))pic(s.cover,"作品封面")}
  if(m.type==="unknown"&&!m.text){bub.append(h("p",{class:"sub",text:"未知类型的消息"}));bare=false}
  if(!bub.firstChild)bub.append(h("p",{class:"sub",text:core.TYPE[m.type]}));
  if(bare&&m.type==="image")bub.classList.add("bare");
  if(filtered())node.append(h("button",{class:"ctx","data-ctx":i,text:"看前后文 ›"}));
  return node;
}
function filtered(){return query.value.trim()!==""||dates.value!=="all"}
function draw(){
  var out=[],last,pages=core.pages(view.list);
  core.page(view.list,view.p).forEach(function(i){var d=M[i].localTime?M[i].localTime.slice(0,10):null;if(d!==last||!out.length){out.push(h("div",{class:"day"},h("span",{text:core.dayLabel(d)})));last=d}out.push(bubble(i))});
  if(!out.length)out.push(h("div",{class:"none",text:M.length?"没有找到包含这些字的原文。换个词，或者把日期改回「全部日期」。":"这个会话里还没有消息。"}));
  rows.replaceChildren.apply(rows,out);rows.scrollTop=0;
  $("#page").textContent=num(view.list.length)+" 条 · "+(pages?view.p+1:0)+"/"+pages;
  $("#prev").disabled=view.p===0;$("#next").disabled=view.p+1>=pages;
  var hit=view.focus>=0&&document.getElementById("row-"+view.focus);
  if(hit){hit.classList.add("hit");reveal(hit)}
  pinned=hit||null;
}
/* 比屏幕还高的消息对齐到顶部，其余的放在中间。只动原文列表自己的滚动：浏览器自带的「滚到可见」会把外层的舞台也一起卷走，回到卡片时卡片就被裁掉 */
function reveal(n){var d=n.getBoundingClientRect().top-rows.getBoundingClientRect().top,gap=rows.clientHeight-n.offsetHeight;rows.scrollTop+=d-(gap<80?70:gap/2)}
var pinned=null;
rows.addEventListener("load",function(){if(pinned&&pinned.isConnected)reveal(pinned)},true);
["wheel","touchstart","pointerdown","keydown"].forEach(function(t){rows.addEventListener(t,function(){pinned=null},{passive:true})});
function filter(){var v=dates.value;view.list=core.search(query.value,v==="all"?null:+v);view.p=0;view.focus=-1;draw()}
function show(index){query.value="";dates.value="all";view.list=core.search("",null);view.focus=index;view.p=index>0?Math.floor(index/core.PAGE):0;draw()}
var timer=0;query.addEventListener("input",function(){clearTimeout(timer);timer=setTimeout(filter,160)});
dates.addEventListener("change",filter);
$("#prev").onclick=function(){view.p--;view.focus=-1;draw()};$("#next").onclick=function(){view.p++;view.focus=-1;draw()};
rows.addEventListener("click",function(e){var c=e.target.closest("[data-ctx]");if(c)show(+c.getAttribute("data-ctx"))});
/* 书签的位置：手机在右上角（不挡底部的操作栏），桌面在左下角 */
function dock(){
  scene.style.setProperty("--ds","1");scene.style.setProperty("--dx","0px");scene.style.setProperty("--dy","0px");
  var keep=scene.style.transition;scene.style.transition="none";
  var r=scene.getBoundingClientRect(),small=innerWidth<=720,w=small?44:132,k=w/r.width,hh=r.height*k,
    cx=small?innerWidth-14-w/2:26+w/2,cy=small?10+hh/2:innerHeight-26-hh/2;
  scene.offsetWidth;scene.style.transition=keep;
  scene.style.setProperty("--ds",k.toFixed(4));scene.style.setProperty("--dx",(cx-(r.left+r.width/2)).toFixed(1)+"px");scene.style.setProperty("--dy",(cy-(r.top+r.height/2)).toFixed(1)+"px");
}
function openReader(index,q){
  if(stage.dataset.s!=="open"||!S.total)return;
  if(q!=null){query.value=q;dates.value="all";filter()}else show(index);
  if(reading)return;
  reading=true;pose.trx=pose.try=0;pose.tmx=flipped()?66:34;pose.tmy=28;kick();
  stage.classList.add("reading");reader.inert=false;$("[data-face=front]").inert=$("[data-face=back]").inert=true;
  dock();rows.focus({preventScroll:true});
}
function closeReader(){
  if(!reading)return;
  reading=false;stage.classList.remove("reading");reader.inert=true;
  scene.style.setProperty("--ds","1");scene.style.setProperty("--dx","0px");scene.style.setProperty("--dy","0px");
  settle();kick();
}
$("#dock").onclick=closeReader;$("#bBack").onclick=closeReader;
hint.textContent=HINT0;paint();settle();kick();
window.__card={open:open,skip:skip,flip:flip,reset:reset,read:openReader,close:closeReader,tear:setTear,turn:turnPack,logic:L};
})();
`;
