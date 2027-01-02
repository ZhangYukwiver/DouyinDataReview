# 桌面版发布

所有 PR、`main` 更新和 `v*` 标签均由 `.github/workflows/desktop-release.yml` 在干净的 GitHub 托管环境中构建 Windows x64 NSIS 安装器、macOS Apple Silicon DMG/ZIP 及 Linux x64 的 deb/AppImage。每个平台执行 Node.js 24、`npm ci`、类型检查、全部测试、Web 构建、签名器安装与桌面打包。PR 的安装器和自动更新元数据可从 Actions artifacts 下载，保留 14 天。

打包后执行 `scripts/verify-release-package.mjs` 检查真实 `app.asar`，确认当前采集器源码和 Web 构建完整进入安装包、前端包含自动恢复同步的逻辑、签名运行器和 Playwright 已拆包、内置签名器通过逐文件 SHA-256 校验。它还检查资源目录和 ASAR，拒绝浏览器配置、Cookies、记录、直接读取模板、`.env` 等私人运行数据路径；上传范围只包括安装器和公开的自动更新元数据。发布任务不读取开发者电脑的数据。

macOS 构建在测试后显式重装 arm64 Electron，并用 `lipo` 同时检查构建输入和输出，避免 `electronDist` 将 Intel Electron 装入 Apple Silicon 安装包。macOS 目前沿用仓库中的 ad-hoc 签名，没有 Apple 公证；Windows 没有配置发行者证书。

Linux 构建把媒体工具静态链接，并在虚拟显示器上启动一次打包后的应用，页面服务能访问才算通过。

发布步骤：

1. 同时更新 `package.json`、`package-lock.json` 的版本与 `.github/release-notes.md`，然后运行 `npm run sync:changelog && npm run sync:geo` 将新版本静态预渲染到 `docs/changelog.html` 并同步 `llms.txt` / `llms-full.txt` / `sitemap.xml`，提交 PR，确认三个平台的构建检查通过后合并。
2. 在合并后的提交创建与版本严格一致的 `v<version>` 标签并推送。例如版本 `0.1.2` 使用 `v0.1.2`。
3. 标签工作流再次完整构建、校验三个平台（含 `check:geo` 与当前版本 changelog 预渲染检查）。三个任务都成功后，发布任务收齐 EXE、Windows `.blockmap`、`latest.yml`、DMG、macOS ZIP、`latest-mac.yml`、deb、AppImage 和 `latest-linux.yml`，生成 `SHA256SUMS`，先上传至草稿 Release，再公开发布，并在发布成功后自动通过 IndexNow 通知搜索引擎抓取更新页面。
4. 在 GitHub Release 下载对应平台的新安装器。只有同时发布上述元数据和增量文件时，已安装版本才能在启动后接收更新；已有旧 Release 不会被自动补写这些文件。

发布仅使用标签任务的临时 `contents: write` 权限；普通构建为只读。Actions 依赖固定到提交 SHA。若构建失败，不会创建公开 Release。若上传阶段失败并留下草稿，检查草稿资源后删除该草稿并重跑失败任务；不要移动已公开发布的版本标签。

本地可在 `npm run build:web`、`npm run direct:setup`、`npx electron-builder --win nsis --x64 --publish never` 后检查 Windows 资源：

```sh
node scripts/verify-release-package.mjs release/win-unpacked/resources
```

此校验不需要抖音账号、浏览器登录态或历史数据。线上站点登录、风控或接口变化仍需实际用户会话验证；CI 确保回归测试通过并且修复进入可下载的安装器。

## 私有故障收件箱

### Cloudflare Workers + D1（正式接收端）

接收端和数据库在 Cloudflare 运行，用户电脑无需常开。开发或换机器时先用 Node.js 24 执行 `npm ci --prefix scripts/feedback`。在仓库根目录依次运行以下命令。

```sh
npm run feedback:login
npm run feedback:deploy
npm run feedback:mail
```

- 登录只在 Cloudflare 官方页面授权，切勿分享授权链接。部署向导创建独立的 Worker 和 D1，执行迁移并启用定时补发。生成的 `scripts/feedback/.deploy/` 记录目标账号、服务名和数据库 ID，妥善备份，换机后先恢复该目录再执行部署，以免创建第二套服务。
- 初次部署会在 `~/.config/dy-feedback/<服务名>/admin.json` 生成随机管理密钥，只在本机和 Worker Secrets 保存。访问 Worker 首页时用其中的 `FEEDBACK_ADMIN_TOKEN` 登录，按编号查报告。退出时清空页面内存。不要把密钥放在链接、前端配置或截图里。
- 也可直接在已登录的终端运行 `npm run feedback:lookup -- DY-XXXX-XXXX-XXXX`。该命令只查询云端 D1 中对应的报告，不会重新提交或发信。
- 邮件链接以 `/#report=DY-XXXX-XXXX-XXXX` 定位报告，进入收件箱后仍需管理密钥。用户说明原文仅在后台详情和授权查询中返回，不进入邮件或自动日志。先部署兼容的接收端，再更新客户端。旧版 11 字段报告继续按 2 KiB 限制接收，新版增加 `diagnostics.schema = 2`、白名单参数、操作时间线和选填内容，整包上限 8 KiB。D1 沿用原表，无需改写历史记录。
- 邮件向导适用于使用完整邮箱名登录且支持隐式 TLS 465 的 SMTP 服务。QQ 邮箱使用 `smtp.qq.com`。收件人留空表示发给自己。核对 Worker、主机和收件人，输入 `yes`，再输入不回显的邮箱授权码。向导通过标准输入将配置交给 Wrangler，不把授权码写入项目或命令参数。首次配置前收件接口返回 503。变更邮箱后重跑邮件向导即可。
- Windows、macOS 和 Linux 正式包统一使用 `desktop/feedbackEndpoint.mjs` 中的 `https://feedback.kwiverweb.top/v1/feedback`。无需逐版填写环境变量或配置 GitHub Secrets。每个平台打包后校验 ASAR 内的收件地址、界面入口和桌面安全策略。反馈服务独立运行，发版无需重建数据库或再次设置邮箱。
- 先本地运行 `npm run feedback:check` 验证 D1。上线后确认匿名读取返回 401、客户端上传回执和邮件编号一致、管理页能查到详情。同一份报告重试只创建一条。平台接受通知后标记已通知，最终送达需检查实际收件箱。邮件拒收时保留报告并自动补发，重试间隔从 1 分钟逐步增加到 1 小时。定时任务每小时清除超过 30 天的报告。

### 自管 Node.js 接收端（备选）

接收端使用 Node.js 24。在服务器上按仓库相对位置保留 `scripts/feedback/`、`src/services/feedbackSchema.ts`、`src/services/feedbackDiagnosis.ts` 和 `desktop/feedbackEndpoint.mjs`。用专用、可写的持久目录保存 SQLite 文件。只有通过 SMTP 通知时需要额外运行 `npm ci --prefix scripts/feedback --omit=dev --ignore-scripts`。

以下变量只交给服务进程，放在站点根目录之外、仅服务账号可读的环境文件里。不要放入客户端、公告、提交或公开网页。

| 变量 | 用途 |
| --- | --- |
| `FEEDBACK_DATABASE` | SQLite 文件的绝对路径，默认使用工作目录下的 `ops-data/feedback/reports.sqlite` |
| `FEEDBACK_ADMIN_TOKEN` | 管理员访问密钥，用 `openssl rand -hex 32` 单独生成。留空时不开放管理网页及查询接口，本机命令仍可查询 |
| `FEEDBACK_CHANNEL` | 生产环境明确选择 `webhook`、`smtp`、`wecom` 或 `feishu`。本机联调可用 `mac` 或 `console` |
| `FEEDBACK_WEBHOOK_URL` | HTTPS 通知地址。通用 Webhook 以 POST 发送 JSON 字段 `ticket`、`text`，可用 `FEEDBACK_WEBHOOK_TOKEN` 添加 Bearer 认证，对端用编号去重并返回 2xx。企微和飞书使用各自的文本机器人格式 |
| `FEEDBACK_SMTP_HOST`、`FEEDBACK_SMTP_PORT` | 邮件服务器，默认 465 直连 TLS。587 要求 STARTTLS。其它直连 TLS 端口加 `FEEDBACK_SMTP_SECURE=1` |
| `FEEDBACK_SMTP_USER`、`FEEDBACK_SMTP_PASS`、`FEEDBACK_MAIL_FROM`、`FEEDBACK_MAIL_TO` | 邮件登录账号、授权码、发件邮箱和单个收件邮箱 |

在项目根目录运行 `node --env-file=/etc/dy-feedback.env scripts/feedback/server.mjs`，由进程管理器守护，只运行一个实例。默认监听 `127.0.0.1:47860`。服务先保存报告并返回编号，再立即通知，失败自动重试，重启后继续。通知状态代表通知服务已接受，用户是否实际看到需单独核实。

自有镜像站可在 HTTPS 反向代理单独转发下面的路径。只允许 POST、OPTIONS，不要代理收件箱首页或 `/admin/`，不要转发登录态、记录请求内容或缓存回执。示例使用 Nginx，在 `http` 段定义 `limit_req_zone $binary_remote_addr zone=dy_feedback:10m rate=10r/m;`，在站点的 `server` 段添加以下内容。

```nginx
location = /v1/feedback {
    limit_except POST OPTIONS { deny all; }
    limit_req zone=dy_feedback burst=10 nodelay;
    limit_req_status 429;
    client_max_body_size 8k;
    access_log off;
    proxy_cache off;
    proxy_set_header Authorization "";
    proxy_set_header Cookie "";
    proxy_pass http://127.0.0.1:47860;
}
```

仅本机联调时可用 `EXPO_PUBLIC_FEEDBACK_URL=http://127.0.0.1:47860/v1/feedback` 覆盖收件地址。未设置或留空时默认使用正式地址。在线体验版禁用发送。不要把下载加速站点或问卷当成收件地址。

维护者可以用 SSH 转发本机端口访问 `http://127.0.0.1:47860/`，登录后按反馈编号检索。也可以在接收机执行 `node --env-file=/etc/dy-feedback.env scripts/feedback/server.mjs lookup DY-XXXX-XXXX-XXXX`。上线验收应核对客户端回执、数据库详情及实际通知三处编号相同，重试同一报告只入库一次，未认证查询无法读到详情。

### 远端 Windows + Cloudflare Tunnel + SMTP

**准备邮箱。** 用一个支持 SMTP 的邮箱发信，自己的日常邮箱收信。可以先用同一个邮箱。以 QQ 邮箱为例，在 [QQ 邮箱](https://mail.qq.com/) 网页设置中找到 POP3/IMAP/SMTP 服务，开启 IMAP/SMTP，按提示完成验证后生成授权码。不要把授权码、隧道令牌或管理员密钥发给别人。

**先试邮件。** 把 Windows x64 便携包完整解压到 `C:\ProgramData\DouyinFeedback\app` 或用户有权限的固定目录。包内已包含 Node.js 和发信库，不用安装开发环境。双击根目录的 `Feedback.cmd`，每次打开选择一个操作。

1. 选 `1` 配置。依次填完整发件邮箱、收件邮箱（回车表示自己）、SMTP 地址（QQ 邮箱默认 `smtp.qq.com`）、端口（默认 465，需要 STARTTLS 则填 587）和 SMTP 授权码。输入授权码时屏幕不回显。保存时不发送邮件。
2. 再打开选 `2`。核对收件人，输入 `YES`，只发一封测试邮件。收到后再继续。SMTP 接受邮件不代表已经进入收件箱，也检查垃圾邮件。
3. 选 `3` 启动服务，测试期间保持窗口打开。不需要在 Windows 防火墙或路由器上开放 47860。远程桌面可以断开，注销用户、休眠或关机会中断这个前台测试进程。
4. 另开菜单选 `4`，输入用户提供的完整编号查询。选 `5` 可查看本机管理入口和管理密钥，在 Windows 本机访问 [收件箱](http://127.0.0.1:47860/)。不要转发管理密钥或截图。

向导把 SMTP 配置和管理密钥用 Windows 当前用户的数据保护机制加密，保存在 `%LOCALAPPDATA%\DouyinFeedback\settings.dpapi`。同一目录下的 `reports.sqlite` 是报告库。设置只能由同一机器上的同一用户解密。更新程序时保留该目录，换用户或机器需要重新配置。重新配置会更换管理密钥，重启服务后生效。手动部署的 `server.env` 是独立方案，勿与向导方式混用。

**固定公网地址。** 正式使用需要一个由你控制、已接入 Cloudflare 的域名。可以使用已有域名的子域名，或在 [Cloudflare Registrar](https://developers.cloudflare.com/registrar/get-started/register-domain/) 注册域名。没有域名时可以先完成本机收发测试。不要把临时隧道地址写进发布版。

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，进入 Networking → Tunnels → Create Tunnel，取名 `dy-feedback`，选择 Windows x64。在远端 Windows 管理员终端执行面板给出的安装命令，等状态变为 Healthy。安装命令含令牌，不要分享。已有其它隧道服务时先核对归属，勿覆盖或卸载。
2. 打开该隧道的 Routes → Add route → Published application。子域名填 `feedback`，选择自己的域名，路径正则填 `^/v1/feedback$`，源站类型选 HTTP，地址填 `127.0.0.1:47860`。不发布整个站点，不开放管理接口，不给应用的 POST 和 OPTIONS 加网页交互验证。只给此路径设定合理限流，禁用缓存和正文日志。
3. 若自行维护本地隧道配置，参考 `scripts\feedback\cloudflared.windows.example.yml` 替换域名、UUID、专用凭据路径，按 [Windows 服务文档](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/as-a-service/windows/) 配置。控制台管理的隧道不需要此文件。

**长期运行。** Cloudflare 服务与收件进程是两项独立服务。先退出手动测试进程，再由该 Windows 账号托管收件进程。可在任务计划程序中创建“计算机启动时”的任务，选择“不管用户是否登录都要运行”，使用配置邮箱时的账号，允许失败后重启，关闭运行时长限制。请勿使用 SYSTEM 运行收件进程，否则不能解密该用户的授权码。假设解压位置为上述目录，填写以下三项。

- 程序为 `C:\ProgramData\DouyinFeedback\app\runtime\node.exe`
- 参数为 `"C:\ProgramData\DouyinFeedback\app\scripts\feedback\windows.mjs" --serve`
- 起始位置为 `C:\ProgramData\DouyinFeedback\app`

**上线验收。** 确认公网 `/`、`/inbox.js` 和 `/admin/reports` 返回 404，正常用户可向正式地址发起预检和提交。独立部署需要修改客户端的公开地址并同步检查发版校验。重新构建客户端，制造一次测试故障，确认客户端、邮件和后台三处编号一致。断开远程桌面并在计划内重启后复测。

## 公告与反馈问卷

`docs/notice.json` 随 GitHub Pages 发布，改完合并进 `main` 几分钟后生效，不用发版。桌面版每次启动读一次，读不到就不显示；下载页的「交流与反馈」也读它。

```json
{
  "feedbackUrl": "https://问卷地址",
  "notices": [
    { "id": "2026-11-mac-sync", "text": "Mac 上读取聊天会卡住，1.38.0 已修复，请更新。", "url": "https://zhangyukwiver.github.io/DouyinDataReview/changelog.html#v1.38.0", "fixedIn": "1.38.0" }
  ]
}
```

- `feedbackUrl`：设置 → 关于和下载页的「填写问卷」按钮，空着就不显示。只认 https 链接。
- `notices`：工作台顶上一次挂一条，用户点「知道了」后这条编号不再出现，所以改了内容要换一个新的 `id`。`url` 可选；写了 `fixedIn` 的条目，用户的版本到了那一版就不再显示。
