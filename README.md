<div align="center">
  <a href="https://github.com/ZhangYukwiver/DouyinDataReview/releases/latest"><img src="build/icon.png" alt="DouyinDataReview" width="160" /></a>
  <h1>DouyinDataReview | 抖音数据导出、推荐流控制与视频解析工作台</h1>
  <p><strong>把你的抖音数据，留在自己的电脑上</strong></p>
  <p>导出观看历史与聊天记录，按关键词控制抖音推荐流，把视频解析成学习笔记；还能在电脑上刷推荐、管理喜欢和收藏、批量下载视频，并生成聚合抖音 / B 站 / 快手的「多平台总览看板」与「多平台年度报告」以及抖音单平台年度回顾。B 站、快手、小黑盒可按需添加，记录汇进同一个内容库。<br>
  免费开源 · Windows / macOS / Linux · 本地保存 · MIT 许可</p>
  <p>问题反馈与交流请联系 QQ 940537208，或加入 QQ 群 DDDouyin（群号 1124211302），见<a href="#交流与反馈">交流与反馈</a>。</p>
  <p>
    <a href="https://github.com/ZhangYukwiver/DouyinDataReview/releases/latest"><img src="https://img.shields.io/github/v/release/ZhangYukwiver/DouyinDataReview?style=flat-square&label=Release" alt="Release" /></a>
    <a href="https://github.com/ZhangYukwiver/DouyinDataReview/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111?style=flat-square" alt="MIT License" /></a>
    <a href="https://github.com/ZhangYukwiver/DouyinDataReview/actions/workflows/desktop-release.yml"><img src="https://img.shields.io/github/actions/workflow/status/ZhangYukwiver/DouyinDataReview/desktop-release.yml?branch=main&style=flat-square&label=build" alt="Build status" /></a>
    <a href="https://github.com/ZhangYukwiver/DouyinDataReview/stargazers"><img src="https://img.shields.io/github/stars/ZhangYukwiver/DouyinDataReview?style=flat-square" alt="Stars" /></a>
    <a href="https://github.com/ZhangYukwiver/DouyinDataReview/releases"><img src="https://img.shields.io/github/downloads/ZhangYukwiver/DouyinDataReview/total?style=flat-square" alt="Downloads" /></a>
    <a href="https://github.com/ZhangYukwiver/DouyinDataReview/network/members"><img src="https://img.shields.io/github/forks/ZhangYukwiver/DouyinDataReview?style=flat-square" alt="Forks" /></a>
    <a href="#交流与反馈"><img src="https://img.shields.io/badge/QQ_Group-1124211302-12B7F5?style=flat-square&logo=qq&logoColor=white" alt="QQ Group" /></a>
  </p>
</div>

https://github.com/user-attachments/assets/3a5e2b0d-e89e-4a29-b88a-65c8876a2385

<p align="center"><sub>多平台版宣传片：跨平台内容库、推荐流控制、解析与知识库，以及刷视频、聊天、报告等功能。画面是合成演示，不含真实数据。</sub></p>

<p align="center"><a href="https://github.com/ZhangYukwiver/DouyinDataReview/releases/latest">下载桌面版</a> · <a href="https://zhangyukwiver.github.io/DouyinDataReview/">国内下载（加速线路）</a> · <a href="https://zhangyukwiver.github.io/DouyinDataReview/app/">在线体验</a> · <a href="https://zhangyukwiver.github.io/DouyinDataReview/#demo">在线看示例报告</a> · <a href="#面向开发者">从源码运行</a> · <a href="https://github.com/ZhangYukwiver/DouyinDataReview/stargazers">觉得有用就 Star</a></p>

**DouyinDataReview 是一款在本机管理抖音资料的开源工作台，可以按需添加 B 站、快手和小黑盒。** 默认采用精简顶栏工作台（「首页 / 刷视频 / 内容 / 消息」与「我 → 外观与配色」多套配色）；内容库汇总已保存的作品，知识库可按平台、账号和关键词检索正文、逐字稿和学习笔记，专题可以混放不同平台的资料；已同步的抖音、B 站、快手记录可在本机汇总生成「多平台总览看板」与「多平台年度报告（画布）」，抖音平台空间完整保留刷视频、聊天、直播、创作者中心以及独享的「内容年志」「海报」年度报告。

抖音空间使用中国版抖音。桌面版提供 Windows x64、macOS Apple Silicon 和 Linux x64 安装包。本项目是独立开发的非官方工具，与抖音、字节跳动及其关联主体不存在隶属、授权、合作或认可关系。完整步骤见[数据导出与年度报告使用指南](https://zhangyukwiver.github.io/DouyinDataReview/guide.html)，给检索工具读的项目事实在 [llms.txt](llms.txt)。

> [!NOTE]
> 只能读到本人账号在接口当前返回的记录，不保证取回全部历史。采集用的是抖音没有公开承诺的接口，可能失效，也可能触发账号风控。

## 主要功能

- **采集与导出**：观看历史、喜欢、收藏和聊天记录存在本机，导出 JSON，也能导入抖音官方档案
- **推荐流控制**：按关键词屏蔽不想看的视频，把想看的词条混进推荐，软件和网页都能用
- **视频解析与学习笔记**：把视频转成带时间戳的逐字稿、带配图的学习笔记或分镜脚本，支持批量解析、超大视频无损分段直传、画面识别批处理与限流重试、DeepSeek JSON 模式与失败诊断提示
- **多平台（按需添加）**：B 站、快手、小黑盒在「设置 → 平台」下载添加；各平台在「账号与采集」同一页登录，均支持按列表勾选、增量/全量同步与中途停止（B 站按账号持久化登录会话），记录进同一个内容库
- **精简界面、刷视频与内容库**：默认极简顶栏工作台（「我 → 外观与配色」提供抖音黑红等 5 套配色）；在电脑上刷抖音推荐，也能切到 B 站、快手或「全部」混着刷；浏览、搜索、批量下载自己的记录
- **聊天记录**：接收抖音新消息、查看火花天数，按 HTML、TXT 或 JSON 导出单聊和群聊记录。抖音私信发送与分享已关闭。
- **单聊报告**：抖音好友、微信和 QQ 单聊可以生成《限定闪卡》和《23:00》两款离线 HTML，黑胶封底还能另存为 PNG。
- **创作者中心、探索与直播**：看自己的作品和粉丝数据（能导出表格）、热点榜、关注的人的直播
- **AI 助手（可选）**：用对话查数据、替你操作，可在设置中选择本机 Codex、Claude Code 或 WorkBuddy，也支持模型接口；Claude Code、Codex 等客户端还可通过 MCP 接入
- **多平台总览看板与年度报告**：聚合抖音、B 站、快手本地记录生成「多平台总览看板」与可交互「多平台年度报告（画布）」；「内容年志」和「海报」保持为抖音单平台独有，可导出独立 HTML 和 1080 × 1440 PNG 分享图

点赞、评论这些和抖音里一样，默认关着，在「设置 → 隐私」打开。

## 多平台看板与年度回顾

所有报告只用本机已存的记录，纯本地计算，不补造缺失数据，也不接外部 AI：

- **多平台总览看板与多平台年度报告（画布）**：聚合已同步的抖音、B 站、快手本地记录。Web 端接入 ≥2 个平台时，首页年度卡显示「多平台总览」；报告区顶栏提供「多平台总览看板」「抖音单平台年度报告」「打开多平台年度报告」三项入口，可查看跨平台数据总览并打开可交互画布视图。
- **抖音单平台年度报告（独享）**：「内容年志」（墨夜长卷）与「海报」（墨黑配信号橙的展览海报）保持为抖音单平台独有，可在「我 → 外观与配色」（即「设置 → 外观」）中的「抖音单平台年度报告」切换样式，从首页年度卡或报告区「抖音单平台年度报告」打开，支持导出独立 HTML 与 1080 × 1440 PNG 分享图。

<details>
<summary>工作台截图：账号与采集、持续报告、内容库、聊天、创作者中心（点击展开）</summary>

<table>
  <tr><td><img src="docs/screenshots/setup-trace.jpg" alt="账号与采集" width="400"/></td><td><img src="docs/screenshots/dashboard-trace.jpg" alt="持续报告" width="400"/></td></tr>
  <tr><td><img src="docs/screenshots/records-trace.jpg" alt="内容库" width="400"/></td><td><img src="docs/screenshots/chat-trace.jpg" alt="聊天" width="400"/></td></tr>
  <tr><td><img src="docs/screenshots/creator-overview-trace.jpg" alt="创作者中心 · 数据总览" width="400"/></td><td><img src="docs/screenshots/creator-works-trace.jpg" alt="创作者中心 · 作品数据与粉丝数据" width="400"/></td></tr>
  <tr><td><img src="docs/screenshots/creator-fans-trace.jpg" alt="创作者中心 · 粉丝画像" width="400"/></td><td></td></tr>
</table>

</details>

## 快速开始

1. 从[最新 Release](https://github.com/ZhangYukwiver/DouyinDataReview/releases/latest) 下载安装包：Windows 用 `DouyinDataReview-Setup-<version>.exe`，macOS（Apple Silicon）用 `DouyinDataReview-<version>-arm64.dmg`，Linux x64 用 `DouyinDataReview-<version>-amd64.deb`（Debian / Ubuntu 系）或 `DouyinDataReview-<version>-x86_64.AppImage`。

   **macOS 首次打开前需在终端执行一次 `xattr -cr "/Applications/DouyinDataReview.app"`，否则会提示应用已损坏；Windows 出现 SmartScreen 时点「更多信息」，再点「仍要运行」。**

2. 桌面版默认只带抖音。在「账号与采集」用抖音 App 扫码，核对昵称和读取范围后点「确认导入」。
3. 要使用 B 站、快手或小黑盒，打开「设置 → 平台」，选择 GitHub 或镜像站，点对应平台的「下载并添加」。安装后可在「账号与采集」登录，也可在内容库切换到该平台。移除平台在下次启动时生效，账号、记录和专题继续保存在本机。

也可以在「账号与采集」从 Chrome / Edge / macOS Comet 导入登录凭据，或直接读本机抖音电脑客户端的登录态。关掉窗口后应用留在托盘，每 3 小时补读一次，完全退出要在托盘菜单里点「退出」。记录存在本机，升级不会覆盖。

## 常见问题

### 能按关键词屏蔽抖音推荐里不想看的视频吗？

能，在「设置 → 推荐流」写好词条，软件里刷视频直接生效，Chrome、Edge 网页装一次扩展。还能把想看的词条混进推荐，或者只看词条。

### 能把抖音视频转成文字稿或学习笔记吗？

能，在抖音播放器或「内容库 → 抖音」的记录上点「解析视频」，选逐字稿、学习笔记或分镜脚本。笔记和分镜需要先在「设置 → AI」配置模型，完成后也可从跨平台知识库查找。

### 能在电脑上刷抖音推荐吗？

能，打开侧栏的「刷视频」即可浏览推荐，也可以把想看的词条混进推荐。

### 能一起管理 B 站、快手的观看历史和收藏吗？

能，在「设置 → 平台」添加后去「账号与采集」扫码，记录和抖音的放在同一个内容库，可以混进同一个专题。

### 怎么导出抖音观看历史和聊天记录？

读取完成后在「设置 → 数据」点「导出数据」，勾选要导出的类型存成 JSON。

### 怎么做一份两个人的聊天报告？

抖音用户打开「消息」，选中已有本地记录的好友，在「更多」中选择「导出《限定闪卡》」或「导出《23:00》」。开启「内嵌图片」时，生成报告会联网读取可用图片。普通单聊与群聊仍用「导出记录」。

在首屏或「账号与采集」点「导入微信 / QQ 单聊」，也可从「设置 → 数据」进入。选择一个不超过 64 MB 的明文文件，微信支持 CSV、JSON、HTML 和 TXT，QQ 支持消息管理器 TXT、JSON 和 CSV。确认来源与本人后，下载《限定闪卡》或《23:00》。无需登录，文件只在本机解析，不并入资料库，图片和语音等仅保留文字或占位。

两款 HTML 都含聊天原文。匿名导出会替换已知姓名、账号、联系方式和外链并隐藏热词，经历和时间仍可能暴露身份，分享前请复查。《23:00》的封底 PNG 只展示日期、来源和统计，不含姓名、头像或原文。

### 能批量下载抖音里喜欢和收藏的视频吗？

能，在「内容库 → 抖音」里点「批量下载」，多选后打包成 ZIP。

### 有没有像 Spotify Wrapped 那样的年度报告？支持多平台吗？

有，全部在本机计算、不接外部 AI。已同步的抖音、B 站、快手记录可生成「多平台总览看板」与可交互的「多平台年度报告（画布）」；「内容年志」和「海报」保持为抖音单平台独有，可导出独立 HTML 和 1080 × 1440 PNG 分享图。不装软件也能先[在线看抖音单平台示例报告](https://zhangyukwiver.github.io/DouyinDataReview/#demo)。

### 收费吗？数据会传到哪里？

免费开源。记录、专题和报告保存在本机。同步时会访问所选账号所属的平台。视频解析会把音轨交给语音识别服务，把文字和画面交给配置的模型。使用资料问答时，会把问题和当前范围内检索到的片段交给配置的模型。

### 会被封号吗？

没法保证。用的接口抖音没有公开承诺，可能触发风控，只在自己的账号上用。

### 打开时提示应用已损坏，或弹出 SmartScreen？

安装包没有开发者签名。macOS 在终端执行一次 `xattr -cr "/Applications/DouyinDataReview.app"`；Windows 点「更多信息」，再点「仍要运行」。

### 提示端口被占用，或要求重新登录？

端口 4765 被占用是旧版还在后台，从托盘点「退出」再打开；要求登录或验证就在首屏点「重新扫码登录」。

## 面向开发者

工作台用 React / React Native / Expo 写，本地采集器是 Node.js，桌面壳是 Electron。采集器用导入的登录会话发签名 HTTP 请求、按游标分页读取记录，聊天和直播弹幕走 WebSocket。

```bash
# 1. 克隆项目并安装依赖
git clone https://github.com/ZhangYukwiver/DouyinDataReview.git
cd DouyinDataReview
npm install

# 2. 下载并校验评论回复用的签名器（不装也能用，只是展开不了评论回复）
npm run direct:setup

# 3. 启动采集器（终端 A）
npm run collector

# 4. 启动 Web 页面（终端 B），然后打开 http://localhost:8081 点「连接采集器」
npm run web
```

- 桌面开发版：`npm run desktop`；打安装包：`npm run desktop:build`（Windows）、`npm run desktop:build:mac`（Apple Silicon）或 `npm run desktop:build:linux`（x64，要先装 nasm），输出到 `release/`。
- 验证：`npm run typecheck`、`npm test`、`npm run build:web`。
- 手机连接：电脑和手机在同一可信局域网时，用 `npm run collector -- --lan --origin http://<手机打开的页面地址>` 启动采集器，手机上把服务地址改成采集器显示的局域网地址。

多平台的数据存放和采集器接口见 [docs/collector-api.md](docs/collector-api.md)。

## 免责声明

> [!IMPORTANT]
> - 本项目是独立开发的非官方开源工具，与抖音、字节跳动及其关联主体不存在隶属、授权、合作或认可关系，相关名称和商标归其权利人所有。
> - 只能用来处理你本人合法持有或已取得明确授权的数据。请遵守法律法规和平台规则，不要用于他人账号，也别拿它群发或刷屏。
> - 数据目录里存着登录 Cookie 和签名凭据，本地记录含个人隐私，请自行保管，不要分享给他人。
> - 抖音接口或风控策略变化可能导致读取失败、功能失效或账号提醒，本项目不保证持续兼容。
> - 本项目按现状提供，不作任何明示或默示保证；使用产生的损失和后果由使用者自行承担。

## English

**DouyinDataReview is a free, open-source desktop app for exporting and analyzing your own Douyin data on Windows x64, macOS Apple Silicon and Linux x64.** It targets Douyin in China; international TikTok is not supported. Bilibili, Kuaishou and Xiaoheihe can be added as optional on-demand packs with per-list selection, incremental/full sync and cancellation (with per-account persistent login sessions for Bilibili). It saves watch history, likes, favorites and friend chats locally as JSON (plus TXT/HTML/JSON conversation exports), filters your Douyin feed by keyword, and turns videos into transcripts, study notes or shot lists (including lossless keyframe-aligned chunked upload for large videos, batched vision recognition, DeepSeek JSON mode and diagnostics). It also provides a streamlined top-bar workspace with multiple color palettes, a local Multi-Platform Overview Board and interactive Multi-Platform Year-in-Review canvas aggregating synced Douyin, Bilibili and Kuaishou records without external AI, and Douyin-exclusive Trace and Poster annual reports ("Douyin Wrapped"). This is an independent, unofficial project; the interface is in Chinese and the source is MIT-licensed. Download it from [Releases](https://github.com/ZhangYukwiver/DouyinDataReview/releases/latest) and see the [export and privacy guide](https://zhangyukwiver.github.io/DouyinDataReview/guide.html).

- **How does it work?** Scan the Douyin login QR code on the first screen, or import credentials from Chrome / Edge / Comet or the Douyin desktop client. A local Node.js collector then reads your records with signed, paginated HTTP requests, and reports are computed on your computer.
- **Can I block videos in my Douyin feed?** Yes. Add keywords in Settings → 推荐流 (Feed); they apply in the app right away, and in Chrome / Edge after installing the extension once.
- **Can it turn a video into notes?** Yes. Click 解析视频 (Analyze video) in the player or library and pick a transcript, study notes or a shot list; notes and shot lists need a model set in Settings → AI.
- **How do I export my watch history?** After reading finishes, click 导出数据 (Export data) in Settings → Data and pick what to save as JSON.
- **Can it read the official Douyin data download?** Yes. Import the JSON or ZIP from 个人信息下载 (personal data download) to build a report without signing in.
- **Is there a Douyin Wrapped?** Yes, built from your own records whenever you want; [preview a demo report](https://zhangyukwiver.github.io/DouyinDataReview/#demo) without installing anything.
- **Is it free and private?** Yes. Records and reports stay on your computer and collection only talks to the platforms you sign in to. Video analysis sends audio to a speech-recognition service and text or frames to the model you configure; the optional AI assistant sends your messages and the data it looks up only to that model.
- **Limits:** it can only read what Douyin's private APIs currently return for your account, so a complete history and future compatibility are not guaranteed.

## 交流与反馈

操作失败时，点「反馈这次问题」查看诊断摘要和本次任务的操作时间线。可以选填说明、出现频率和使用影响，也可以直接点「发送脱敏报告」。提交后提供反馈编号即可，不用发送原始日志或截图。连接失败时可稍后重试，重试使用首次确认的同一份报告。

「设置 → 关于 → 最近的问题」可查看或清除本机近 7 天的最多 30 条摘要。只有主动发送时，应用才会把摘要和选填内容交给开发者（`feedback.kwiverweb.top`），服务端保留 30 天。自动诊断含版本、系统类型、时间、功能、阶段、错误码和同类失败次数，另按任务记录大小上限、清晰度、请求状态、耗时等参数，以及出错前 5 分钟最多 100 个操作步骤。不自动上传账号、Cookie、聊天或浏览内容、文件名、路径和原始报错。补充说明随提交保存在本机和后台，通知邮件不含说明原文。请勿填写个人信息、密钥或聊天内容。

| 渠道 | 怎么用 |
| --- | --- |
| [GitHub Issues](https://github.com/ZhangYukwiver/DouyinDataReview/issues) | 报 bug、提需求，公开有记录，遇到过同样问题的人也能回答你 |
| QQ 群「DDDouyin」 | 群号 1124211302，讨论与互助 |
| QQ | 940537208，问题反馈与交流直接联系 |

提问时附上操作步骤和系统版本，能省掉来回追问。

<p align="center"><img src="docs/qq-group.jpg" alt="DDDouyin QQ 群二维码" width="360" /></p>

## 致谢

感谢 [Expo](https://github.com/expo/expo) / [React Native](https://github.com/facebook/react-native) / [react-native-web](https://github.com/necolas/react-native-web)（工作台页面）、[Electron](https://github.com/electron/electron) / [electron-builder](https://github.com/electron-userland/electron-builder)（桌面壳与安装包）、[Playwright](https://github.com/microsoft/playwright)（连接浏览器 CDP 与 HTTP 请求会话）、[lucide](https://github.com/lucide-icons/lucide)（图标）和 [mafqla/douyin-api](https://github.com/mafqla/douyin-api)（评论回复签名，GPL-3.0，固定版本、按原样随安装包附带并保留其许可证）。

## 贡献

欢迎提 [Issue](https://github.com/ZhangYukwiver/DouyinDataReview/issues) 或发 [Pull Request](https://github.com/ZhangYukwiver/DouyinDataReview/pulls)。

<a href="https://github.com/ZhangYukwiver/DouyinDataReview/graphs/contributors"><img src="https://contrib.rocks/image?repo=ZhangYukwiver/DouyinDataReview" alt="Contributors" /></a>

## Star History

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ZhangYukwiver/DouyinDataReview&type=Date&theme=dark" />
  <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ZhangYukwiver/DouyinDataReview&type=Date" />
  <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ZhangYukwiver/DouyinDataReview&type=Date" />
</picture>

<p align="center"><strong>请负责任地使用本工具，遵守相关法律法规。</strong></p>
