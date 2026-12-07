// 多平台合计的两张页面（多平台总览看板、多平台年度报告）和共用脚本：发进安装包和示例站，但不进安卓；
// 页面只讲合起来的数，源码里不能出现平台名、本机采集器地址和链接字段（工作台写进快照前已经剥掉 url / 封面 / 头像）
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
const PAGES = ["story-all-board.html", "story-all-canvas.html"];
const BRIDGE = "story-all-bridge.js";
const FILES = [...PAGES, BRIDGE];

describe("multi-platform story pages", () => {
  it("are synced into public/story and docs/demo", () => {
    const sync = read("scripts/sync-story.mjs");
    const list = (name) => JSON.parse(sync.match(new RegExp(`const ${name} = (\\[[^\\]]*\\])`, "u"))[1]);
    expect(list("PAGES")).toEqual(expect.arrayContaining(PAGES));
    expect(list("SCRIPTS")).toContain(BRIDGE);
  });

  it("stay out of the android bundle", () => {
    const android = read("scripts/android-story.mjs");
    for (const file of FILES) expect(android).not.toContain(file);
    expect(android).not.toMatch(/story-all/u);
  });

  for (const file of FILES) {
    const source = path.join("prototype", file);
    it.skipIf(!existsSync(path.join(root, source)))(`${file} never names a platform, the local collector or a link field`, () => {
      const text = read(source);
      expect(text).not.toMatch(/抖音|[Bb]\s?站|哔哩|快手|小红书|小红薯|douyin|bilibili|kuaishou|xiaohongshu|hdslb|douyinpic|xhscdn/iu);
      expect(text).not.toMatch(/127\.0\.0\.1|localhost|:4765\b/u);
      expect(text).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|EventSource|WebSocket/u);
      expect(text).not.toMatch(/["']?\b(url|coverUrl|avatarUrl)\b["']?\s*:/u);
      expect(text).not.toMatch(/\.(coverUrl|avatarUrl)\b/u);
    });
  }

  for (const page of PAGES) {
    const source = path.join("prototype", page);
    it.skipIf(!existsSync(path.join(root, source)))(`${page} talks to the workspace through the shared bridge`, () => {
      expect(read(source)).toMatch(/<script[^>]+src=["']story-all-bridge\.js["']/u);
    });
  }

  it("the bridge reads content-insights.all and speaks the agreed messages", () => {
    const bridge = read(path.join("prototype", BRIDGE));
    expect(bridge).toContain("content-insights.all");
    for (const type of ["all:privacy", "all:ready", "all:open-canvas", "trace:open-dashboard"]) expect(bridge).toContain(`"${type}"`);
    expect(bridge).toMatch(/view:\s*"reportAll"/u);
    // 只认同源、只认父窗口发来的
    expect(bridge).toMatch(/e\.origin !== location\.origin/u);
    expect(bridge).toMatch(/e\.source !== window\.parent/u);
  });
});
