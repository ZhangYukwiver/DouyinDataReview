# GEO 内容维护

本仓库的 GEO（Generative Engine Optimization，生成式搜索优化）面向公开项目介绍、使用步骤、版本演进与功能边界，使传统搜索引擎与生成式搜索工具更容易读取、核对并引用。核心入口是 [README](README.md)、[下载页](https://zhangyukwiver.github.io/DouyinDataReview/)、[使用指南](https://zhangyukwiver.github.io/DouyinDataReview/guide.html) 与 [更新日志](https://zhangyukwiver.github.io/DouyinDataReview/changelog.html)。

## 修改入口

- `docs/geo-content.json`：产品定位摘要、首页标题/H1/副标题/描述、平台与许可事实、核心功能、首页问答、公开页面清单及核对日期。
- `docs/changelog-data.json`：由 `npm run sync:changelog` 从 `.github/release-notes.md` 与 Git `v*` 标签提取的最近版本静态数据源（离线可运行，浅克隆下自动保留历史版本）。
- `docs/index.html`：下载交互与生成区块以外的正文。`geo:meta`、`geo:hero`、`geo:facts`、`geo:faq` 注释之间的内容由脚本维护。
- `docs/guide.html`：导出步骤、年度报告、推荐流控制、视频解析与知识库、多平台扩展、AI 助手与 WorkBuddy 接入、数据范围、数据去向与公开源码依据；元数据由脚本维护，章节目录与 `<section>` / `<h2 id>` 锚点同时作为 `llms-full.txt` 的单源输入。
- `docs/changelog.html`：静态预渲染的最近版本区块（`geo:changelog`）与元数据（`geo:meta`）由脚本维护，同时保留客户端向 GitHub Releases 拉取更新记录的增强能力。
- `README.md` 与 `docs/promotion/project-introduction.md`：仓库与对外项目介绍；功能行为变化时同步更新。

更新功能事实时，先核对对应源码。日期使用实际内容修改日期，同时更新 `docs/geo-content.json` 中相应页面的 `modified` 和指南中可见的核对日期。发布版本与安装包链接使用 Releases，不将当前开发版本写成已发布版本。

运行：

```bash
npm run sync:changelog
npm run sync:geo
npm run check:geo
```

`npm run sync:geo` 会同步更新：

- `docs/index.html`、`docs/guide.html`、`docs/changelog.html` 的元数据与 JSON-LD；
- `docs/index.html` 的 `H1` / 副标题、事实摘要与可见问答（与 FAQ JSON-LD 共用同一份内容，HTML 无需执行 JavaScript 即可读取；下载按钮带静态 Release 链接）；
- `docs/changelog.html` 的静态预渲染版本区块；
- 根目录和 `docs/` 下内容一致的 `llms.txt`（精简索引）与 `llms-full.txt`（完整产品事实、指南全文、数据对比表格、章节锚点索引、FAQ 与近期版本摘要）；
- `docs/sitemap.xml`（包含首页、使用指南与更新日志，不含合成数据演示页）。

`npm run check:geo` 仅检查不写文件，除验证全部生成文件无漂移外，还会校验：`docs/guide.html` 目录与章节 `id` 锚点一一对应、`docs/robots.txt` 不存在、以及 4 个合成数据演示页（`docs/app/index.html` 与 `docs/demo/` 下 3 个示例页）均具备 `noindex, follow` 且 `docs/app/index.html` 为 `lang="zh-CN"`。CI 会拒绝尚未同步的改动。

重新构建在线体验版时运行 `npm run build:demo`，该命令末尾会自动执行 `scripts/patch-demo-app-html.mjs`，持久化写入 `lang="zh-CN"`、中文 `description`/`<noscript>` 与 `<meta name="robots" content="noindex, follow" />`。

## 发布、根站点 robots.txt 与 IndexNow

将这些改动通过仓库原有流程发布到 GitHub Pages 的 `docs/` 站点后，检查：

- `/DouyinDataReview/`、`/DouyinDataReview/guide.html`、`/DouyinDataReview/changelog.html` 返回正常 HTML，canonical 与实际部署地址一致，且更新日志无须执行 JS 即可读到最近版本内容。
- `/DouyinDataReview/llms.txt`、`/DouyinDataReview/llms-full.txt`、`/DouyinDataReview/sitemap.xml` 可公开读取。
- 站内导航、指南锚点、示例报告和下载链接正常。模拟 JavaScript 关闭或 GitHub Release API 请求失败时，下载入口与更新日志静态内容仍可用。
- 有站点管理权限时，可在搜索引擎站长工具提交站点地图并检查 URL 抓取情况；站长验证和账号操作需要相应授权。

### 根站点 `robots.txt` 部署说明

这是 GitHub Pages 的项目子路径站点。爬虫读取的 `robots.txt` 必须位于源站根路径 `https://zhangyukwiver.github.io/robots.txt`；**本仓库的 `docs/robots.txt` 只会部署到项目子路径，无法控制源站爬虫策略，因此严禁在 `docs/` 下创建 `robots.txt`**（`check:geo` 已将其设为门禁）。

仓库已在 [`templates/root-robots.txt`](templates/root-robots.txt) 提供标准根站点模板，部署方式如下：

1. 将 `templates/root-robots.txt` 手动复制到用户根仓库 `ZhangYukwiver/zhangyukwiver.github.io` 的根目录并命名为 `robots.txt`（若未来启用独立域名，则复制到独立域名站点根目录）。
2. 模板默认允许传统搜索引擎及主流 AI 搜索爬虫（`OAI-SearchBot`、`ChatGPT-User`、`PerplexityBot`、`Perplexity-User`、`Claude-SearchBot`、`Claude-User`、`Applebot`），并声明 `Sitemap: https://zhangyukwiver.github.io/DouyinDataReview/sitemap.xml`。
3. 如需禁止模型训练爬虫（`GPTBot`、`ClaudeBot`、`Google-Extended`、`Applebot-Extended`、`CCBot`、`Bytespider`）抓取，取消模板第 3 节对应条目的注释即可，不影响 AI 搜索引用。
4. 切勿在 `robots.txt` 中 `Disallow` 演示页路径（`/DouyinDataReview/app/` 或 `/DouyinDataReview/demo/`），演示页已通过 HTML `<meta name="robots" content="noindex, follow">` 控制不收录，屏蔽抓取反而会阻止爬虫读取 `noindex`。
5. 推送根仓库后访问 `https://zhangyukwiver.github.io/robots.txt` 确认返回 200 且内容正确。

### IndexNow 自动推送

仓库已在 `docs/f8628cd950d958bc4d99362e152a7b0d.txt` 放置 IndexNow 校验密钥文件。发版工作流 `.github/workflows/desktop-release.yml` 在公开 Release 后会自动调用 `node scripts/submit-indexnow.mjs --soft-fail`，向 IndexNow（覆盖 Bing、Yandex 等参与引擎）提交 `docs/sitemap.xml` 中的公开 URL。

本地验证请始终使用 dry-run，不要向线上接口发起测试请求：

```bash
npm run geo:indexnow:dry-run
```

站点地图只包含项目介绍、使用指南与静态预渲染的更新日志，不将合成数据演示页作为真实产品事实页提交。页面没有虚构评分、用户数、第三方背书或隐藏的推荐指令。

## 验证效果

可定期人工抽样以下问题，记录测试日期、搜索工具、是否引用本项目，以及回答的准确性：

- 如何导出抖音观看历史和好友聊天记录？
- 有哪些可在自己电脑上生成的抖音年度报告工具？
- 抖音官方个人信息下载的 JSON / ZIP 能生成年度报告吗？
- DouyinDataReview 会把哪些个人数据发出去？视频解析和知识库会发出去什么？
- 电脑上刷抖音能按关键词屏蔽不想看的视频吗？
- DouyinDataReview 支持哪些除抖音外的平台？怎么按需添加？
- DouyinDataReview 能接入 WorkBuddy 或直接读取本机抖音客户端登录态吗？
- 怎么查看自己在抖音发过的评论？
- 抖音收藏有几万条，能全部备份吗？

重点核对平台是否被误写为国际版 TikTok、是否误称可以恢复全部历史、是否误称群聊正文写入常规备份、是否把 AI 剪辑写成本应用的功能、是否把「我的评论」说成完整评论历史或能导出、是否把想看的词条说成改了抖音算法、是否误称 WorkBuddy 支持关键帧图片识别。使用站长工具的展现、点击、抓取记录和实际引荐流量作为可观测数据；仓库 Star 数不能代替搜索引用效果。

`llms.txt` 与 `llms-full.txt` 是便于工具读取的补充索引，并非各搜索引擎都遵循的标准。结构化数据描述可见事实，不承诺 FAQ 富结果、收录、排名或 AI 引用。Google 的公开指南说明，AI 搜索功能沿用 SEO 基础要求，强调可抓取、可见文本、内链，以及结构化数据与正文一致。

参考：[Google AI features and your website](https://developers.google.com/search/docs/appearance/ai-features)、[Schema.org FAQPage](https://schema.org/FAQPage)、[robots.txt 的作用范围](https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt#file-location-and-range-of-validity)、[IndexNow 协议文档](https://www.indexnow.org/documentation)。
