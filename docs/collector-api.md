# 多平台与采集器接口

给开发者看的补充说明。B 站、快手与小黑盒均通过「设置 → 平台」按需下载并添加对应的平台包。

## 多平台内容、会话与账号

各平台分别记住当前账号。退出登录后仍可在内容库查看本地资料，删除本地资料前可预览受影响的内容和专题数。专题和手动保存的资料另存于采集器数据目录的 `content-library-meta.json`，平台快照可用于重建 `content-library.json` 索引。

- **B 站**：在「账号与采集」扫码登录后，采集器按账号将 `bilibili.com` Cookie 持久化保存在本地账号目录的 `session.json` 中（仅本机可读，不上传）；后续同步和在线浏览直接复用会话发请求，无需每次启动浏览器。支持勾选同步列表（`history` 观看历史、`favorites` 收藏夹）、增量/全量同步与随时停止；并支持在线历史、近期点赞、关注直播、推荐、搜索、榜单、私信与创作者中心。
- **快手**：支持扫码登录或导入 Cookie，独立保存各账号会话与快照。支持勾选同步列表（`likes` 喜欢、`favorites` 收藏；快手网页版无观看历史接口）、增量/全量同步与随时停止；并支持首页推荐、搜索、直播、创作者中心与作品下载。
- **小黑盒**：在「账号与采集」扫码登录，一次登录一个账号。支持勾选同步列表（`history` 浏览历史、`favorites` 收藏）、增量/全量同步与随时停止。小黑盒不提供收藏时间，收藏列表显示帖子发布时间。
- **多平台汇总统计**：已同步的抖音、B 站、快手本地快照由工作台前端纯本地聚合为「多平台总览看板」与「多平台年度报告（画布）」，不经过外部 AI；「内容年志」和「海报」保持为抖音单平台独有；小黑盒不参与多平台报告合计。

## B 站采集器接口

以下路径以 `/v1/bilibili` 为前缀，仅接受本机配对令牌，沿用工作台中登录的 B 站账号。除特别说明外使用 `POST` 和 JSON 请求体；传 `accountId` 指定账号，读取时省略则使用当前账号。成功返回 `{ "accountId": "…", "data": … }` 或任务状态，平台 ID 和游标可用十进制字符串传入。

| 路径 | 主要参数与用途 |
| --- | --- |
| `GET /v1/bilibili` | 获取当前或指定账号的本地快照与同步任务状态。 |
| `/sync`、`/cancel` | `POST /v1/bilibili/sync` 发起同步，支持 `lists`（`history`、`favorites`）与 `full`（`true` 全量 / `false` 增量）；`POST /v1/bilibili/cancel` 停止当前同步任务。 |
| `/feed`、`/search`、`/hot` | 首页推荐传 `cursor`、`pageSize`。搜索传 `keyword`、`type`（`video`、`bili_user`、`live_room`）、`page`。榜单传 `kind`（`search`、`popular`、`ranking`）。 |
| `/profile` | 传 `mid`、`page`、`pageSize`，读取 UP 主资料和投稿。 |
| `/comments`、`/comment-replies` | 传 `bvid`、`page`、`pageSize`。评论可传 `sort`（`hot`、`time`），楼中楼须传 `root`。 |
| `/playback`、`/subtitles` | 传 `bvid` 和详情返回的分 P `cid`，读取视频流信息和可用字幕轨道。播放可传 `quality`，字幕可传轨道的 `language` 取带时间戳的文本。 |
| `/live/playback`、`/live/following` | 前者传 `roomId` 取直播流，后者传 `page`、`pageSize` 读取关注的直播间。 |
| `/history/read`、`/likes/recent` | 历史读取支持 `kind`（`all`、`archive`、`live`、`article`）、`max`、`viewAt`、`pageSize`。点赞接口读取当前账号的近期点赞视频。 |
| `/creator/data` | 传 `panel`（`overview`、`audience`、`fans`、`trend`、`videos`、`video`）。趋势可传 `metric`（默认 `play`），稿件表支持分页，单稿数据传 `bvid`。 |
| `/dm/sessions`、`/dm/messages` | 读取私信会话和历史。消息需要对方 `uid`，两者都支持 `before`，分别传时间游标或消息序号。 |
| `/interact` | 必须指定已登录的 `accountId`。`like` 传 `bvid`、`enabled`，`follow` 传 `mid`、`enabled`，`comment` 传 `bvid`、`text` 及可选的 `root`、`parent`，`message` 传 `uid`、`text`。每次请求执行一次明确指定的操作。 |

线上历史读取可用响应的 `cursor` 继续翻页，和本地快照同步是两个独立操作。

## 快手与小黑盒同步接口

以下路径仅接受本机配对令牌，需先在「设置 → 平台」安装对应按需平台包：

| 路径 | 主要参数与用途 |
| --- | --- |
| `GET /v1/kuaishou/sync` | 查询指定或当前快手账号的后台同步任务进度。 |
| `POST /v1/kuaishou/sync` | 发起快手同步，支持 `accountId`、`lists`（`likes`、`favorites`）、`full`（增量 / 全量）与 `async: true`（后台异步采集）。 |
| `POST /v1/kuaishou/sync/cancel` | 停止当前快手同步任务（登录任务通过 `POST /v1/kuaishou/cancel` 取消）。 |
| `POST /v1/heybox/login`、`POST /v1/heybox/sync` | 发起小黑盒扫码登录或同步，同步支持 `lists`（`history`、`favorites`）与 `full`（增量 / 全量）。 |
| `POST /v1/heybox/cancel` | 停止当前小黑盒登录或同步任务。 |
