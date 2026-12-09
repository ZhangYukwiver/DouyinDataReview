// Shared public facts -> static HTML, JSON-LD, llms.txt, llms-full.txt, prerendered changelog and sitemap.
// No network, account data or runtime application configuration is read here.
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEMO_NOINDEX_PAGES = [
  "docs/app/index.html",
  "docs/demo/story-entry.html",
  "docs/demo/story-draft_副本.html",
  "docs/demo/story-poster.html",
];

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

const HTML_ENTITIES = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

const decodeEntities = (value) =>
  String(value).replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gu, (entity) => HTML_ENTITIES[entity]);

const jsonLd = (value) => JSON.stringify(value, null, 2).replace(/</g, "\\u003c");

function stripHtmlTags(input) {
  let result = "";
  let cursor = 0;
  while (cursor < input.length) {
    const open = input.indexOf("<", cursor);
    if (open === -1) {
      result += input.slice(cursor);
      break;
    }
    result += input.slice(cursor, open);
    const close = input.indexOf(">", open + 1);
    if (close === -1) {
      result += input.slice(open);
      break;
    }
    cursor = close + 1;
  }
  return result;
}

function normalizeInlineHtml(fragment, baseUrl) {
  let text = String(fragment || "");
  text = text.replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/giu, (_, href, label) => {
    const cleanLabel = normalizeInlineHtml(label, baseUrl).trim();
    const resolved = /^https?:\/\//iu.test(href) ? href : new URL(href, baseUrl).href;
    return `[${cleanLabel}](${resolved})`;
  });
  text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/giu, (_, code) => `\`${decodeEntities(code).trim()}\``);
  text = text.replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>/giu, (_, strong) => `**${normalizeInlineHtml(strong, baseUrl).trim()}**`);
  text = text.replace(/<b\b[^>]*>([\s\S]*?)<\/b>/giu, (_, bold) => `**${normalizeInlineHtml(bold, baseUrl).trim()}**`);
  text = text.replace(/<br\s*\/?>/giu, " ");
  text = stripHtmlTags(text);
  return decodeEntities(text).replace(/\s+/gu, " ").trim();
}

function escapeTableCell(value) {
  return String(value || "")
    .replace(/[\\|]/gu, (ch) => `\\${ch}`)
    .replace(/\n+/gu, " ")
    .trim();
}

function tableHtmlToMarkdown(tableHtml, baseUrl) {
  const captionMatch = /<caption\b[^>]*>([\s\S]*?)<\/caption>/iu.exec(tableHtml);
  const lines = [];
  if (captionMatch) {
    lines.push(`**${normalizeInlineHtml(captionMatch[1], baseUrl)}**`, "");
  }
  const rows = [];
  for (const rowMatch of tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const cells = [];
    for (const cellMatch of rowMatch[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/giu)) {
      cells.push(escapeTableCell(normalizeInlineHtml(cellMatch[2], baseUrl)));
    }
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return "";
  const [header, ...body] = rows;
  lines.push(`| ${header.join(" | ")} |`);
  lines.push(`| ${header.map(() => "---").join(" | ")} |`);
  for (const row of body) {
    const padded = header.map((_, index) => row[index] ?? "");
    lines.push(`| ${padded.join(" | ")} |`);
  }
  return lines.join("\n");
}

function sectionBodyToMarkdown(sectionInnerHtml, baseUrl) {
  // Remove leading h2 heading since the caller emits the section heading.
  const withoutH2 = sectionInnerHtml.replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/iu, "");
  const blocks = [];
  const blockPattern =
    /<p\b[^>]*>[\s\S]*?<\/p>|<ol\b[^>]*>[\s\S]*?<\/ol>|<ul\b[^>]*>[\s\S]*?<\/ul>|<table\b[^>]*>[\s\S]*?<\/table>/giu;

  for (const match of withoutH2.matchAll(blockPattern)) {
    const raw = match[0];
    if (/^<p\b/iu.test(raw)) {
      const isNote = /\bclass="[^"]*\bnote\b[^"]*"/iu.test(raw);
      const text = normalizeInlineHtml(raw, baseUrl);
      if (text) blocks.push(isNote ? `> ${text}` : text);
    } else if (/^<ol\b/iu.test(raw)) {
      const items = [...raw.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/giu)]
        .map((m, idx) => `${idx + 1}. ${normalizeInlineHtml(m[1], baseUrl)}`)
        .filter((line) => !/^\d+\.\s*$/u.test(line));
      if (items.length) blocks.push(items.join("\n"));
    } else if (/^<ul\b/iu.test(raw)) {
      const items = [...raw.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/giu)]
        .map((m) => `- ${normalizeInlineHtml(m[1], baseUrl)}`)
        .filter((line) => line !== "- ");
      if (items.length) blocks.push(items.join("\n"));
    } else if (/^<table\b/iu.test(raw)) {
      const md = tableHtmlToMarkdown(raw, baseUrl);
      if (md) blocks.push(md);
    }
  }
  return blocks.join("\n\n");
}

export function parseStructuredSections(html, pageUrl, fileLabel) {
  const sections = [];
  const seenIds = new Set();
  for (const secMatch of html.matchAll(/<section\b[^>]*aria-labelledby="([a-z][a-z0-9-]*)"[^>]*>([\s\S]*?)<\/section>/giu)) {
    const labelledBy = secMatch[1];
    const inner = secMatch[2];
    const h2Match = /<h2\b[^>]*id="([a-z][a-z0-9-]*)"[^>]*>([\s\S]*?)<\/h2>/iu.exec(inner);
    if (!h2Match) throw new Error(`${fileLabel} section "${labelledBy}" is missing <h2 id="...">`);
    const id = h2Match[1];
    if (id !== labelledBy) {
      throw new Error(`${fileLabel} section aria-labelledby="${labelledBy}" does not match h2 id="${id}"`);
    }
    if (seenIds.has(id)) throw new Error(`Duplicate section anchor id in ${fileLabel}: "${id}"`);
    seenIds.add(id);

    const heading = normalizeInlineHtml(h2Match[2], pageUrl);
    sections.push({
      id,
      heading,
      url: `${pageUrl}#${id}`,
      markdown: sectionBodyToMarkdown(inner, pageUrl),
    });
  }
  if (!sections.length) throw new Error(`${fileLabel} must contain at least one <section aria-labelledby="...">`);
  return sections;
}

export function parseGuideDocument(guideHtml, guideUrl) {
  const navMatch = /<nav\b[^>]*aria-label="使用指南目录"[^>]*>([\s\S]*?)<\/nav>/iu.exec(guideHtml);
  if (!navMatch) throw new Error('docs/guide.html is missing <nav aria-label="使用指南目录">');
  const toc = [];
  for (const linkMatch of navMatch[1].matchAll(/<a\b[^>]*href="#([a-z][a-z0-9-]*)"[^>]*>([\s\S]*?)<\/a>/giu)) {
    toc.push({ id: linkMatch[1], label: normalizeInlineHtml(linkMatch[2], guideUrl) });
  }
  if (!toc.length) throw new Error("docs/guide.html directory nav has no anchors");

  const sections = [];
  const seenIds = new Set();
  for (const secMatch of guideHtml.matchAll(/<section\b[^>]*aria-labelledby="([a-z][a-z0-9-]*)"[^>]*>([\s\S]*?)<\/section>/giu)) {
    const labelledBy = secMatch[1];
    const inner = secMatch[2];
    const h2Match = /<h2\b[^>]*id="([a-z][a-z0-9-]*)"[^>]*>([\s\S]*?)<\/h2>/iu.exec(inner);
    if (!h2Match) throw new Error(`docs/guide.html section "${labelledBy}" is missing <h2 id="...">`);
    const id = h2Match[1];
    if (id !== labelledBy) {
      throw new Error(`docs/guide.html section aria-labelledby="${labelledBy}" does not match h2 id="${id}"`);
    }
    if (seenIds.has(id)) throw new Error(`Duplicate guide section anchor id: "${id}"`);
    seenIds.add(id);

    const heading = normalizeInlineHtml(h2Match[2], guideUrl);
    const tocEntry = toc.find((item) => item.id === id);
    sections.push({
      id,
      label: tocEntry?.label || heading,
      heading,
      url: `${guideUrl}#${id}`,
      markdown: sectionBodyToMarkdown(inner, guideUrl),
    });
  }

  const tocIds = toc.map((item) => item.id);
  const sectionIds = sections.map((item) => item.id);
  if (new Set(tocIds).size !== tocIds.length) {
    throw new Error("Duplicate anchor IDs in docs/guide.html directory nav");
  }
  for (const id of tocIds) {
    if (!seenIds.has(id)) throw new Error(`docs/guide.html directory nav references missing anchor "#${id}"`);
  }
  for (const id of sectionIds) {
    if (!tocIds.includes(id)) throw new Error(`docs/guide.html section "#${id}" is missing from directory nav`);
  }

  return { toc, sections };
}

export function renderChangelogHtml(releases) {
  return releases
    .map((release) => {
      const heading = `${release.tag} ${release.title}`;
      const datePrefix = release.date ? `${escapeHtml(release.date)} 发布 · ` : "";
      const notesHtml = release.notes?.length
        ? `<ul>\n${release.notes.map((note) => `  <li>${escapeHtml(note)}</li>`).join("\n")}\n</ul>`
        : "<p>这一版没有单独写更新说明。</p>";
      return [
        `<section aria-labelledby="${escapeHtml(release.tag)}">`,
        `<h2 id="${escapeHtml(release.tag)}">${escapeHtml(heading)}</h2>`,
        `<p class="sub">${datePrefix}<a href="${escapeHtml(release.url)}">发布页与安装包</a></p>`,
        notesHtml,
        `</section>`,
      ].join("\n");
    })
    .join("\n");
}

function replaceBlock(html, key, value) {
  const start = `<!-- geo:${key}:start -->`;
  const end = `<!-- geo:${key}:end -->`;
  const before = html.indexOf(start);
  const after = html.indexOf(end);
  if (
    before === -1 ||
    after < before ||
    html.indexOf(start, before + start.length) !== -1 ||
    html.indexOf(end, after + end.length) !== -1
  ) {
    throw new Error(`Missing or duplicate geo:${key} markers`);
  }
  return `${html.slice(0, before + start.length)}\n${value}\n${html.slice(after)}`;
}

function buildMetadata(content, page) {
  const { name, siteUrl, repository, author, summary, features, faq } = content;
  const absolute = (url) => new URL(url, siteUrl).href;
  const releaseUrl = `${repository}/releases/latest`;
  const licenseUrl = `${repository}/blob/main/LICENSE`;
  const softwareId = `${siteUrl}#software`;
  const person = { "@type": "Person", name: author, url: `https://github.com/${author}` };
  const url = absolute(page.url);
  const isHome = page.path === "index.html";
  const isGuide = page.path === "guide.html";
  const isChangelog = page.path === "changelog.html";
  const pageType = page.type || (isHome ? "WebPage" : isGuide ? "TechArticle" : isChangelog ? "CollectionPage" : "WebPage");
  const isArticle = pageType === "TechArticle";
  const ogImage = absolute(page.ogImage || "screenshots/dashboard-trace.jpg");
  const ogImageAlt = page.ogImageAlt || "DouyinDataReview 持续报告界面，使用合成示例数据";

  const webPage = {
    "@type": pageType,
    "@id": `${url}#page`,
    url,
    name: page.title,
    ...(isArticle
      ? {
          headline: page.title,
          author: person,
          publisher: person,
          image: ogImage,
          mainEntityOfPage: { "@type": "WebPage", "@id": url },
        }
      : {}),
    description: page.description,
    inLanguage: "zh-CN",
    dateModified: page.modified,
    isPartOf: { "@id": `${siteUrl}#website` },
    about: { "@id": softwareId },
  };

  const breadcrumbName = page.breadcrumb || (isGuide ? "使用指南" : isChangelog ? "更新日志" : page.title);
  const pageFaqNode =
    !isHome && Array.isArray(page.faq) && page.faq.length
      ? [
          {
            "@type": "FAQPage",
            "@id": `${url}#faq`,
            url: `${url}#faq`,
            inLanguage: "zh-CN",
            isPartOf: { "@id": `${url}#page` },
            mainEntity: page.faq.map(({ id, question, answer }) => ({
              "@type": "Question",
              "@id": `${url}#${id}`,
              name: question,
              acceptedAnswer: { "@type": "Answer", text: answer },
            })),
          },
        ]
      : [];

  const graph = isHome
    ? [
        { "@type": "WebSite", "@id": `${siteUrl}#website`, name, url: siteUrl, inLanguage: "zh-CN", publisher: person },
        webPage,
        {
          "@type": "SoftwareApplication",
          "@id": softwareId,
          name,
          description: summary,
          url: siteUrl,
          downloadUrl: releaseUrl,
          softwareHelp: absolute("guide.html"),
          releaseNotes: absolute("changelog.html"),
          sameAs: repository,
          author: person,
          applicationCategory: "UtilitiesApplication",
          operatingSystem: "Windows 10 / 11 x64; macOS Apple Silicon; Linux x64",
          inLanguage: "zh-CN",
          isAccessibleForFree: true,
          license: licenseUrl,
          image: absolute("icon.png"),
          screenshot: ogImage,
          featureList: features,
          offers: { "@type": "Offer", price: "0", priceCurrency: "CNY", url: releaseUrl },
        },
        {
          "@type": "SoftwareSourceCode",
          "@id": `${siteUrl}#source`,
          name,
          codeRepository: repository,
          license: licenseUrl,
          programmingLanguage: ["TypeScript", "JavaScript"],
          targetProduct: { "@id": softwareId },
        },
        {
          "@type": "FAQPage",
          "@id": `${siteUrl}#faq`,
          url: `${siteUrl}#faq`,
          inLanguage: "zh-CN",
          isPartOf: { "@id": `${url}#page` },
          mainEntity: faq.map(({ id, question, answer }) => ({
            "@type": "Question",
            "@id": `${siteUrl}#${id}`,
            name: question,
            acceptedAnswer: { "@type": "Answer", text: answer },
          })),
        },
      ]
    : [
        webPage,
        ...pageFaqNode,
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: `${name} 下载`, item: siteUrl },
            { "@type": "ListItem", position: 2, name: breadcrumbName, item: url },
          ],
        },
      ];

  return [
    `<title>${escapeHtml(page.title)}</title>`,
    `<meta name="description" content="${escapeHtml(page.description)}">`,
    `<meta name="robots" content="index, follow, max-image-preview:large">`,
    `<link rel="canonical" href="${escapeHtml(url)}">`,
    `<link rel="alternate" type="text/plain" href="${escapeHtml(absolute("llms.txt"))}" title="项目事实与文档索引">`,
    `<link rel="alternate" type="text/plain" href="${escapeHtml(absolute("llms-full.txt"))}" title="完整产品事实、使用指南与问答">`,
    `<meta property="og:type" content="${isArticle ? "article" : "website"}">`,
    `<meta property="og:locale" content="zh_CN">`,
    `<meta property="og:site_name" content="${escapeHtml(name)}">`,
    ...["title", "description", "url", "image"].map(
      (key) => `<meta property="og:${key}" content="${escapeHtml({ title: page.title, description: page.description, url, image: ogImage }[key])}">`,
    ),
    `<meta property="og:image:type" content="image/jpeg">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="750">`,
    `<meta property="og:image:alt" content="${escapeHtml(ogImageAlt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeHtml(page.title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(page.description)}">`,
    `<meta name="twitter:image" content="${escapeHtml(ogImage)}">`,
    `<meta name="twitter:image:alt" content="${escapeHtml(ogImageAlt)}">`,
    `<script type="application/ld+json">\n${jsonLd({ "@context": "https://schema.org", "@graph": graph })}\n</script>`,
  ].join("\n");
}

function buildLlmsSummary(content, guide) {
  const { name, siteUrl, repository, summary, pages, facts, features, faq } = content;
  const absolute = (url) => new URL(url, siteUrl).href;
  const releaseUrl = `${repository}/releases/latest`;
  const licenseUrl = `${repository}/blob/main/LICENSE`;
  const guideLinks = guide.sections.map((section) => `- [${section.label}](${section.url}): ${section.heading}`).join("\n");

  return [
    `# ${name}`,
    "",
    `> ${summary}`,
    "",
    `项目文档核对日期：${pages[0].modified}。具体版本与安装包以 Releases 为准。完整产品手册、操作步骤与数据对比表格请查阅 [llms-full.txt](${absolute("llms-full.txt")})。`,
    "",
    "## 项目与文档",
    "",
    `- [下载与项目介绍](${siteUrl}): 定位、支持平台、功能、安装与常见问题。`,
    `- [完整手册与指南全文 (llms-full.txt)](${absolute("llms-full.txt")}): 完整产品事实、全部使用指南步骤、专题页对比表、数据范围/去向对比表、章节锚点索引、FAQ 与近期版本摘要。`,
    `- [视频解析与本机知识库专题 (video-notes.html)](${absolute("video-notes.html")}): 抖音与多平台视频解析、带图学习笔记、本机语义知识库、4 种 AI 接入方式对比（含 WorkBuddy 与 MCP）及数据去向透明表。`,
    `- [数据导出与聊天记录备份专题 (export-backup.html)](${absolute("export-backup.html")}): 抖音聊天记录、观看历史与收藏夹本地导出备份、单聊/群聊导出范围对比、抖音官方个人信息下载对比与 v1.53.0 信息演绎台。`,
    `- [使用指南 (guide.html)](${absolute("guide.html")}): 数据导出、官方档案导入、年度报告、推荐流控制、视频解析与知识库、多平台扩展、WorkBuddy 接入与源码依据。`,
    `- [更新日志 (changelog.html)](${absolute("changelog.html")}): 发版时静态预渲染的最近版本记录与改动说明。`,
    `- [GitHub 仓库与 README](${repository}): 功能边界和源码运行。`,
    `- [最新发布](${releaseUrl}): 已发布版本和安装包。`,
    `- [问题反馈](${repository}/issues): Bug 与功能建议。`,
    `- [MIT 许可](${licenseUrl}): 源码使用许可。`,
    "",
    "## 使用指南章节锚点",
    "",
    guideLinks,
    "",
    "## 项目事实",
    "",
    facts.map(({ label, value }) => `- ${label}：${value}`).join("\n"),
    "",
    "## 功能",
    "",
    features.map((feature) => `- ${feature}`).join("\n"),
    "",
    "## 常见问题与边界",
    "",
    faq.map(({ question, answer }) => `### ${question}\n\n${answer}`).join("\n\n"),
    "",
  ].join("\n");
}

function buildLlmsFull(content, guide, releases, topicPages = []) {
  const { name, siteUrl, repository, summary, pages, facts, features, faq } = content;
  const absolute = (url) => new URL(url, siteUrl).href;
  const releaseUrl = `${repository}/releases/latest`;
  const licenseUrl = `${repository}/blob/main/LICENSE`;

  const factsTable = [
    "| 项目维度 | 公开事实 |",
    "| --- | --- |",
    ...facts.map(({ label, value }) => `| ${escapeTableCell(label)} | ${escapeTableCell(value)} |`),
  ].join("\n");

  const anchorIndexTable = [
    "| 章节锚点 | 目录名称 | 完整标题 | 直达链接 |",
    "| --- | --- | --- | --- |",
    ...guide.sections.map(
      (section) =>
        `| \`#${section.id}\` | ${escapeTableCell(section.label)} | ${escapeTableCell(section.heading)} | ${section.url} |`,
    ),
  ].join("\n");

  const guideFullMarkdown = guide.sections
    .map((section) => `### ${section.heading} (\`#${section.id}\`)\n\n原文锚点：${section.url}\n\n${section.markdown}`)
    .join("\n\n");

  const topicPagesMarkdown = topicPages
    .map(({ page, sections }) => {
      const pageUrl = absolute(page.url);
      const secMd = sections
        .filter((sec) => sec.id !== "faq" && sec.id !== "cta")
        .map((sec) => `#### ${sec.heading} (\`#${sec.id}\`)\n\n${sec.markdown}`)
        .join("\n\n");
      const faqMd = Array.isArray(page.faq) && page.faq.length
        ? `#### 专题常见问题\n\n${page.faq.map(({ question, answer }) => `- **${question}**：${answer}`).join("\n")}`
        : "";
      return [
        `### ${page.breadcrumb || page.title} (${page.path})`,
        "",
        `专题页地址：${pageUrl}`,
        "",
        page.description,
        "",
        secMd,
        ...(faqMd ? ["", faqMd] : []),
      ].join("\n");
    })
    .join("\n\n");

  const recentReleasesMarkdown = releases
    .slice(0, 5)
    .map((release) => {
      const dateText = release.date ? `（${release.date}）` : "";
      const notes = release.notes.map((note) => `- ${note}`).join("\n");
      return `### ${release.tag} ${release.title}${dateText}\n\n发布页：${release.url}\n\n${notes}`;
    })
    .join("\n\n");

  return [
    `# ${name} — 完整产品事实、使用指南与功能边界 (llms-full.txt)`,
    "",
    `> ${summary}`,
    "",
    `- 核对日期：${pages[0].modified}`,
    `- 官方网站与下载页：${siteUrl}`,
    `- 视频解析与本机知识库专题：${absolute("video-notes.html")}`,
    `- 数据导出与聊天记录备份专题：${absolute("export-backup.html")}`,
    `- 使用指南：${absolute("guide.html")}`,
    `- 更新日志：${absolute("changelog.html")}`,
    `- 精简索引（llms.txt）：${absolute("llms.txt")}`,
    `- 网站地图（sitemap.xml）：${absolute("sitemap.xml")}`,
    `- GitHub 仓库：${repository}`,
    `- 最新发布：${releaseUrl}`,
    `- 开源许可：MIT（${licenseUrl}）`,
    "",
    "## 1. 产品事实一览",
    "",
    factsTable,
    "",
    "## 2. 核心功能清单",
    "",
    features.map((feature) => `- ${feature}`).join("\n"),
    "",
    "## 3. 使用指南锚点索引 (guide.html)",
    "",
    anchorIndexTable,
    "",
    "## 4. 使用指南全文（含操作步骤、数据范围与去向对比表）",
    "",
    guideFullMarkdown,
    "",
    "## 5. 场景专题页（含对比表与专属边界）",
    "",
    topicPagesMarkdown,
    "",
    "## 6. 常见问题与明确边界",
    "",
    faq.map(({ id, question, answer }) => `### ${question} (\`#${id}\`)\n\n原文锚点：${siteUrl}#${id}\n\n${answer}`).join("\n\n"),
    "",
    "## 7. 近期版本更新摘要",
    "",
    `完整最近版本见 [更新日志](${absolute("changelog.html")}) 与 [GitHub Releases](${repository}/releases)。`,
    "",
    recentReleasesMarkdown,
    "",
  ].join("\n");
}

async function assertComplianceGuards(root) {
  const forbiddenRobots = path.join(root, "docs", "robots.txt");
  const hasForbiddenRobots = await access(forbiddenRobots).then(
    () => true,
    () => false,
  );
  if (hasForbiddenRobots) {
    throw new Error("禁止在子路径 docs/robots.txt 放置无效的 robots.txt；请使用根站点模板 templates/root-robots.txt");
  }

  for (const relPath of DEMO_NOINDEX_PAGES) {
    const html = await readFile(path.join(root, relPath), "utf8");
    if (!/<meta\s+name="robots"\s+content="noindex,\s*follow"\s*\/?>/iu.test(html)) {
      throw new Error(`演示页缺少 noindex, follow 声明：${relPath}`);
    }
    if (relPath === "docs/app/index.html" && !/<html\b[^>]*\blang="zh-CN"/iu.test(html)) {
      throw new Error("docs/app/index.html 缺少 lang=\"zh-CN\"，请运行 npm run build:demo");
    }
  }
}

export async function syncGeo({ root = DEFAULT_ROOT, check = false } = {}) {
  const content = JSON.parse(await readFile(path.join(root, "docs/geo-content.json"), "utf8"));
  const changelogData = JSON.parse(await readFile(path.join(root, "docs/changelog-data.json"), "utf8"));
  const { siteUrl, hero, summary, pages, facts, faq } = content;
  const absolute = (url) => new URL(url, siteUrl).href;

  if (!siteUrl.startsWith("https://") || !siteUrl.endsWith("/")) {
    throw new Error("siteUrl must be an absolute HTTPS directory URL");
  }
  if (!hero?.h1?.trim() || !hero?.tagline?.trim()) {
    throw new Error("geo-content.json hero.h1 and hero.tagline are required");
  }
  if (new Set(faq.map(({ id }) => id)).size !== faq.length) {
    throw new Error("FAQ IDs must be unique");
  }
  for (const item of faq) {
    if (!/^[a-z][a-z0-9-]*$/u.test(item.id) || !item.question?.trim() || !item.answer?.trim()) {
      throw new Error("Invalid FAQ entry");
    }
  }
  for (const page of pages) {
    if (!/^[a-z-]+\.html$/u.test(page.path) || !/^\d{4}-\d{2}-\d{2}$/u.test(page.modified) || !Number.isFinite(Date.parse(page.modified))) {
      throw new Error(`Invalid public page: ${page.path}`);
    }
    if (!absolute(page.url).startsWith(siteUrl)) {
      throw new Error(`Page URL must stay within the project site: ${page.url}`);
    }
    if (Array.isArray(page.faq)) {
      if (new Set(page.faq.map(({ id }) => id)).size !== page.faq.length) {
        throw new Error(`FAQ IDs must be unique in page ${page.path}`);
      }
      for (const item of page.faq) {
        if (!/^[a-z][a-z0-9-]*$/u.test(item.id) || !item.question?.trim() || !item.answer?.trim()) {
          throw new Error(`Invalid FAQ entry in page ${page.path}`);
        }
      }
    }
  }
  for (const requiredPage of ["index.html", "guide.html", "video-notes.html", "export-backup.html", "changelog.html"]) {
    if (!pages.some((page) => page.path === requiredPage)) {
      throw new Error(`docs/geo-content.json pages must include ${requiredPage}`);
    }
  }
  if (!Array.isArray(changelogData.releases) || !changelogData.releases.length) {
    throw new Error("docs/changelog-data.json must contain at least one release");
  }

  await assertComplianceGuards(root);

  const outputs = new Map();
  let guideParsed = null;
  const topicPages = [];

  for (const page of pages) {
    const file = `docs/${page.path}`;
    let html = await readFile(path.join(root, file), "utf8");
    html = replaceBlock(html, "meta", buildMetadata(content, page));
    if (page.path === "index.html") {
      html = replaceBlock(
        html,
        "hero",
        `    <h1>${escapeHtml(hero.h1)}</h1>\n    <p class="tag">${escapeHtml(hero.tagline)}</p>`,
      );
      html = replaceBlock(
        html,
        "facts",
        `<p>${escapeHtml(summary)}</p>\n<dl class="facts">\n${facts
          .map(({ label, value }) => `  <div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`)
          .join("\n")}\n</dl>`,
      );
      html = replaceBlock(
        html,
        "faq",
        faq.map(({ id, question, answer }) => `<h3 id="${id}">${escapeHtml(question)}</h3>\n<p>${escapeHtml(answer)}</p>`).join("\n"),
      );
    } else if (page.path === "guide.html") {
      guideParsed = parseGuideDocument(html, absolute(page.url));
    } else if (page.path === "changelog.html") {
      html = replaceBlock(html, "changelog", renderChangelogHtml(changelogData.releases));
    } else {
      if (Array.isArray(page.faq) && page.faq.length) {
        html = replaceBlock(
          html,
          "faq",
          page.faq.map(({ id, question, answer }) => `<h3 id="${id}">${escapeHtml(question)}</h3>\n<p>${escapeHtml(answer)}</p>`).join("\n"),
        );
      }
      const sections = parseStructuredSections(html, absolute(page.url), file);
      topicPages.push({ page, sections });
    }
    outputs.set(file, html);
  }

  if (!guideParsed) throw new Error("Failed to parse docs/guide.html");

  const llms = buildLlmsSummary(content, guideParsed);
  const llmsFull = buildLlmsFull(content, guideParsed, changelogData.releases, topicPages);
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages
    .map((page) => `  <url><loc>${escapeHtml(absolute(page.url))}</loc><lastmod>${page.modified}</lastmod></url>`)
    .join("\n")}\n</urlset>\n`;

  outputs.set("llms.txt", llms);
  outputs.set("docs/llms.txt", llms);
  outputs.set("llms-full.txt", llmsFull);
  outputs.set("docs/llms-full.txt", llmsFull);
  outputs.set("docs/sitemap.xml", sitemap);

  const stale = [];
  for (const [file, output] of outputs) {
    const previous = await readFile(path.join(root, file), "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    if (previous.replace(/\r\n/g, "\n") === output.replace(/\r\n/g, "\n")) continue;
    if (check) stale.push(file);
    else await writeFile(path.join(root, file), output, "utf8");
  }

  return { count: outputs.size, stale, guideSections: guideParsed.sections };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const { count, stale } = await syncGeo({ check });
  if (stale.length) {
    console.error(`GEO 文件未同步：${stale.join(", ")}。请运行 npm run sync:geo`);
    process.exitCode = 1;
  } else {
    console.log(`${check ? "checked" : "synced"} ${count} GEO files`);
  }
}
