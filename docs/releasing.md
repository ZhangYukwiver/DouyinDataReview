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
