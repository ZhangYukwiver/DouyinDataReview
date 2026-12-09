import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { patchDemoAppHtml } from "./patch-demo-app-html.mjs";
import {
  buildIndexNowPayload,
  discoverIndexNowKey,
  parseSitemapUrls,
  submitIndexNow,
} from "./submit-indexnow.mjs";
import {
  compareSemverDesc,
  mergeReleaseEntries,
  parseReleaseNoteMarkdown,
} from "./sync-changelog.mjs";
import { parseGuideDocument, renderChangelogHtml, syncGeo } from "./sync-geo.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("sync-changelog helpers", () => {
  it("parses release note headings and bullets while ignoring install sections", () => {
    const md = [
      "## v1.52.0 私信与语音",
      "",
      "- 支持**语音转文字**和 `B 站` 逐页读取，见 [指南](https://example.com/guide)。",
      "- 优化私信气泡排版。",
      "",
      "验证范围：三平台构建。",
      "",
      "## 安装",
      "",
      "- 不应被当作改动条目。",
      "",
      "## v1.51.0 平台按需安装",
      "",
      "- 新增快手与小黑盒。",
    ].join("\n");

    const parsed = parseReleaseNoteMarkdown(md);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      version: "1.52.0",
      tag: "v1.52.0",
      title: "私信与语音",
      notes: ["支持语音转文字和 B 站 逐页读取，见 指南。", "优化私信气泡排版。"],
    });
    expect(parsed[1].version).toBe("1.51.0");
  });

  it("merges and sorts releases by semver descending with deduplication and limit", () => {
    expect(compareSemverDesc("1.52.0", "1.9.0")).toBeLessThan(0);
    const merged = mergeReleaseEntries(
      [
        { version: "1.50.1", title: "补丁", date: "2026-11-24", notes: ["旧"] },
        { version: "1.52.0", title: "最新", date: "2026-12-01", notes: ["新"] },
        { version: "1.50.1", title: "补丁更新", date: "", notes: ["新补丁"] },
        { version: "1.49.0", title: "更早", date: "2026-11-14", notes: ["旧版"] },
      ],
      { repository: "https://github.com/ZhangYukwiver/DouyinDataReview", limit: 2 },
    );

    expect(merged.map((item) => item.version)).toEqual(["1.52.0", "1.50.1"]);
    expect(merged[1]).toMatchObject({
      tag: "v1.50.1",
      title: "补丁更新",
      date: "2026-11-24",
      url: "https://github.com/ZhangYukwiver/DouyinDataReview/releases/tag/v1.50.1",
      notes: ["新补丁"],
    });
  });
});

describe("patch-demo-app-html", () => {
  it("patches Expo default web HTML to zh-CN with noindex, follow and is idempotent", () => {
    const expoHtml = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />
    <title>douyin-content-insights-mobile</title>
  </head>
  <body>
    <noscript>You need to enable JavaScript to run this app.</noscript>
    <div id="root"></div>
  </body>
</html>`;

    const once = patchDemoAppHtml(expoHtml);
    expect(once).toContain('<html lang="zh-CN">');
    expect(once).toContain('<meta name="robots" content="noindex, follow" />');
    expect(once).toContain('<meta name="description" content="DouyinDataReview 在线体验版');
    expect(once).toContain("<title>DouyinDataReview 在线体验版</title>");
    expect(once).toContain("请启用 JavaScript 以预览 DouyinDataReview 在线体验版");

    const twice = patchDemoAppHtml(once);
    expect(twice).toBe(once);
  });
});

describe("submit-indexnow", () => {
  it("parses sitemap URLs and builds a scope-checked IndexNow payload", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://zhangyukwiver.github.io/DouyinDataReview/</loc></url>
  <url><loc>https://zhangyukwiver.github.io/DouyinDataReview/guide.html</loc></url>
  <url><loc>https://zhangyukwiver.github.io/DouyinDataReview/changelog.html</loc></url>
</urlset>`;

    const urls = parseSitemapUrls(xml);
    expect(urls).toHaveLength(3);

    const payload = buildIndexNowPayload({
      siteUrl: "https://zhangyukwiver.github.io/DouyinDataReview/",
      key: "f8628cd950d958bc4d99362e152a7b0d",
      keyFilename: "f8628cd950d958bc4d99362e152a7b0d.txt",
      urlList: urls,
    });
    expect(payload).toEqual({
      host: "zhangyukwiver.github.io",
      key: "f8628cd950d958bc4d99362e152a7b0d",
      keyLocation: "https://zhangyukwiver.github.io/DouyinDataReview/f8628cd950d958bc4d99362e152a7b0d.txt",
      urlList: urls,
    });
  });

  it("rejects URLs outside the keyLocation subpath or on a different host", () => {
    expect(() =>
      buildIndexNowPayload({
        siteUrl: "https://zhangyukwiver.github.io/DouyinDataReview/",
        key: "f8628cd950d958bc4d99362e152a7b0d",
        keyFilename: "f8628cd950d958bc4d99362e152a7b0d.txt",
        urlList: ["https://zhangyukwiver.github.io/OtherRepo/"],
      }),
    ).toThrow(/outside keyLocation directory/u);

    expect(() =>
      buildIndexNowPayload({
        siteUrl: "https://zhangyukwiver.github.io/DouyinDataReview/",
        key: "f8628cd950d958bc4d99362e152a7b0d",
        keyFilename: "f8628cd950d958bc4d99362e152a7b0d.txt",
        urlList: ["https://example.com/DouyinDataReview/"],
      }),
    ).toThrow(/host mismatch/u);
  });

  it("discovers valid key file and rejects mismatched contents", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "indexnow-key-"));
    try {
      const key = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
      await writeFile(path.join(dir, `${key}.txt`), `${key}\n`, "utf8");
      const discovered = await discoverIndexNowKey(dir);
      expect(discovered.key).toBe(key);
      expect(discovered.filename).toBe(`${key}.txt`);

      await writeFile(path.join(dir, `${key}.txt`), "wrong-content", "utf8");
      await expect(discoverIndexNowKey(dir)).rejects.toThrow(/No valid IndexNow key file/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never performs HTTP calls in dry-run mode and posts JSON in live mode", async () => {
    const payload = {
      host: "zhangyukwiver.github.io",
      key: "f8628cd950d958bc4d99362e152a7b0d",
      keyLocation: "https://zhangyukwiver.github.io/DouyinDataReview/f8628cd950d958bc4d99362e152a7b0d.txt",
      urlList: ["https://zhangyukwiver.github.io/DouyinDataReview/"],
    };

    const fetchDry = vi.fn();
    const dryResults = await submitIndexNow({
      payload,
      endpoints: ["https://api.indexnow.org/indexnow"],
      dryRun: true,
      fetchImpl: fetchDry,
    });
    expect(fetchDry).not.toHaveBeenCalled();
    expect(dryResults).toEqual([
      { endpoint: "https://api.indexnow.org/indexnow", dryRun: true, ok: true, status: null, body: "" },
    ]);

    const fetchLive = vi.fn().mockResolvedValue({ status: 202, text: async () => "Accepted" });
    const liveResults = await submitIndexNow({
      payload,
      endpoints: ["https://api.indexnow.org/indexnow"],
      dryRun: false,
      fetchImpl: fetchLive,
    });
    expect(fetchLive).toHaveBeenCalledTimes(1);
    const [url, init] = fetchLive.mock.calls[0];
    expect(url).toBe("https://api.indexnow.org/indexnow");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(payload);
    expect(liveResults[0]).toMatchObject({ ok: true, status: 202, dryRun: false });
  });
});

describe("sync-geo & repository SEO/GEO invariants", () => {
  it("parses guide sections and tables and rejects mismatched toc/section anchors", () => {
    const validHtml = `
      <nav aria-label="使用指南目录"><a href="#alpha">第一章</a></nav>
      <section aria-labelledby="alpha">
        <h2 id="alpha">第一章标题</h2>
        <p>介绍 <strong>重点</strong> 与 <a href="changelog.html">日志</a>。</p>
        <table><caption>对照</caption><thead><tr><th>列1</th><th>列2</th></tr></thead><tbody><tr><th>项</th><td>值</td></tr></tbody></table>
      </section>
    `;
    const parsed = parseGuideDocument(validHtml, "https://example.com/app/guide.html");
    expect(parsed.sections).toHaveLength(1);
    expect(parsed.sections[0].url).toBe("https://example.com/app/guide.html#alpha");
    expect(parsed.sections[0].markdown).toContain("| 列1 | 列2 |");
    expect(parsed.sections[0].markdown).toContain("[日志](https://example.com/app/changelog.html)");

    const brokenHtml = `
      <nav aria-label="使用指南目录"><a href="#missing">丢失</a></nav>
      <section aria-labelledby="alpha"><h2 id="alpha">标题</h2></section>
    `;
    expect(() => parseGuideDocument(brokenHtml, "https://example.com/app/guide.html")).toThrow(/missing anchor/u);
  });

  it("renders escaped static changelog HTML sections", () => {
    const html = renderChangelogHtml([
      {
        version: "1.52.0",
        tag: "v1.52.0",
        title: "测试 <标题>",
        date: "2026-12-01",
        url: "https://github.com/ZhangYukwiver/DouyinDataReview/releases/tag/v1.52.0",
        notes: ["支持 & 转义"],
      },
    ]);
    expect(html).toContain('<h2 id="v1.52.0">v1.52.0 测试 &lt;标题&gt;</h2>');
    expect(html).toContain("<li>支持 &amp; 转义</li>");
  });

  it("passes full repo syncGeo check and satisfies SEO/GEO static invariants", async () => {
    const result = await syncGeo({ root: REPO_ROOT, check: true });
    expect(result.stale).toEqual([]);
    expect(result.count).toBe(10);

    // Home and evergreen topic meta descriptions stay concise (<= 80 chars for Chinese SERP).
    const geo = JSON.parse(await readFile(path.join(REPO_ROOT, "docs/geo-content.json"), "utf8"));
    for (const concisePath of ["index.html", "video-notes.html", "export-backup.html"]) {
      const page = geo.pages.find((p) => p.path === concisePath);
      expect(page, `${concisePath} missing in geo-content.json`).toBeTruthy();
      expect(page.description.length).toBeLessThanOrEqual(80);
    }

    // Sitemap contains all five public pages.
    const sitemapXml = await readFile(path.join(REPO_ROOT, "docs/sitemap.xml"), "utf8");
    const sitemapUrls = parseSitemapUrls(sitemapXml);
    expect(sitemapUrls).toEqual([
      "https://zhangyukwiver.github.io/DouyinDataReview/",
      "https://zhangyukwiver.github.io/DouyinDataReview/guide.html",
      "https://zhangyukwiver.github.io/DouyinDataReview/video-notes.html",
      "https://zhangyukwiver.github.io/DouyinDataReview/export-backup.html",
      "https://zhangyukwiver.github.io/DouyinDataReview/changelog.html",
    ]);

    // Mirrors match byte-for-byte and index both evergreen pages.
    const llmsTxt = await readFile(path.join(REPO_ROOT, "llms.txt"), "utf8");
    const llmsFullTxt = await readFile(path.join(REPO_ROOT, "llms-full.txt"), "utf8");
    expect(llmsTxt).toBe(await readFile(path.join(REPO_ROOT, "docs/llms.txt"), "utf8"));
    expect(llmsFullTxt).toBe(await readFile(path.join(REPO_ROOT, "docs/llms-full.txt"), "utf8"));
    expect(llmsTxt).toContain("video-notes.html");
    expect(llmsTxt).toContain("export-backup.html");
    expect(llmsFullTxt).toContain("video-notes.html");
    expect(llmsFullTxt).toContain("export-backup.html");

    // No invalid docs/robots.txt; root template exists and allows AI search bots.
    await expect(access(path.join(REPO_ROOT, "docs/robots.txt"))).rejects.toThrow();
    const robotsTemplate = await readFile(path.join(REPO_ROOT, "templates/root-robots.txt"), "utf8");
    expect(robotsTemplate).toContain("User-agent: OAI-SearchBot");
    expect(robotsTemplate).toContain("User-agent: PerplexityBot");
    expect(robotsTemplate).toContain("User-agent: Claude-SearchBot");
    expect(robotsTemplate).toContain("Sitemap: https://zhangyukwiver.github.io/DouyinDataReview/sitemap.xml");

    // All five public pages carry valid JSON-LD, and evergreen pages include TechArticle + FAQPage + BreadcrumbList matching visible FAQ.
    for (const file of [
      "docs/index.html",
      "docs/guide.html",
      "docs/video-notes.html",
      "docs/export-backup.html",
      "docs/changelog.html",
    ]) {
      const html = await readFile(path.join(REPO_ROOT, file), "utf8");
      const match = /<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/u.exec(html);
      expect(match, `${file} missing JSON-LD`).toBeTruthy();
      const parsed = JSON.parse(match[1]);
      expect(parsed["@context"]).toBe("https://schema.org");
      expect(Array.isArray(parsed["@graph"])).toBe(true);

      if (file === "docs/video-notes.html" || file === "docs/export-backup.html") {
        const types = parsed["@graph"].map((node) => node["@type"]);
        expect(types).toContain("TechArticle");
        expect(types).toContain("FAQPage");
        expect(types).toContain("BreadcrumbList");
        const faqNode = parsed["@graph"].find((node) => node["@type"] === "FAQPage");
        expect(faqNode.mainEntity.length).toBeGreaterThanOrEqual(4);
        for (const q of faqNode.mainEntity) {
          expect(html).toContain(q.name);
          expect(html).toContain(q.acceptedAnswer.text);
        }
      }
    }
  });
});
