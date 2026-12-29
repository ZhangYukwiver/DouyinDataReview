## v1.58.2 修复 B 站收藏夹同步失败

- 修复 B 站收藏夹里有失效或隐藏的视频时，整次同步失败的问题。现在其他收藏夹和观看历史会照常保存。
- 同步完成后，会提示收藏夹里有几条 B 站没有返回详情。B 站页面现在也会显示同步结果。
- B 站没有返回完整内容的收藏夹，会保留这台电脑上原有的记录。你在 B 站取消收藏的视频，可能要等这个收藏夹能完整读取后才会从本机移除。

发布流程在 Windows、macOS 和 Linux 上运行类型检查、测试、构建和安装包校验。

## 安装

**macOS（Apple Silicon）**：下载 `DouyinDataReview-<版本>-arm64.dmg`，把「DouyinDataReview」拖进「应用程序」，已采集的数据不受影响。旧版名为「内容数据工作台」，替换时移除旧应用即可，本地数据目录继续沿用。安装包没有开发者签名，首次打开前要在终端执行一次：

```bash
xattr -cr "/Applications/DouyinDataReview.app"
```

不执行会提示应用已损坏。Mac 版没法在应用里自动安装更新，每个新版本都按这个步骤手动替换。

**Windows**：下载 `DouyinDataReview-Setup-<版本>.exe` 安装。出现 SmartScreen 提示时，点「更多信息」，再点「仍要运行」。之后的新版本可以直接在应用里更新。

**Linux（x64）**：Debian / Ubuntu 系下载 `DouyinDataReview-<版本>-amd64.deb`，运行 `sudo apt install ./DouyinDataReview-<版本>-amd64.deb`。其他发行版下载 `DouyinDataReview-<版本>-x86_64.AppImage`，`chmod +x` 后直接运行，打不开时先装 libfuse2。应用里提示有新版本后，回下载页重新下载安装。
