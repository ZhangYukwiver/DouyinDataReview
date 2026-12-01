## v1.52.0 私信照抖音的样子显示，语音能听能转文字

- 聊天页的消息区改成和抖音网页私信一样：头像、气泡、字号、自己发的蓝底气泡，隔五分钟才插一行时间，同一个人连着发只第一条带头像；分享视频、评论、大表情、图片按抖音的版式显示。
- 语音消息点一下就能听，没听过的有橙点；右键（或长按）选「转文字」，用抖音自己的识别转出文字。以前读到的语音也能听。
- B 站读取改为逐页慢慢读，被限流时自动等一会儿重试，读不下去会写明是没登录、被拦截还是接口出错；B 站推荐视频播放时补上播放、点赞、收藏、分享数。

验证范围：发布流程检查 Windows、macOS 和 Linux 的类型、测试、构建与安装包内容。

## 安装

**macOS（Apple Silicon）**：下载 `DouyinDataReview-<版本>-arm64.dmg`，把「DouyinDataReview」拖进「应用程序」，已采集的数据不受影响。旧版名为「内容数据工作台」，替换时移除旧应用即可，本地数据目录继续沿用。安装包没有开发者签名，首次打开前要在终端执行一次：

```bash
xattr -cr "/Applications/DouyinDataReview.app"
```

不执行会提示应用已损坏。Mac 版没法在应用里自动安装更新，每个新版本都按这个步骤手动替换。

**Windows**：下载 `DouyinDataReview-Setup-<版本>.exe` 安装。出现 SmartScreen 提示时，点「更多信息」，再点「仍要运行」。之后的新版本可以直接在应用里更新。

**Linux（x64）**：Debian / Ubuntu 系下载 `DouyinDataReview-<版本>-amd64.deb`，运行 `sudo apt install ./DouyinDataReview-<版本>-amd64.deb`。其他发行版下载 `DouyinDataReview-<版本>-x86_64.AppImage`，`chmod +x` 后直接运行，打不开时先装 libfuse2。应用里提示有新版本后，回下载页重新下载安装。
