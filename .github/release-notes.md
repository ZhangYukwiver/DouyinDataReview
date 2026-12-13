## v1.55.1 群聊后台采集与本地导出

- 开启聊天接收后，工作台会在后台补采群聊历史，按账号把群消息正文保存在这台电脑上。切换页面不影响采集，重启后可以续读。
- 群聊页可按时间和成员从本地导出 HTML、文本或 JSON，暂停接收后也能导出。首次补采期间只能导出已保存的部分。常规记录备份仅含群聊统计，备份正文请在群聊页单独导出。
- 加快好友历史读取。群成员昵称暂时不可用时，用群内编号区分发言人。聊天图片支持点击放大，加载失败时可重试。
- 修复部分文字消息缺少正文时无法导出 HTML 的问题。导出文件会保留这些消息并标明正文缺失。
- 下载单个视频时，右下角会显示进度，可以直接取消下载。下载完成后显示绿色提示。

发布流程在 Windows、macOS 和 Linux 上运行类型检查、测试、构建和安装包校验。

## 安装

**macOS（Apple Silicon）**：下载 `DouyinDataReview-<版本>-arm64.dmg`，把「DouyinDataReview」拖进「应用程序」，已采集的数据不受影响。旧版名为「内容数据工作台」，替换时移除旧应用即可，本地数据目录继续沿用。安装包没有开发者签名，首次打开前要在终端执行一次：

```bash
xattr -cr "/Applications/DouyinDataReview.app"
```

不执行会提示应用已损坏。Mac 版没法在应用里自动安装更新，每个新版本都按这个步骤手动替换。

**Windows**：下载 `DouyinDataReview-Setup-<版本>.exe` 安装。出现 SmartScreen 提示时，点「更多信息」，再点「仍要运行」。之后的新版本可以直接在应用里更新。

**Linux（x64）**：Debian / Ubuntu 系下载 `DouyinDataReview-<版本>-amd64.deb`，运行 `sudo apt install ./DouyinDataReview-<版本>-amd64.deb`。其他发行版下载 `DouyinDataReview-<版本>-x86_64.AppImage`，`chmod +x` 后直接运行，打不开时先装 libfuse2。应用里提示有新版本后，回下载页重新下载安装。
