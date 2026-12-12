// 长卷报告（海报 / 内容年志）共用的滚动手感：
// 1. 手动滚动交给浏览器，滚轮和触控板的惯性可以连续经过多个场景。
// 2. 只在滚轮停下后对齐两场之间的过渡带。场景内部可以自由回看。
// 3. 自动播放：停在钉住的场景里，页面按节奏自己往下走完这一场，走到结尾停住，等你翻到下一场。
//    节奏默认按场景长度算，场景上写 data-play="秒" 可以单独定；刚落到一场的开头先静一会儿，
//    data-hold="秒" 单独定。往回翻是在倒带：不自动播，等再往下推才接着播。
//    install({ chain: true }) 时连着播：一场播完（或一屏的场景读完）停一会儿，自己滑到下一场，一直到卷尾。
// 页面自己的引擎照旧只听 scroll 事件，所以各章的滚动动画不用改。减弱动效时整个不装。
(function () {
  "use strict";
  const TAU = 0.14;          // 仅用于跳转、对齐与自动播放（秒）
  const SNAP_DELAY = 380;    // 等连续滚动和惯性结束再对齐（ms）
  const SNAP_MIN = 16;       // 在过渡带里轻推也能翻页（px）
  const RESUME = 1300;       // 手动滚动停下多久后恢复自动播放（ms）
  const SETTLE = 1000;       // 真正停稳在场景开头以后先静这么久再开始播（ms）
  const DWELL = 2600;        // 连着播时，一场播完 / 一屏的场景停多久再往下走（ms）；一屏的场景写 data-hold 可单独定

  function install(opts) {
    const getScenes = opts.scenes, tau = opts.tau || TAU, chain = Boolean(opts.chain);
    const root = document.documentElement;
    let cur = scrollY, target = cur, lastSet = cur, raf = 0, lastT = 0;
    let lastInput = -1e9, arrivedAt = 0, playing = null, rewound = false, snapPending = false, held = false, touching = false;
    let detents = [], scenesInfo = [], tops = new Map(), stale = true;

    const vh = () => innerHeight;
    const maxY = () => Math.max(0, root.scrollHeight - innerHeight);
    const clamp = (y) => Math.min(maxY(), Math.max(0, y));

    function measure() {
      const y0 = scrollY, h = vh();
      scenesInfo = []; tops = new Map();
      const set = new Set([0]);
      for (const el of getScenes()) {
        const r = el.getBoundingClientRect();
        if (!r.height) continue;
        const top = Math.round(r.top + y0);
        const end = Math.round(top + r.height - h);
        set.add(top); tops.set(top, el);
        if (end > top + 4) { set.add(end); scenesInfo.push({ el, top, end }); }
      }
      set.add(Math.round(maxY()));
      detents = Array.from(set).filter((y) => y >= 0 && y <= maxY() + 1).sort((a, b) => a - b);
      stale = false;
    }
    const near = (y) => detents.find((d) => Math.abs(d - y) < 1.5);
    const pinnedAt = (y) => scenesInfo.find((s) => y >= s.top - 1 && y < s.end - 1);
    function holdOf(el, fallback = SETTLE) {
      const own = el && el.dataset.hold;
      return own != null && own !== "" && Number(own) >= 0 ? Number(own) * 1000 : fallback;
    }
    // 连着播：停在某个停靠点上（不在钉住场景的播放段里），下一站是哪
    function chainFrom(y) {
      if (!chain || pinnedAt(y)) return null;
      const at = near(y);
      if (at === undefined) return null;
      const next = detents.find((d) => d > at + 1);
      return next === undefined ? null : { at, next };
    }
    // 两场之间的过渡带：target 所在的两个相邻停靠点，且这段不超过 1.2 屏（很长的普通内容不算）
    function bandAt(y) {
      if (pinnedAt(y)) return null;
      let a = 0, b = maxY();
      for (const d of detents) { if (d <= y + 0.5) a = d; if (d >= y - 0.5) { b = d; break; } }
      return b > a && b - a <= vh() * 1.2 ? { a, b } : null;
    }
    function duration(s) {
      const own = Number(s.el.dataset.play);
      if (own > 0) return own;
      return Math.min(11, Math.max(2.6, 1.4 + ((s.end - s.top) / vh()) * 2.3));
    }

    function followScroll(now) {
      cur = target = lastSet = scrollY;
      playing = null;
      lastInput = now;
      arrivedAt = 0;
    }
    function writeScroll() {
      scrollTo({ top: cur, behavior: "instant" });
      // 浏览器可能将小数坐标取整，记下实际位置，才能区分动画与 1px 的手动滚动。
      lastSet = scrollY;
    }
    function kick() { if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(frame); } }
    function frame(now) {
      raf = 0;
      const dt = Math.min(0.05, Math.max(0, (now - lastT) / 1000));
      lastT = now;
      if (stale) measure();
      if (scrollY !== lastSet) followScroll(now);
      autoplay(now, dt);
      const previous = cur;
      const k = 1 - Math.exp(-dt / tau);
      cur += (target - cur) * k;
      if (Math.abs(target - cur) < 0.4) cur = target;
      if (Math.abs(target - cur) < 2) { if (!arrivedAt) arrivedAt = now; } else arrivedAt = 0;
      if (cur !== previous) writeScroll();
      if (cur !== target || playing || settleAfterWheel(now) || wantsPlay(now)) raf = requestAnimationFrame(frame);
    }

    function wantsPlay(now) {
      if (playing || document.hidden || rewound || held || touching) return false;
      return Boolean(pinnedAt(target) || chainFrom(target)) && Math.abs(target - cur) < 2;
    }
    function autoplay(now, dt) {
      if (document.hidden || held || touching) return;
      if (playing) {
        if (now - lastInput < RESUME) { playing = null; return; }
        target = Math.min(playing.end, target + playing.speed * dt);
        if (target >= playing.end) { target = playing.end; playing = null; }
        return;
      }
      if (rewound || now - lastInput < RESUME || !arrivedAt) return;
      const s = pinnedAt(target);
      if (!s) {
        // 连着播：停够了就滑到下一站，一屏左右的距离约 1.2 秒
        const c = chainFrom(target);
        if (!c || now - arrivedAt < holdOf(tops.get(c.at), DWELL)) return;
        const dist = c.next - c.at;
        playing = { end: c.next, speed: dist / Math.min(2, Math.max(0.9, 0.4 + (dist / vh()) * 0.8)) };
        return;
      }
      // 刚到场景开头：停稳后再静 hold 这么久；场景中途被打断的，RESUME 已经等过了
      if (Math.abs(target - s.top) < 2 && now - arrivedAt < holdOf(s.el)) return;
      playing = { end: s.end, speed: (s.end - s.top) / duration(s) };
    }

    function settleAfterWheel(now) {
      // 最后一次 wheel 之后浏览器可能仍在滚动，从实际停下时算起。
      if (!snapPending || now - lastInput < SNAP_DELAY) return snapPending;
      snapPending = false;
      const band = bandAt(target);
      if (!band) return false;
      const { a, b } = band;
      if (rewound) {
        target = b - target > SNAP_MIN ? a : b;
        if (target === b) rewound = false;
      } else target = target - a > SNAP_MIN ? b : a;
      return true;
    }

    // 只中断正在进行的动画并记录方向，位移和惯性都由浏览器处理。
    addEventListener("wheel", (event) => {
      if (event.ctrlKey || event.defaultPrevented || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      followScroll(performance.now());
      rewound = event.deltaY < 0;
      snapPending = true;
      kick();
    }, { passive: true });

    addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const t = event.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      // 焦点在按钮或链接上时，空格留给它自己（按下按钮），不拿来翻页
      if (event.key === " " && t && t.closest && t.closest("button, a[href], [role=button], summary")) return;
      let dir = 0;
      if (["ArrowDown", "PageDown"].includes(event.key) || (event.key === " " && !event.shiftKey)) dir = 1;
      else if (["ArrowUp", "PageUp"].includes(event.key) || (event.key === " " && event.shiftKey)) dir = -1;
      else if (event.key === "Home") { event.preventDefault(); to(0); return; }
      else if (event.key === "End") { event.preventDefault(); to(maxY()); return; }
      if (!dir) return;
      event.preventDefault();
      if (stale) measure();
      const base = playing ? playing.end : target;
      const d = dir > 0 ? detents.find((y) => y > base + 1) : [...detents].reverse().find((y) => y < base - 1);
      to(d === undefined ? (dir > 0 ? maxY() : 0) : d);
    });

    // 触屏照常原生滚动：手指按在屏幕上时不自动播，松手后的惯性滚动由下面的 scroll 监听接住
    addEventListener("touchstart", () => { touching = true; snapPending = false; followScroll(performance.now()); }, { passive: true });
    const untouch = () => { touching = false; lastInput = performance.now(); kick(); };
    addEventListener("touchend", untouch, { passive: true });
    addEventListener("touchcancel", untouch, { passive: true });

    // 动画进行中由 frame 同步原生滚动，静止时从这里重新唤醒。
    addEventListener("scroll", () => {
      if (!raf && scrollY !== lastSet) { followScroll(performance.now()); kick(); }
    }, { passive: true });
    addEventListener("resize", () => { stale = true; cur = target = clamp(scrollY); });
    addEventListener("load", () => { stale = true; });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { stale = true; });

    function to(y) {
      if (stale) measure();
      playing = null; snapPending = false; rewound = false;
      target = clamp(y);
      // 远距离跳转：先瞬移到目标前一屏，只滑最后一屏，免得一路把中间每一章都刷一遍
      if (Math.abs(target - cur) > vh() * 2) { cur = target - Math.sign(target - cur) * vh(); writeScroll(); }
      lastInput = -1e9; arrivedAt = 0;
      kick();
    }
    // 章节首次渲染、字体到位都会改变场景高度：定期重量一次
    setInterval(() => { stale = true; }, 2000);
    kick();
    // 页面上盖了弹层（分享图预览）时按住不播；松开后照常等 RESUME 再接着播
    function hold(on) {
      held = Boolean(on);
      snapPending = false;
      playing = null;
      lastInput = performance.now();
      if (!held) kick();
    }
    return { to, hold, measure: () => { stale = true; }, get playing() { return Boolean(playing); } };
  }

  window.StoryGlide = { install };
})();
