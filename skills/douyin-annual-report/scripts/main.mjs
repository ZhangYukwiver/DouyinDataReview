import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runInNewContext } from "node:vm";
import { chromium } from "playwright-core";
import { collect } from "./collect.mjs";
import { annualStory } from "./report.mjs";

process.env.TZ = "Asia/Shanghai";
const assets = path.join(import.meta.dirname, "../assets");
const templates = {
  poster: ["野兽海报", "story-poster.html"],
  trace: ["内容年志", "story-trace.html"],
};
const read = name => readFile(path.join(assets, name), "utf8");
const usage = "node scripts/run.mjs --style poster|trace|both [--year YYYY] [--output DIR] [--redact] [--input records.json]";

async function launch(headless) {
  const channels = ["chrome", "msedge"];
  if (existsSync(chromium.executablePath())) channels.push("chromium");
  for (const channel of channels) {
    try {
      return await chromium.launch({ channel, headless, handleSIGINT: false, handleSIGTERM: false });
    } catch (error) {
      if (!/not found|doesn't exist|not installed/i.test(error.message)) throw new Error("browser_launch_failed");
    }
  }
  throw new Error("browser_missing");
}

async function render(browser, style, data, privacy, dir, exporter) {
  const [label, template] = templates[style];
  const scripts = {};
  for (const name of ["story-glide.js", "story-card.js"]) scripts[name] = await read(name);
  const images = {};
  if (style === "trace") {
    for (const file of await readdir(path.join(assets, "story-images"))) {
      if (!file.endsWith(".jpg")) continue;
      const bytes = await readFile(path.join(assets, "story-images", file));
      images[path.basename(file, ".jpg")] = "data:image/jpeg;base64," + bytes.toString("base64");
    }
  }
  let source = await read(template);
  if (privacy) {
    // 分享版离线打开，连再次点「分享图」时动态加载的字体也只用本机资源。
    source = source.replace(/<link [^>]*href="https:\/\/fonts\.[^>]+>/gu, "")
      .replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:">`);
  }
  const html = exporter.build(source, { data, privacy, assets: images, scripts });
  const base = path.join(dir, label + "-" + data.year);
  // 内联数据排在模板的 charset 之前，文件开头加 BOM 以便浏览器识别中文。
  await writeFile(base + ".html", "\uFEFF" + html, { mode: 0o600 });
  console.log("已写入 " + base + ".html");
  const page = await browser.newPage({ offline: true, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
  let renderError = false;
  page.on("pageerror", () => { renderError = true; });
  try {
    await page.goto(pathToFileURL(base + ".html").href);
    const png = await page.evaluate(async ({ style, year, events }) => {
      if (!window.__booted || !window.LIVE || window.D.year !== year || window.D.counts.events !== events) {
        throw new Error("report_check_failed");
      }
      const canvas = await window.StoryCard.draw(window.D, style);
      if (canvas.width !== 1080 || canvas.height !== 1440) throw new Error("wrong_size");
      return canvas.toDataURL("image/png").split(",")[1];
    }, { style, year: data.year, events: data.counts.events });
    if (!png || renderError) throw new Error("report_check_failed");
    await writeFile(base + ".png", Buffer.from(png, "base64"), { mode: 0o600 });
    console.log("渲染检查通过 " + base + ".png");
  } finally {
    await page.close();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    style: { type: "string" }, year: { type: "string" }, output: { type: "string", default: "outputs" },
    input: { type: "string" }, redact: { type: "boolean", default: false }, help: { type: "boolean" },
  } });
  if (values.help) return console.log(usage);
  const { style, year, input, redact } = values;
  if (!["poster", "trace", "both"].includes(style) || (year !== undefined && !/^[1-9]\d{3}$/u.test(year)) || input === "") {
    throw new Error("invalid_arguments");
  }
  const parent = path.resolve(values.output);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const window = {};
  runInNewContext(await read("story-export.js"), { window });
  const exporter = window.StoryExport;
  let snapshot;
  if (input) {
    snapshot = JSON.parse(await readFile(input, "utf8"));
  } else {
    const browser = await launch(false);
    try { snapshot = await collect(browser); }
    finally { await browser.close(); }
  }
  const story = annualStory(snapshot, year ? Number(year) : null, Boolean(input));
  const data = redact ? exporter.scrub(story) : story;
  const dir = await mkdtemp(path.join(parent, "抖音年度报告-" + data.year + "-"));
  console.log(JSON.stringify({ year: data.year, range: data.range, counts: data.counts, redact }));
  const browser = await launch(true);
  try {
    for (const key of style === "both" ? ["poster", "trace"] : [style]) {
      await render(browser, key, data, redact, dir, exporter);
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  // 浏览器错误可能带请求地址和参数，只向调用方报告错误类别。
  const code = error.code || error.message;
  const messages = {
    invalid_arguments: usage,
    invalid_records: "请提供含观看历史、喜欢和收藏三类数组的工作台记录 JSON。",
    no_dated_records: "目标年份没有可靠的时间记录，未生成报告。",
    browser_missing: "没有找到 Chrome、Edge 或 Playwright Chromium。",
    browser_launch_failed: "无法打开浏览器，请检查本机图形环境。",
    browser_login_timeout: "等待登录超时，本次采集已停止。",
    verification_required: "需要本人在抖音完成验证。",
    rate_limited: "平台限制访问，本次采集已停止。",
    account_mismatch: "登录账号发生变化，本次采集已停止。",
  };
  console.error(messages[code] ?? (/^[a-zA-Z0-9_]{1,64}$/u.test(code) ? code : error.name));
  process.exitCode = 1;
});
