# 多平台与采集器接口

给开发者看的补充说明。B 站、快手、小黑盒和小红书都要先在「设置 → 平台」下载添加。

## 多平台内容和账号

各平台分别记住当前账号。退出登录后仍可在内容库查看本地资料，删除本地资料前可预览受影响的内容和专题数。专题和手动保存的资料另存于采集器数据目录的 `content-library-meta.json`，平台快照可用于重建 `content-library.json` 索引。

在「账号与采集」登录 B 站后，可同步本人创建的收藏夹和视频观看历史。点击收藏夹名称可查看其中的视频，视频详情可查看简介、分 P、打开原视频及加入本地专题。平台视频失效时仍可查到已保存的标题和出处。B 站独立保存各个账号的登录资料和快照。

登录后还可在 B 站内容库查看在线历史、近期点赞和关注直播。视频详情提供播放、字幕和评论。刷视频展示账号的首页推荐，探索可搜索作品、UP 主和直播间，也可查看热门榜单。聊天和创作者中心读取当前操作账号的数据。

在「账号与采集」扫码登录小黑盒后，可读取浏览历史和收藏，一次登录一个账号。小黑盒不提供收藏时间，收藏只显示帖子的发布时间。

## B 站采集器接口

以下路径以 `/v1/bilibili` 为前缀，使用 `POST` 和 JSON 请求体。仅接受本机配对令牌，沿用工作台中登录的 B 站账号。传 `accountId` 指定账号，读取时省略则使用当前账号。成功返回 `{ "accountId": "…", "data": … }`，其中 `data` 保留平台字段。平台 ID 和游标可用十进制字符串传入。

| 路径 | 主要参数与用途 |
| --- | --- |
| `/feed`、`/search`、`/hot` | 首页推荐传 `cursor`、`pageSize`。搜索传 `keyword`、`type`（`video`、`bili_user`、`live_room`）、`page`。榜单传 `kind`（`search`、`popular`、`ranking`）。 |
| `/profile` | 传 `mid`、`page`、`pageSize`，读取 UP 主资料和投稿。 |
| `/comments`、`/comment-replies` | 传 `bvid`、`page`、`pageSize`。评论可传 `sort`（`hot`、`time`），楼中楼须传 `root`。 |
| `/playback`、`/subtitles` | 传 `bvid` 和详情返回的分 P `cid`，读取视频流信息和可用字幕轨道。播放可传 `quality`，字幕可传轨道的 `language` 取带时间戳的文本。 |
| `/live/playback`、`/live/following` | 前者传 `roomId` 取直播流，后者传 `page`、`pageSize` 读取关注的直播间。 |
| `/history/read`、`/likes/recent` | 历史读取支持 `kind`（`all`、`archive`、`live`、`article`）、`max`、`viewAt`、`pageSize`。点赞接口读取当前账号的近期点赞视频。 |
| `/creator/data` | 传 `panel`（`overview`、`audience`、`fans`、`trend`、`videos`、`video`）。趋势可传 `metric`（默认 `play`），稿件表支持分页，单稿数据传 `bvid`。 |
| `/dm/sessions`、`/dm/messages` | 读取私信会话和历史。消息需要对方 `uid`，两者都支持 `before`，分别传时间游标或消息序号。 |
| `/interact` | 必须指定已登录的 `accountId`。`like` 传 `bvid`、`enabled`，`follow` 传 `mid`、`enabled`，`comment` 传 `bvid`、`text` 及可选的 `root`、`parent`，`message` 传 `uid`、`text`。每次请求执行一次明确指定的操作。 |

`GET /v1/bilibili` 仍可获取本地快照和同步状态。线上历史读取可用响应的 `cursor` 继续翻页，和本地快照同步是两个独立操作。

## 小红书收藏和点赞导出

已保存的小红书笔记仍可在内容库和专题里查看。要使用以下采集接口，在「设置 → 平台」下载小红书采集接口包。本机需要安装 Chrome（Windows 也可用 Edge）。登录状态和导出数据按账号保存在本机。

也可以直接调接口（只接受本机请求，沿用工作台的 Bearer 配对令牌：本机 `GET /v1/pairing-code` 取配对码，再以 `{"code":"配对码"}` 请求 `POST /v1/pair` 拿 `token`）：

```sh
curl -X POST http://127.0.0.1:4765/v1/xiaohongshu/export \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"lists":["favorites","likes"]}'
```

| 接口 | 作用 |
|---|---|
| `POST /v1/xiaohongshu/export` | 开始导出，`lists` 可只传 `favorites`（收藏）或 `likes`（点赞），省略时两类都导；没登录会先等扫码 |
| `POST /v1/xiaohongshu/login` | 只扫码登录 |
| `GET /v1/xiaohongshu` | 任务进度（`job.state`：starting / login / reading / done / failed / cancelled；等扫码时 `job.qr` 是二维码图片）和上次登录的账号 |
| `GET /v1/xiaohongshu/latest` | 看板数据：每类最近一次导出的笔记 |
| `POST /v1/xiaohongshu/cancel`、`POST /v1/xiaohongshu/logout` | 取消当前任务、退出登录 |

采集器通过本人主页读取网页接口 `GET /api/sns/web/v2/note/collect/page`（收藏）和 `GET /api/sns/web/v1/note/like/page`（点赞），再逐篇打开笔记读正文。导出完成后 `job.file` 是本机 JSON 文件的绝对路径，`lists.favorites.notes` 和 `lists.likes.notes` 包含笔记 ID、标题、作者、类型、封面、链接、赞数和正文；详情页读不到时 `body` 为 `null`，列表翻页失败会让任务失败。导出文件位于采集器数据目录下的 `xiaohongshu/`。

## 小红书内容读取

以下接口和导出共用配对令牌和小红书登录（先扫码登录过），均为 `POST`、JSON 请求体，读完直接返回结果。每次读取在后台开一次无头浏览器，通常 5–12 秒。

| 路径 | 请求体 | 返回数据 |
|---|---|---|
| `/v1/xiaohongshu/feed` | `{}` | 登录账号首页当前加载的推荐笔记，按页面顺序 |
| `/v1/xiaohongshu/search` | `{"keyword":"阅读笔记"}` | 首批搜索结果 `notes` 和平台的 `has_more` |
| `/v1/xiaohongshu/detail` | `{"url":"笔记网页链接"}` | 笔记 ID、标题、正文、作者、作者主页和赞/收藏/评论数 |
| `/v1/xiaohongshu/comments` | `{"url":"笔记网页链接"}` | 首批一级评论：评论 ID、作者、正文、点赞数、回复数及 `has_more` |
| `/v1/xiaohongshu/profile` | `{}` 或 `{"url":"用户主页链接"}` | 默认读本人主页；指定主页时返回昵称、简介、统计和首批已发布笔记 |

例如先搜索，把 `notes[0].url` 原样传给详情或评论接口，再用详情的 `author_url` 读作者主页。链接用 `www.xiaohongshu.com` 的完整网页地址，保留小红书带的 `xsec_token` 参数。列表只读首批，`has_more` 表示平台还有后续。没登录或登录失效返回 `409 xiaohongshu_login_required`；正在登录或导出时返回 `409 xiaohongshu_busy`；同时发起的多个读取会排队依次执行。
