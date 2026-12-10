## v1.54.0 WorkBuddy 桌面端连接兼容性优化与刷视频音量滑条

- 「设置 → AI」中的 WorkBuddy 检测改为优先探测运行中的桌面端本机通道，并支持多候选配置目录与无内置 CLI 的新版安装包。自定义安装目录、Windows 环境变量大小写差异、Squirrel 目录、注册表卸载项 / MuiCache、macOS Spotlight 与 Linux 桌面入口均可正常识别；同时加固本机通道的 BOM、权限与命名管道校验，中途断开时自动刷新状态。
- 刷视频播放器音量控制新增可拖动滑条，支持记住上次音量并在静音/取消静音之间恢复。
- 官网新增「视频解析与本机知识库」与「数据导出与聊天记录备份」专题页面，并同步更新检索索引与站内链接。

验证范围：发布流程检查 Windows、macOS 和 Linux 的类型、测试、构建与安装包内容。

## 安装

**macOS（Apple Silicon）**：下载 `DouyinDataReview-<版本>-arm64.dmg`，把「DouyinDataReview」拖进「应用程序」，已采集的数据不受影响。旧版名为「内容数据工作台」，替换时移除旧应用即可，本地数据目录继续沿用。安装包没有开发者签名，首次打开前要在终端执行一次：

```bash
xattr -cr "/Applications/DouyinDataReview.app"
```

不执行会提示应用已损坏。Mac 版没法在应用里自动安装更新，每个新版本都按这个步骤手动替换。

**Windows**：下载 `DouyinDataReview-Setup-<版本>.exe` 安装。出现 SmartScreen 提示时，点「更多信息」，再点「仍要运行」。之后的新版本可以直接在应用里更新。

**Linux（x64）**：Debian / Ubuntu 系下载 `DouyinDataReview-<版本>-amd64.deb`，运行 `sudo apt install ./DouyinDataReview-<版本>-amd64.deb`。其他发行版下载 `DouyinDataReview-<版本>-x86_64.AppImage`，`chmod +x` 后直接运行，打不开时先装 libfuse2。应用里提示有新版本后，回下载页重新下载安装。
