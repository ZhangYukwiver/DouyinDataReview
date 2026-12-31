// 《23:00》双人黑胶。专辑名取聊得最多的整点，全部数字来自 payload；运行时依赖 chatReportHtml 里的 core / h / rich，以及 chatReportBeat 的 createBeat。
// The embedded script avoids template literals so it can live in String.raw.
import type { LocalChatSource } from "./chatReport";

export const vinylCss = String.raw`
@font-face{font-family:HNCB;src:local('HelveticaNeue-CondensedBlack'),local('Helvetica Neue Condensed Black'),local('Impact'),local('Haettenschweiler'),local('Arial Narrow Bold')}
@font-face{font-family:DINC;src:local('DINCondensed-Bold'),local('DIN Condensed Bold'),local('Bahnschrift Condensed'),local('Impact'),local('Arial Narrow Bold')}
@font-face{font-family:FCEB;src:local('Futura-CondensedExtraBold'),local('Futura Condensed ExtraBold'),local('Impact'),local('Arial Narrow Bold')}
@font-face{font-family:ANC;src:local('AvenirNextCondensed-DemiBold'),local('Avenir Next Condensed Demi Bold'),local('Bahnschrift SemiBold Condensed'),local('Arial Narrow')}
@font-face{font-family:LTH;src:local('FZLTTHK--GBK1-0'),local('Lantinghei SC Heavy'),local('PingFangSC-Semibold'),local('Microsoft YaHei Bold'),local('Noto Sans CJK SC Bold')}
@font-face{font-family:LTD;src:local('FZLTZHK--GBK1-0'),local('Lantinghei SC Demibold'),local('PingFangSC-Medium'),local('Microsoft YaHei'),local('Noto Sans CJK SC')}
@font-face{font-family:DIDI;src:local('Didot-Italic'),local('Didot Italic'),local('Georgia Italic')}
:root{--org:#FF4D00;--blu:#0029D6;--yel:#E4FF1A;--paper:#ECE6D8;--ink:#0B0B0C;--s:1;--cjk:'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:#0a0a0b;overflow:hidden}
body{font-family:var(--cjk);color:#EDE9E0;-webkit-font-smoothing:antialiased;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
button:focus-visible,input:focus-visible,select:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--yel);outline-offset:2px}
ol{list-style:none}
.emo{width:1.15em;height:1.15em;vertical-align:-.2em;object-fit:contain}
/* 换字：变了的字各自上下滑入滑出，旧字留在 .fg 里淡走。只动 transform 和 opacity。 */
@property --p{syntax:'<percentage>';inherits:false;initial-value:0%}
.fc{display:inline-block;position:relative;white-space:pre}
.fc>*{display:inline-block;white-space:pre;will-change:transform,opacity}
.fc>.fg{position:absolute;left:0;top:0;pointer-events:none}
.fc.fe{width:0}.fc.fe>.fg{left:auto;right:0}
#clk,#clkd,#tpC,#tpS,#tpT,#tpN,#bpm,#wm,.bigts b,#dnD,#dnN,#w0,#w1,#wt,#vHour,#vPeak,#specPk b,.vr em,.vr span,.rd b,.strip em,.pad em{font-kerning:none;font-variant-ligatures:none}
#vp{position:fixed;inset:0;overflow:hidden;overflow:clip;background:#0a0a0b}
.bgl{position:absolute;inset:0;opacity:0;transition:opacity 1.1s ease}
body[data-scene="1"] #bg1,body[data-scene="2"] #bg2,body[data-scene="3"] #bg3{opacity:1}
#stage{position:absolute;left:50%;top:50%;width:1440px;height:900px;transform:translate(-50%,-50%) scale(var(--s))}
.scene{position:absolute;inset:0;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .8s ease,visibility 0s linear .8s}
.scene.on{opacity:1;visibility:visible;pointer-events:auto;transition:opacity .8s ease .15s}
body.inst *,body.inst *::before,body.inst *::after{transition:none!important;animation-duration:.001s!important;animation-delay:0s!important}
#grain{position:absolute;inset:-120px;pointer-events:none;z-index:60;opacity:.14;mix-blend-mode:overlay;animation:grain 1.2s steps(6) infinite;
 background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='260' height='260'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter><rect width='260' height='260' filter='url(%23n)'/></svg>")}
@keyframes grain{0%,100%{transform:translate(0,0)}20%{transform:translate(-40px,25px)}40%{transform:translate(30px,-40px)}60%{transform:translate(-20px,45px)}80%{transform:translate(42px,12px)}}
#vign{position:absolute;inset:0;pointer-events:none;z-index:59;background:radial-gradient(ellipse 75% 70% at 50% 50%,transparent 55%,rgba(0,0,0,.5) 100%)}
.av{display:inline-grid;place-items:center;flex:none;border-radius:50%;overflow:hidden;font-family:LTH,var(--cjk);font-style:normal;color:#0b0b0c;background:var(--org)}
.av.R{background:var(--yel)}
.av img{width:100%;height:100%;object-fit:cover;display:block}

/* ---------- HUD ---------- */
#hud{position:absolute;left:0;right:0;top:0;height:52px;display:flex;align-items:center;padding:0 28px;gap:24px;z-index:30;border-bottom:1px solid rgba(255,255,255,.08);font:12px ANC,'Avenir Next Condensed',sans-serif;letter-spacing:.16em;text-transform:uppercase;color:rgba(237,233,224,.55)}
.brand{display:flex;align-items:center;gap:10px;width:400px;min-width:0}
.brand i{width:20px;height:20px;flex:none;border-radius:50%;background:radial-gradient(circle,#0b0b0c 0 2px,var(--org) 2.5px 5px,#0b0b0c 5.5px 6.2px,var(--org) 6.8px)}
.brand b{font:26px/1 HNCB;letter-spacing:0;color:#fff;flex:none;padding-top:2px}
.brand span{font:13px LTD,var(--cjk);letter-spacing:.08em;text-transform:none;color:rgba(237,233,224,.7);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.steps{display:flex;flex:none;gap:6px;margin:0 auto;white-space:nowrap}
.steps button{display:flex;align-items:baseline;gap:8px;padding:7px 15px 6px;border:1px solid rgba(255,255,255,.13);border-radius:999px;font:13px LTD,var(--cjk);letter-spacing:.12em;color:rgba(255,255,255,.55);transition:background-color .3s,border-color .3s,color .3s}
.steps button:hover{color:#fff;border-color:rgba(255,255,255,.35)}
.steps em{font:16px/1 DINC;font-style:normal;letter-spacing:0}
.steps small{font:10px ANC;letter-spacing:.2em}
.steps button.on{background:#EDE9E0;color:#0B0B0C;border-color:#EDE9E0}
.spec{width:400px;text-align:right;white-space:nowrap}
.spec b{color:var(--org);font-weight:normal}

/* ---------- transport ---------- */
#tp{position:absolute;left:24px;right:24px;bottom:14px;height:50px;border-radius:999px;display:flex;align-items:center;gap:16px;padding:0 8px 0 6px;z-index:30;background:rgba(12,12,14,.78);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border:1px solid rgba(255,255,255,.1);box-shadow:0 10px 30px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.06);font:11px ANC;letter-spacing:.16em;color:rgba(255,255,255,.55);text-transform:uppercase}
#play{width:38px;height:38px;flex:none;border-radius:50%;background:var(--org);display:grid;place-items:center;box-shadow:0 0 0 4px rgba(255,77,0,.2),0 0 22px rgba(255,77,0,.45);transition:transform .15s}
#play:active{transform:scale(.92)}
#play i{width:0;height:0;border-left:12px solid #0b0b0c;border-top:7px solid transparent;border-bottom:7px solid transparent;margin-left:3px}
body.playing #play i{width:12px;height:14px;border:0;margin:0;background:linear-gradient(90deg,#0b0b0c 0 4px,transparent 4px 8px,#0b0b0c 8px)}
.tinfo{display:flex;flex-direction:column;gap:3px;width:300px;flex:none;min-width:0}
.tinfo b{font:14px LTD,var(--cjk);letter-spacing:.04em;color:#fff;text-transform:none;font-weight:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tinfo span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tbar{flex:1;height:3px;background:rgba(255,255,255,.13);border-radius:3px;position:relative}
.tbar i{position:absolute;left:0;top:0;bottom:0;width:100%;transform-origin:0 50%;transform:scaleX(0);background:linear-gradient(90deg,var(--org),var(--yel));border-radius:3px;box-shadow:0 0 10px rgba(255,120,0,.6)}
.tbar u{position:absolute;inset:0;transform:translateX(-100%);pointer-events:none}
.tbar u::after{content:'';position:absolute;right:-5px;top:-4px;width:11px;height:11px;border-radius:50%;background:#fff}
.tc{font:22px/1 DINC;letter-spacing:.02em;color:#fff;width:64px;text-align:right;padding-top:4px;flex:none}
.tnav{display:flex;align-items:center;gap:8px;flex:none}
.tnav button{width:32px;height:32px;border-radius:50%;border:1px solid rgba(255,255,255,.18);font:14px/1 ANC;color:#fff;transition:.2s}
.tnav button:hover{background:rgba(255,255,255,.12)}
.tnav span{font:15px DINC;letter-spacing:.06em;color:#fff;padding-top:3px;width:48px;text-align:center}
.mtr{display:flex;align-items:center;gap:5px;flex:none}
.mtr b{font:22px/1 DINC;color:var(--yel);font-weight:normal;padding-top:4px;min-width:26px;text-align:right}
.mtr span{font:9px ANC;letter-spacing:.2em;margin-right:4px}
.mtr i{width:7px;height:7px;border-radius:50%;background:rgba(255,255,255,.16);transition:background .25s,box-shadow .25s}
.mtr i.on{background:var(--yel);box-shadow:0 0 10px var(--yel);transition:none}
.mtr i:first-of-type.on{background:var(--org);box-shadow:0 0 12px var(--org)}
.tb{height:32px;min-width:32px;flex:none;border-radius:99px;border:1px solid rgba(255,255,255,.18);color:#fff;display:grid;place-items:center;transition:.2s}
.tb:hover{background:rgba(255,255,255,.12)}
.tb.tx{padding:0 12px;font:12px LTD,var(--cjk);letter-spacing:.06em;text-transform:none;max-width:150px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
#mute i{position:relative;width:15px;height:14px;display:block;margin-right:5px}
#mute i::before{content:'';position:absolute;inset:0 6px 0 0;background:currentColor;clip-path:polygon(0 30%,40% 30%,100% 0,100% 100%,40% 70%,0 70%)}
#mute i::after{content:'';position:absolute;left:8px;top:1px;width:9px;height:12px;border:1.6px solid currentColor;border-left:0;border-radius:0 9px 9px 0;clip-path:inset(0 0 0 3px)}
body.muted #mute{color:var(--org);border-color:rgba(255,77,0,.6)}
body.muted #mute i::after{left:2px;top:6px;width:17px;height:0;border:0;border-top:1.8px solid currentColor;border-radius:0;clip-path:none;transform:rotate(-42deg)}
#play{--b:0}
body.playing #play{box-shadow:0 0 0 calc(4px + var(--b)*5px) rgba(255,77,0,calc(.2 + var(--b)*.16)),0 0 calc(22px + var(--b)*22px) rgba(255,77,0,.5)}
#openlib{flex:none;height:34px;padding:0 16px 0 12px;border-radius:999px;background:#EDE9E0;color:#0b0b0c;font:13px LTD,var(--cjk);letter-spacing:.06em;text-transform:none;display:flex;align-items:center;gap:8px;transition:.2s}
#openlib:hover{background:#fff}
#openlib i{width:13px;height:13px;border:2px solid #0b0b0c;border-radius:50%;position:relative;flex:none}
#openlib i::after{content:'';position:absolute;right:-5px;bottom:-4px;width:6px;height:2px;background:#0b0b0c;transform:rotate(45deg)}
#openlib em{font:14px DINC;font-style:normal;opacity:.6;padding-top:2px}

/* ---------- record (shared) ---------- */
.rec{position:absolute;border-radius:50%}
.rec canvas{position:absolute;inset:0;width:100%;height:100%;border-radius:50%}
.sheen{position:absolute;inset:0;border-radius:50%;pointer-events:none;mix-blend-mode:screen;
 background:conic-gradient(from 205deg,transparent 0deg,rgba(255,255,255,.02) 8deg,rgba(255,255,255,.26) 24deg,rgba(210,225,255,.10) 34deg,transparent 52deg,transparent 180deg,rgba(255,255,255,.02) 188deg,rgba(255,255,255,.19) 204deg,rgba(255,215,190,.08) 214deg,transparent 234deg),radial-gradient(circle at 34% 28%,rgba(255,255,255,.10),transparent 42%);
 -webkit-mask:radial-gradient(circle closest-side,transparent 0 33.5%,#000 35%,#000 99%,transparent 100%);mask:radial-gradient(circle closest-side,transparent 0 33.5%,#000 35%,#000 99%,transparent 100%)}

/* ================= SCENE 1 · SLEEVE ================= */
#bg1{background:radial-gradient(ellipse 820px 640px at 36% 52%,rgba(255,232,200,.17),transparent 70%),radial-gradient(ellipse 620px 520px at 86% 36%,rgba(0,41,214,.22),transparent 70%),
 url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='900' height='300'><filter id='w'><feTurbulence type='fractalNoise' baseFrequency='.0025 .19' numOctaves='3' seed='4'/><feColorMatrix values='0 0 0 0 .42  0 0 0 0 .27  0 0 0 0 .15  0 0 0 .9 -.28'/></filter><rect width='900' height='300' filter='url(%23w)'/></svg>"),linear-gradient(180deg,#1b1511,#0d0b0a)}
#bg1::after{content:'';position:absolute;left:0;right:0;bottom:0;height:40%;background:linear-gradient(0deg,rgba(0,0,0,.55),transparent)}
.s1-side{position:absolute;left:28px;top:96px;bottom:96px;overflow:hidden;display:flex;gap:10px;writing-mode:vertical-rl;transform:rotate(180deg)}
.s1-side b{font:76px/1 HNCB;color:transparent;-webkit-text-stroke:1.2px rgba(237,233,224,.2);letter-spacing:.02em;white-space:nowrap}
.s1-side span{font:12px LTD,var(--cjk);letter-spacing:.32em;color:rgba(237,233,224,.42);white-space:nowrap}
.sleeve-wrap{position:absolute;left:128px;top:124px;width:640px;height:640px;transform:rotate(-2deg);z-index:3;cursor:pointer;transition:transform .5s cubic-bezier(.2,.8,.2,1)}
.sleeve-wrap:hover{transform:rotate(-2.6deg) translate(-10px,-4px)}
.sleeve{position:absolute;inset:0;overflow:hidden;background:var(--paper);border-radius:2px;box-shadow:0 44px 70px rgba(0,0,0,.6),0 6px 12px rgba(0,0,0,.5)}
.sleeve::before{content:'';position:absolute;inset:0;opacity:.55;mix-blend-mode:multiply;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='p'><feTurbulence type='fractalNoise' baseFrequency='.65' numOctaves='3'/><feColorMatrix values='0 0 0 0 .55  0 0 0 0 .48  0 0 0 0 .38  0 0 0 .5 0'/></filter><rect width='200' height='200' filter='url(%23p)'/></svg>");z-index:9;pointer-events:none}
.sleeve .grid{position:absolute;inset:0;background:linear-gradient(90deg,transparent 159px,rgba(11,11,12,.18) 159px 160px,transparent 160px 319px,rgba(11,11,12,.18) 319px 320px,transparent 320px 479px,rgba(11,11,12,.18) 479px 480px,transparent 480px),linear-gradient(180deg,transparent 159px,rgba(11,11,12,.18) 159px 160px,transparent 160px 319px,rgba(11,11,12,.18) 319px 320px,transparent 320px 479px,rgba(11,11,12,.18) 479px 480px,transparent 480px)}
.sun{position:absolute;left:316px;top:-78px;width:364px;height:364px;border-radius:50%;background:repeating-radial-gradient(circle,var(--org) 0 5px,#E84400 5px 6.2px)}
.bighh{position:absolute;left:-26px;bottom:-166px;font:620px/1 HNCB;letter-spacing:-.045em;color:var(--blu);z-index:2;white-space:nowrap}
.c00{position:absolute;right:20px;top:26px;font:156px/.8 HNCB;color:var(--ink);letter-spacing:-.02em;z-index:3}
.ttl{position:absolute;left:24px;top:22px;width:288px;color:var(--ink);z-index:4}
.ttl b{display:block;font:44px/1.08 LTH,var(--cjk);font-weight:800;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ttl span{display:block;margin-top:9px;font:13px/1 FCEB;letter-spacing:.24em}
.ltd{position:absolute;left:336px;top:182px;border:2.5px solid var(--ink);padding:6px 9px 4px;transform:rotate(-5deg);color:var(--ink);text-align:center;z-index:4}
.ltd small{display:block;font:10px/1 FCEB;letter-spacing:.3em}
.ltd b{display:block;font:30px/1 HNCB;letter-spacing:.02em;margin-top:3px}
.sleeve .tl{position:absolute;left:24px;top:158px;width:292px;display:grid;grid-template-columns:1fr 1fr;grid-auto-flow:column;grid-template-rows:repeat(6,15px);column-gap:10px;font:10.5px/15px LTD,var(--cjk);color:var(--ink);z-index:4;letter-spacing:.02em;border-top:2px solid var(--ink);padding-top:6px}
.sleeve .tl li{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sleeve .tl li.sd{font:9px/15px FCEB;letter-spacing:.26em;color:var(--org);grid-row:1}
.sleeve .tl i{font:10px FCEB;font-style:normal;display:inline-block;width:20px;letter-spacing:.04em}
.vtxt{position:absolute;right:9px;top:332px;writing-mode:vertical-rl;font:10px/1 FCEB;letter-spacing:.3em;color:var(--ink);z-index:6}
.cut{position:absolute;right:0;bottom:30px;width:262px;height:262px;background:var(--org);clip-path:polygon(100% 0,100% 100%,0 100%);z-index:5}
.cut b{position:absolute;right:30px;bottom:12px;font:84px/1 HNCB;color:var(--ink);letter-spacing:-.02em;text-align:right}
.cut b small{display:block;font:22px/1 LTH,var(--cjk);font-weight:800;letter-spacing:.08em;margin-bottom:-2px}
.cut span{position:absolute;right:22px;bottom:122px;font:9px FCEB;letter-spacing:.12em;color:var(--ink);text-align:right;white-space:nowrap}
.foot{position:absolute;left:0;right:0;bottom:0;height:30px;background:var(--ink);color:var(--paper);display:flex;justify-content:space-between;align-items:center;padding:1px 18px 0;font:10px FCEB;letter-spacing:.24em;z-index:6;white-space:nowrap}
.foot span:nth-child(2){color:var(--yel)}
.ring{position:absolute;inset:0;z-index:8;pointer-events:none;mix-blend-mode:multiply;background:radial-gradient(circle 312px at 50.5% 50.5%,transparent 293px,rgba(60,40,20,.16) 301px,transparent 310px)}
.wear{position:absolute;inset:0;z-index:10;pointer-events:none;mix-blend-mode:screen;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.5),inset 0 0 26px rgba(255,248,235,.32)}
.shrink{position:absolute;inset:-6px -3px -6px -7px;border-radius:5px;pointer-events:none;z-index:12;mix-blend-mode:screen;
 background:linear-gradient(116deg,transparent 16%,rgba(255,255,255,.30) 22%,rgba(255,255,255,.05) 28%,transparent 34%),linear-gradient(116deg,transparent 56%,rgba(255,255,255,.15) 60%,transparent 66%),linear-gradient(24deg,transparent 82%,rgba(255,255,255,.12) 87%,transparent 93%),linear-gradient(160deg,transparent 4%,rgba(255,255,255,.18) 5%,transparent 6.5%);
 box-shadow:inset 0 0 0 1px rgba(255,255,255,.28),inset 0 0 50px rgba(255,255,255,.07)}
.price{position:absolute;left:500px;top:204px;width:124px;transform:rotate(7deg);background:#F8F5EE;border-radius:3px;color:var(--ink);overflow:hidden;z-index:13;box-shadow:0 2px 4px rgba(0,0,0,.28)}
.price .hd{background:var(--ink);color:var(--yel);font:9.5px FCEB;letter-spacing:.2em;padding:5px 8px 4px;white-space:nowrap}
.price .pr{font:34px/1 HNCB;padding:6px 8px 0}
.price .sub{font:9px LTD,var(--cjk);padding:3px 8px 5px;letter-spacing:.05em}
.price .bc{display:block;height:20px;margin:0 8px 8px;background:repeating-linear-gradient(90deg,#0b0b0c 0 1px,transparent 1px 3px,#0b0b0c 3px 5px,transparent 5px 6px,#0b0b0c 6px 7px,transparent 7px 10px,#0b0b0c 10px 13px,transparent 13px 14px,#0b0b0c 14px 15px,transparent 15px 17px)}
.hype{position:absolute;left:30px;top:440px;width:152px;height:152px;border-radius:50%;background:var(--yel);transform:rotate(-12deg);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:var(--ink);z-index:13;box-shadow:0 3px 6px rgba(0,0,0,.35),inset 0 0 0 5px var(--yel),inset 0 0 0 6.5px var(--ink)}
.hype::after{content:'';position:absolute;inset:0;border-radius:50%;background:linear-gradient(135deg,rgba(255,255,255,.55),transparent 38%)}
.hype small{font:11px LTD,var(--cjk);letter-spacing:.3em}
.hype b{font:42px/1 HNCB;letter-spacing:-.01em;margin-top:2px}
.hype span{font:16px/1 LTH,var(--cjk);font-weight:800;margin-top:2px}
.hype em{font:10px LTD,var(--cjk);font-style:normal;margin-top:6px;border-top:1.5px solid var(--ink);padding-top:4px;letter-spacing:.04em}
.anon{position:absolute;left:206px;top:520px;z-index:13;transform:rotate(9deg);border:2px solid var(--ink);color:var(--ink);font:11px LTD,var(--cjk);letter-spacing:.2em;padding:4px 8px;background:rgba(236,230,216,.8)}
.rec1{left:548px;top:146px;width:600px;height:600px;z-index:2;cursor:pointer;box-shadow:0 34px 60px rgba(0,0,0,.65),0 0 0 1px rgba(255,255,255,.04)}
.back{position:absolute;left:1036px;top:76px;width:600px;height:600px;transform:rotate(6deg);background:var(--blu);z-index:1;box-shadow:0 30px 60px rgba(0,0,0,.6);overflow:hidden}
.back::before{content:'';position:absolute;inset:0;background:radial-gradient(circle 312px at 50% 50%,transparent 293px,rgba(0,0,0,.18) 301px,transparent 310px)}
.back::after{content:'';position:absolute;inset:0;opacity:.4;mix-blend-mode:multiply;pointer-events:none;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='p'><feTurbulence type='fractalNoise' baseFrequency='.65' numOctaves='3'/><feColorMatrix values='0 0 0 0 0  0 0 0 0 0  0 0 0 0 .2  0 0 0 .5 0'/></filter><rect width='200' height='200' filter='url(%23p)'/></svg>")}
.bin{position:absolute;left:132px;top:26px;width:236px;color:#fff;z-index:1}
.bh b{display:block;font:60px/.9 HNCB;letter-spacing:-.01em}
.bh .duo{display:flex;align-items:center;gap:8px;margin-top:8px}
.bh .duo .av{width:26px;height:26px;font-size:13px;box-shadow:0 0 0 1.5px #fff}
.bh .duo .av+.av{margin-left:-4px}
.bh .duo span{font:12px LTD,var(--cjk);letter-spacing:.08em;opacity:.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bside{font:11px FCEB;letter-spacing:.3em;margin:13px 0 4px;color:var(--yel);border-bottom:1px solid rgba(255,255,255,.35);padding-bottom:4px}
.btl li{display:flex;align-items:baseline;gap:6px;font:12.5px/20px LTD,var(--cjk);letter-spacing:.02em}
.btl li b{font-weight:normal;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btl i{font:11px FCEB;font-style:normal;width:20px;opacity:.8;flex:none}
.btl em{font:13px DINC;font-style:normal;letter-spacing:.06em;opacity:.85;flex:none}
.btl li.none{opacity:.6;font-size:11.5px}
.bdots{display:grid;grid-template-columns:repeat(24,1fr);margin-top:14px;width:236px}
.bdots div{display:flex;flex-direction:column-reverse;gap:2.5px;align-items:center}
.bdots i{width:5px;height:5px;border-radius:50%;background:rgba(255,255,255,.18)}
.bdots i.on{background:#fff}.bdots .pk i.on{background:var(--org)}
.bdl{display:flex;justify-content:space-between;font:9px FCEB;letter-spacing:.2em;margin-top:5px;width:236px;opacity:.75}
.bcred{font:10.5px/17px LTD,var(--cjk);letter-spacing:.05em;margin-top:10px;opacity:.82}
.bcode{margin-top:10px;background:#fff;width:150px;padding:6px 8px 3px;color:var(--ink)}
.bcode i{display:block;height:26px;background:repeating-linear-gradient(90deg,#0b0b0c 0 2px,transparent 2px 3px,#0b0b0c 3px 4px,transparent 4px 7px,#0b0b0c 7px 10px,transparent 10px 11px,#0b0b0c 11px 12px,transparent 12px 14px,#0b0b0c 14px 15px,transparent 15px 18px,#0b0b0c 18px 19px,transparent 19px 21px)}
.bcode span{display:block;font:10px Menlo,Consolas,monospace;letter-spacing:.12em;text-align:center;margin-top:3px}
.co{position:absolute;z-index:6;pointer-events:none;left:0;top:0;width:1440px;height:900px}
.co svg{position:absolute;left:0;top:0;overflow:visible}
.co .tx1{position:absolute;left:1168px;top:690px;width:250px}
.co b{display:block;font:12px FCEB;letter-spacing:.26em;color:var(--yel)}
.co span{display:block;font:13px/1.6 LTD,var(--cjk);color:rgba(237,233,224,.82);margin-top:5px;letter-spacing:.03em}
.co span em{font-style:normal;color:var(--org)}
.cta{position:absolute;left:1166px;top:768px;width:250px;height:58px;border-radius:999px;background:var(--org);color:var(--ink);display:flex;align-items:center;gap:12px;padding:0 9px 0 24px;z-index:7;box-shadow:0 0 0 6px rgba(255,77,0,.16),0 14px 40px rgba(255,77,0,.4);transition:transform .2s,box-shadow .2s}
.cta:hover{transform:translateY(-2px);box-shadow:0 0 0 8px rgba(255,77,0,.2),0 18px 46px rgba(255,77,0,.5)}
.cta span{font:21px/1 LTH,var(--cjk);font-weight:800;letter-spacing:.02em}
.cta em{font:9px/1.2 FCEB;font-style:normal;letter-spacing:.2em;width:54px;text-align:left}
.cta i{margin-left:auto;width:40px;height:40px;border-radius:50%;background:var(--ink);color:var(--org);display:grid;place-items:center;font:20px/1 ANC;font-style:normal}
#s1.intro .sleeve-wrap{animation:sleeveIn 1.3s cubic-bezier(.16,.84,.2,1) .2s both}
#s1.intro .rec1{animation:recOut 3s cubic-bezier(.3,.6,.15,1) .2s both}
#s1.intro .back{animation:backIn 1.3s cubic-bezier(.16,.84,.2,1) .55s both}
#s1.intro .co,#s1.intro .cta,#s1.intro .s1-side{animation:fadeUp .9s ease 2.6s both}
@keyframes sleeveIn{from{transform:translate(-980px,40px) rotate(-16deg)}to{transform:rotate(-2deg)}}
@keyframes recOut{0%,40%{transform:translateX(-400px) rotate(-90deg);opacity:0}41%{opacity:1;transform:translateX(-400px) rotate(-90deg)}100%{transform:none;opacity:1}}
@keyframes backIn{from{transform:translate(520px,40px) rotate(22deg)}to{transform:rotate(6deg)}}
@keyframes fadeUp{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}

/* ================= SCENE 2 · DECK ================= */
#bg2{background:radial-gradient(ellipse 760px 620px at 22% 44%,rgba(255,255,255,.07),transparent 70%),radial-gradient(ellipse 900px 640px at 78% 30%,rgba(0,41,214,.16),transparent 70%),radial-gradient(ellipse 600px 400px at 80% 95%,rgba(255,77,0,.10),transparent 70%),linear-gradient(#0e0f11,#070809)}
.plinth-w{position:absolute;left:28px;top:64px;width:600px;height:562px}
.plinth{position:absolute;left:0;top:0;width:600px;height:562px;border-radius:20px;background:radial-gradient(ellipse at 28% 18%,#2a2b30,#151619 58%,#0e0f11);box-shadow:0 34px 60px rgba(0,0,0,.65),inset 0 1px 0 rgba(255,255,255,.1),inset 0 0 0 1px rgba(255,255,255,.05),inset 0 -2px 0 rgba(0,0,0,.6)}
.plinth::before{content:'';position:absolute;inset:0;border-radius:20px;opacity:.5;mix-blend-mode:overlay;pointer-events:none;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='1.2' numOctaves='2'/><feColorMatrix type='saturate' values='0'/></filter><rect width='200' height='200' filter='url(%23n)'/></svg>")}
.radial{position:absolute;left:0;top:0}
.platter{position:absolute;left:104px;top:85px;width:392px;height:392px;border-radius:50%;background:radial-gradient(circle,transparent 0 182px,rgba(0,0,0,.6) 182px 184.5px,transparent 184.5px 187.5px,rgba(0,0,0,.6) 187.5px 189.5px,transparent 189.5px 192.5px,#1d1e21 192.5px),repeating-conic-gradient(#d7d9de 0 .85deg,#5f626a .85deg 1.875deg);box-shadow:0 0 0 2px #070708,0 16px 34px rgba(0,0,0,.75)}
.rec2{left:120px;top:101px;width:360px;height:360px;cursor:pointer;box-shadow:0 4px 10px rgba(0,0,0,.6)}
.armrest{position:absolute;left:544px;top:378px;width:24px;height:24px;border-radius:50%;background:radial-gradient(circle at 40% 35%,#8a8d94,#2a2b2f 70%);box-shadow:0 4px 8px rgba(0,0,0,.6)}
.arm-base{position:absolute;left:516px;top:20px;width:80px;height:80px;border-radius:50%;background:radial-gradient(circle at 38% 32%,#62656c,#26272b 62%,#151619);box-shadow:0 10px 22px rgba(0,0,0,.7),inset 0 1px 0 rgba(255,255,255,.2)}
.arm-base::before{content:'';position:absolute;inset:14px;border-radius:50%;border:1px solid rgba(255,255,255,.12);background:repeating-conic-gradient(rgba(255,255,255,.05) 0 2deg,transparent 2deg 6deg)}
.arm{position:absolute;left:556px;top:60px;width:0;height:0;transform:rotate(var(--a,0deg));transition:transform 1.8s cubic-bezier(.45,.05,.2,1);z-index:4;cursor:pointer;filter:drop-shadow(10px 16px 6px rgba(0,0,0,.55))}
.arm svg{position:absolute;left:-40px;top:-100px;overflow:visible}
.pl-brand{position:absolute;left:24px;top:20px;display:flex;flex-direction:column;gap:3px}
.pl-brand b{font:24px/1 HNCB;color:#fff;letter-spacing:.02em}
.pl-brand span{font:8.5px ANC;letter-spacing:.12em;color:#8d9099}
.pl-spd{position:absolute;left:22px;top:446px;display:flex;flex-direction:column;gap:6px}
.pl-spd span{width:42px;height:22px;border-radius:4px;background:linear-gradient(#34363b,#1e1f23);font:12px/22px DINC;color:#9a9da5;box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 2px 3px rgba(0,0,0,.5);position:relative;padding-top:2px;text-align:center}
.pl-spd span.on{color:#fff}
.pl-spd span.on::after{content:'';position:absolute;left:-9px;top:8px;width:5px;height:5px;border-radius:50%;background:var(--org);box-shadow:0 0 8px var(--org)}
.pl-ss{position:absolute;left:14px;top:508px;width:92px;height:38px;border-radius:6px;background:linear-gradient(#3b3d43,#1f2024);box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 3px 5px rgba(0,0,0,.6);font:9px ANC;letter-spacing:.2em;color:#c9ccd2;display:flex;align-items:center;justify-content:center;gap:7px}
.pl-ss:active{transform:translateY(1px)}
.pl-ss i{width:7px;height:7px;border-radius:50%;background:#3a1a10}
body.playing .pl-ss i{background:var(--org);box-shadow:0 0 10px var(--org)}
.pl-pitch{position:absolute;left:540px;top:420px;width:44px;height:126px;display:flex;flex-direction:column;align-items:center;gap:5px}
.pl-pitch span{font:8px ANC;letter-spacing:.18em;color:#8d9099}
.pl-pitch .slot{flex:1;width:8px;border-radius:4px;background:#050506;box-shadow:inset 0 1px 2px #000;position:relative}
.pl-pitch .slot i{position:absolute;left:-10px;top:42%;width:28px;height:14px;border-radius:3px;background:linear-gradient(#a9acb3,#4b4e55);box-shadow:0 3px 5px rgba(0,0,0,.6);border-top:1px solid #d9dbe0}
.pl-pitch .slot i::after{content:'';position:absolute;left:3px;right:3px;top:6px;height:1px;background:var(--org)}
.card{position:absolute;left:30px;top:638px;width:596px;height:188px;background:#EFEAE0;color:var(--ink);transform:rotate(-.7deg);padding:13px 20px 10px;box-shadow:0 18px 30px rgba(0,0,0,.55);border-radius:2px}
.card::before{content:'';position:absolute;inset:0;opacity:.5;mix-blend-mode:multiply;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='p'><feTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='3'/><feColorMatrix values='0 0 0 0 .55  0 0 0 0 .48  0 0 0 0 .38  0 0 0 .45 0'/></filter><rect width='200' height='200' filter='url(%23p)'/></svg>");pointer-events:none}
.tape{position:absolute;right:46px;top:-11px;width:96px;height:24px;background:rgba(228,255,26,.62);transform:rotate(4deg);box-shadow:0 1px 2px rgba(0,0,0,.15)}
.card .chd{display:flex;align-items:baseline;gap:12px;border-bottom:2px solid var(--ink);padding-bottom:5px}
.card .chd b{font:24px/1 HNCB;letter-spacing:.01em}
.card .chd span{font:12px LTD,var(--cjk);letter-spacing:.08em}
.card .chd em{margin-left:auto;font:10px FCEB;font-style:normal;letter-spacing:.24em;padding-right:96px}
.card .cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:26px;margin-top:4px;position:relative}
.card li{display:flex;align-items:baseline;gap:8px;height:22px;border-bottom:1px solid rgba(11,11,12,.15);font:13px/22px LTD,var(--cjk);position:relative}
.card li.side{height:17px;border:0;font:9.5px/17px FCEB;letter-spacing:.3em;color:var(--org)}
.card li.go{cursor:pointer;transition:background .2s}
.card li.go:hover{background:rgba(255,77,0,.1)}
.card li i{font:16px/22px HNCB;font-style:normal;width:24px;flex:none}
.card li b{font-weight:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0}
.card li time{font:9.5px Menlo,Consolas,monospace;color:rgba(11,11,12,.55);flex:none}
.card li em{font:15px/22px DINC;font-style:normal;min-width:46px;text-align:right;flex:none}
.card li.go::before{content:'';position:absolute;left:-8px;right:0;top:0;bottom:0;z-index:-1;background:linear-gradient(90deg,var(--org) 0 4px,rgba(255,77,0,.12) 4px);opacity:0;transition:opacity .45s}
.card li.on::before{opacity:1}
.card li.none{border:0;font-size:12px;color:rgba(11,11,12,.6);height:auto;line-height:1.6;white-space:normal;display:block;padding-top:4px}
.pn{position:absolute;border-radius:10px;background:linear-gradient(180deg,#1e1f23,#131417);border:1px solid rgba(255,255,255,.06);box-shadow:0 18px 40px rgba(0,0,0,.5),inset 0 1px 0 rgba(255,255,255,.08)}
.pn::before{content:'';position:absolute;inset:0;border-radius:10px;pointer-events:none;
 background:radial-gradient(circle at 9px 9px,#55585f 0 2.6px,#101113 3.2px,transparent 4px),radial-gradient(circle at calc(100% - 9px) 9px,#55585f 0 2.6px,#101113 3.2px,transparent 4px),radial-gradient(circle at 9px calc(100% - 9px),#55585f 0 2.6px,#101113 3.2px,transparent 4px),radial-gradient(circle at calc(100% - 9px) calc(100% - 9px),#55585f 0 2.6px,#101113 3.2px,transparent 4px),repeating-linear-gradient(90deg,rgba(255,255,255,.016) 0 1px,transparent 1px 2px,rgba(0,0,0,.04) 2px 3px)}
.lbl{font:10.5px ANC;letter-spacing:.24em;color:#8d9099;text-transform:uppercase;white-space:nowrap}
.lbl u{text-decoration:none;font:12px LTD,var(--cjk);letter-spacing:.1em;color:#c7cad1;text-transform:none}
.p-vfd{left:648px;top:64px;width:764px;height:170px}
.vfd{position:absolute;inset:12px 14px;border-radius:6px;background:#040405;box-shadow:inset 0 0 0 1px #000,inset 0 3px 18px rgba(0,0,0,.95);display:grid;grid-template-columns:168px 296px 1fr;column-gap:14px;align-items:center;padding:0 20px;overflow:hidden;color:#FF6B2A}
.vfd::before{content:'';position:absolute;inset:0;background:radial-gradient(circle,rgba(255,255,255,.06) .7px,transparent 1.1px) 0 0/3px 3px;pointer-events:none}
.vfd::after{content:'';position:absolute;inset:0;background:linear-gradient(172deg,rgba(255,255,255,.08),transparent 38%),linear-gradient(0deg,rgba(255,77,0,.07),transparent 50%);pointer-events:none}
.glow{text-shadow:0 0 6px rgba(255,77,0,.9),0 0 22px rgba(255,77,0,.5)}
.v1 small{display:block;font:10px ANC;letter-spacing:.24em;white-space:nowrap}
.v1 b{display:block;font:24px/1.2 LTH,var(--cjk);font-weight:800;margin-top:8px;color:#FF7A3C}
.v1 em{display:flex;align-items:center;gap:6px;font:10px ANC;font-style:normal;letter-spacing:.2em;margin-top:12px;color:var(--yel);text-shadow:0 0 8px rgba(228,255,26,.6);white-space:nowrap}
.v1 em i{width:7px;height:7px;background:var(--yel);border-radius:50%;box-shadow:0 0 8px var(--yel);animation:blink 1.2s steps(2) infinite}
@keyframes blink{50%{opacity:.15}}
.v2{position:relative;height:140px}
.v2 s,.v2 b{position:absolute;left:0;top:14px;font:142px/1 DINC,sans-serif;letter-spacing:.01em;text-decoration:none;font-weight:normal;white-space:nowrap}
.v2>*,.rd>b,.rd>s{width:max-content;transform-origin:left center;transform:scaleX(var(--digit-scale,1))}
.v2 s{color:rgba(255,77,0,.08);text-shadow:none}
.v3{min-width:0}
.v3 div{position:relative;display:flex;flex-wrap:wrap;align-items:baseline;gap:0 10px}
.v3 div s{position:absolute;left:0;top:0;font:64px/1 DINC,sans-serif;color:rgba(255,77,0,.08);text-decoration:none;text-shadow:none}
.v3 div b{position:relative;font:64px/1 DINC,sans-serif;letter-spacing:.01em;font-weight:normal;white-space:nowrap}
.v3 div span{font:13px LTD,var(--cjk);color:#FF8B55;white-space:nowrap}
.v3 p{font:12.5px/1.75 LTD,var(--cjk);white-space:nowrap;color:#d66a3a;letter-spacing:.02em;overflow:hidden;text-overflow:ellipsis}
.v3 p b{font:16px DINC;color:#FF7A3C;letter-spacing:.04em;font-weight:normal}
.v3 p.go{cursor:pointer}.v3 p.go:hover{color:#ff9a6a}
.p-spec{left:648px;top:246px;width:764px;height:212px}
.ph{position:absolute;left:20px;right:20px;top:14px;display:flex;justify-content:space-between;align-items:baseline;gap:10px}
.pk{font:11px ANC;letter-spacing:.2em;color:var(--yel);white-space:nowrap}
.pk b{font:15px DINC;color:#fff;letter-spacing:.06em;font-weight:normal}
.yax{position:absolute;left:14px;top:42px;height:132px;display:flex;flex-direction:column;justify-content:space-between;font:10px DINC;color:#6d7079;text-align:right;width:26px}
.bars{position:absolute;left:46px;right:18px;top:42px;height:132px;display:grid;grid-template-columns:repeat(24,1fr);gap:7px}
.bars::before{content:'';position:absolute;inset:0;background:repeating-linear-gradient(180deg,rgba(255,255,255,.05) 0 1px,transparent 1px 33px);pointer-events:none}
.bar{position:relative;height:132px;background:linear-gradient(0deg,rgba(255,255,255,.055) 0 4.5px,transparent 4.5px) left bottom/100% 6px repeat-y}
.bar i{position:absolute;left:0;right:0;bottom:0;height:0;background:linear-gradient(0deg,#3355FF 0,#3355FF 28%,#E4FF1A 60%,#FF4D00 90%) left bottom/100% 132px no-repeat;-webkit-mask:linear-gradient(0deg,#000 0 4.5px,transparent 4.5px) left bottom/100% 6px repeat-y;mask:linear-gradient(0deg,#000 0 4.5px,transparent 4.5px) left bottom/100% 6px repeat-y;filter:drop-shadow(0 0 5px rgba(255,140,40,.35))}
.bar b{position:absolute;left:0;right:0;height:2px;bottom:0;background:#fff;box-shadow:0 0 6px #fff}
.bar span{position:absolute;left:-4px;right:-4px;top:136px;text-align:center;font:11px DINC;color:#6d7079}
.bar.late span{color:#c46a40}
.bar.peak span{color:var(--org)}
.bar:hover::after{content:attr(data-n);position:absolute;left:50%;bottom:calc(100% + 2px);transform:translateX(-50%);font:12px DINC;color:#fff;background:#000;padding:2px 5px 0;border-radius:3px;white-space:nowrap;z-index:2}
.brk{position:absolute;left:46px;right:18px;top:192px;height:12px;font:9.5px ANC;letter-spacing:.2em;color:var(--org)}
.brk i{position:absolute;top:0;height:7px;border:1px solid rgba(255,77,0,.7);border-top:0}
.brk span{position:absolute;top:2px;background:#16171a;padding:0 6px;white-space:nowrap}
.vus{display:contents}
.p-vu{left:648px;top:470px;width:250px;height:156px}
.p-vu.r{left:910px}
.face{position:absolute;left:12px;top:12px;right:12px;height:104px;border-radius:5px;overflow:hidden;background:radial-gradient(ellipse at 50% 110%,#FFF3D6,#EAD9AE 60%,#C9B27E);box-shadow:inset 0 0 0 1px rgba(0,0,0,.7),inset 0 4px 12px rgba(0,0,0,.35)}
.face svg{position:absolute;inset:0;width:100%;height:100%}
.face::after{content:'';position:absolute;inset:0;background:linear-gradient(165deg,rgba(255,255,255,.35),transparent 40%)}
.vr{position:absolute;left:14px;right:14px;bottom:8px;display:flex;align-items:center;gap:8px}
.vr .av{width:22px;height:22px;font-size:11px}
.vr b{font:13px LTD,var(--cjk);font-weight:normal;color:#fff;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vr em{font:20px/1 DINC;font-style:normal;color:#fff;padding-top:3px;flex:none}
.vr span{font:11px DINC;color:#8d9099;padding-top:2px;flex:none}
.p-read{left:1172px;top:470px;width:240px;height:156px;display:grid;grid-template-columns:1fr 1fr;padding:12px;gap:8px}
.rd{position:relative;background:#050506;border-radius:5px;box-shadow:inset 0 0 0 1px #000,inset 0 2px 10px rgba(0,0,0,.9);padding:7px 9px;overflow:hidden}
.rd s,.rd b{position:absolute;left:9px;top:6px;font:34px/1 DINC;text-decoration:none;font-weight:normal;white-space:nowrap}
.rd s{color:rgba(228,255,26,.07)}
.rd b{color:var(--yel);text-shadow:0 0 8px rgba(228,255,26,.55)}
.rd b.sm{font-size:24px;top:12px}
.rd small{position:absolute;right:7px;bottom:19px;font:10px DINC;color:rgba(228,255,26,.65)}
.rd span{position:absolute;left:9px;right:4px;bottom:6px;font:8.5px ANC;letter-spacing:.12em;color:#8d9099;white-space:nowrap;overflow:hidden}
.rd span u{text-decoration:none;font:10px LTD,var(--cjk);letter-spacing:.02em;color:#c7cad1}
.p-mix{left:648px;top:638px;width:440px;height:188px}
.p-mix .lbl,.p-pads .lbl{position:absolute;left:20px;top:13px}
.strips{position:absolute;left:16px;right:16px;top:34px;bottom:12px;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:6px}
.strip{position:relative;display:flex;flex-direction:column;align-items:center;border-radius:5px;background:rgba(0,0,0,.25);box-shadow:inset 0 0 0 1px rgba(255,255,255,.04);padding-top:6px;min-width:0}
.strip em{font:15px/1 DINC;font-style:normal;color:#fff;letter-spacing:.02em}
.strip .led{width:6px;height:6px;border-radius:50%;background:#2a2b2f;margin:5px 0 5px}
.strip.top .led{background:var(--org);box-shadow:0 0 8px var(--org)}
.strip .trk{position:relative;width:6px;height:80px;border-radius:3px;background:#050506;box-shadow:inset 0 1px 2px #000}
.strip .trk::before{content:'';position:absolute;left:-12px;right:-12px;top:0;bottom:0;background:repeating-linear-gradient(180deg,rgba(255,255,255,.14) 0 1px,transparent 1px 10px);-webkit-mask:linear-gradient(90deg,#000 0 7px,transparent 7px 23px,#000 23px);mask:linear-gradient(90deg,#000 0 7px,transparent 7px 23px,#000 23px)}
.strip .cap{position:absolute;left:50%;width:30px;height:15px;margin-left:-15px;border-radius:3px;background:linear-gradient(#b9bcc3,#4a4d54);box-shadow:0 4px 6px rgba(0,0,0,.6);border-top:1px solid #e5e7ea;transition:top 1s cubic-bezier(.2,.8,.2,1)}
.strip .cap::after{content:'';position:absolute;left:4px;right:4px;top:6px;height:1.5px;background:#fff}
.strip.top .cap::after{background:var(--org)}
.strip b{font:12.5px/1 LTD,var(--cjk);font-weight:normal;color:#e8e6e1;margin-top:9px;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;padding:0 2px}
.strip small{font:8px ANC;letter-spacing:.16em;color:#6d7079;margin-top:4px}
.nosig{position:absolute;inset:34px 16px 12px;display:grid;place-items:center;text-align:center;border-radius:5px;background:rgba(0,0,0,.25);font:12px/1.8 LTD,var(--cjk);color:#8d9099;letter-spacing:.08em}
.p-pads{left:1100px;top:638px;width:312px;height:188px}
.pads{position:absolute;left:16px;right:16px;top:36px;bottom:14px;display:grid;grid-template-columns:repeat(4,1fr);grid-template-rows:1fr 1fr;gap:8px}
.pad{position:relative;border-radius:8px;background:linear-gradient(#2c2d32,#1d1e22);box-shadow:inset 0 1px 0 rgba(255,255,255,.08),inset 0 -2px 0 rgba(0,0,0,.45),0 2px 4px rgba(0,0,0,.6);padding:7px 7px;overflow:hidden;min-width:0}
.pad.lit{background:radial-gradient(circle at 50% 70%,var(--c) 0,color-mix(in srgb,var(--c) 45%,#111) 75%);box-shadow:inset 0 1px 0 rgba(255,255,255,.3),0 0 18px color-mix(in srgb,var(--c) 55%,transparent),0 2px 4px rgba(0,0,0,.6)}
.pad b{display:block;font:12px/1.1 LTH,var(--cjk);font-weight:800;letter-spacing:-.02em;white-space:nowrap;color:#fff;overflow:hidden;text-overflow:ellipsis}
.pad.lit b,.pad.lit em,.pad.lit small{color:#0b0b0c}
.pad.dk.lit b,.pad.dk.lit em,.pad.dk.lit small{color:#fff}
.pad em{position:absolute;left:7px;bottom:6px;font:16px/1 DINC;font-style:normal;color:#e8e6e1}
.pad small{position:absolute;right:6px;bottom:8px;font:7px ANC;letter-spacing:.12em;color:#6d7079}
.pad img{position:absolute;right:5px;top:5px;width:22px;height:22px;object-fit:contain;filter:drop-shadow(0 1px 1px rgba(0,0,0,.35))}
.pad:not(.lit) b{color:#55585f}

/* ================= SCENE 3 · LYRICS ================= */
#bg3{background:radial-gradient(ellipse at 20% 0%,#0a1780 0,transparent 55%),#03040f;overflow:hidden}
#bg3 i{position:absolute;border-radius:50%;filter:blur(110px)}
#bg3 .b1{width:72vw;height:72vw;left:-22vw;top:-38vw;background:var(--blu);animation:drift1 18s ease-in-out infinite alternate}
#bg3 .b2{width:52vw;height:52vw;right:-12vw;bottom:-30vw;background:var(--org);opacity:.95;animation:drift2 15s ease-in-out infinite alternate}
#bg3 .b3{width:30vw;height:30vw;left:54vw;top:-17vw;background:var(--yel);opacity:.5;animation:drift1 21s ease-in-out infinite alternate-reverse}
#bg3 .b4{width:44vw;height:44vw;left:24vw;bottom:-34vw;background:#3A1CFF;opacity:.55;animation:drift2 24s ease-in-out infinite alternate-reverse}
#bg3::after{content:'';position:absolute;inset:0;background:linear-gradient(90deg,rgba(255,255,255,.045) 1px,transparent 1px) 0 0/120px 100%;-webkit-mask:linear-gradient(180deg,#000,transparent 85%);mask:linear-gradient(180deg,#000,transparent 85%)}
@keyframes drift1{to{transform:translate(6vw,4vw) scale(1.08)}}
@keyframes drift2{to{transform:translate(-5vw,-3vw) scale(1.12)}}
.wm{position:absolute;right:120px;top:40px;font:430px/1 HNCB;color:transparent;-webkit-text-stroke:1.2px rgba(255,255,255,.08);letter-spacing:-.02em;pointer-events:none;white-space:nowrap}
.rec3{left:962px;top:552px;width:860px;height:860px;box-shadow:0 -20px 80px rgba(0,0,0,.5);cursor:pointer}
.trks{position:absolute;left:56px;top:84px;width:196px}
.trks h3{font:26px/1 LTH,var(--cjk);font-weight:800;color:#fff;letter-spacing:.04em}
.trks h3 small{display:block;font:10px ANC;letter-spacing:.26em;color:rgba(255,255,255,.55);margin-top:8px;font-weight:normal}
#trks{margin-top:16px;display:flex;flex-direction:column;gap:2px}
.tk{display:block;width:100%;text-align:left;padding:6px 0 7px 14px;border-left:2px solid rgba(255,255,255,.15);transition:.4s}
.tk:hover{border-left-color:rgba(255,255,255,.5)}
.tk b{display:inline-block;font:34px/1 HNCB;color:rgba(255,255,255,.28);letter-spacing:.01em;transition:.4s;vertical-align:baseline}
.tk u{text-decoration:none;font:11px LTD,var(--cjk);letter-spacing:.1em;color:rgba(255,255,255,.5);margin-left:8px}
.tk span{display:block;font:13px/1.3 LTD,var(--cjk);color:rgba(255,255,255,.6);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tk em{display:block;font:10px Menlo,Consolas,monospace;font-style:normal;color:rgba(255,255,255,.4);margin-top:2px}
.tk.on{border-left-color:var(--org)}
.tk.on b{color:var(--org);text-shadow:0 0 30px rgba(255,77,0,.5)}
.tk.on span{color:#fff}
.daynav{margin-top:14px;padding:10px 0 0 16px;border-left:2px dashed rgba(255,255,255,.15)}
.daynav small{display:block;font:10px ANC;letter-spacing:.26em;color:rgba(255,255,255,.45)}
.daynav b{display:block;font:22px/1.1 DINC;color:#fff;letter-spacing:.04em;font-weight:normal;margin-top:5px}
.daynav span{display:block;font:11px LTD,var(--cjk);color:rgba(255,255,255,.5);margin-top:2px}
.daynav div{display:flex;gap:6px;margin-top:8px}
.daynav button{height:26px;padding:0 10px;border-radius:99px;border:1px solid rgba(255,255,255,.22);font:11px LTD,var(--cjk);color:#fff;letter-spacing:.06em;transition:.2s}
.daynav button:hover:not(:disabled){background:rgba(255,255,255,.14)}
.daynav button:disabled{opacity:.3;cursor:default}
.legend{position:absolute;right:40px;top:84px;width:190px;display:flex;flex-direction:column;gap:10px;align-items:flex-end}
.legend div{display:flex;align-items:center;gap:8px;font:12px LTD,var(--cjk);color:#fff;max-width:100%}
.legend div b{font-weight:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.legend .av{width:24px;height:24px;font-size:12px}
.legend span{font:10px ANC;letter-spacing:.2em;color:rgba(255,255,255,.55);flex:none}
.legend .lv{width:46px;height:6px;border-radius:3px;background:rgba(255,255,255,.12);position:relative;overflow:hidden;flex:none}
.legend .lv i{position:absolute;left:0;top:0;bottom:0;width:100%;transform-origin:0 50%;transform:scaleX(0);border-radius:3px}
#lvL i{background:var(--org)}#lvR i{background:var(--yel)}
.legend p{font:10px ANC;letter-spacing:.24em;color:rgba(255,255,255,.45);margin-top:4px}
.nowline{position:absolute;left:270px;right:226px;top:381px;height:1px;background:linear-gradient(90deg,rgba(255,77,0,.9),rgba(255,255,255,0) 12%,transparent 88%,rgba(228,255,26,.9));pointer-events:none}
.nowline b{position:absolute;left:100%;margin-left:10px;top:-6px;font:10px ANC;letter-spacing:.2em;color:var(--yel);white-space:nowrap}
.nowline b::before{content:'';display:inline-block;margin-right:6px;border-right:6px solid var(--yel);border-top:3.5px solid transparent;border-bottom:3.5px solid transparent}
.lyrwrap{position:absolute;left:270px;top:52px;width:940px;height:684px;overflow:hidden;--c:72;--o:30;--w:940px;-webkit-mask:linear-gradient(180deg,transparent 0,transparent 4%,#000 20%,#000 76%,transparent 100%);mask:linear-gradient(180deg,transparent 0,transparent 4%,#000 20%,#000 76%,transparent 100%)}
.bigts{position:absolute;left:0;top:318px;pointer-events:none}
.bigts b{position:absolute;left:262px;top:0;font:210px/1 DINC;font-weight:normal;color:transparent;-webkit-text-stroke:1.4px rgba(255,255,255,.13);letter-spacing:.01em;white-space:nowrap;opacity:0;transition:opacity .55s}
.bigts b+b{left:760px}
.bigts b.on{opacity:1}
/* 歌词带：版面一步到位，每一小块（署名行、正文、卡片、休止）用 transform 从旧位置、旧字号滑到新位置，见 glide()。
   正文在当前句和其它句里折行完全一样（宽度跟着字号等比收窄），所以放大缩小只是一次等比缩放。 */
.lyr{position:absolute;left:0;right:0;top:0}
.lyr.gh{pointer-events:none}
.ln{position:relative;padding:11px 0;cursor:pointer}
.ln.cur{padding:26px 0;cursor:default}
.ln .in{position:relative;opacity:.4;transition:opacity .5s}
.ln.fut .in{opacity:.62}
.ln.cur .in{opacity:1}
.ln:not(.cur):hover .in{opacity:.9}
.ln .in>*{transform-origin:0 0}
.ln.R .in{text-align:right}.ln.R .in>*{transform-origin:100% 0}
.ln.C .in{text-align:center}.ln.C .in>*{transform-origin:50% 0}
.meta{display:flex;align-items:center;gap:.7em;font:10.7px ANC;letter-spacing:.16em;color:rgba(255,255,255,.6);margin-bottom:.3em;height:1.87em}
.R .meta{justify-content:flex-end}.C .meta{justify-content:center}
.meta i{width:1.8em;height:1.8em;border-radius:50%;display:grid;place-items:center;font:.9em/1 FCEB;font-style:normal;color:#0b0b0c;padding-top:1px;flex:none}
.chL{background:var(--org)}.chR{background:var(--yel)}.chU{background:#c9ccd2}
.meta b{font:1.08em LTD,var(--cjk);font-weight:normal;letter-spacing:.1em;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:22em}
.meta time{font:1em Menlo,Consolas,monospace;color:rgba(255,255,255,.6);flex:none}
.meta u{text-decoration:none;font:.76em FCEB;letter-spacing:.24em;padding:.36em .7em .27em;border:1px solid currentColor;border-radius:99px;color:var(--yel);flex:none}
.cur .meta{font-size:15px}
.tx{font:800 calc(var(--o)*1px)/1.16 LTH,var(--cjk);letter-spacing:-.01em;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;white-space:pre-wrap;padding-bottom:.08em;
 max-width:calc(var(--w)*var(--o)/max(var(--o),var(--c)*var(--k,1)));transition:filter .6s}
.R .tx{margin-left:auto}.C .tx{margin-left:auto;margin-right:auto}
.tx.sum{max-width:78%}
.cur .tx:not(.sum){font-size:calc(max(var(--o),var(--c)*var(--k,1))*1px);-webkit-line-clamp:5;max-width:100%}
.tx.mv{-webkit-line-clamp:unset;overflow:visible}
.sw{-webkit-background-clip:text;background-clip:text;color:transparent;transition:--p .45s;background-image:linear-gradient(90deg,var(--f1) 0%,var(--f2) calc(var(--p) - 7%),#fff var(--p),rgba(255,255,255,.22) calc(var(--p) + 5%))}
.cur .sw{transition:none}
.L .sw{--f1:#FF4D00;--f2:#FFA24D}.R .sw{--f1:#E4FF1A;--f2:#F7FFC2}.U .sw,.C .sw{--f1:#fff;--f2:#fff}
.cur .tx{filter:drop-shadow(0 0 24px rgba(255,120,40,.35))}
.R.cur .tx{filter:drop-shadow(0 0 24px rgba(228,255,26,.3))}
.more{display:inline-block;margin-top:8px;font:12px LTD,var(--cjk);letter-spacing:.1em;color:#0b0b0c;background:var(--yel);border-radius:99px;padding:4px 12px}
.card3{display:inline-flex}
/* 只在当前句露面的块（卡片、展开全文）和只在其它句露面的摘要：平时脱离文档流藏着，换句时淡入淡出，不再整块替换。 */
.ln:not(.cur) .oc,.ln.cur .sum{position:absolute;left:0;right:0;top:0;visibility:hidden;opacity:0;pointer-events:none}
.ln.cur .sum{top:34px;width:78%}.ln.R.cur .sum{left:auto}.ln.C.cur .sum{left:11%}
.ln:not(.cur) .more{right:auto}.ln.R:not(.cur) .more{left:auto;right:0}
.gap{display:flex;flex-direction:column;align-items:center;padding:6px 0 22px;pointer-events:none}
.gap b{font:800 34px/1 LTH,var(--cjk);color:transparent;-webkit-text-stroke:1.2px rgba(255,255,255,.7);letter-spacing:.12em;white-space:nowrap;transition:-webkit-text-stroke-color .4s,text-shadow .4s}
.gap span{font:11px Menlo,Consolas,monospace;color:rgba(255,255,255,.5);margin-top:8px;letter-spacing:.1em;transition:color .4s}
.rest .ln.cur .gap b{-webkit-text-stroke-color:var(--yel);text-shadow:0 0 26px rgba(228,255,26,.45)}
.rest .ln.cur .gap span{color:var(--yel)}
.platter::after{content:'';position:absolute;inset:-3px;border-radius:50%;pointer-events:none;box-shadow:0 0 0 1px rgba(255,255,255,.07),inset 0 0 22px rgba(0,0,0,.55)}
.plinth::after{content:'';position:absolute;left:18px;right:18px;top:0;height:1px;background:linear-gradient(90deg,transparent,rgba(255,255,255,.35),transparent);pointer-events:none}
.pl-led{position:absolute;left:112px;top:520px;width:9px;height:9px;border-radius:50%;background:#3a1a10;box-shadow:inset 0 1px 1px rgba(0,0,0,.6)}
.pl-led.on{background:var(--org);box-shadow:0 0 12px 2px rgba(255,77,0,.8)}
.pn{background:linear-gradient(180deg,#202126,#131417)}
.vfd{box-shadow:inset 0 0 0 1px #000,inset 0 3px 18px rgba(0,0,0,.95),0 1px 0 rgba(255,255,255,.07)}
.card3{box-shadow:0 18px 40px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.12)}
.edge{display:flex;flex-direction:column;align-items:center;gap:6px;padding:26px 0;text-align:center;pointer-events:none}
.edge.end{pointer-events:auto;cursor:pointer}
.edge small{font:11px FCEB;letter-spacing:.4em;color:var(--yel)}
.edge b{font:40px/1 DINC;color:#fff;font-weight:normal;letter-spacing:.04em}
.edge span{font:13px LTD,var(--cjk);color:rgba(255,255,255,.65);letter-spacing:.06em}
/* message cards (current line) */
.card3{gap:18px;max-width:min(660px,100%);padding:14px;border-radius:12px;background:rgba(5,6,16,.58);border:1px solid rgba(255,255,255,.18);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);text-align:left;box-shadow:0 18px 40px rgba(0,0,0,.35);align-items:stretch}
.th{position:relative;width:96px;height:128px;border-radius:7px;flex:none;overflow:hidden;background:radial-gradient(circle at 40% 62%,#FFB13D 0,#FF4D00 32%,#7d1500 70%,#2b0700);display:grid;place-items:center;font:11px LTD,var(--cjk);color:rgba(255,255,255,.85);letter-spacing:.1em;text-align:center}
.th.sq{width:128px}.th.big{width:200px;height:200px;background:radial-gradient(circle at 40% 40%,#3355FF,#0a1780 70%)}
.th.grey{background:repeating-linear-gradient(135deg,#2a2b30 0 8px,#1f2024 8px 16px)}
.th img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;cursor:zoom-in}
.th.has{background:#0b0b0c}
.th.fit img{object-fit:contain}
.th.play::after{content:'';position:absolute;left:50%;top:50%;margin:-14px 0 0 -9px;border-left:24px solid rgba(255,255,255,.92);border-top:14px solid transparent;border-bottom:14px solid transparent;filter:drop-shadow(0 2px 6px rgba(0,0,0,.5));pointer-events:none}
.sd{flex:1;display:flex;flex-direction:column;min-width:0;gap:4px}
.sd small{font:12px FCEB;letter-spacing:.26em;color:var(--org)}
.sd b{font:800 26px/1.25 LTH,var(--cjk);color:#fff;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.sd span{font:13px/1.5 LTD,var(--cjk);color:rgba(255,255,255,.68);overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.sd code{font:10px/1.4 Menlo,Consolas,monospace;color:rgba(255,255,255,.4);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;-webkit-user-select:text;user-select:text}
.sd .wavy{display:block;margin-top:auto;height:18px;min-width:200px;background:repeating-linear-gradient(90deg,rgba(255,77,0,.85) 0 3px,transparent 3px 6px);-webkit-mask:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='500' height='22' preserveAspectRatio='none'><path d='M0 11 Q20 2 40 11 T80 11 T120 4 T160 11 T200 18 T240 6 T280 11 T320 2 T360 11 T400 16 T440 9 T500 11 V22 H0Z' fill='black'/></svg>") 0 0/100% 100%;mask:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='500' height='22' preserveAspectRatio='none'><path d='M0 11 Q20 2 40 11 T80 11 T120 4 T160 11 T200 18 T240 6 T280 11 T320 2 T360 11 T400 16 T440 9 T500 11 V22 H0Z' fill='black'/></svg>") 0 0/100% 100%}
.quote{flex-direction:column;gap:8px;border-left:4px solid var(--yel);border-radius:4px 12px 12px 4px}
.quote q{quotes:none;font:800 30px/1.3 LTH,var(--cjk);color:#fff;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.quote cite{font:13px LTD,var(--cjk);font-style:normal;color:rgba(255,255,255,.7)}
.quote .src{display:flex;gap:10px;align-items:center;font:12px/1.4 LTD,var(--cjk);color:rgba(255,255,255,.6);border-top:1px solid rgba(255,255,255,.15);padding-top:8px;min-width:0}
.quote .src .th{width:42px;height:56px;font-size:0}
.quote .src span{overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.quote .att{width:120px;height:120px}
.pola{flex-direction:column;gap:8px;background:#F4F0E6;border:0;padding:10px 10px 12px;border-radius:3px;transform:rotate(-2deg);color:#0b0b0c;backdrop-filter:none}
.R .pola{transform:rotate(2deg)}
.pola .th{width:240px;height:240px;border-radius:1px}
.pola span{font:13px/1.4 LTD,var(--cjk);max-width:240px;overflow-wrap:anywhere}
.pola small{font:10px FCEB;letter-spacing:.24em;color:rgba(11,11,12,.55)}
.stick{background:none;border:0;box-shadow:none;backdrop-filter:none;padding:0;flex-direction:column;gap:8px;align-items:inherit}
.stick .th{width:168px;height:168px;background:var(--blu);border-radius:14px;transform:rotate(3deg);box-shadow:0 14px 30px rgba(0,0,0,.4),inset 0 0 0 2px rgba(255,255,255,.25)}
.stick .th.has{background:none;box-shadow:none}
.stick small{font:11px FCEB;letter-spacing:.22em;color:var(--yel)}
.int{display:flex;flex-direction:column;align-items:center}
.int small{font:13px FCEB;letter-spacing:.4em;color:var(--yel)}
.int b{font:104px/1 DINC;font-weight:normal;color:#fff;letter-spacing:.02em;margin-top:4px;text-shadow:0 0 40px rgba(228,255,26,.35)}
.int b.na{font:800 44px/1.6 LTH,var(--cjk);letter-spacing:.1em}
.int .iw{display:flex;align-items:center;gap:3px;height:58px;margin-top:4px;max-width:100%;overflow:hidden}
.int .iw i{width:4px;border-radius:2px;background:linear-gradient(180deg,var(--org) 50%,var(--yel) 50%);flex:none}
.int span{font:14px LTD,var(--cjk);color:rgba(255,255,255,.7);margin-top:6px;letter-spacing:.06em}
.voice{align-items:center;gap:14px;border-radius:99px;padding:12px 22px 12px 12px}
.voice .pb{width:44px;height:44px;border-radius:50%;background:var(--org);flex:none;position:relative}
.R .voice .pb{background:var(--yel)}
.voice .pb::after{content:'';position:absolute;left:10px;top:13px;width:4px;height:18px;background:#0b0b0c;box-shadow:7px -4px 0 #0b0b0c,7px 4px 0 #0b0b0c,14px -8px 0 #0b0b0c,14px 8px 0 #0b0b0c,21px 0 0 #0b0b0c;border-radius:2px}
.voice .iw{display:flex;align-items:center;gap:2px;height:36px}
.voice .iw i{width:3px;border-radius:2px;background:rgba(255,255,255,.75);flex:none}
.voice b{font:30px/1 DINC;color:#fff;font-weight:normal;padding-top:4px}
.vtext{display:block;margin-top:10px;font:800 26px/1.3 LTH,var(--cjk);color:#fff;overflow-wrap:anywhere;max-width:660px}
.vnote{display:block;margin-top:8px;font:12px LTD,var(--cjk);color:rgba(255,255,255,.55);letter-spacing:.08em}
.sys{display:inline-block;font:14px/1.6 LTD,var(--cjk);color:rgba(255,255,255,.75);letter-spacing:.08em;border:1px dashed rgba(255,255,255,.3);border-radius:99px;padding:.36em 1.2em;max-width:640px;overflow-wrap:anywhere}
.ln:not(.cur) .sys{font-size:12px}
.clock{position:absolute;left:56px;bottom:84px;width:190px}
.clock b{display:block;font:66px/1 DINC;color:#fff;letter-spacing:.02em;font-weight:normal}
.clock span{display:block;font:10px ANC;letter-spacing:.22em;color:rgba(255,255,255,.6);margin-top:2px;white-space:nowrap}
.wave{position:absolute;left:270px;bottom:92px;width:680px}
.wave canvas{display:block;width:100%;height:48px;cursor:pointer}
.wl{display:flex;justify-content:space-between;gap:10px;font:11px Menlo,Consolas,monospace;color:rgba(255,255,255,.5);margin-top:6px}
.wl b{font:10px ANC;letter-spacing:.2em;color:rgba(255,255,255,.7);font-weight:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.blank{position:absolute;left:270px;top:250px;width:700px}
.blank b{display:block;font:800 60px/1.2 LTH,var(--cjk);color:transparent;-webkit-text-stroke:1.5px rgba(255,255,255,.8)}
.blank span{display:block;font:14px/1.8 LTD,var(--cjk);color:rgba(255,255,255,.6);margin-top:14px}

/* ================= LIBRARY · 全部原声 ================= */
#lib{position:absolute;right:0;top:0;bottom:0;width:560px;z-index:40;display:flex;flex-direction:column;background:#EFEAE0;color:#0b0b0c;box-shadow:-30px 0 80px rgba(0,0,0,.6);transform:translateX(105%);visibility:hidden;transition:transform .5s cubic-bezier(.2,.8,.2,1),visibility 0s linear .5s;-webkit-user-select:text;user-select:text}
#lib.on{transform:none;visibility:visible;transition:transform .5s cubic-bezier(.2,.8,.2,1)}
#lib::before{content:'';position:absolute;inset:0;opacity:.5;mix-blend-mode:multiply;pointer-events:none;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='p'><feTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='3'/><feColorMatrix values='0 0 0 0 .55  0 0 0 0 .48  0 0 0 0 .38  0 0 0 .45 0'/></filter><rect width='200' height='200' filter='url(%23p)'/></svg>")}
#shade{position:absolute;inset:0;z-index:39;background:rgba(0,0,0,.5);opacity:0;visibility:hidden;transition:opacity .4s,visibility 0s linear .4s}
#shade.on{opacity:1;visibility:visible;transition:opacity .4s}
.lhd{position:relative;padding:20px 24px 12px;border-bottom:2px solid #0b0b0c;flex:none}
.lhd h2{font:30px/1 HNCB;letter-spacing:.01em;display:flex;align-items:baseline;gap:12px}
.lhd h2 span{font:13px LTD,var(--cjk);letter-spacing:.08em}
.lhd p{font:11px/1.6 LTD,var(--cjk);color:rgba(11,11,12,.62);margin-top:6px}
#libx{position:absolute;right:16px;top:14px;width:36px;height:36px;border-radius:50%;background:#0b0b0c;color:#EFEAE0;font:22px/1 sans-serif}
.lctl{position:relative;display:flex;gap:8px;padding:12px 24px 0;flex:none}
.lctl input,.lctl select{height:38px;border:1.5px solid #0b0b0c;border-radius:4px;background:#fff;color:#0b0b0c;font:14px LTD,var(--cjk);padding:0 12px;min-width:0}
.lctl input{flex:1}
.lctl select{width:170px}
.lpg{position:relative;display:flex;align-items:center;gap:8px;padding:10px 24px;border-bottom:1px solid rgba(11,11,12,.2);font:12px LTD,var(--cjk);flex:none}
.lpg span{flex:1;font:15px DINC;letter-spacing:.04em;padding-top:2px}
.lpg button{height:30px;padding:0 12px;border:1.5px solid #0b0b0c;border-radius:99px;font:12px LTD,var(--cjk)}
.lpg button:hover:not(:disabled){background:#0b0b0c;color:#EFEAE0}
.lpg button:disabled{opacity:.3;cursor:default}
#rows{position:relative;flex:1;overflow-y:auto;overflow-x:hidden;padding:0 24px 24px;overscroll-behavior:contain}
.day{position:sticky;top:0;z-index:2;background:#EFEAE0;font:11px FCEB;letter-spacing:.24em;color:var(--org);padding:12px 0 4px;border-bottom:1px solid rgba(11,11,12,.25)}
.row{display:grid;grid-template-columns:44px minmax(0,1fr);gap:10px;padding:9px 6px 9px 0;border-bottom:1px solid rgba(11,11,12,.12);cursor:pointer;outline-offset:-2px}
.row:hover{background:rgba(255,77,0,.08)}
.row.focus{background:linear-gradient(90deg,var(--org) 0 4px,rgba(255,77,0,.14) 4px)}
.row time{font:14px/20px DINC;letter-spacing:.04em;text-align:right;padding-top:2px}
.row .who{display:flex;align-items:center;gap:6px;font:11px LTD,var(--cjk);color:rgba(11,11,12,.6);min-width:0}
.row .who i{width:14px;height:14px;border-radius:50%;display:grid;place-items:center;font:8px/1 FCEB;font-style:normal;flex:none;padding-top:1px}
.row .who b{font-weight:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.row .who u{text-decoration:none;font:9px FCEB;letter-spacing:.18em;border:1px solid currentColor;border-radius:99px;padding:1px 6px 0;flex:none}
.row p{font:14px/1.55 LTD,var(--cjk);overflow-wrap:anywhere;white-space:pre-wrap;margin-top:2px}
.row .sub{font-size:12px;color:rgba(11,11,12,.62)}
.row .pic{display:block;max-width:180px;max-height:180px;border-radius:4px;margin-top:6px;cursor:zoom-in;background:rgba(11,11,12,.08)}
.row .ph2{display:inline-block;margin-top:6px;font:11px LTD,var(--cjk);color:rgba(11,11,12,.55);border:1px dashed rgba(11,11,12,.4);border-radius:4px;padding:10px 14px}
.empty{padding:60px 0;text-align:center;font:14px/1.8 LTD,var(--cjk);color:rgba(11,11,12,.6)}

/* ================= SCENE 4 · BACK COVER ================= */
/* 封底直接按视口适配，预览和下载使用同一张图。 */
body[data-scene="4"] #stage{inset:0;transform:none;width:100%!important;height:100%!important}
body[data-scene="4"] .brand{height:100%}
body[data-scene="4"] :is(#tp,#hPair,#grain,#vign,#lib,#shade,.scene:not(#s4)),body.clean :is(#hud,.cover-actions){display:none}
#s4{display:none;background:#0b0b0d}
#s4.on{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:70px 14px 20px;transition:none}
#coverView{min-height:0;width:100%;flex:1;display:flex;align-items:center;justify-content:center;cursor:zoom-in}
#poster{display:block;max-width:100%;max-height:100%;box-shadow:0 10px 36px #0009;-webkit-touch-callout:default}
.cover-actions{display:flex;gap:12px;align-items:center;justify-content:center}
.cover-actions>*{display:flex;align-items:center;gap:8px;justify-content:center;height:44px;padding:0 22px;border-radius:99px;border:1px solid #ffffff50;font:15px LTD,var(--cjk);color:var(--paper);text-decoration:none}
.cover-actions>*:hover{border-color:var(--paper)}
#saveCover{background:var(--org);border-color:transparent;font-weight:700;color:var(--ink)}
#saveCover:hover{background:#ff7337}
body.clean #s4{padding:0;background:#000}
body.clean #coverView{cursor:zoom-out;outline:none}
@media(max-width:1120px){body[data-scene="4"] :is(.brand,.spec){display:none}}
@media(max-width:699px){
 body[data-scene="4"] #hud{justify-content:center}
 body[data-scene="4"] .steps{justify-content:space-around;width:100%}
 #s4.on{padding:58px 10px max(14px,env(safe-area-inset-bottom));gap:14px}
 .cover-actions>*{font-size:14px;padding:0 16px}
}
/* ================= MOBILE ================= */
body.m #hud{height:46px;padding:0 12px;gap:8px;background:rgba(10,10,12,.82);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
body.m .brand{width:auto;flex:1}
body.m .brand span,body.m .spec,body.m .steps small{display:none}
body.m .steps{margin:0;gap:4px}
body.m .steps button{padding:6px 7px 5px;font-size:12px;gap:4px}
@media(max-width:319px){
 body[data-scene="4"] #hud{padding-inline:6px}
 body[data-scene="4"] .steps button{flex:1;justify-content:center;gap:2px;padding-inline:0;letter-spacing:0}
 body[data-scene="4"] .steps em{font:700 11px/1 Arial,sans-serif}
 .cover-actions{gap:6px}
 .cover-actions>*{padding-inline:8px;font-size:13px;white-space:nowrap}
}
body.m .brand i{display:none}
body.m #hud{background:#0b0b0d;backdrop-filter:none;-webkit-backdrop-filter:none}
body.m #tp{left:10px;right:10px;bottom:10px;gap:10px;background:#141417;backdrop-filter:none;-webkit-backdrop-filter:none}
body.m #tp::before{content:'';position:absolute;left:-10px;right:-10px;top:-22px;bottom:-10px;z-index:-1;pointer-events:none;background:linear-gradient(180deg,transparent,#08080a 22px)}
body.m[data-scene="3"] #tp::before{display:none}
body.m #tp{isolation:isolate}
body.m .tinfo{width:auto;flex:1}
body.m .tbar,body.m .tnav,body.m .mtr,body.m #pickb,body.m #openlib em{display:none}
body.m #pickb.local{display:block;padding:0 8px;font-size:11px}
body.m .tinfo span{letter-spacing:.08em}
body.m #tp{padding-right:8px}
body.m .tc{display:none}
body.m #openlib{padding:0 12px 0 10px;font-size:12px}
body.m .scene{overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch}
body.m #s1{overflow:hidden}
body.m .s1-side,body.m .back,body.m .co svg{display:none}
body.m .sleeve-wrap{left:19px;top:56px;transform-origin:0 0;transform:scale(.55) rotate(-2deg)}
body.m .sleeve-wrap:hover{transform:scale(.55) rotate(-2deg)}
body.m .rec1{left:-105px;top:150px;scale:.55}
body.m #s1.intro .sleeve-wrap{animation-name:sleeveInM}
body.m #s1.intro .rec1{animation-name:recOutM}
@keyframes sleeveInM{from{transform:translate(-420px,20px) scale(.55) rotate(-16deg)}to{transform:scale(.55) rotate(-2deg)}}
@keyframes recOutM{0%,40%{transform:translateY(-330px) rotate(-90deg);opacity:0}41%{opacity:1;transform:translateY(-330px) rotate(-90deg)}100%{transform:none;opacity:1}}
body.m .cta{left:20px;top:calc(var(--sh) - 130px);width:350px;height:54px}
body.m .co{width:390px;height:0}
body.m .co .tx1{left:22px;top:calc(var(--sh) - 186px);width:346px}
body.m .co .tx1 b{display:none}
body.m .co .tx1 span{margin:0;font-size:12.5px}
body.short .co .tx1{display:none}
body.m #s2{display:flex;flex-direction:column;align-items:center;gap:10px;padding:56px 12px 84px}
body.m #s2>*{position:relative;left:auto;top:auto;flex:none}
body.m .plinth-w{width:366px;height:343px}
body.m .plinth{transform:scale(.61);transform-origin:0 0}
body.m .pn,body.m .card{width:366px}
body.m .p-vfd{height:190px}
body.m .vfd{grid-template-columns:minmax(0,1fr) minmax(0,1fr);grid-template-rows:auto auto;padding:10px 14px;row-gap:0;inset:10px}
body.m .v1{grid-column:1/3;display:flex;align-items:baseline;gap:10px}
body.m .v1 small{display:none}
body.m .v1 b{font-size:15px;margin:0}
body.m .v1 em{margin:0 0 0 auto}
body.m .v2{height:96px}
body.m .v2 s,body.m .v2 b{font-size:80px;top:12px}
body.m .v3 div b,body.m .v3 div s{font-size:40px}
body.m .v3 div{column-gap:6px}
body.m .v3 div span{font-size:11px}
body.m .v3 p{font-size:10.5px;line-height:1.6;letter-spacing:0}
body.m .v3 p b{font-size:13px}
body.m .p-spec{height:206px}
body.m .ph{left:14px;right:14px;top:12px}
body.m .ph .lbl{font-size:0}
body.m .ph .lbl u{font-size:12px}
body.m .pk{font-size:9px;letter-spacing:.1em}
body.m .pk b{font-size:13px}
body.m .bars{left:36px;right:12px;gap:3px}
body.m .yax{left:6px}
body.m .bar span{font-size:8.5px;left:-3px;right:-3px}
body.m .bar:nth-child(odd) span{visibility:hidden}
body.m .bar.peak span{visibility:visible}
body.m .brk{left:36px;right:12px;font-size:8px;letter-spacing:.1em}
body.m .vus{display:grid;grid-template-columns:1fr 1fr;gap:10px;width:366px}
body.m .vus .pn{position:relative;inset:auto;width:auto;height:136px}
body.m .face{height:76px;left:10px;right:10px;top:10px}
body.m .vr{left:10px;right:10px;gap:6px;flex-wrap:wrap;bottom:6px}
body.m .vr em{font-size:17px}
body.m .p-read{height:150px}
body.m .p-mix,body.m .p-pads{height:188px}
body.m .strip b{font-size:11px}
body.m .card{height:auto;transform:rotate(-.5deg);padding:13px 16px 12px;margin-top:6px}
body.m .card .cols{grid-template-columns:1fr;gap:6px}
body.m .card .chd em{display:none}
body.m .card li{height:26px;line-height:26px}
body.m .card li i{line-height:26px}body.m .card li em{line-height:26px}
body.m #s3{overflow:hidden}
body.m .wm,body.m .bigts,body.m .legend,body.m .nowline,body.m .trks h3,body.m .tk em,body.m .daynav small,body.m .daynav span,body.m .daynav b{display:none}
body.m .trks{left:0;right:0;top:50px;width:auto;padding:0 12px}
body.m #trks{flex-direction:row;margin:0;gap:6px;overflow-x:auto;scrollbar-width:none;padding-bottom:2px}
body.m #trks::-webkit-scrollbar{display:none}
body.m .tk{flex:none;width:112px;padding:3px 0 3px 8px}
body.m .tk b{font-size:22px}
body.m .tk u{font-size:10px;margin-left:5px}
body.m .tk span{font-size:10.5px}
body.m .daynav{position:absolute;right:14px;top:calc(var(--sh) - 226px);margin:0;padding:0;border:0;z-index:3}
body.m .daynav div{margin:0}
body.m .lyrwrap{left:14px;width:362px;top:104px;height:calc(var(--sh) - 304px);--c:36;--o:17;--w:362px}
body.m .ln{padding:7px 0}
body.m .ln.cur{padding:16px 0}
body.m .tx.sum{max-width:88%}
body.m .meta{font-size:9px}
body.m .meta b{max-width:13em}
body.m .cur .meta{font-size:12px}
body.m .ln.cur .sum{top:26px;width:88%}body.m .ln.C.cur .sum{left:6%}
body.m .card3{max-width:100%;gap:12px;padding:10px}
body.m .th{width:72px;height:96px}
body.m .th.sq{width:96px}
body.m .sd b{font-size:17px}
body.m .sd span{font-size:11.5px}
body.m .sd small{font-size:10px}
body.m .sd .wavy{min-width:120px;height:12px}
body.m .quote q{font-size:19px}
body.m .pola .th{width:180px;height:180px}
body.m .stick .th{width:120px;height:120px}
body.m .int b{font-size:64px}
body.m .int b.na{font-size:28px}
body.m .int .iw{height:36px}
body.m .int span{font-size:11.5px}
body.m .vtext{font-size:18px}
body.m .voice b{font-size:22px}
body.m .gap b{font-size:20px}
body.m .gap span{font-size:9px}
body.m .edge b{font-size:28px}
body.m .edge span{font-size:11.5px}
body.m .clock{left:14px;bottom:auto;top:calc(var(--sh) - 194px);width:auto}
body.m .clock b{font-size:44px}
body.m .wave{left:14px;bottom:auto;top:calc(var(--sh) - 126px);width:362px}
body.m .wave canvas{height:34px}
body.m .wl{font-size:10px;margin-top:4px}
body.m .rec3{left:-40px;top:20px;scale:.5;opacity:.2}
body.m .blank{left:20px;top:200px;width:350px}
body.m .blank b{font-size:34px}
body.m #lib{width:100%}
body.m .lhd{padding:16px 16px 10px}
body.m .lctl{padding:10px 16px 0}
body.m .lctl select{width:128px}
body.m .lpg{padding:8px 16px}
body.m #rows{padding:0 16px 20px}
/* 减弱动态效果：不做位移和缩放，只留很短的淡入淡出；脚本里的 RM 分支同样只淡不动。 */
@media (prefers-reduced-motion:reduce){#grain,#bg3 i{animation:none}.mtr i{transition:none}
 .ln .in,.tx,.sw,.bigts b,.gap b,.gap span,.card li.go::before,.tk,.tk b{transition-duration:.12s}}
`;

export function vinylBody(source?: LocalChatSource) {
  const [brand, origin] = source === "微信" ? ["WX", "微信单聊"] : source === "QQ" ? ["QQ", "QQ 单聊"] :
    source === "通用" ? ["DM", "本地单聊"] : ["DY2", "抖音私信"];
  return String.raw`<div id="vp">
 <div class="bgl" data-deco id="bg1"></div><div class="bgl" data-deco id="bg2"></div><div class="bgl" data-deco id="bg3"><i class="b1"></i><i class="b2"></i><i class="b3"></i><i class="b4"></i></div>
 <div id="stage">
  <header id="hud">
   <div class="brand"><i></i><b id="hAlbum"></b><span id="hPair"></span></div>
   <nav class="steps" aria-label="场景"><button data-go="1"><em>01</em>封套<small>SLEEVE</small></button><button data-go="2"><em>02</em>唱机<small>DECK</small></button><button data-go="3"><em>03</em>歌词纸<small>LYRICS</small></button><button data-go="4"><em>04</em>封底<small>BACK</small></button></nav>
   <div class="spec">LP · 33⅓ RPM · STEREO · <span id="hCat"></span> · <b>1 OF 1</b></div>
  </header>
  <section class="scene intro" id="s1" aria-label="封套">
   <div class="s1-side" data-deco><b id="sideTxt"></b><span>只此一张　ONE OF ONE</span></div>
   <div class="back"><div class="bin">
     <div class="bh"><b id="bAlbum"></b><div class="duo" id="bDuo"></div></div>
     <div class="bside">SIDE A · 高光</div><ol class="btl" id="bA"></ol>
     <div class="bside">SIDE B · 纪录</div><ol class="btl" id="bB"></ol>
     <div class="bdots" id="bdots"></div>
     <div class="bdl"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>
     <p class="bcred" id="bcred"></p>
     <div class="bcode"><i></i><span id="bcode"></span></div>
   </div></div>
   <div class="rec rec1" data-deco id="rec1"><canvas></canvas><i class="sheen"></i></div>
   <div class="sleeve-wrap" id="sleeve" role="button" tabindex="0" aria-label="抽出唱片，放上唱机">
    <div class="sleeve">
     <i class="grid"></i><i class="sun"></i>
     <div class="bighh" data-deco id="bigHH"></div><div class="c00" data-deco id="bigMM"></div>
     <div class="ttl"><b id="ttlA"></b><b id="ttlB"></b><span id="ttlS"></span></div>
     <div class="ltd"><small>LIMITED</small><b>1 OF 1</b></div>
     <ol class="tl" id="sTl"></ol>
     <div class="vtxt" id="vtxt"></div>
     <div class="cut"><span id="cutS"></span><b id="cutB"></b></div>
     <div class="foot"><span>SIDE A · B</span><span>STEREO 33⅓</span><span id="footR"></span><span id="footC"></span></div>
     <i class="ring"></i><i class="wear"></i>
    </div>
    <i class="shrink"></i>
    <div class="price"><div class="hd">ONE OF ONE · 孤品</div><div class="pr">¥ ∞</div><div class="sub">无价 · NOT FOR SALE</div><i class="bc"></i></div>
    <div class="hype"><small>内含</small><b id="hypeN"></b><span>条原声</span><em id="hypeE"></em></div>
    <div class="anon" id="anon" hidden>匿名版 · 已隐去身份</div>
   </div>
   <div class="co">
    <svg width="1440" height="900"><circle cx="936" cy="534" r="6" fill="none" stroke="#E4FF1A" stroke-width="1.5"/><circle cx="936" cy="534" r="2" fill="#E4FF1A"/><polyline points="940,539 1100,704 1160,704" fill="none" stroke="#E4FF1A" stroke-width="1"/></svg>
    <div class="tx1"><b>GROOVES · 沟槽</b><span id="coTxt"></span></div>
   </div>
   <button class="cta" data-go="2"><span>放上唱机</span><em>PUT ON<br>THE DECK</em><i>→</i></button>
  </section>
  <section class="scene" id="s2" aria-label="唱机">
   <div class="plinth-w"><div class="plinth">
    <div class="pl-brand" data-deco><b id="brand" data-origin="${origin}">${brand}</b><span>DIRECT DRIVE · 24H</span></div>
    <svg class="radial" data-deco id="radial" width="600" height="562" viewBox="0 0 600 562"></svg>
    <div class="platter" id="platter"></div>
    <div class="rec rec2" data-deco id="rec2"><canvas></canvas><i class="sheen"></i></div>
    <div class="armrest"></div><div class="arm-base"></div>
    <div class="arm" id="arm"><svg width="80" height="460" viewBox="-40 -100 80 460">
     <defs><linearGradient id="mt" x1="0" x2="1"><stop offset="0" stop-color="#5d6067"/><stop offset=".45" stop-color="#f4f5f7"/><stop offset="1" stop-color="#70737b"/></linearGradient>
     <linearGradient id="mt2" x1="0" x2="1"><stop offset="0" stop-color="#2b2c30"/><stop offset=".5" stop-color="#8d9098"/><stop offset="1" stop-color="#2b2c30"/></linearGradient></defs>
     <rect x="-16" y="-94" width="32" height="48" rx="6" fill="url(#mt2)"/>
     <g stroke="rgba(0,0,0,.45)" stroke-width="1"><line x1="-16" y1="-86" x2="16" y2="-86"/><line x1="-16" y1="-80" x2="16" y2="-80"/><line x1="-16" y1="-74" x2="16" y2="-74"/><line x1="-16" y1="-68" x2="16" y2="-68"/><line x1="-16" y1="-62" x2="16" y2="-62"/></g>
     <rect x="-4" y="-48" width="8" height="40" fill="url(#mt)"/><rect x="-3.6" y="8" width="7.2" height="272" rx="3.6" fill="url(#mt)"/>
     <circle r="17" fill="#18191c" stroke="#6b6e75" stroke-width="1.5"/><circle r="7" fill="url(#mt)"/>
     <g transform="translate(0 276)"><path d="M9 10 L30 2 L32 7 L11 16Z" fill="url(#mt)"/><path d="M-10 0 H10 L12 48 H-12Z" fill="#111214" stroke="#45474d"/><rect x="-10" y="9" width="20" height="5" fill="#FF4D00"/><rect x="-7" y="38" width="14" height="14" rx="2" fill="#26272b" stroke="#55585f"/><circle cy="54" r="2" fill="#E4FF1A"/></g>
    </svg></div>
    <div class="pl-spd" data-deco><span class="on">33</span><span>45</span></div>
    <button class="pl-ss" id="ss"><i></i>START · STOP</button><i class="pl-led" id="led"></i>
    <div class="pl-pitch" data-deco><span>PITCH</span><div class="slot"><i></i></div></div>
   </div></div>
   <div class="pn p-vfd"><div class="vfd glow">
    <div class="v1"><small>NOW SPINNING · SIDE A</small><b>最响的一轨</b><em><i></i><span id="vDays"></span></em></div>
    <div class="v2"><s data-deco>88:88</s><b id="vHour"></b></div>
    <div class="v3"><div><s data-deco>8,888</s><b id="vPeak"></b><span id="vShare"></span></div><p id="vNight" data-full></p><p id="vLate" data-full></p></div>
   </div></div>
   <div class="pn p-spec">
    <div class="ph"><span class="lbl">24H Spectrum Analyzer · <u>每小时消息量</u></span><span class="pk" id="specPk"></span></div>
    <div class="yax" id="yax"></div><div class="bars" id="bars"></div><div class="brk" id="brk"></div>
   </div>
   <div class="vus">
    <div class="pn p-vu" id="vuL"><div class="face"><svg viewBox="0 0 226 104"></svg></div><div class="vr"></div></div>
    <div class="pn p-vu r" id="vuR"><div class="face"><svg viewBox="0 0 226 104"></svg></div><div class="vr"></div></div>
   </div>
   <div class="pn p-read" id="read"></div>
   <div class="pn p-mix"><span class="lbl" id="mixL"></span><div class="strips" id="strips"></div></div>
   <div class="pn p-pads"><span class="lbl">SFX Sampler · <u>表情与媒体</u></span><div class="pads" id="pads"></div></div>
   <div class="card"><i class="tape"></i>
    <div class="chd"><b>TRACKLIST</b><span>曲目 · 点一首直接听</span><em id="cardC"></em></div>
    <div class="cols"><ol id="cA"></ol><ol id="cB"></ol></div>
   </div>
  </section>
  <section class="scene" id="s3" aria-label="歌词纸">
   <div class="wm" data-deco id="wm"></div>
   <div class="rec rec3" data-deco id="rec3"><canvas></canvas><i class="sheen"></i></div>
   <aside class="trks"><h3>歌词纸<small>LYRIC SHEET · SIDE A</small></h3><div id="trks" data-hscroll></div>
    <div class="daynav"><small>NOW ON · 当前这一天</small><b id="dnD"></b><span id="dnN"></span><div><button id="dPrev">← 上一天</button><button id="dNext">下一天 →</button></div></div></aside>
   <div class="legend" id="legend"></div>
   <div class="bigts" data-deco id="bigts"><b></b><b></b></div>
   <div class="nowline" data-deco><b>NOW</b></div>
   <div class="lyrwrap" id="lyrwrap"><div class="lyr" id="lyr" aria-live="off"></div></div>
   <div class="clock"><b id="clk">--:--</b><span id="clkd"></span></div>
   <div class="wave"><canvas id="wave" aria-label="当天的消息密度，点击跳到对应时刻"></canvas><div class="wl"><span id="w0"></span><b id="wt"></b><span id="w1"></span></div></div>
  </section>
  <section class="scene" id="s4" aria-label="封底">
   <button id="coverView" aria-label="查看纯图" aria-describedby="poster"><img id="poster" alt="双人黑胶封底"></button>
   <div class="cover-actions">
    <button id="previewCover">纯图预览</button>
    <a id="saveCover" download="双人黑胶-封底.png"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>保存封底 PNG</a>
   </div>
  </section>
  <footer id="tp">
   <button id="play" aria-label="播放 / 暂停"><i></i></button>
   <div class="tinfo"><b id="tpT"></b><span id="tpS" data-full></span></div>
   <div class="tbar"><i id="tpBar"></i><u id="tpKnob"></u></div>
   <div class="mtr" id="mtr" aria-hidden="true"><b id="bpm"></b><span>BPM</span><i></i><i></i><i></i><i></i></div>
   <div class="tc" id="tpC">--:--</div>
   <button class="tb" id="mute" data-key="${source ? "local.vinyl.mute" : "dy2.vinyl.mute"}" aria-label="静音" aria-pressed="false" title="静音 (M)"><i></i></button>
   <button class="tb tx${source ? " local" : ""}" id="pickb" title="临时换一首本机的歌，只在这次打开时有效">♪ 换曲</button><input id="pick" type="file" accept="audio/*" hidden>
   <button id="openlib" aria-label="全部原声与搜索"><i></i>全部原声<em id="libN"></em></button>
   <div class="tnav"><button data-step="-1" aria-label="上一场景">←</button><span id="tpN">01 / 04</span><button data-step="1" aria-label="下一场景">→</button></div>
  </footer>
  <div id="shade"></div>
  <aside id="lib" aria-label="全部原声">
   <div class="lhd"><h2>LINER NOTES<span>全部原声 · 逐条可查</span></h2><p id="libInfo"></p><button id="libx" aria-label="关闭">×</button></div>
   <div class="lctl"><input id="query" type="search" aria-label="搜索全部原文" placeholder="搜索全部原文、昵称、作品标题"><select id="dates" aria-label="按日期筛选"><option value="all">全部日期</option></select></div>
   <div class="lpg"><span id="page" aria-live="polite"></span><button id="prev">上一页</button><button id="next">下一页</button></div>
   <div id="rows"></div>
  </aside>
 </div>
 <div id="vign" data-deco></div><div data-deco id="grain"></div>
</div>`;
}

export const vinylScript = String.raw`
(function(){
const meta=core.meta,S=core.stats,M=core.messages,D=core.dates,names=core.names,pad=core.pad,num=core.num;
const $=function(s){return document.querySelector(s)},$$=function(s){return Array.from(document.querySelectorAll(s))};
const H=S.hours,MX=Math.max(1,S.peakCount),PK=S.peakHour,TOTAL=S.timed;
const late=function(i){return i>=21||i<=4};
function rng(a){return function(){a|=0;a=a+0x6D2B79F5|0;var t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
function hash(s){var x=2166136261;for(var i=0;i<s.length;i++)x=Math.imul(x^s.charCodeAt(i),16777619);return x>>>0}
const album=PK==null?"--:--":pad(PK)+":00",pair=names.peer+" & "+names.self;
const mmdd=function(lt){return lt?lt.slice(5,10).replace("-","."):"--.--"};
const catalog=$("#brand").textContent+"-"+(meta.startDate?meta.startDate.replace(/-/g,"").slice(2):"000000");
function avatar(side,cls){
  var src=core.asset(meta[side].avatar),n=h("span",{class:"av "+(side==="peer"?"L":"R")+(cls?" "+cls:"")});
  if(src)n.append(h("img",{src:src,alt:""}));else n.textContent=graphemes(names[side])[0]||"?";
  return n;
}
/* ---------- 平滑过渡的公共件 ---------- */
const RM=matchMedia("(prefers-reduced-motion:reduce)"),EASE="cubic-bezier(.4,.1,.2,1)",DUR=560;
var SC=1,quiet=false;
/** 截图用的瞬时切换、窗口缩放时的重排：不放动画。 */
function calm(){return quiet||document.body.classList.contains("inst")}
/**
 * 换字不直接替换：位置对得上的字只滚动变了的那几个（时间、条数这类数字就是逐位滚动），长度变了就整段交叉淡入淡出。
 * em 是滑动距离（按字号算）；delay 不为空时是开机式的整段逐字滚入。减弱动态效果时只淡不动。
 */
function flap(el,text,em,delay){
  text=String(text==null?"":text);var all=delay!=null;
  if(el._t===text&&!all)return;
  var old=el._t;el._t=text;
  if(el._fa)el._fa();
  if((old==null&&!all)||calm()||!el.getClientRects().length){el.textContent=text;return}
  var a=all?[]:graphemes(old),b=graphemes(text),soft=RM.matches,d=em||.4,same=a.length===b.length;
  var enter=function(node,wait){node.animate([{opacity:0,transform:soft?"none":"translateY("+d+"em)"},{opacity:1,transform:"none"}],{duration:soft?140:380,easing:EASE,delay:wait||0,fill:"backwards"});return node};
  var leave=function(c){var g=h("x-g",{class:"fg","aria-hidden":"true",text:c});g.animate([{opacity:1,transform:"none"},{opacity:0,transform:soft?"none":"translateY(-"+d+"em)"}],{duration:soft?140:300,easing:EASE,fill:"forwards"});return g};
  el.textContent="";
  if(all||same)b.forEach(function(c,i){
    if(!all&&a[i]===c){el.append(c);return}
    el.append(h("x-c",{class:"fc"},enter(h("x-n",{text:c}),all?delay+i*26:0),!all&&leave(a[i])))});
  else{
    // 长度变了：整段交叉淡入淡出，旧字贴着原来那一侧（右对齐的贴右边）
    var end=/right|end/.test(getComputedStyle(el).textAlign),anchor=h("x-c",{class:"fc"+(end?" fe":"")},end?null:enter(h("x-n",{text:text})),leave(old));
    if(end)el.append(h("x-c",{class:"fc"},enter(h("x-n",{text:text}))),anchor);else el.append(anchor);
  }
  var timer=setTimeout(function(){el._fa()},(all?delay+b.length*26:0)+420);
  el._fa=function(){clearTimeout(timer);el._fa=null;el.textContent=el._t};
}
function jump(i){if(i<0||i>=M.length)return;closeLib();go(3,true);setCur(i,true);setPlay(false)}
function goNode(n,index){if(index<0)return n;n.classList.add("go");n.tabIndex=0;n.setAttribute("role","button");
  n.addEventListener("click",function(e){e.stopPropagation();jump(index)});n.addEventListener("keydown",function(e){if(e.key==="Enter"){e.stopPropagation();jump(index)}});return n}

/* ---------- 曲目：A 面是真实章节，B 面是真实纪录 ---------- */
const sideA=core.chapters.map(function(c,i){var m=M[c.index];return{code:"A"+(i+1),name:c.name,title:c.title||c.name,tag:mmdd(m&&m.localTime),val:core.time(m)||"--:--",index:c.index}});
const sideB=[];
(function(){
  var add=function(title,tag,val,id){sideB.push({code:"B"+(sideB.length+1),title:title,tag:tag,val:val,index:id?core.indexOf(id):-1})};
  if(S.longestRun)add("连续 "+S.longestRun.days+" 天有聊天","STREAK",S.longestRun.days+" D");
  if(S.latest&&S.latest.localTime)add(S.latest.localTime.slice(11,16)+" · 最晚的一条",mmdd(S.latest.localTime),"LATE",S.latest.messageId);
  if(S.busiestDay)add(num(S.busiestDay.count)+" 条 · 单日最多",S.busiestDay.date.slice(5).replace("-","."),"1 DAY",S.busiestDay.messageId);
  if(S.calls.longest)add("最长的一次通话",mmdd(S.calls.longest.localTime),core.clock(S.calls.longest.seconds),S.calls.longest.messageId);
  if(S.spark&&S.spark.days>0)add("火花 "+S.spark.days+" 天",S.spark.source==="official"?"SPARK":"本地估算",S.spark.days+" D");
  if(S.shares.count)add("互相分享的作品","SAMPLE","×"+num(S.shares.count));
  if(S.topWords[0])add("「"+S.topWords[0].word+"」","HOOK","×"+num(S.topWords[0].count));
  if(S.nightRatio!=null)add("21 点到 5 点之间","NIGHT",core.pct(S.nightRatio));
  sideB.length=Math.min(sideB.length,5);
})();
function trackRow(t,withTag){return goNode(h("li",null,h("i",{text:t.code}),h("b",{text:t.title}),withTag&&h("time",{text:t.tag}),h("em",{text:t.val})),t.index)}
function fillList(el,list,withTag,emptyText){
  el.replaceChildren.apply(el,list.length?list.map(function(t){return trackRow(t,withTag)}):[h("li",{class:"none",text:emptyText})]);
}

/* ---------- record drawing ---------- */
function drawRecord(cv,R){
  var d=2,x=cv.getContext("2d");cv.width=R*2*d;cv.height=R*2*d;x.scale(d,d);x.translate(R,R);
  var ring=function(r,c,w){x.beginPath();x.arc(0,0,r,0,Math.PI*2);x.strokeStyle=c;x.lineWidth=w;x.stroke()};
  x.beginPath();x.arc(0,0,R,0,Math.PI*2);x.fillStyle="#09090a";x.fill();
  for(var e=R-.3;e>R*.972;e-=.6)ring(e,"rgb(36,36,39)",.3);
  ring(R*.972,"#020202",1);
  var rO=R*.955,rI=R*.37,LR=R*.33,span=rO-rI,rnd=rng(23),r=rO;
  for(var r2=R*.97;r2>rO;r2-=.8)ring(r2,"rgb(20,20,22)",.4);
  for(var i=0;i<24;i++){
    var w=TOTAL?span*H[i]/TOTAL:span/24,n=TOTAL?Math.pow(H[i]/MX,.62):.3,pk=i===PK;
    for(var rr=r;rr>r-w;rr-=.62){var g=15+n*40+(rnd()-.5)*8;
      ring(rr,pk?"rgb("+(g*2.7|0)+","+(g*.95|0)+","+(g*.35|0)+")":late(i)?"rgb("+(g+8|0)+","+(g|0)+","+(g-2|0)+")":"rgb("+(g|0)+","+(g|0)+","+(g+3|0)+")",.42)}
    if(w>1.5){ring(r-w+.4,"#020202",1.2);ring(r-w-.5,"rgba(255,255,255,.08)",.5)}
    r-=w;
  }
  for(var q=rI;q>LR+1.5;q-=1.3)ring(q,"rgb(13,13,14)",.4);
  ring(rI-.6,"rgba(255,255,255,.09)",.6);ring(LR+1,"rgba(255,255,255,.12)",.8);
  var L=LR;x.save();x.beginPath();x.arc(0,0,L,0,Math.PI*2);x.fillStyle="#FF4D00";x.fill();x.save();x.clip();
  x.fillStyle="#0029D6";x.fillRect(-L,-L*.02,L*.3,L*1.2);x.fillStyle="#E4FF1A";x.fillRect(L*.6,-L*.66,L*.5,L*.12);
  for(var c=L;c>0;c-=2.4){x.beginPath();x.arc(0,0,c,0,Math.PI*2);x.strokeStyle="rgba(0,0,0,.035)";x.lineWidth=1;x.stroke()}
  x.restore();x.fillStyle="#0B0B0C";x.textAlign="center";x.textBaseline="alphabetic";
  x.font=(L*.12)+"px FCEB";x.fillText("S I D E  A",0,-L*.55);
  x.font=(L*.47)+"px HNCB";x.fillText(album,0,-L*.13);
  x.font="800 "+(L*.14)+"px LTH,'PingFang SC','Microsoft YaHei',sans-serif";
  var label=pair;while(x.measureText(label).width>L*1.5&&label.length>2)label=graphemes(label).slice(0,-2).join("")+"…";
  x.fillText(label,0,L*.34);
  x.font=(L*.072)+"px FCEB";x.fillText("33⅓ RPM · STEREO · Nº 1/1",0,L*.53);
  var txt="LIMITED EDITION — ONE OF ONE — "+(meta.spanDays||0)+" DAYS — "+num(S.total)+" MESSAGES — "+catalog+" — ";
  x.font=(L*.064)+"px FCEB";
  for(var k=0;k<txt.length;k++){x.save();x.rotate(k/txt.length*Math.PI*2);x.fillText(txt[k],0,-L*.835);x.restore()}
  x.beginPath();x.arc(0,0,L*.93,0,Math.PI*2);x.strokeStyle="rgba(0,0,0,.55)";x.lineWidth=.6;x.stroke();
  var gr=x.createRadialGradient(0,0,0,0,0,L*.06);gr.addColorStop(0,"#000");gr.addColorStop(.8,"#141414");gr.addColorStop(1,"#3a3a3a");
  x.beginPath();x.arc(0,0,L*.058,0,Math.PI*2);x.fillStyle=gr;x.fill();x.restore();
}

/* ---------- scene 1 ---------- */
function fitText(el,max,min){var size=max;el.style.fontSize=size+"px";while(size>min&&el.scrollWidth>el.clientWidth){size-=2;el.style.fontSize=size+"px"}}
function buildSleeve(){
  $("#hAlbum").textContent=album;$("#hPair").textContent=pair+" · 双人黑胶";$("#hCat").textContent=catalog;
  $("#sideTxt").textContent="SIDE A — "+album;
  $("#bigHH").textContent=PK==null?"--":pad(PK);$("#bigMM").textContent=PK==null?":--":":00";
  $("#ttlA").textContent=names.peer;$("#ttlB").textContent="& "+names.self;
  $("#ttlS").textContent="DOUBLE LP · "+(meta.startDate?meta.startDate.slice(0,4)+(meta.endDate&&meta.endDate.slice(0,4)!==meta.startDate.slice(0,4)?"—"+meta.endDate.slice(0,4):""):"UNDATED");
  var tl=[h("li",{class:"sd",text:"SIDE A"})];
  for(var i=0;i<5;i++)tl.push(sideA[i]?h("li",null,h("i",{text:sideA[i].code}),sideA[i].title):h("li"));
  tl.push(h("li",{class:"sd",text:"SIDE B"}));
  for(var j=0;j<5;j++)tl.push(sideB[j]?h("li",null,h("i",{text:sideB[j].code}),sideB[j].title):h("li"));
  $("#sTl").replaceChildren.apply($("#sTl"),tl);
  $("#vtxt").textContent=meta.spanDays==null?num(S.total)+" MESSAGES":meta.spanDays+" DAYS · "+meta.activeDays+" ON";
  if(S.nightRatio!=null){$("#cutS").textContent="21:00 — 05:00";$("#cutB").append(h("small",{text:"深夜"}),core.pct(S.nightRatio))}
  else{$("#cutS").textContent="MESSAGES";$("#cutB").append(h("small",{text:"共"}),num(S.total))}
  $("#footR").textContent="PRESSED "+meta.exportedAt.slice(0,10).replace(/-/g,".");$("#footC").textContent=catalog;
  $("#hypeN").textContent=num(S.total);
  $("#hypeE").textContent=D.length?"+ 歌词纸 · "+num(D.length)+" 天":"空白母带";
  $("#anon").hidden=!meta.anonymized;
  $("#bAlbum").textContent=album;
  $("#bDuo").append(avatar("peer"),avatar("self"),h("span",{text:pair}));
  fillList($("#bA"),sideA,false,"消息还不够，挑不出高光片段");fillList($("#bB"),sideB,false,"还没有可以刻上去的纪录");
  var dots=[];for(var k=0;k<24;k++){var n=H[k]?Math.max(1,Math.round(H[k]/MX*10)):0,col=h("div",{class:k===PK?"pk":""});
    for(var d=0;d<10;d++)col.append(h("i",{class:d<n?"on":""}));dots.push(col)}
  $("#bdots").replaceChildren.apply($("#bdots"),dots);
  var cred=$("#bcred");
  cred.append("录音　"+(meta.startDate?meta.startDate.replace(/-/g,".")+" — "+meta.endDate.replace(/-/g,"."):"日期未知"),h("br"),"录音地点　"+$("#brand").dataset.origin+"　·　压制数量　1",h("br"),
    meta.embedMedia?"内嵌图片　"+report.media.embedded+" 张"+(report.media.missing?"，"+report.media.missing+" 张没取到":""):"未内嵌图片");
  $("#bcode").textContent=meta.exportedAt.slice(0,19).replace(/\D/g,"");
  $("#coTxt").append("24 小时，压成 24 圈沟槽。",h("br"));
  if(PK==null)$("#coTxt").append("这张唱片里还没有带时间的消息。");
  else $("#coTxt").append("最宽最亮的那圈 = ",h("em",{text:PK+" 点 · "+num(S.peakCount)+" 条"}));
}

/* ---------- scene 2 ---------- */
const CX=300,CY=281;
function buildRadial(){
  var P=function(r,a){return[(CX+r*Math.sin(a)).toFixed(1),(CY-r*Math.cos(a)).toFixed(1)]},rad=function(d){return d*Math.PI/180},s="";
  for(var i=0;i<96;i++){var a=i*Math.PI/48,p1=P(203,a),p2=P(i%4?206:209,a);s+='<line x1="'+p1[0]+'" y1="'+p1[1]+'" x2="'+p2[0]+'" y2="'+p2[1]+'" stroke="'+(i%4?"#3d3f45":"#8d9099")+'" stroke-width="1"/>'}
  var A=P(199.5,rad(315)),B=P(199.5,rad(435));
  s+='<path d="M'+A[0]+" "+A[1]+"A199.5 199.5 0 0 1 "+B[0]+" "+B[1]+'" fill="none" stroke="#FF4D00" stroke-width="2.5" opacity=".9"/>';
  var r0=212,rm=44;
  for(var k=0;k<24;k++){
    var A0=rad(k*15+1.7),A1=rad((k+1)*15-1.7),r1=r0+3+rm*H[k]/MX,a0=P(r0,A0),a1=P(r1,A0),a2=P(r1,A1),a3=P(r0,A1),pk=k===PK;
    s+='<path d="M'+a0[0]+" "+a0[1]+"L"+a1[0]+" "+a1[1]+"A"+r1+" "+r1+" 0 0 1 "+a2[0]+" "+a2[1]+"L"+a3[0]+" "+a3[1]+"A"+r0+" "+r0+" 0 0 0 "+a0[0]+" "+a0[1]+'Z" fill="'+(pk?"#FF4D00":late(k)?"rgba(255,110,50,.6)":"rgba(237,233,224,.38)")+'"'+(pk?' style="filter:drop-shadow(0 0 8px #FF4D00)"':"")+"/>";
    var t=P(270,rad(k*15+7.5));
    s+='<text x="'+t[0]+'" y="'+t[1]+'" text-anchor="middle" dominant-baseline="central" font-family="DINC" font-size="'+(pk?15:12)+'" fill="'+(pk?"#FF4D00":late(k)?"#b8653e":"#6f727a")+'">'+pad(k)+"</text>";
  }
  $("#radial").innerHTML=s;
}
var bars=[],peaks=H.map(function(v){return v/MX});
function compact(n){return n>=10000?(n/1000).toFixed(0)+"K":n>=1000?(n/1000).toFixed(1).replace(".0","")+"K":String(Math.round(n))}
function buildSpectrum(){
  var nodes=H.map(function(v,i){return h("div",{class:"bar"+(late(i)?" late":"")+(i===PK?" peak":""),"data-n":pad(i)+":00 · "+num(v)+" 条"},h("i"),h("b"),h("span",{text:pad(i)}))});
  $("#bars").replaceChildren.apply($("#bars"),nodes);
  bars=nodes.map(function(b){return{i:b.children[0],p:b.children[1]}});
  $("#yax").replaceChildren(h("span",{text:compact(MX)}),h("span",{text:compact(MX*2/3)}),h("span",{text:compact(MX/3)}),h("span",{text:"0"}));
  var pk=$("#specPk");
  if(PK==null)pk.textContent="NO TIMED SIGNAL";else pk.append("PEAK ▲ ",h("b",{text:album+" · "+num(S.peakCount)}),"　·　TOTAL ",h("b",{text:num(TOTAL)}));
  var brk=$("#brk"),night=S.nightRatio==null?"":" "+core.pct(S.nightRatio);
  brk.append(h("i",{style:"left:0;width:"+(5/24*100)+"%"}),h("span",{style:"left:3%",text:"◀ 深夜"}),h("i",{style:"left:"+(21/24*100)+"%;right:0"}),h("span",{style:"right:1%",text:"深夜"+night+" ▶"}));
  setBars(false);
}
function setBars(j){var live=j&&au.fft&&au.ac.state==="running";bars.forEach(function(b,i){var base=H[i]/MX,
    v=!H[i]?0:live?Math.min(1,Math.max(.03,base*(.6+.62*au.fft[2+i*2]/255))):j?Math.min(1,Math.max(.03,base*(.84+Math.random()*.2))):Math.max(.03,base);
  peaks[i]=j?Math.max(v,peaks[i]-.01):Math.max(v,base);b.i.style.height=(v*100)+"%";b.p.style.bottom=H[i]?"calc("+(peaks[i]*100)+"% + 2px)":"0";b.p.style.opacity=H[i]?1:.25})}
function buildVU(el,side){
  var cx=113,cy=140,R=112,ang=function(p){return(-46+92*p)*Math.PI/180},P=function(r,a){return[(cx+r*Math.sin(a)).toFixed(1),(cy-r*Math.cos(a)).toFixed(1)]},s="";
  var red=P(R,ang(.75)),end=P(R,ang(1));
  s+='<path d="M'+P(R,ang(0)).join(" ")+"A"+R+" "+R+" 0 0 1 "+red[0]+" "+red[1]+'" fill="none" stroke="#1a1a1a" stroke-width="1.2"/>';
  s+='<path d="M'+red[0]+" "+red[1]+"A"+R+" "+R+" 0 0 1 "+end[0]+" "+end[1]+'" fill="none" stroke="#D7261E" stroke-width="5"/>';
  for(var k=0;k<=10;k++){var p=k/10,a=ang(p),p1=P(R,a),p2=P(R+(k%5===0?9:6),a),t=P(R+17,a),col=p>.75?"#D7261E":"#1a1a1a";
    s+='<line x1="'+p1[0]+'" y1="'+p1[1]+'" x2="'+p2[0]+'" y2="'+p2[1]+'" stroke="'+col+'" stroke-width="1.3"/>';
    s+='<text x="'+t[0]+'" y="'+t[1]+'" text-anchor="middle" dominant-baseline="central" font-family="DINC" font-size="9" fill="'+col+'">'+(k*10)+"</text>"}
  for(var q=.05;q<1;q+=.1){var b=ang(q),b1=P(R-4,b),b2=P(R,b);s+='<line x1="'+b1[0]+'" y1="'+b1[1]+'" x2="'+b2[0]+'" y2="'+b2[1]+'" stroke="#1a1a1a" stroke-width=".6" opacity=".6"/>'}
  s+='<text x="113" y="74" text-anchor="middle" font-family="DIDI,Georgia,serif" font-style="italic" font-size="22" fill="#1a1a1a">VU</text>';
  s+='<text x="26" y="96" font-family="FCEB" font-size="8" letter-spacing="1.5" fill="#1a1a1a">'+(side==="peer"?"L":"R")+' · % OF TALK</text><text x="200" y="96" text-anchor="end" font-family="FCEB" font-size="8" letter-spacing="1.5" fill="#D7261E">PEAK</text>';
  s+='<g class="ndl"><line x1="'+cx+'" y1="'+cy+'" x2="'+cx+'" y2="'+(cy-R-6)+'" stroke="#111" stroke-width="1.4"/><line x1="'+cx+'" y1="'+(cy-R+20)+'" x2="'+cx+'" y2="'+(cy-R-6)+'" stroke="#D7261E" stroke-width="1.6"/></g>';
  s+='<rect x="0" y="100" width="226" height="10" fill="#141414"/><circle cx="'+cx+'" cy="'+cy+'" r="44" fill="#141414"/>';
  el.querySelector("svg").innerHTML=s;
  var ratio=S.bySender[side+"Ratio"];
  el.querySelector(".vr").append(avatar(side),h("b",{text:names[side]}),h("em",{text:num(S.bySender[side])}),h("span",{text:ratio==null?"--":core.pct(ratio,1)}));
  return{n:el.querySelector(".ndl"),cx:cx,cy:cy,v:ratio||0,cur:0};
}
var vus=[];
function setVU(j){vus.forEach(function(v){var p=st.playing?Math.max(0,Math.min(1.02,v.v+(au.pulse-.35)*.07)):0;v.cur+=(p-v.cur)*.3;v.n.setAttribute("transform","rotate("+(-46+92*v.cur).toFixed(2)+" "+v.cx+" "+v.cy+")")})}
function latency(sec){if(sec==null)return"--";sec=Math.round(sec);return sec<60?sec+"″":sec<3600?Math.floor(sec/60)+"′"+pad(sec%60)+"″":sec<86400?Math.floor(sec/3600)+"h"+pad(Math.floor(sec%3600/60)):Math.floor(sec/86400)+"d"}
function buildReadouts(){
  var rd=function(ghost,value,small,en,zh){return h("div",{class:"rd"},h("s",{"data-deco":"",text:ghost}),h("b",{class:String(value).length>3?"sm":"",text:value}),small&&h("small",{text:small}),h("span",null,en+" · ",h("u",{text:zh})))};
  var o=S.openers,r=S.replies;
  $("#read").append(
    rd("888",core.perDay==null?"--":compact(core.perDay),null,"BPM","日均条数"),
    rd("8:88",latency(r.peer.medianSeconds),r.self.medianSeconds==null?null:"R "+latency(r.self.medianSeconds),"LATENCY","L 回复"),
    rd("88",S.longestRun?String(S.longestRun.days):"--",null,"STREAK","连续天"),
    rd("88%",o.peerRatio==null?"--":core.pct(o.peerRatio),o.selfRatio==null?null:"R "+core.pct(o.selfRatio),"CUE","L 先开口"));
}
function buildMix(){
  var words=S.topWords.map(function(w){return[w.word,w.count]}),isWords=words.length>0;
  if(!isWords)words=[["文字","text"],["图片","image"],["表情包","sticker"],["语音","voice"],["视频","video"],["分享","share"],["通话","call"],["转评","comment"]]
    .map(function(t){return[t[0],core.typeCounts[t[1]]]}).filter(function(t){return t[1]>0}).sort(function(a,b){return b[1]-a[1]});
  $("#mixL").append(isWords?"Hook Mixer · ":"Type Mixer · ",h("u",{text:isWords?"说得最多的词":meta.anonymized?"消息构成（匿名版不含热词）":"消息构成"}));
  if(!words.length){$("#strips").replaceWith(h("div",{class:"nosig",text:"NO SIGNAL · 这张唱片还没录进声音"}));return}
  var top=words[0][1];
  $("#strips").replaceChildren.apply($("#strips"),words.map(function(w,i){var t=1-Math.sqrt(w[1]/top);
    return h("div",{class:"strip"+(i?"":" top"),title:w[0]+" ×"+num(w[1])},h("em",{text:compact(w[1])}),h("i",{class:"led"}),h("div",{class:"trk"},h("i",{class:"cap",style:"top:"+(t*80-7).toFixed(1)+"px"})),h("b",{text:w[0]}),h("small",{text:"CH "+(i+1)}))}));
}
function buildPads(){
  var items=S.topEmoji.map(function(e){return{label:e.code.replace(/^\[|\]$/g,""),count:num(e.count),img:core.emoji(e.code)}});
  [["文字",core.typeCounts.text],["表情包",S.stickers],["图片",S.images],["语音",S.voices],["通话",S.calls.count],["作品分享",S.shares.count],["视频",core.typeCounts.video],["转发评论",core.typeCounts.comment]]
    .forEach(function(t){if(t[1]>0)items.push({label:t[0],count:num(t[1])})});
  items.length=Math.min(items.length,8);
  var out=[];
  for(var i=0;i<8;i++){var it=items[i],third=i<3?0:i<6?1:2;
    out.push(it?h("div",{class:"pad lit"+(third===2?" dk":""),style:"--c:"+["#FF4D00","#E4FF1A","#3355FF"][third],title:it.label+" "+it.count},it.img&&h("img",{src:it.img,alt:""}),h("b",{text:it.label}),h("em",{text:it.count}),h("small",{text:pad(i+1)}))
      :h("div",{class:"pad"},h("b",{text:"— —"}),h("small",{text:pad(i+1)})))}
  $("#pads").replaceChildren.apply($("#pads"),out);
}
function buildDeck(){
  $("#vHour").textContent=album;$("#vPeak").textContent=PK==null?"0":num(S.peakCount);
  $("#vShare").textContent=core.peakShare==null?"条":"条 · 占 "+core.pct(core.peakShare,1);
  $("#vDays").textContent=meta.spanDays==null?"NO DATES":"有聊天 "+meta.activeDays+" / "+meta.spanDays+" 天";
  if(S.nightRatio!=null)$("#vNight").append("21:00—05:00 说了 ",h("b",{text:core.pct(S.nightRatio)}));else $("#vNight").textContent="没有带时间的消息";
  if(S.latest&&S.latest.localTime){$("#vLate").append("最晚一条 ",h("b",{text:S.latest.localTime.slice(11,16)})," · "+mmdd(S.latest.localTime)+" "+core.dayLabel(S.latest.localTime.slice(0,10)).slice(11));goNode($("#vLate"),core.indexOf(S.latest.messageId))}
  else $("#vLate").textContent=S.total?"共 "+num(S.total)+" 条，含系统 "+S.system+" 条":"共 0 条";
  buildRadial();buildSpectrum();vus=[buildVU($("#vuL"),"peer"),buildVU($("#vuR"),"self")];buildReadouts();buildMix();buildPads();
  $("#cardC").textContent=catalog;
  $("#cA").append(h("li",{class:"side",text:"SIDE A · 高光片段"}));$("#cB").append(h("li",{class:"side",text:"SIDE B · 纪录"}));
  var a=h("ol"),b=h("ol");fillList(a,sideA,true,"消息还不够，挑不出高光片段。可以直接去歌词纸从头听。");fillList(b,sideB,true,"还没有可以刻上去的纪录。");
  $("#cA").append.apply($("#cA"),Array.from(a.children));$("#cB").append.apply($("#cB"),Array.from(b.children));
}
// 没有 DIN 窄体时，用实际字宽给相邻读数让位。整组数字与暗底一起缩放，不影响逐字滚动。
function fitDeckDigits(){
  $$(".v2,.rd").forEach(function(cell){
    var value=cell.querySelector("b"),other=cell.querySelector("small");
    var end=other?other.offsetLeft-6:cell.clientWidth-value.offsetLeft;
    var width=Math.max(value.offsetWidth,cell.querySelector("s").offsetWidth);
    if(width)cell.style.setProperty("--digit-scale",Math.min(1,(end-value.offsetLeft-1)/width));
  });
}
/** 唱机亮起来的时候，读数屏上的数字逐位滚进来。 */
function deckIn(){if(calm()||RM.matches)return;$$("#vHour,#vPeak,#specPk b,.vr em,.vr span,.rd b,.strip em,.pad em").forEach(function(el,k){flap(el,el._t==null?el.textContent:el._t,.5,260+k%10*34)})}
function armAngle(){
  var L=330,px=556,py=60,span=180*.585,r=180*.955;
  if(PK!=null&&TOTAL){for(var i=0;i<PK;i++)r-=span*H[i]/TOTAL;r-=span*H[PK]/TOTAL/2}else r=180*.66;
  var best=0,be=1e9;for(var a=0;a<70;a+=.02){var t=a*Math.PI/180,x=px-L*Math.sin(t),y=py+L*Math.cos(t),e=Math.abs(Math.hypot(x-CX,y-CY)-r);if(e<be){be=e;best=a}}
  return best;
}

/* ---------- scene 3 · lyrics：任何时刻只挂载当前一天里光标附近的十几行 ---------- */
const st={scene:1,playing:false,cur:-1,lb:0,hold:4,fz:0,frozen:false,so:0,pv:0},WIN_B=7,WIN_A=9,nodes=new Map(),edges={};
var K={cy:330},curT=0,wave=null;
const sideOf=function(m){return m.type==="call"||m.role==="system"?"C":m.role==="peer"?"L":m.role==="self"?"R":"U"};
const sec=function(m){var t=m.localTime;return t?+t.slice(11,13)*3600+ +t.slice(14,16)*60+ +t.slice(17,19):null};
/* ---------- 音乐：Web Audio 现场合成一首离线曲目，它的节拍就是整页的时钟 ---------- */
const BT=createBeat(),VOL=.2;
const au={ac:null,dead:false,bpm:78+BT.hash(catalog)%4*4,t0:0,bt:0,step:0,v:BT.variant(album+pair),mode:"intro",muted:false,custom:null,pulse:0,log:[],frames:[],note:"",noteT:0};
try{au.muted=localStorage.getItem($("#mute").dataset.key)==="1"}catch(e){}
const hz=function(m){return 440*Math.pow(2,(m-69)/12)};
function env(g,t,a,peak,d){g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(peak,t+a);g.gain.exponentialRampToValueAtTime(.0001,t+a+d)}
function voice(n,t){
  var ac=au.ac,g=ac.createGain(),beat=60/au.bpm,o,f,stop;g.connect(au.bus);
  if(n.i==="kick"){o=ac.createOscillator();o.frequency.setValueAtTime(125,t);o.frequency.exponentialRampToValueAtTime(44,t+.11);env(g,t,.004,.9*n.v,.26);o.connect(g);o.start(t);o.stop(t+.32);return}
  if(n.i==="snare"||n.i==="hat"){
    var hat=n.i==="hat",d=hat?(n.d>.3?.16:.035):.15;o=ac.createBufferSource();o.buffer=au.noise;f=ac.createBiquadFilter();f.type=hat?"highpass":"bandpass";f.frequency.value=hat?7200:1700;f.Q.value=hat?.7:.9;
    env(g,t,.002,(hat?.1:.34)*n.v,d);o.connect(f);f.connect(g);o.start(t,Math.random()*.5);o.stop(t+d+.05);
    if(!hat){var b=ac.createOscillator(),bg=ac.createGain();b.type="triangle";b.frequency.value=186;env(bg,t,.002,.16*n.v,.08);b.connect(bg);bg.connect(au.bus);b.start(t);b.stop(t+.12)}
    return}
  var k=n.i,len=n.d*beat,fq=hz(n.m);stop=t+len+.1;
  f=ac.createBiquadFilter();f.type="lowpass";f.frequency.value=k==="bass"?320:k==="keys"?1500:2600;f.connect(g);
  o=ac.createOscillator();o.type=k==="bass"?"sine":"triangle";o.frequency.value=fq;if(k==="keys")o.detune.value=n.m%2?6:-6;o.connect(f);
  env(g,t,k==="bass"?.012:.02,(k==="bass"?.42:k==="keys"?.085:.1)*n.v,len);
  if(k==="bass"){var o2=ac.createOscillator(),g2=ac.createGain();o2.type="sawtooth";o2.frequency.value=fq;g2.gain.value=.25;o2.connect(g2);g2.connect(f);o2.start(t);o2.stop(stop)}
  if(k==="lead"){var l=ac.createOscillator(),lg=ac.createGain();l.frequency.value=5.2;lg.gain.value=fq*.006;l.connect(lg);lg.connect(o.frequency);l.start(t);l.stop(stop)}
  o.start(t);o.stop(stop);
}
/** 提前 140 毫秒把音符排进 Web Audio 的时间线，发声时刻只由 t0 和 bpm 决定。 */
function pump(){
  var ac=au.ac;if(!ac||ac.state!=="running"||au.custom)return;
  var until=ac.currentTime+.14,t;
  while((t=BT.stepTime(au.t0,au.bpm,au.step))<until){
    if(t>=ac.currentTime-.02)BT.pattern(au.step,au.v,au.mode).forEach(function(n){voice(n,Math.max(t,ac.currentTime))});
    au.step++}
}
/** 只在用户手势里调用：第一次点击（放上唱机、唱针、播放键）才创建并启动声音。 */
function audioOn(){
  if(au.ac||au.dead)return;
  var AC=window.AudioContext||window.webkitAudioContext;if(!AC){au.dead=true;return}
  try{
    var ac=au.ac=new AC(),lp=ac.createBiquadFilter(),cmp=au.cmp=ac.createDynamicsCompressor(),an=au.an=ac.createAnalyser(),mute=au.mute=ac.createGain(),out=ac.createGain(),i;
    au.bus=ac.createGain();lp.type="lowpass";lp.frequency.value=5200;an.fftSize=256;an.smoothingTimeConstant=.72;au.fft=new Uint8Array(an.frequencyBinCount);
    mute.gain.value=au.muted?0:1;out.gain.setValueAtTime(.0001,ac.currentTime);out.gain.exponentialRampToValueAtTime(VOL,ac.currentTime+1.2);
    au.bus.connect(lp);lp.connect(cmp);cmp.connect(an);an.connect(mute);mute.connect(out);out.connect(ac.destination);
    var nb=au.noise=ac.createBuffer(1,ac.sampleRate,ac.sampleRate),nd=nb.getChannelData(0);for(i=0;i<nd.length;i++)nd[i]=Math.random()*2-1;
    // 一点唱片底噪和偶尔的爆豆
    var cb=ac.createBuffer(1,ac.sampleRate*2,ac.sampleRate),cd=cb.getChannelData(0),r=rng(5);for(i=0;i<cd.length;i++)cd[i]=(r()-.5)*.018+(r()<.0005?(r()-.5)*.8:0);
    var cs=ac.createBufferSource(),cg=ac.createGain();cs.buffer=cb;cs.loop=true;cg.gain.value=.5;cs.connect(cg);cg.connect(au.bus);cs.start();
    au.t0=ac.currentTime+.06-au.bt*60/au.bpm;au.step=Math.ceil(au.bt*4-1e-6);
    setInterval(pump,25);
    if(!st.playing)ac.suspend();
  }catch(e){au.dead=true;au.ac=null}
}
function setMute(m){au.muted=m;document.body.classList.toggle("muted",m);$("#mute").setAttribute("aria-pressed",String(m));
  try{localStorage.setItem($("#mute").dataset.key,m?"1":"0")}catch(e){}
  if(au.mute)au.mute.gain.setTargetAtTime(m?0:1,au.ac.currentTime,.03)}
function say(text){au.note=text;au.noteT=performance.now()+3200}
function stopCustom(){if(!au.custom)return;try{au.custom.stop()}catch(e){}au.custom=null;au.bpm=78+BT.hash(catalog)%4*4;regrid();$("#pickb").textContent="♪ 换曲"}
/** 换了速度之后把时钟接回去：拍数不跳，下一句从下一个整拍开始。 */
function regrid(){var ac=au.ac;if(ac){au.t0=ac.currentTime+.05-au.bt*60/au.bpm;au.step=Math.ceil(au.bt*4-1e-6)}st.lb=BT.nextGrid(au.bt,1);flap($("#bpm"),Math.round(au.bpm))}
function loadCustom(file){
  audioOn();var ac=au.ac;if(!ac||!file)return;
  file.arrayBuffer().then(function(buf){return ac.decodeAudioData(buf)}).then(function(ab){
    var n=Math.min(ab.length,ab.sampleRate*90),a=ab.getChannelData(0),b=ab.numberOfChannels>1?ab.getChannelData(1):a,mono=new Float32Array(n),i;
    for(i=0;i<n;i++)mono[i]=(a[i]+b[i])/2;
    var est=BT.estimateTempo(BT.onsetEnvelope(mono,ab.sampleRate,100),100);
    stopCustom();
    // ponytail: 整首按一个速度对拍，循环接缝处会错开不到一拍；要更准就逐段跟踪节拍
    var src=ac.createBufferSource(),g=ac.createGain(),at=ac.currentTime+.08;src.buffer=ab;src.loop=true;g.gain.value=.9;src.connect(g);g.connect(au.cmp);src.start(at);au.custom=src;
    if(est){au.bpm=est.bpm;au.t0=at+est.offset;au.bt=BT.beatPos(au.t0,au.bpm,ac.currentTime);st.lb=BT.nextGrid(Math.max(0,au.bt),1);flap($("#bpm"),Math.round(au.bpm))}
    $("#pickb").textContent="× 换回内置曲";say(est?"已换成本机音频 · 估计 "+Math.round(est.bpm)+" BPM":"已换成本机音频 · 没听出稳定节拍，沿用原速度");
  }).catch(function(){say("这个文件解码不了，继续放内置曲")});
}
/** 每帧读一次节拍位置：有声音时以 AudioContext 的时钟为准，没有时用同一速度的本地时钟顶上。 */
function beatTick(dt){
  var ac=au.ac,live=ac&&ac.state==="running";
  if(live){au.bt=BT.beatPos(au.t0,au.bpm,ac.currentTime);au.an.getByteFrequencyData(au.fft)}
  else if(st.playing&&!ac)au.bt+=dt*au.bpm/60;
  var b=Math.floor(au.bt);au.pulse=st.playing&&au.bt>=0?Math.exp(-(au.bt-b)*4.5):0;
  var pos=au.bt-st.lb;
  au.mode=st.scene===3&&st.cur>=0?(pos<0?"rest":M[st.cur].type==="call"?"inter":"full"):au.bt<4?"intro":"full";
  $("#play").style.setProperty("--b",au.pulse.toFixed(2));
  var k=st.playing?((b%4)+4)%4:-1;
  if(k!==au.dot){au.dot=k;$$("#mtr i").forEach(function(d,i){d.classList.toggle("on",i===k)});$("#led").classList.toggle("on",k===0)}
}
function thumb(id,label,cls){
  var src=core.asset(id),n=h("div",{class:"th "+(cls||"")+(src?" has":"")});
  if(src)n.append(h("img",{src:src,alt:label,onclick:function(e){e.stopPropagation();showImage(src,label)}}));else n.textContent=label;
  return n;
}
function wavebars(seed,count,max){var r=rng(seed),w=h("div",{class:"iw"});for(var i=0;i<count;i++)w.append(h("i",{style:"height:"+(6+Math.abs(Math.sin(i*.31)*.6+Math.sin(i*.09)*.5)*max*(.5+r()*.6)).toFixed(0)+"px"}));return w}
function metaRow(m,side,tag){
  var parts=[h("i",{class:"ch"+(side==="C"?"U":side),text:side==="L"?"L":side==="R"?"R":"·"}),h("b",{text:core.who(m)}),h("time",{text:"["+(core.time(m)||"--:--")+"]"}),tag&&h("u",{text:tag})];
  if(side==="R")parts.reverse();
  return h.apply(null,["div",{class:"meta"}].concat(parts));
}
function cardFor(m,i){
  var s=m.share,c=m.comment,d=m.durationSeconds;
  if(m.type==="comment"&&c){
    var q=h("div",{class:"card3 quote"},rich(h("q"),c.text||m.text||"（评论没有文字）"),h("cite",{text:c.author?"—— "+c.author+" 的评论":"—— 一条评论"}));
    if(c.mediaType==="video")q.append(h("span",{class:"vnote",text:"〔评论里带了一段视频，未内嵌〕"}));else if(c.mediaType)q.append(thumb(c.image,c.mediaType==="sticker"?"评论表情":"评论配图","att fit"));
    if(s)q.append(h("div",{class:"src"},thumb(s.cover,"","grey"),rich(h("span"),"来自"+(c.sourceType==="photo"?"图文":"视频")+"："+(s.title||"作品")+(s.author?" · @"+s.author:""))));
    return q;
  }
  if(m.type==="share"&&s){
    var dead=s.kind==="unavailable",pf=s.kind==="profile";
    return h("div",{class:"card3"},thumb(s.cover,pf?"名片":dead?"已失效":core.shareLabel(s),(pf?"sq grey":dead?"grey":s.kind==="photo"?"":"play")),
      h("div",{class:"sd"},h("small",{text:(s.work?"SAMPLE · ":"CARD · ")+core.shareLabel(s)+(s.multiImage?" · 多图":"")}),rich(h("b"),s.title||m.text||core.shareLabel(s)),
        h("span",{text:[s.author&&"@"+s.author,s.subtitle,s.location,s.buttonText].filter(Boolean).join(" · ")||(dead?"这条作品已经看不了了":"")}),s.url&&h("code",{text:s.url}),h("i",{class:"wavy"})));
  }
  if(m.type==="image")return h("div",{class:"card3 pola"},thumb(m.image,"照片没能内嵌","big"),m.text&&rich(h("span"),m.text),h("small",{text:"PHOTO · "+(core.time(m)||"")}));
  if(m.type==="sticker")return h("div",{class:"card3 stick"},thumb(m.image,"表情包","fit"),h("small",{text:"STICKER"+(m.text?" · "+m.text:"")}));
  if(m.type==="video")return h("div",{class:"card3"},thumb(m.poster,"视频","play"),h("div",{class:"sd"},h("small",{text:"VIDEO · 视频消息"}),rich(h("b"),m.text||"一段视频"),h("span",{text:m.poster?"视频本体没有放进这个文件，这里只留封面。":"视频本体没有放进这个文件。"}),h("i",{class:"wavy"})));
  if(m.type==="voice"){
    var wrap=h("div"),label={done:"",unavailable:"这条语音暂时没有转写",failed:"这条语音转写失败"}[m.transcription]||"";
    wrap.append(h("div",{class:"card3 voice"},h("i",{class:"pb"}),wavebars(hash(m.id),26,26),h("b",{text:d==null?"--:--":core.clock(d)})));
    if(m.text)wrap.append(rich(h("span",{class:"vtext"}),m.text));
    wrap.append(h("span",{class:"vnote",text:label||(m.text?"语音转写":"语音本体没有放进这个文件")}));
    return wrap;
  }
  if(m.type==="call")return h("div",{class:"int"},h("small",{text:"INTERLUDE · 通话"}),h("b",{class:d==null?"na":"",text:d==null?"时长未知":core.clock(d)}),wavebars(hash(m.id),72,36),
    h("span",{text:[core.who(m)+" 发起",core.time(m),m.text].filter(Boolean).join(" · ")}));
  return null;
}
function lineNode(i){
  var m=M[i],side=sideOf(m),ln=h("div",{class:"ln "+side,"data-i":i}),g=core.gap(i),inn=h("div",{class:"in"});
  if(g!=null&&g>=1800&&i>D[core.groupOf(i)].start)ln.append(h("div",{class:"gap"},h("b",{text:"— 沉默 "+core.span(g)+" —"}),h("span",{text:"REST · "+(core.time(M[i-1])||"")+" → "+(core.time(m)||"")})));
  ln._in=inn;ln._gap=ln.firstChild;
  if(m.role==="system"){inn.append(rich(h("span",{class:"sys"}),m.text||"系统提示"));ln.append(inn);return ln}
  var card=m.type==="text"?null:cardFor(m,i);
  if(m.type!=="call")inn.append(metaRow(m,side,{share:m.share&&m.share.work?"SAMPLE":"CARD",comment:"QUOTE",image:"PHOTO",sticker:"STICKER",video:"VIDEO",voice:"VOICE",unknown:"?"}[m.type]));
  if(card){card.classList.add("card3x");var holder=h("div",{class:"full oc"},card);ln._full=holder;
    inn.append(h("div",{class:"tx sum"},rich(h("span",{class:"sw"}),core.line(m))),holder)}
  else{
    var text=m.type==="unknown"?"〔未知消息〕"+(m.text||""):m.text||"（空消息）",n=graphemes(text).length;
    var tx=h("div",{class:"tx"},rich(h("span",{class:"sw"}),text));
    tx.style.setProperty("--k",n<=10?1:n<=22?.76:n<=60?.56:.42);
    inn.append(tx);
    if(n>120)inn.append(h("button",{class:"more oc",text:"展开全文 · "+n+" 字",onclick:function(e){e.stopPropagation();showText(core.who(m)+" · "+(m.localTime||"时间未知"),text)}}));
  }
  ln.append(inn);ln._sw=inn.querySelector(".sw");
  return ln;
}
function edgeNode(kind,g){
  var G=D[g],n=G.end-G.start;
  if(kind==="s")return h("div",{class:"edge"},h("small",{text:"TRACK "+(g+1)+" / "+D.length}),h("b",{text:G.date?G.date.replace(/-/g,"."):"时间未知"}),
    h("span",{text:(G.date?core.dayLabel(G.date).slice(11)+" · ":"这些消息没有留下时间 · ")+"这一天 "+num(n)+" 条"}));
  var next=D[g+1];
  return h("div",{class:"edge end",onclick:function(){if(next)setCur(next.start,true)}},h("small",{text:next?"NEXT TRACK ▼":"END OF RECORD"}),
    h("span",{text:next?"下一天 · "+(next.date?core.dayLabel(next.date):"时间未知的消息")+" · "+num(next.end-next.start)+" 条":"唱针走到头了。全部 "+num(M.length)+" 条都在这里。"}));
}
/* ---------- 换句的过渡：先量旧位置，版面一步到位，再用 transform 从旧位置滑过来（FLIP） ---------- */
function parts(n){if(!n._in)return[n];var out=Array.from(n._in.children);if(n._gap)out.push(n._gap);return out}
function measure(p,W){
  var r=p.getBoundingClientRect(),cs=getComputedStyle(p);
  return{l:(r.left-W.left)/SC,r:(r.right-W.left)/SC,t:(r.top-W.top)/SC,h:r.height/SC,k:r.width/SC/(p.offsetWidth||1)||1,fs:parseFloat(cs.fontSize),op:cs.visibility==="hidden"?0:+cs.opacity};
}
function snap(){var W=$("#lyrwrap").getBoundingClientRect(),m=new Map();Array.from($("#lyr").children).forEach(function(n){parts(n).forEach(function(p){m.set(p,measure(p,W))})});return m}
function settle(){Array.from($("#lyr").children).forEach(function(n){if(n._fin)n._fin();parts(n).forEach(function(p){if(p._fin)p._fin()})})}
function run(p,from,to){
  var an=p.animate([from,to],{duration:DUR,easing:EASE});an.startTime=document.timeline.currentTime;
  p._fin=function(){p._fin=null;an.cancel();p.classList.remove("mv");p.style.maxHeight=""};
  an.onfinish=function(){if(p._fin)p._fin()};
}
/** before 是 snap() 量到的旧位置。每一小块从旧位置、旧字号出发回到新版面；新挂进来的行跟着邻居一起滑。只用 transform / opacity / clip-path。 */
function glide(before){
  var W=$("#lyrwrap").getBoundingClientRect(),kids=Array.from($("#lyr").children),dys=[];
  kids.forEach(function(n,idx){
    var side=!n._in?0:n.classList.contains("R")?2:n.classList.contains("C")?1:0;
    parts(n).forEach(function(p){
      var a=before.get(p);if(!a)return;
      var b=measure(p,W),s=a.fs*a.k/b.fs,dx=side===2?a.r-b.r:side===1?(a.l+a.r-b.l-b.r)/2:a.l-b.l,dy=a.t-b.t;
      if(dys[idx]==null)dys[idx]=dy;
      if(!a.op&&!b.op)return;
      var from={transform:"translate("+dx.toFixed(2)+"px,"+dy.toFixed(2)+"px) scale("+(a.op?s:.72).toFixed(4)+")"},to={transform:b.op?"none":"scale(.72)"};
      if(a.op!==b.op){from.opacity=a.op;to.opacity=b.op;from.visibility=to.visibility="visible"}
      else if(Math.abs(dx)<.5&&Math.abs(dy)<.5&&Math.abs(s-1)<.004)return;
      // 长句在当前句最多露五行、其它句两行：多出来的几行用 clip-path 收进去或展开，不整行跳出来。
      var d=a.h/s-b.h;
      if(a.op&&b.op&&p.classList.contains("tx")&&Math.abs(d)>3){
        if(d>0){p.classList.add("mv");p.style.maxHeight=b.h+"px"}
        from.clipPath="inset(-80px -80px "+(-d).toFixed(1)+"px -80px)";to.clipPath="inset(-80px -80px "+(d>0?0:-80)+"px -80px)";
      }
      run(p,from,to);
    });
  });
  kids.forEach(function(n,idx){
    if(dys[idx]!=null)return;
    var dy=null,k;for(k=idx-1;k>=0&&dy==null;k--)dy=dys[k];for(k=idx+1;k<kids.length&&dy==null;k++)dy=dys[k];
    if(dy)run(n,{transform:"translateY("+dy.toFixed(2)+"px)"},{transform:"none"});
  });
}
/** 跳到远处（点曲目、换一天、检索定位、拖波形）：旧的一屏淡出去，新的一屏从行进方向淡进来，中间不留空白。 */
function swapIn(lyr,old,dir){
  $$(".lyr.gh").forEach(function(x){x.remove()});
  if(lyr._an)lyr._an.cancel();
  var soft=RM.matches,off=soft?0:30*dir;
  if(old){lyr.before(old);old.animate([{opacity:1,translate:"0 0"},{opacity:0,translate:"0 "+(-off)+"px"}],{duration:soft?140:240,easing:"ease-out",fill:"forwards"}).onfinish=function(){old.remove()}}
  lyr._an=lyr.animate([{opacity:0,translate:"0 "+off+"px"},{opacity:1,translate:"0 0"}],{duration:soft?140:340,easing:EASE});
}
function edgeFor(kind,g){var e=edges[kind];if(!e||e.g!==g)e=edges[kind]={g:g,n:edgeNode(kind,g)};return e.n}
function setCur(i,hard,at){
  if(!M.length)return;
  i=Math.max(0,Math.min(M.length-1,i));
  var lyr=$("#lyr"),g=core.groupOf(i),G=D[g],lo=Math.max(G.start,i-WIN_B),hi=Math.min(G.end-1,i+WIN_A);
  // 0 直接换（截图、缩放、第一次进来） 1 减弱动态效果：只淡 2 跳到远处：整屏交叉淡入 3 相邻换句：逐块滑动
  var live=!calm()&&st.scene===3&&lyr.children.length>0,far=hard||!nodes.has(i),mode=!live?0:far||RM.matches?(far?2:1):3;
  var before=mode===3?snap():null,old=null;
  if(mode===2){old=lyr.cloneNode(true);old.removeAttribute("id");old.classList.add("gh");old.setAttribute("aria-hidden","true");
    // 克隆不带走进行中的动画：把还在半路上的块此刻的姿态写死在克隆上，旧的一屏从眼下的样子淡出，不会先跳到终点。
    var live2=lyr.querySelectorAll("*"),dead=old.querySelectorAll("*");
    lyr.getAnimations({subtree:true}).forEach(function(an){var el=an.effect&&an.effect.target,ix=el?Array.prototype.indexOf.call(live2,el):-1;if(ix<0)return;
      var cs=getComputedStyle(el),d=dead[ix].style;d.transform=cs.transform;d.opacity=cs.opacity;d.visibility=cs.visibility;d.clipPath=cs.clipPath;d.transition="none"})}
  settle();
  var want=[];
  if(lo===G.start)want.push(edgeFor("s",g));
  for(var k=lo;k<=hi;k++){var n=nodes.get(k);if(!n){n=lineNode(k);nodes.set(k,n)}want.push(n)}
  if(hi===G.end-1)want.push(edgeFor("e",g));
  nodes.forEach(function(n,k){if(k<lo||k>hi){n.remove();nodes.delete(k)}});
  Array.from(lyr.children).forEach(function(c){if(want.indexOf(c)<0)c.remove()});
  want.forEach(function(n,idx){if(lyr.children[idx]!==n)lyr.insertBefore(n,lyr.children[idx]||null)});
  nodes.forEach(function(n,k){
    var cur=k===i;n.classList.toggle("cur",cur);n.classList.toggle("past",k<i);n.classList.toggle("fut",k>i);
    // 扫亮：离开的句子平滑补满或褪掉（--p 是注册过的百分比，能过渡）；新的当前句从它眼下的亮度接着走，见 tickLyrics。
    if(cur)st.so=mode?n._p||0:0;
    else if(n._sw){n._p=k<i?1:0;n._sw.style.setProperty("--p",k<i?"100%":"-5%")}
  });
  var node=nodes.get(i),inn=node._in,target=K.cy-(node.offsetTop+inn.offsetTop+inn.offsetHeight/2);
  lyr.style.transform="translateY("+target+"px)";
  if(mode===3)glide(before);else if(mode===2)swapIn(lyr,old,i<st.cur?-1:1);
  else if(mode===1){if(lyr._an)lyr._an.cancel();lyr._an=lyr.animate([{opacity:.25},{opacity:1}],{duration:160,easing:"ease-out"})}
  var changedDay=st.cur<0||core.groupOf(st.cur)!==g;
  st.cur=i;st.lb=at==null?BT.nextGrid(au.bt,1):at;st.hold=BT.holdBeats(M[i].role==="system"?"system":M[i].type,graphemes(M[i].text||"").length);
  var m=M[i],side=sideOf(m);
  // 背景大时间戳：左右各一层，换边时交叉淡入淡出，同一边只滚动变了的数字。
  var bk=side==="C"?-1:side==="L"||side==="U"?1:0;
  Array.from($("#bigts").children).forEach(function(b,j){
    if(j===bk){if(b.classList.contains("on"))flap(b,core.time(m)||"",.12);else{if(b._fa)b._fa();b.textContent=b._t=core.time(m)||""}}
    b.classList.toggle("on",j===bk)});
  if(changedDay)loadDay(g);
  var act=-1;sideA.forEach(function(t,idx){if(t.index<=i&&core.groupOf(t.index)===g)act=idx});
  $$(".tk").forEach(function(b,idx){b.classList.toggle("on",idx===act)});
  $$("#cA li.go").forEach(function(b,idx){b.classList.toggle("on",idx===act)});
  flap($("#wm"),act>=0?sideA[act].code:G.date?G.date.slice(5).replace("-","."):"??",.07);
  st.short=act>=0?sideA[act].code+" · "+sideA[act].name:"TRACK "+(g+1);st.title=st.short+" · "+(G.date?core.dayLabel(G.date):"时间未知");
  var nv=BT.variant(album+pair+st.short);if(nv.prog!==au.v.prog||nv.key!==au.v.key)au.v=nv;
}
function loadDay(g){
  var G=D[g],n=150,data=new Array(n).fill(0),t0=null,t1=null,i;
  for(i=G.start;i<G.end;i++){var s=sec(M[i]);if(s!=null){if(t0==null)t0=s;t1=s}}
  var timed=t0!=null&&t1>t0;
  for(i=G.start;i<G.end;i++){var f=timed&&sec(M[i])!=null?(sec(M[i])-t0)/(t1-t0):(i-G.start)/Math.max(1,G.end-G.start-1);data[Math.min(n-1,Math.floor(f*(n-1)))]++}
  var mx=Math.max.apply(null,data)||1;
  wave={g:g,data:data.map(function(v){return v?Math.max(.12,Math.sqrt(v/mx)):0}),t0:t0,t1:t1,timed:timed,
    marks:core.chapters.filter(function(c){return c.index>=G.start&&c.index<G.end}).map(function(c){return c.index})};
  var hm=function(s){return pad(Math.floor(s/3600))+":"+pad(Math.floor(s%3600/60))};
  flap($("#w0"),t0==null?"#1":hm(t0));flap($("#w1"),t1==null?"#"+(G.end-G.start):hm(t1));
  flap($("#wt"),(G.date?core.dayLabel(G.date):"时间未知")+" · "+num(G.end-G.start)+" 条");
  flap($("#clkd"),G.date?core.dayLabelEn(G.date):"UNDATED · 没有时间的消息");
  flap($("#dnD"),G.date?G.date.replace(/-/g,"."):"时间未知");flap($("#dnN"),"第 "+(g+1)+" / "+D.length+" 天 · "+num(G.end-G.start)+" 条");
  $("#dPrev").disabled=g===0;$("#dNext").disabled=g===D.length-1;
}
function frac(i){var G=D[wave.g],s=sec(M[i]);return wave.timed&&s!=null?(s-wave.t0)/(wave.t1-wave.t0):(i-G.start)/Math.max(1,G.end-G.start-1)}
function drawWave(){
  var cv=$("#wave"),W=cv.clientWidth,Hh=cv.clientHeight;if(!W||!wave)return;
  if(cv.width!==W*2){cv.width=W*2;cv.height=Hh*2}
  var x=cv.getContext("2d");x.setTransform(2,0,0,2,0,0);x.clearRect(0,0,W,Hh);
  var tf=Math.max(0,Math.min(1,frac(st.cur)));wave.f=wave.f==null||calm()?tf:wave.f+(tf-wave.f)*.16;
  var f=wave.f,n=wave.data.length,bw=W/n,g=x.createLinearGradient(0,0,W*f||1,0);g.addColorStop(0,"#FF4D00");g.addColorStop(1,"#E4FF1A");
  for(var i=0;i<n;i++){var hh=wave.data[i]?Math.max(2,wave.data[i]*(Hh-12)):1,px=i*bw;x.fillStyle=i/n<=f?g:"rgba(255,255,255,.22)";x.fillRect(px,(Hh+6-hh)/2,Math.max(1,bw-1.4),hh)}
  wave.marks.forEach(function(idx){x.fillStyle="#E4FF1A";x.beginPath();x.arc(Math.min(W-3,Math.max(3,frac(idx)*W)),3,2.5,0,7);x.fill()});
  x.fillStyle="#fff";x.fillRect(Math.min(W-2,W*f),0,2,Hh);
}
function seek(f){
  var G=D[wave.g];
  if(!wave.timed){setCur(G.start+Math.round(f*(G.end-G.start-1)),true);return}
  var target=wave.t0+f*(wave.t1-wave.t0),lo=G.start,hi=G.end-1;
  while(lo<hi){var mid=(lo+hi)>>1,s=sec(M[mid]);if(s==null||s<target)lo=mid+1;else hi=mid}
  setCur(lo,true);
}
function tickLyrics(dt){
  if(st.cur<0)return;
  var pos=au.bt-st.lb;
  if(st.playing&&!st.frozen&&pos+dt*au.bpm/120>=st.hold){
    if(st.cur+1<M.length){
      // 下一句落在这一句结束的那一拍上；隔了很久就先空两到四拍。掉帧掉得太多时直接接到下一个整拍。
      var nx=st.cur+1,nb=pos>st.hold+4?BT.nextGrid(au.bt,1):st.lb+st.hold,rest=core.groupOf(nx)===core.groupOf(st.cur)?BT.restBeats(core.gap(nx)):2;
      if(au.ac&&au.ac.state==="running"){au.log.push({i:nx,beat:nb,due:BT.beatTime(au.t0,au.bpm,nb),at:au.ac.currentTime});if(au.log.length>400)au.log.shift()}
      setCur(nx,false,nb+rest);pos=au.bt-st.lb;
    }else if(lib.open||document.querySelector(".lightbox"))setPlay(false);
    else return go(4);
  }
  var m=M[st.cur],n=nodes.get(st.cur);
  // 扫光跟着拍子匀速前进；刚换过来的句子带着原来的亮度，差值在三四百毫秒里衰减掉，不会一帧跳回零。
  st.so*=Math.exp(-dt*9);if(Math.abs(st.so)<.002)st.so=0;
  if(n&&n._sw&&!n._full){n._p=Math.max(0,Math.min(1,(st.frozen?st.fz:BT.sweep(st.hold,pos))+st.so));n._sw.style.setProperty("--p",(n._p*105-5).toFixed(2)+"%")}
  $("#lyrwrap").classList.toggle("rest",st.playing&&pos<0);
  flap($("#clk"),core.time(m)||"--:--",.3);
  drawWave();
  var side=sideOf(m),j=st.playing?.3+.7*au.pulse:0;
  $("#lvL i").style.transform="scaleX("+(side==="L"?j:j*.25).toFixed(3)+")";$("#lvR i").style.transform="scaleX("+(side==="R"?j:j*.25).toFixed(3)+")";
}
function buildLyrics(){
  $("#trks").replaceChildren.apply($("#trks"),sideA.map(function(t){return h("button",{class:"tk",onclick:function(){st.frozen=false;setCur(t.index,true);setPlay(true)}},h("b",{text:t.code}),h("u",{text:t.name}),h("span",{text:t.title}),h("em",{text:t.tag+" · "+t.val}))}));
  $("#legend").append(h("div",null,avatar("peer"),h("b",{text:names.peer}),h("span",{text:"LEFT"}),h("em",{class:"lv",id:"lvL"},h("i"))),
    h("div",null,avatar("self"),h("b",{text:names.self}),h("span",{text:"RIGHT"}),h("em",{class:"lv",id:"lvR"},h("i"))),h("p",{text:"STEREO · 33⅓ RPM"}));
  if(!M.length){$("#lyrwrap").replaceWith(h("div",{class:"blank"},h("b",{text:"这张唱片还是空白的"}),h("span",{text:"这个会话里还没有保存下来的消息。等聊过几句、在工作台读取之后再导出，沟槽里就有声音了。"})));
    [".trks",".wave",".clock",".nowline",".bigts"].forEach(function(s){$(s).style.display="none"});return}
  $("#lyr").addEventListener("click",function(e){var ln=e.target.closest(".ln");if(ln&&!ln.classList.contains("cur")){st.frozen=false;setCur(+ln.dataset.i)}});
  $("#wave").addEventListener("click",function(e){var r=e.currentTarget.getBoundingClientRect();seek(Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)))});
  $("#dPrev").onclick=function(){var g=core.groupOf(st.cur);if(g>0)setCur(D[g-1].start,true)};
  $("#dNext").onclick=function(){var g=core.groupOf(st.cur);if(g<D.length-1)setCur(D[g+1].start,true)};
}

/* ---------- 全部原声：分页挂载，搜索覆盖每一条 ---------- */
const lib={list:[],p:0,open:false};
function rowNode(i){
  var m=M[i],s=m.share,c=m.comment,side=sideOf(m),body=h("div"),row=h("div",{class:"row"+(i===st.cur?" focus":""),id:"row-"+i,tabindex:"0","data-i":i},h("time",{text:core.time(m)||"--:--"}),body);
  body.append(h("div",{class:"who"},h("i",{class:"ch"+(side==="C"?"U":side),text:side==="L"?"L":side==="R"?"R":"·"}),h("b",{text:core.who(m)}),m.type!=="text"&&h("u",{text:core.TYPE[m.type]})));
  if(m.text)body.append(rich(h("p"),m.text));
  var pic=function(id,label){var src=core.asset(id);body.append(src?h("img",{class:"pic",src:src,alt:label,loading:"lazy",onclick:function(e){e.stopPropagation();showImage(src,label)}}):h("span",{class:"ph2",text:"〔"+label+"〕"}))};
  if(m.type==="image"||m.type==="sticker")pic(m.image,core.TYPE[m.type]);
  if(m.type==="video"){pic(m.poster,"视频封面");body.append(h("p",{class:"sub",text:"视频本体未内嵌"}))}
  if(m.type==="voice"||m.type==="call")body.append(h("p",{class:"sub",text:(m.durationSeconds==null?"时长未知":core.clock(m.durationSeconds))+(m.transcription?" · "+{done:"已转写",unavailable:"暂无转写",failed:"转写失败"}[m.transcription]:"")}));
  if(c){body.append(rich(h("p"),"「"+(c.text||"")+"」"+(c.author?" —— "+c.author:"")));
    if(c.mediaType==="video")body.append(h("span",{class:"ph2",text:"〔评论视频〕"}));else if(c.mediaType)pic(c.image,"评论附件")}
  if(s){body.append(rich(h("p",{class:"sub"}),[core.shareLabel(s),s.title,s.author&&"@"+s.author,s.subtitle,s.location,s.buttonText,s.multiImage?"多图":null,s.url].filter(Boolean).join(" · ")));
    if(s.kind!=="profile"&&(s.cover||s.work))pic(s.cover,"作品封面")}
  return row;
}
function libDraw(){
  var rows=$("#rows"),out=[],last;
  core.page(lib.list,lib.p).forEach(function(i){var d=M[i].localTime?M[i].localTime.slice(0,10):null;if(d!==last||!out.length){out.push(h("div",{class:"day",text:core.dayLabel(d)}));last=d}out.push(rowNode(i))});
  if(!out.length)out.push(h("div",{class:"empty",text:M.length?"没有找到包含这些字的原声。换个词，或者把日期改回「全部日期」。":"这张唱片里还没有消息。"}));
  rows.replaceChildren.apply(rows,out);rows.scrollTop=0;
  var pages=core.pages(lib.list);
  $("#page").textContent=num(lib.list.length)+" 条 · "+(pages?lib.p+1:0)+" / "+pages+" 页";
  $("#prev").disabled=lib.p===0;$("#next").disabled=lib.p+1>=pages;
}
function libFilter(){var v=$("#dates").value;lib.list=core.search($("#query").value,v==="all"?null:+v);lib.p=0;libDraw()}
function openLib(){
  lib.open=true;$("#lib").classList.add("on");$("#shade").classList.add("on");
  if(!$("#query").value&&$("#dates").value==="all"){lib.list=core.search("",null);lib.p=st.cur>0?Math.floor(st.cur/core.PAGE):0;libDraw();
    var row=document.getElementById("row-"+st.cur);if(row)row.scrollIntoView({block:"center"})}
  if(!document.body.classList.contains("m"))$("#query").focus({preventScroll:true});
}
function closeLib(){lib.open=false;$("#lib").classList.remove("on");$("#shade").classList.remove("on")}
function buildLib(){
  $("#libN").textContent=num(M.length);
  $("#libInfo").textContent="共 "+num(S.total)+" 条（含系统提示 "+S.system+" 条），每页 "+core.PAGE+" 条。点任意一条，唱针直接落到那里。"+
    (meta.anonymized?"这是匿名版：已替换身份、联系方式和外链，省略私人图片和热词；正文里的经历仍可能被认出。":"");
  var sel=$("#dates");D.forEach(function(d,i){sel.add(new Option((d.date||"时间未知")+"（"+(d.end-d.start)+"）",String(i)))});
  $("#query").addEventListener("input",libFilter);sel.addEventListener("change",libFilter);
  $("#prev").onclick=function(){lib.p--;libDraw()};$("#next").onclick=function(){lib.p++;libDraw()};
  $("#rows").addEventListener("click",function(e){var r=e.target.closest(".row");if(r)jump(+r.dataset.i)});
  $("#rows").addEventListener("keydown",function(e){var r=e.target.closest(".row");if(r&&e.key==="Enter")jump(+r.dataset.i)});
  $("#openlib").onclick=openLib;$("#libx").onclick=closeLib;$("#shade").onclick=closeLib;
}

/* ---------- scene 4 · 封底：只从统计里取日期、时间和计数，不画聊天原文、昵称或头像。 ---------- */
function buildCover(){
  var poster=$("#poster");
  if(poster.hasAttribute("src"))return;
  var count=S.total-S.system,day=S.busiestDay,period=meta.startDate&&meta.endDate?
    (meta.startDate===meta.endDate?meta.startDate:meta.startDate+"  —  "+meta.endDate).replace(/-/g,"."):"日期未记录";
  var caption=PK==null?(count?"这些消息没有留下时间":"这张唱片还是空白的"):TOTAL===1?"这条消息所在的时段":"我们最常在这个时间聊天";
  var stats=[["聊天消息 · 条",num(count)],["聊天天数 · 天",TOTAL?num(meta.activeDays):"—"],["最长连续 · 天",S.longestRun?num(S.longestRun.days):"—"]];
  var rows=[["最热闹的一天",day?mmdd(day.date)+"  /  "+num(day.count)+" 条":"—"],
    ["最晚一条消息",core.time(S.latest)||"—"],["分享作品",num(S.shares.count)+" 次"]];
  var closing=count?"唱片有两面，我们还有明天。":"下一句，等你来写。";
  var cv=h("canvas",{width:1620,height:2160}),x=cv.getContext("2d");
  x.scale(1.5,1.5);
  var paper="#ECE6D8",blue="#0029D6",orange="#FF4D00",ink="#0B0B0C",yellow="#E4FF1A";
  var heavy="HNCB,Impact,Arial,sans-serif",narrow="DINC,Impact,Arial,sans-serif",zh="LTH,'PingFang SC','Microsoft YaHei',sans-serif";
  function rect(l,t,w,h,c){x.fillStyle=c;x.fillRect(l,t,w,h)}
  function disc(cx,cy,r,c){x.beginPath();x.arc(cx,cy,r,0,2*Math.PI);x.fillStyle=c;x.fill()}
  // 以字面实际边界对齐。长数字只压缩宽度，避免不同系统的本机字体切掉字头或单位。
  function print(text,l,t,w,height,font,color,align,tracking){
    if(text==="—")return rect(l+(w-height)*(align==="right"?1:.5),t+.44*height,height,.12*height,color);
    x.save();x.font="900 200px "+font;
    if(tracking)x.letterSpacing=tracking+"px";
    var m=x.measureText(text),tw=m.actualBoundingBoxLeft+m.actualBoundingBoxRight,th=m.actualBoundingBoxAscent+m.actualBoundingBoxDescent;
    var width=align?Math.min(w,height*tw/th):w;
    x.translate(l+(w-width)*(align==="right"?1:align==="center"?.5:0),t);
    x.scale(width/tw,height/th);x.fillStyle=color;x.fillText(text,m.actualBoundingBoxLeft,m.actualBoundingBoxAscent);x.restore();
  }
  rect(0,0,1080,1440,paper);
  disc(60,33,24,ink);disc(60,33,10,paper);disc(60,33,2,ink);
  print("双人黑胶",97,14,148,36,zh,ink);
  print("SIDE B",618,18,90,27,narrow,ink);print("33⅓ RPM   •   STEREO",766,18,284,27,narrow,ink);
  rect(22,63,1036,4,ink);
  x.save();x.beginPath();x.rect(0,67,1080,568);x.clip();
  var recordX=1018,recordRadius=352;
  disc(recordX,379,recordRadius,orange);
  for(var r=recordRadius-12;r>115;r-=10){x.beginPath();x.arc(recordX,379,r,0,2*Math.PI);x.lineWidth=1.5;x.strokeStyle="#871c00";x.stroke()}
  disc(recordX,379,110,ink);disc(recordX,379,15,paper);
  x.translate(956,555);x.rotate(-.21);
  x.beginPath();x.roundRect(-108,-36,216,72,12);x.fillStyle=yellow;x.fill();
  print("1 OF 1",-74,-20,148,40,heavy,ink);x.restore();
  // 标题和说明共用唱片左侧的安全宽度，字面到唱片边缘至少留 36px。
  var titleWidth=recordX-recordRadius-36-30;
  print(PK==null?"SIDE B":album,30,101,titleWidth,370,heavy,blue);
  print(caption,30,503,titleWidth,49,zh,ink,"left",6);
  print(period,31,574,500,28,narrow,ink,meta.startDate!==meta.endDate?null:"left",18);
  rect(0,635,1080,243,blue);
  stats.forEach(function(item,i){
    if(i)rect(360*i-2,661,4,193,paper);
    print(item[1],360*i+36,670,288,120,heavy,paper,"center");
    print(item[0],360*i+40,814,280,33,zh,paper,"center",6);
  });
  rows.forEach(function(item,i){
    var y=919+i*93;
    print("A"+(i+1),35,y,60,43,narrow,orange);
    print(item[0],138,y,336,46,zh,ink,"left");
    print(item[1],506,y,544,46,heavy+","+zh,ink,"right");
    rect(24,y+70,1032,2,ink);
  });
  print(closing,30,1226,944,77,zh,ink,"left",6);
  x.save();x.translate(1035,1242);
  for(var a=0;a<3;a++){rect(-4,-20,8,40,orange);x.rotate(Math.PI/3)}x.restore();
  rect(23,1348,1034,3,ink);
  print(catalog,34,1383,226,23,narrow,ink,null,38);
  print("ONE OF ONE",423,1383,234,23,narrow,ink,null,38);
  var rand=rng(23);
  for(var p=806;p<1052;){var bar=2+Math.floor(rand()*7);rect(p,1368,bar,52,ink);p+=bar+2+Math.floor(rand()*5)}
  // 同一块纸纹平铺，保存的图片不依赖页面上的动态噪点层。
  var tile=h("canvas",{width:180,height:180}),tx=tile.getContext("2d");
  for(var k=0;k<7500;k++){tx.fillStyle=rand()<.5?"#0000000b":"#ffffff0f";tx.fillRect(rand()*180,rand()*180,1.5,1.5)}
  x.fillStyle=x.createPattern(tile,"repeat");x.fillRect(0,0,1080,1440);
  poster.alt=[PK==null?"SIDE B":album,caption,period].concat(stats.concat(rows).map(function(item){return item.join(" ")}),closing).join("，");
  $("#saveCover").href=poster.src=cv.toDataURL("image/png");
}

/* ---------- transport / scenes ---------- */
var armA=0,ang=0,w=0,last=performance.now(),acc=0,playTimer;
const reportTitle=document.title;
function previewCover(on){
  document.body.classList.toggle("clean",on);
  $("#coverView").setAttribute("aria-label",on?"退出纯图预览":"查看纯图");
}
function setPlay(p){st.playing=p;document.body.classList.toggle("playing",p);if(au.ac){if(p)au.ac.resume();else au.ac.suspend()}$("#arm").style.setProperty("--a",(p?armA:0)+"deg")}
function go(n,inst){
  clearTimeout(playTimer);
  var fromCover=st.scene===4;
  if(fromCover)previewCover(false);
  n=Math.max(1,Math.min(4,n));st.scene=n;document.body.dataset.scene=n;
  document.title=n===4?album+" · 双人黑胶封底":reportTitle;
  $$(".scene").forEach(function(s){s.classList.toggle("on",s.id==="s"+n)});
  $$(".steps button").forEach(function(a){var on=+a.dataset.go===n;a.classList.toggle("on",on);a.setAttribute("aria-current",on?"step":"false")});
  if(n===4){setPlay(false);closeLib();buildCover();return}
  if(fromCover)fit();
  // 从封底回看时保留播放位置，避免最后一句立刻又翻回封底。
  if(n===3&&fromCover&&st.cur>=0){st.lb=BT.nextGrid(au.bt,1);return}
  if(n===3&&st.cur<0&&M.length)setCur(sideA[0]?sideA[0].index:0,true);
  if(n===2)deckIn();
  if(n===1)setPlay(false);else if(inst)setPlay(true);else{setPlay(false);playTimer=setTimeout(function(){if(st.scene===n&&!lib.open)setPlay(true)},n===2?700:250)}
}
function tp(){
  var n=st.scene,mob=document.body.classList.contains("m"),bpm=Math.round(au.bpm)+" BPM",note=performance.now()<au.noteT?au.note:"",T=$("#tpT"),S2=$("#tpS"),C=$("#tpC");flap($("#tpN"),"0"+n+" / 04");
  if(n===4)return;
  if(n===1){flap(T,"SIDE A · 未拆封");flap(S2,note||"SEALED · NEEDLE UP");flap(C,"--:--");return}
  if(st.cur<0){flap(T,album+" · "+pair);flap(S2,note||(st.playing?(mob?"33⅓ RPM · "+bpm:"NOW SPINNING · 33⅓ RPM · "+bpm):"PAUSED · NEEDLE UP"));flap(C,"--:--");return}
  var at=num(st.cur+1)+" / "+num(M.length);
  flap(T,mob?st.short:st.title);
  flap(S2,note||(mob?(st.playing?"":"PAUSED · ")+at:st.playing?(n===2?"NOW SPINNING · 33⅓ RPM":"NOW PLAYING · 第 "+at+" 条"):"PAUSED · 第 "+at+" 条"));
  flap(C,core.time(M[st.cur])||"--:--");
}
/** 进度条每帧走：只改 transform，换天、跳转时缓过去而不是一步到位。 */
function prog(dt){
  var f=0;if(st.scene>1&&st.cur>=0){var G=D[core.groupOf(st.cur)];f=(st.cur-G.start+Math.min(1,Math.max(0,(au.bt-st.lb)/st.hold)))/(G.end-G.start)}
  st.pv=calm()?f:st.pv+(f-st.pv)*Math.min(1,dt*6);
  var v=st.pv.toFixed(4);if(v===st.pt)return;st.pt=v;
  $("#tpBar").style.transform="scaleX("+v+")";$("#tpKnob").style.transform="translateX("+(v*100-100).toFixed(2)+"%)";
}
function loop(now){
  au.frames.push(now-last);if(au.frames.length>600)au.frames.shift();
  var dt=Math.min(.05,(now-last)/1000);last=now;
  beatTick(dt);
  w+=((st.playing?200:0)-w)*Math.min(1,dt*(st.playing?1.3:.8));ang=(ang+w*(1+.07*au.pulse)*dt)%360;
  var rot="rotate("+ang.toFixed(2)+"deg)";
  if(st.scene===2){$("#rec2 canvas").style.transform=rot;$("#platter").style.transform=rot}else if(st.scene===3)$("#rec3 canvas").style.transform=rot;
  acc+=dt;var j=acc>1/18;if(j)acc=0;
  if(st.scene===2){if(j&&st.playing)setBars(true);setVU(j)}
  if(st.scene===3)tickLyrics(dt);
  if(j)tp();
  prog(dt);
  requestAnimationFrame(loop);
}
function toggle(){st.frozen=false;if(st.scene===1){go(2);return}setPlay(!st.playing)}
function fit(){
  var m=innerWidth<700,stage=$("#stage");document.body.classList.toggle("m",m);
  if(!m){SC=Math.min(innerWidth/1440,innerHeight/900);stage.style.width="1440px";stage.style.height="900px";stage.style.setProperty("--s",SC);stage.style.setProperty("--sh","900px");K={cy:330}}
  else{var s=SC=innerWidth/390,sh=innerHeight/s;stage.style.width="390px";stage.style.height=sh+"px";stage.style.setProperty("--s",s);stage.style.setProperty("--sh",sh+"px");K={cy:(sh-304)*.42}}
  document.body.classList.toggle("short",m&&innerHeight/(innerWidth/390)<780);
  if(st.scene===4)return;
  fitDeckDigits();
  fitText($("#ttlA"),44,22);fitText($("#ttlB"),44,22);
  if(st.cur>=0){quiet=true;setCur(st.cur,true,st.lb);quiet=false}
}
window.__report={core:core,go:function(n){document.body.classList.add("inst");$("#s1").classList.remove("intro");st.frozen=false;go(n,true);w=n===1?0:200;setBars(false);
    requestAnimationFrame(function(){requestAnimationFrame(function(){document.body.classList.remove("inst")})})},
  jump:jump,freeze:function(f){st.frozen=true;st.fz=f==null?.6:f},state:st,openLib:openLib,beat:BT,
  audio:function(){var a=au.ac;return{state:a?a.state:"none",now:a?a.currentTime:null,bpm:au.bpm,t0:au.t0,bt:au.bt,lb:st.lb,hold:st.hold,mode:au.mode,muted:au.muted,custom:!!au.custom,log:au.log.slice(),frames:au.frames.slice(),
    level:au.fft?Array.prototype.reduce.call(au.fft,function(x,y){return x+y},0)/au.fft.length:0}}};
document.addEventListener("click",function(e){
  if(e.target.closest("#s4"))return;
  if(e.target.closest('[data-go="4"]'))return go(4);
  audioOn();
  if(e.target.closest("#mute"))return setMute(!au.muted);
  if(e.target.closest("#pickb")){if(au.custom)stopCustom();else $("#pick").click();return}
  var g=e.target.closest("[data-go]");if(g){st.frozen=false;go(+g.dataset.go);return}
  var step=e.target.closest("[data-step]");if(step){st.frozen=false;go(st.scene+ +step.dataset.step);return}
  if(e.target.closest("#play,#ss,#rec2,#arm,#rec3"))return toggle();
  if(e.target.closest("#rec1,#sleeve"))return go(2);
});
document.addEventListener("keydown",function(e){
  if(document.querySelector(".lightbox"))return;
  if(lib.open){if(e.key==="Escape")closeLib();return}
  if(e.target.closest&&e.target.closest("input,select"))return;
  if(st.scene===4){
    if(e.key==="Escape")previewCover(false);
    if(e.key==="ArrowLeft")go(3);
    return;
  }
  audioOn();
  if(e.code==="Space"){e.preventDefault();toggle()}
  else if(e.key==="m"||e.key==="M")setMute(!au.muted)
  else if(e.key==="Enter"&&e.target.id==="sleeve")go(2);
  else if(e.key==="ArrowRight"){st.frozen=false;go(st.scene+1)}
  else if(e.key==="ArrowLeft"){st.frozen=false;go(st.scene-1)}
  else if(e.key==="/"||(e.key==="f"&&(e.metaKey||e.ctrlKey))){e.preventDefault();openLib()}
  else if(st.scene===3&&st.cur>=0&&(e.key==="ArrowDown"||e.key==="ArrowUp")){e.preventDefault();st.frozen=false;setCur(st.cur+(e.key==="ArrowDown"?1:-1))}
});
function init(){
  buildSleeve();buildDeck();buildLyrics();buildLib();
  $("#coverView").onclick=$("#previewCover").onclick=function(){previewCover(!document.body.classList.contains("clean"))};
  drawRecord($("#rec1 canvas"),300);drawRecord($("#rec2 canvas"),180);drawRecord($("#rec3 canvas"),430);
  flap($("#bpm"),Math.round(au.bpm));setMute(au.muted);
  $("#pick").addEventListener("change",function(e){loadCustom(e.target.files[0]);e.target.value=""});
  // ponytail: 标签页藏到后台时定时器会被降频、画面也不走，直接停唱；回来再点播放
  document.addEventListener("visibilitychange",function(){if(document.hidden&&st.playing)setPlay(false)});
  armA=armAngle();fit();go(1);requestAnimationFrame(loop);
}
addEventListener("resize",fit);
var fonts=document.fonts&&document.fonts.load?Promise.all(["HNCB","FCEB","LTH","DINC","LTD"].map(function(f){return document.fonts.load("20px "+f,album+pair)})):Promise.resolve();
fonts.catch(function(){}).then(init);
})();
`;
