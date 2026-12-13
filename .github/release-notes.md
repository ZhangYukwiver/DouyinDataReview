## v1.55.0 内容库翻页、搜索与报告生成提速

- 在内容库里连续翻页、搜索标题和笔记更快。针对单个作品提问时，直接读取该作品的资料，省去全库扫描。
- 加快观看历史刷新和合并。反复看过同一个作品时，缺少时间的记录只会在能确定是哪次观看时才补入。
- 打开首页、生成报告时减少重复统计，尤其是大量作品集中在同一个话题时。修复了记录过多时看板和年志可能无法生成的问题。
- 浏览「内容年志」和「野兽海报」时，滚轮和触控板滚动更顺畅。翻到章节交界处，页面会等滚动停下后再对齐。
- 使用 WorkBuddy 本机通道时，长回复更少触发传输上限。遇到超限提示后，可以缩短输入直接重试，无需重新连接。

验证范围：发布流程检查 Windows、macOS 和 Linux 的类型、测试、构建与安装包内容。

## 安装

**macOS（Apple Silicon）**：下载 `DouyinDataReview-<版本>-arm64.dmg`，把「DouyinDataReview」拖进「应用程序」，已采集的数据不受影响。旧版名为「内容数据工作台」，替换时移除旧应用即可，本地数据目录继续沿用。安装包没有开发者签名，首次打开前要在终端执行一次：

```bash
xattr -cr "/Applications/DouyinDataReview.app"
```

不执行会提示应用已损坏。Mac 版没法在应用里自动安装更新，每个新版本都按这个步骤手动替换。

**Windows**：下载 `DouyinDataReview-Setup-<版本>.exe` 安装。出现 SmartScreen 提示时，点「更多信息」，再点「仍要运行」。之后的新版本可以直接在应用里更新。

**Linux（x64）**：Debian / Ubuntu 系下载 `DouyinDataReview-<版本>-amd64.deb`，运行 `sudo apt install ./DouyinDataReview-<版本>-amd64.deb`。其他发行版下载 `DouyinDataReview-<版本>-x86_64.AppImage`，`chmod +x` 后直接运行，打不开时先装 libfuse2。应用里提示有新版本后，回下载页重新下载安装。
