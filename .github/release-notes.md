## v1.57.0 找回看过的视频、本机转写与聊天媒体导出

- 新增「找回视频」：用标题、字幕、语音逐字稿和画面文字搜看过的抖音视频，可用关键词或大意搜索。搜不全时会补充相近结果，并提示「你是不是要找」。语义模型已下载时会自动使用综合搜索。
- 新增本机离线转写（SenseVoice）和后台视频内容索引，支持暂停、继续和重试失败项，已处理的视频不会重复处理，中断后从未完成的片段继续。
- 好友和群聊可以只导出图片、视频等媒体，图片保存原图（保留 HEIC/HEIF），视频可导出链接或下载文件，多个文件打包为 ZIP。直接发送的私信视频也能下载。
- 单个会话导出 HTML、文本和 JSON 时会先通过抖音转写语音，HTML 中语音气泡下方显示文字。转写失败时保留原消息，并注明原因。
- 修复直播请求签名、MCP 后台连接和窗口焦点问题。

发布流程在 Windows、macOS 和 Linux 上运行类型检查、测试、构建和安装包校验。

## 安装

**macOS（Apple Silicon）**：下载 `DouyinDataReview-<版本>-arm64.dmg`，把「DouyinDataReview」拖进「应用程序」，已采集的数据不受影响。旧版名为「内容数据工作台」，替换时移除旧应用即可，本地数据目录继续沿用。安装包没有开发者签名，首次打开前要在终端执行一次：

```bash
xattr -cr "/Applications/DouyinDataReview.app"
```

不执行会提示应用已损坏。Mac 版没法在应用里自动安装更新，每个新版本都按这个步骤手动替换。

**Windows**：下载 `DouyinDataReview-Setup-<版本>.exe` 安装。出现 SmartScreen 提示时，点「更多信息」，再点「仍要运行」。之后的新版本可以直接在应用里更新。

**Linux（x64）**：Debian / Ubuntu 系下载 `DouyinDataReview-<版本>-amd64.deb`，运行 `sudo apt install ./DouyinDataReview-<版本>-amd64.deb`。其他发行版下载 `DouyinDataReview-<版本>-x86_64.AppImage`，`chmod +x` 后直接运行，打不开时先装 libfuse2。应用里提示有新版本后，回下载页重新下载安装。
