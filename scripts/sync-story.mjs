// Copies the story prototypes (TRACE entry card + story page + the paintings they use, and the POSTER page)
// into public/story so `expo start --web` serves it and `expo export` ships it in dist/.
// Source of truth stays in prototype/ and jimeng/story-images; rerun after editing them.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// docs/demo 是 GitHub Pages 上的免安装示例：那里读不到本机数据，页面就用自己内嵌的演示数据
const demoTarget = path.join(root, "docs", "demo");
const targets = [path.join(root, "public", "story"), demoTarget];
// 两本报告：内容年志（story-entry.html 入口卡 + story-draft_副本.html 正文）；story-poster.html：海报（自带封面，不走入口卡）。
// 多平台合计：story-all-board.html 嵌在报告页里的多平台总览看板，story-all-canvas.html 多平台年度报告（安卓清单不收这两张）
const PAGES = ["story-entry.html", "story-draft_副本.html", "story-poster.html", "story-all-board.html", "story-all-canvas.html"];
// 长卷共用的粘滞滚动 + 自动播放；两本正文页共用的导出和分享图；多平台两张页面共用的取数、隐私和消息
const SCRIPTS = ["story-glide.js", "story-export.js", "story-card.js", "story-all-bridge.js"];
// -m 是竖屏用的中间一条（1080×1440），手机上省一半流量
const IMAGE = /^(sky-s\d-[a-z]+|entry-night|entry-mix)(-m)?\.jpg$|^entry-textures\.js$/u;
const DEMO_ROBOTS_META = '<meta name="robots" content="noindex, follow">';

function writeDemoPage(source, destination) {
  const html = readFileSync(source, "utf8");
  const patched = html.includes('name="robots"')
    ? html
    : html.replace(/(<meta\s+charset="utf-8">\s*\n)/i, `$1  ${DEMO_ROBOTS_META}\n`);
  writeFileSync(destination, patched, "utf8");
}

const images = readdirSync(path.join(root, "jimeng", "story-images")).filter((name) => IMAGE.test(name));
for (const target of targets) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(path.join(target, "story-images"), { recursive: true });
  for (const page of PAGES) {
    const src = path.join(root, "prototype", page);
    const dest = path.join(target, page);
    if (target === demoTarget) writeDemoPage(src, dest);
    else copyFileSync(src, dest);
  }
  for (const script of SCRIPTS) copyFileSync(path.join(root, "prototype", script), path.join(target, script));
  for (const name of images) copyFileSync(path.join(root, "jimeng", "story-images", name), path.join(target, "story-images", name));
}
console.log(`synced ${PAGES.length} pages + ${images.length} assets -> public/story, docs/demo`);
