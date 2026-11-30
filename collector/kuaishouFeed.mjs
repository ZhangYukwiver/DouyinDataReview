import { readFile } from "node:fs/promises";
import path from "node:path";
import { request as playwrightRequest } from "playwright-core";

// Recommendations can be read as a guest. Only explicit player actions use the
// selected account's session to submit a mutation.

export const KUAISHOU_ORIGIN = "https://www.kuaishou.com";
export const KUAISHOU_GRAPHQL_URL = `${KUAISHOU_ORIGIN}/graphql`;
export const KUAISHOU_FEED_ROUTE_PREFIX = "/v1/kuaishou/player";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const PHOTO_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/u;
const OFFICIAL_HOSTS = ["kuaishou.com", "gifshow.com"];
const MEDIA_HOSTS = ["kwaicdn.com", "kwimgs.com", "yximgs.com", "gifshow.com", "kuaishou.com", "ksapisrv.com", "kwai.net"];

const PHOTO_FRAGMENT = `
fragment photoContent on PhotoEntity {
  __typename
  id
  duration
  caption
  originCaption
  likeCount
  viewCount
  commentCount
  realLikeCount
  coverUrl
  photoUrl
  photoH265Url
  manifest
  manifestH265
  videoResource
  coverUrls { url __typename }
  timestamp
  expTag
  animatedCoverUrl
  videoRatio
  liked
  stereoType
  musicBlocked
}
fragment recoPhotoFragment on recoPhotoEntity {
  __typename
  id
  duration
  caption
  originCaption
  likeCount
  viewCount
  commentCount
  realLikeCount
  coverUrl
  photoUrl
  photoH265Url
  manifest
  manifestH265
  videoResource
  coverUrls { url __typename }
  timestamp
  expTag
  animatedCoverUrl
  videoRatio
  liked
  stereoType
  musicBlocked
}
fragment feedContent on Feed {
  type
  author {
    id
    name
    headerUrl
    headerUrls { url __typename }
    __typename
  }
  photo {
    ...photoContent
    ...recoPhotoFragment
    __typename
  }
  canAddComment
  llsid
  status
  currentPcursor
  tags { type name __typename }
  __typename
}
`;

const QUERIES = {
  feed: `${PHOTO_FRAGMENT}
query brilliantTypeDataQuery($pcursor: String, $hotChannelId: String, $page: String, $webPageArea: String) {
  brilliantTypeData(pcursor: $pcursor, hotChannelId: $hotChannelId, page: $page, webPageArea: $webPageArea) {
    result
    llsid
    expTag
    serverExpTag
    pcursor
    feeds { ...feedContent __typename }
    __typename
  }
}`,
  detail: `
query visionVideoDetail($photoId: String, $type: String, $page: String, $webPageArea: String) {
  visionVideoDetail(photoId: $photoId, type: $type, page: $page, webPageArea: $webPageArea) {
    status
    type
    author { id name following headerUrl __typename }
    photo {
      id
      duration
      caption
      likeCount
      realLikeCount
      coverUrl
      photoUrl
      liked
      timestamp
      expTag
      llsid
      viewCount
      videoRatio
      stereoType
      musicBlocked
      manifest {
        mediaType
        businessType
        version
        adaptationSet {
          id
          duration
          representation {
            id
            defaultSelect
            backupUrl
            codecs
            url
            height
            width
            avgBitrate
            maxBitrate
            m3u8Slice
            qualityType
            qualityLabel
            frameRate
            featureP2sp
            hidden
            disableAdaptive
            __typename
          }
          __typename
        }
        __typename
      }
      manifestH265
      photoH265Url
      croppedPhotoUrl
      croppedPhotoH265Url
      videoResource
      __typename
    }
    tags { type name __typename }
    commentLimit { canAddComment __typename }
    llsid
    danmakuSwitch
    __typename
  }
}`,
  comments: `
query commentListQuery($photoId: String, $pcursor: String) {
  visionCommentList(photoId: $photoId, pcursor: $pcursor) {
    commentCount
    pcursor
    rootComments {
      commentId
      authorId
      authorName
      content
      headurl
      timestamp
      likedCount
      realLikedCount
      liked
      status
      authorLiked
      subCommentCount
      subCommentsPcursor
      subComments {
        commentId
        authorId
        authorName
        content
        headurl
        timestamp
        likedCount
        realLikedCount
        liked
        status
        authorLiked
        replyToUserName
        replyTo
        __typename
      }
      __typename
    }
    __typename
  }
}`,
  replies: `
mutation visionSubCommentList($photoId: String, $rootCommentId: String, $pcursor: String) {
  visionSubCommentList(photoId: $photoId, rootCommentId: $rootCommentId, pcursor: $pcursor) {
    pcursor
    subComments {
      commentId
      authorId
      authorName
      content
      headurl
      timestamp
      likedCount
      realLikedCount
      liked
      status
      authorLiked
      replyToUserName
      replyTo
      __typename
    }
    __typename
  }
}`,
};

class KuaishouFeedError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = "KuaishouFeedError";
    this.code = code;
    this.status = status;
  }
}

function hostAllowed(hostname, suffixes) {
  const host = String(hostname ?? "").toLowerCase().replace(/^\./u, "");
  return suffixes.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

function httpsUrl(value, suffixes = MEDIA_HOSTS) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim().replace(/^http:\/\//iu, "https://"));
    if (url.protocol !== "https:" || url.username || url.password || url.port || !hostAllowed(url.hostname, suffixes)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function numericCount(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  const wan = /^([\d.]+)\s*[w万]$/iu.exec(text);
  if (wan) return Math.round(Number(wan[1]) * 10_000);
  const yi = /^([\d.]+)\s*亿$/iu.exec(text);
  if (yi) return Math.round(Number(yi[1]) * 100_000_000);
  const number = Number(text.replace(/,/gu, ""));
  return Number.isFinite(number) ? number : null;
}

function isoTimestamp(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  const milliseconds = number < 1e12 ? number * 1000 : number;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseMaybeJson(value) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string" || !value.trim()) return null;
  try { return JSON.parse(value); } catch { return null; }
}

function normalizeBackupUrls(value) {
  const values = Array.isArray(value) ? value : [value];
  return values.map(item => httpsUrl(item)).filter(Boolean);
}

function extractMedia(photo) {
  const qualities = [];
  const seen = new Set();
  const add = (item) => {
    const url = httpsUrl(item?.url);
    if (!url || seen.has(url)) return;
    seen.add(url);
    qualities.push({
      key: String(item?.key ?? `q_${qualities.length}`),
      label: String(item?.label ?? "默认"),
      height: Number(item?.height) || 0,
      width: Number(item?.width) || 0,
      bitrate: Number(item?.bitrate) || 0,
      codecs: item?.codecs ? String(item.codecs) : null,
      url,
      backupUrls: normalizeBackupUrls(item?.backupUrls),
    });
  };
  for (const rawManifest of [photo?.manifest, photo?.manifestH265, photo?.videoResource?.h264, photo?.videoResource?.hevc]) {
    const manifest = parseMaybeJson(rawManifest);
    const sets = Array.isArray(manifest?.adaptationSet) ? manifest.adaptationSet : [];
    for (const set of sets) {
      const representations = Array.isArray(set?.representation) ? set.representation : [];
      for (const representation of representations) {
        if (representation?.hidden === true) continue;
        add({
          key: representation.qualityType || representation.id,
          label: representation.qualityLabel || (representation.height ? `${representation.height}P` : "高清"),
          height: representation.height,
          width: representation.width,
          bitrate: representation.avgBitrate || representation.maxBitrate,
          codecs: representation.codecs,
          url: representation.url,
          backupUrls: representation.backupUrl,
        });
      }
    }
  }
  add({ key: "default", label: "默认", url: photo?.photoUrl });
  add({ key: "h265", label: "H265", url: photo?.photoH265Url });
  qualities.sort((left, right) => (right.height - left.height) || (right.bitrate - left.bitrate));
  return { playUrl: qualities[0]?.url ?? null, qualities, images: [] };
}

function normalizeVideo(entry) {
  const photo = entry?.photo ?? entry;
  const author = entry?.author ?? photo?.author ?? {};
  const photoId = String(photo?.id ?? photo?.photoId ?? photo?.photo_id ?? "").trim();
  if (!PHOTO_ID_PATTERN.test(photoId)) return null;
  const media = extractMedia(photo);
  const authorId = author?.id != null
    ? String(author.id)
    : photo?.author_id != null ? String(photo.author_id) : null;
  const authorName = typeof author === "string"
    ? author.trim() || null
    : String(author?.name ?? photo?.author ?? "").trim() || null;
  return {
    photo_id: photoId,
    title: String(photo?.caption ?? photo?.originCaption ?? photo?.title ?? "").trim(),
    author: authorName,
    author_id: authorId,
    author_avatar: httpsUrl(author?.headerUrl ?? author?.headerUrls?.[0]?.url),
    author_url: authorId ? `${KUAISHOU_ORIGIN}/profile/${authorId}` : null,
    cover_url: httpsUrl(photo?.coverUrl) ?? httpsUrl(photo?.coverUrls?.[0]?.url) ?? httpsUrl(photo?.animatedCoverUrl),
    play_url: media.playUrl,
    qualities: media.qualities,
    duration_ms: Number(photo?.duration) > 0 ? Number(photo.duration) : null,
    like_count: numericCount(photo?.realLikeCount ?? photo?.likeCount),
    view_count: numericCount(photo?.viewCount),
    comment_count: numericCount(photo?.commentCount),
    liked: typeof photo?.liked === "boolean" ? photo.liked : null,
    collected: typeof photo?.collected === "boolean" ? photo.collected : null,
    exp_tag: typeof photo?.expTag === "string" ? photo.expTag : "",
    published_at: isoTimestamp(photo?.timestamp),
    is_atlas: media.images.length > 0,
    images: media.images,
    url: `${KUAISHOU_ORIGIN}/short-video/${photoId}`,
  };
}

function normalizeComment(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.commentId ?? raw.comment_id ?? "").trim();
  if (!id) return null;
  return {
    comment_id: id,
    content: String(raw.content ?? "").trim(),
    author: String(raw.authorName ?? raw.author_name ?? "").trim() || null,
    author_id: String(raw.authorId ?? raw.author_id ?? "").trim() || null,
    author_avatar: httpsUrl(raw.headurl ?? raw.headUrl),
    liked_count: numericCount(raw.realLikedCount ?? raw.likedCount) ?? 0,
    create_time: isoTimestamp(raw.timestamp),
    reply_count: Number(raw.subCommentCount ?? 0) || 0,
    has_sub_comments: Number(raw.subCommentCount ?? 0) > 0,
    reply_to: raw.replyTo ? String(raw.replyTo) : null,
    reply_to_name: raw.replyToUserName ? String(raw.replyToUserName) : null,
  };
}

function sessionDirectory(dataDirectory, accountId) {
  const requested = path.resolve(String(dataDirectory));
  const root = path.basename(requested) === "kuaishou" ? requested : path.join(requested, "kuaishou");
  return accountId === "default" ? root : path.join(root, "accounts", accountId);
}

async function sessionFor(dataDirectory, accountId) {
  const file = path.join(sessionDirectory(dataDirectory, accountId), "session.json");
  const stored = await readFile(file, "utf8").then(text => JSON.parse(text)).catch(() => null);
  const cookies = Array.isArray(stored?.cookies)
    ? stored.cookies.filter(cookie => cookie && typeof cookie.name === "string" && typeof cookie.value === "string"
      && hostAllowed(cookie.domain ?? "kuaishou.com", OFFICIAL_HOSTS))
    : [];
  const userAgent = typeof stored?.userAgent === "string" && /^Mozilla\/5\.0 /u.test(stored.userAgent) && !/HeadlessChrome/u.test(stored.userAgent)
    ? stored.userAgent : DEFAULT_USER_AGENT;
  return { cookies, userAgent };
}

async function graphql(dataDirectory, accountId, operationName, variables, query, signal) {
  signal?.throwIfAborted();
  const session = await sessionFor(dataDirectory, accountId);
  const context = await playwrightRequest.newContext({
    storageState: { cookies: session.cookies, origins: [] },
    userAgent: session.userAgent,
  });
  const abort = () => void context.dispose().catch(() => {});
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    const response = await context.fetch(KUAISHOU_GRAPHQL_URL, {
      method: "POST",
      headers: {
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Origin: KUAISHOU_ORIGIN,
        Referer: `${KUAISHOU_ORIGIN}/brilliant`,
        "Content-Type": "application/json",
      },
      data: JSON.stringify({ operationName, variables, query }),
      timeout: 30_000,
      maxRedirects: 0,
      failOnStatusCode: false,
    });
    const text = await response.text();
    if (!response.ok()) throw new KuaishouFeedError("http_error", `快手接口返回 HTTP ${response.status()}。`, 502);
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new KuaishouFeedError("invalid_json", "快手接口未返回有效 JSON。", 502); }
    if (Array.isArray(parsed?.errors) && parsed.errors.length) {
      const message = String(parsed.errors[0]?.message ?? "快手 GraphQL 请求失败");
      if (/login|auth|cookie|token|unauthenticated/iu.test(message)) {
        throw new KuaishouFeedError("kuaishou_login_required", "快手登录已失效，请重新登录。", 401);
      }
      if (/captcha|verify|risk|slide/iu.test(message)) {
        throw new KuaishouFeedError("verification_required", "快手触发安全验证，请在浏览器完成验证后重试。", 409);
      }
      throw new KuaishouFeedError("kuaishou_graphql_error", message, 502);
    }
    if (!parsed?.data || typeof parsed.data !== "object") {
      throw new KuaishouFeedError("schema_changed", "快手响应缺少 data 字段。", 502);
    }
    return parsed.data;
  } finally {
    signal?.removeEventListener("abort", abort);
    await context.dispose().catch(() => {});
  }
}

function nextCursorOf(section, count) {
  const cursor = typeof section?.pcursor === "string" ? section.pcursor : "no_more";
  return cursor && cursor !== "no_more" && count > 0 ? cursor : null;
}

export async function readKuaishouFeed({ dataDirectory, accountId = "default", pcursor = "", hotChannelId = "00" } = {}, { signal } = {}) {
  const data = await graphql(dataDirectory, accountId, "brilliantTypeDataQuery", {
    hotChannelId: /^[\w-]{1,32}$/u.test(String(hotChannelId)) ? String(hotChannelId) : "00",
    page: "brilliant",
    pcursor: typeof pcursor === "string" ? pcursor.slice(0, 200) : "",
  }, QUERIES.feed, signal);
  const section = data?.brilliantTypeData;
  if (!section || !Array.isArray(section.feeds)) throw new KuaishouFeedError("schema_changed", "快手推荐流响应格式异常。", 502);
  const videos = section.feeds.map(normalizeVideo).filter(Boolean);
  return {
    hot_channel_id: String(hotChannelId),
    pcursor: typeof section.pcursor === "string" ? section.pcursor : "no_more",
    has_more: Boolean(nextCursorOf(section, videos.length)),
    videos,
  };
}

function photoIdFrom(value) {
  const text = String(value ?? "").trim();
  if (PHOTO_ID_PATTERN.test(text)) return text;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== "https:" || !hostAllowed(url.hostname, OFFICIAL_HOSTS)) return null;
  const direct = url.pathname.match(/^\/(?:short-video|fw\/photo|photo)\/([A-Za-z0-9_-]{1,80})$/u)?.[1];
  const query = url.searchParams.get("photoId");
  return direct && PHOTO_ID_PATTERN.test(direct) ? direct : query && PHOTO_ID_PATTERN.test(query) ? query : null;
}

export async function readKuaishouDetail({ dataDirectory, accountId = "default", photoId, url } = {}, { signal } = {}) {
  const id = photoIdFrom(photoId ?? url);
  if (!id) throw new KuaishouFeedError("invalid_request", "请输入有效的快手作品 ID 或官方链接。", 400);
  const data = await graphql(dataDirectory, accountId, "visionVideoDetail", { photoId: id, page: "detail" }, QUERIES.detail, signal);
  const detail = data?.visionVideoDetail;
  const video = normalizeVideo(detail);
  if (!video) throw new KuaishouFeedError("video_unavailable", "未能读取该快手作品详情。", 404);
  return {
    ...video,
    can_add_comment: detail?.commentLimit?.canAddComment ?? null,
    danmaku_switch: detail?.danmakuSwitch ?? null,
  };
}

export async function readKuaishouComments({ dataDirectory, accountId = "default", photoId, url, pcursor = "", rootCommentId = null } = {}, { signal } = {}) {
  const id = photoIdFrom(photoId ?? url);
  if (!id) throw new KuaishouFeedError("invalid_request", "请输入有效的快手作品 ID 或官方链接。", 400);
  const cursor = typeof pcursor === "string" ? pcursor.slice(0, 200) : "";
  if (rootCommentId) {
    const data = await graphql(dataDirectory, accountId, "visionSubCommentList", {
      photoId: id,
      rootCommentId: String(rootCommentId).slice(0, 80),
      pcursor: cursor,
    }, QUERIES.replies, signal);
    const section = data?.visionSubCommentList;
    const comments = Array.isArray(section?.subComments) ? section.subComments.map(normalizeComment).filter(Boolean) : [];
    const next = typeof section?.pcursor === "string" ? section.pcursor : "no_more";
    return { photo_id: id, root_comment_id: String(rootCommentId), pcursor: next, has_more: Boolean(nextCursorOf(section, comments.length)), comments };
  }
  const data = await graphql(dataDirectory, accountId, "commentListQuery", { photoId: id, pcursor: cursor }, QUERIES.comments, signal);
  const section = data?.visionCommentList;
  if (!section || !Array.isArray(section.rootComments)) throw new KuaishouFeedError("schema_changed", "快手评论响应格式异常。", 502);
  const comments = section.rootComments.map(normalizeComment).filter(Boolean);
  const next = typeof section.pcursor === "string" ? section.pcursor : "no_more";
  return {
    photo_id: id,
    total_count: numericCount(section.commentCount),
    pcursor: next,
    has_more: Boolean(nextCursorOf(section, comments.length)),
    comments,
  };
}

function routeError(status, error, message) { return { status, body: { error, message } }; }

export function kuaishouPlayerAction(body) {
  const { photoId, authorId, action, desired, replyTo, replyAuthorId } = body;
  if (!PHOTO_ID_PATTERN.test(photoId || "") || !PHOTO_ID_PATTERN.test(authorId || "")) throw new KuaishouFeedError("invalid_request", "缺少快手作品或作者编号。", 400);
  const tag = typeof body.expTag === "string" ? body.expTag.slice(0, 4096) : "";
  if (action === "like" && typeof desired === "boolean")
    return { path: "/rest/v/photo/like", data: { photo_id: photoId, user_id: authorId, exp_tag: tag, cancel: desired ? 0 : 1 } };
  if (action === "collect" && typeof desired === "boolean")
    return { path: "/rest/v/photo/collect", data: { photoId, userId: authorId, collect: desired ? 1 : 2 } };
  const content = typeof body.text === "string" ? body.text.trim() : "";
  if (action !== "comment" || !content || content.length > 1000 || (replyTo && (!PHOTO_ID_PATTERN.test(replyTo) || !PHOTO_ID_PATTERN.test(replyAuthorId || ""))))
    throw new KuaishouFeedError("invalid_request", "快手互动参数无效。", 400);
  return { path: "/rest/v/photo/comment/add", data: { photo_id: photoId, user_id: authorId, content, exp_tag: tag,
    ...(replyTo ? { replyToCommentId: replyTo, reply_to: replyAuthorId } : {}) } };
}

async function submitPlayerAction(dataDirectory, accountId, body, signal) {
  const operation = kuaishouPlayerAction(body);
  const session = await sessionFor(dataDirectory, accountId);
  if (!session.cookies.length) throw new KuaishouFeedError("login_required", "请先登录快手账号。", 401);
  const context = await playwrightRequest.newContext({ storageState: { cookies: session.cookies, origins: [] }, userAgent: session.userAgent });
  const abort = () => void context.dispose().catch(() => {});
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    const response = await context.post(KUAISHOU_ORIGIN + operation.path, { data: operation.data, timeout: 15000, maxRedirects: 0,
      headers: { Origin: KUAISHOU_ORIGIN, Referer: KUAISHOU_ORIGIN + "/short-video/" + body.photoId } });
    const json = await response.json();
    const result = json.data ?? json;
    if (!response.ok() || result.result !== 1) return { outcome: "rejected",
      message: typeof result.error_msg === "string" && result.error_msg || "快手未接受操作，可在原作品查看账号状态。" };
    if (body.action !== "comment") return { outcome: "confirmed", value: body.desired, message: "已更新" };
    const id = String(result.comment_id || "");
    return { outcome: "confirmed", message: "已发送", ...(id ? { comment: { id, text: operation.data.content, name: "我",
      likes: 0, replies: 0, author: null, images: [], publishedAt: isoTimestamp(result.timestamp) } } : {}) };
  } catch (error) {
    signal?.throwIfAborted();
    return { outcome: "unknown", message: "快手未返回确认，请在原作品核实后再操作。" };
  } finally {
    signal?.removeEventListener("abort", abort);
    await context.dispose().catch(() => {});
  }
}

export function createKuaishouFeedRoutes({ dataDirectory, enabled = true, allowActions = true } = {}) {
  if (!dataDirectory) throw new TypeError("dataDirectory is required");
  const isEnabled = context => typeof enabled === "function" ? enabled(context) === true : enabled === true;
  const matches = pathname => [
    `${KUAISHOU_FEED_ROUTE_PREFIX}/feed`,
    `${KUAISHOU_FEED_ROUTE_PREFIX}/detail`,
    `${KUAISHOU_FEED_ROUTE_PREFIX}/comments`,
    `${KUAISHOU_FEED_ROUTE_PREFIX}/interact`,
  ].includes(pathname);

  async function handle({ method = "POST", pathname, body = {}, loopback = true, signal } = {}) {
    if (!matches(pathname)) return null;
    if (loopback === false) return routeError(403, "loopback_only", "快手刷视频仅允许在当前电脑管理。");
    if (!isEnabled({ method, pathname })) return routeError(404, "kuaishou_not_released", "这台采集器已关闭快手接入。");
    if (method !== "POST") return routeError(405, "method_not_allowed", "快手接口只接受 POST 请求。");
    const accountId = String(body?.accountId ?? "default");
    if (!ACCOUNT_ID_PATTERN.test(accountId)) return routeError(400, "invalid_account", "快手账号标识无效。");
    try {
      if (pathname.endsWith("/interact")) {
        if (!allowActions) return routeError(403, "read_only", "本地预览采用只读模式。");
        if (!body.accountId) return routeError(400, "invalid_account", "请指定快手账号。");
        return { status: 200, body: await submitPlayerAction(dataDirectory, accountId, body, signal) };
      }
      if (pathname.endsWith("/feed")) {
        return {
          status: 200,
          body: await readKuaishouFeed({
            pcursor: body?.pcursor,
            hotChannelId: body?.hotChannelId,
            dataDirectory,
            accountId,
          }, { signal }),
        };
      }
      if (pathname.endsWith("/detail")) {
        return {
          status: 200,
          body: await readKuaishouDetail({
            photoId: body?.photoId,
            url: body?.url,
            dataDirectory,
            accountId,
          }, { signal }),
        };
      }
      return {
        status: 200,
        body: await readKuaishouComments({
          photoId: body?.photoId,
          url: body?.url,
          pcursor: body?.pcursor,
          rootCommentId: body?.rootCommentId,
          dataDirectory,
          accountId,
        }, { signal }),
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      return routeError(Number(error?.status) || 502, String(error?.code ?? "kuaishou_failed"), error instanceof Error ? error.message : "快手请求失败，请稍后重试。");
    }
  }

  return { matches, handle };
}

