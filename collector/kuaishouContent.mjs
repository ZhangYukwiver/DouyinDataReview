import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  KUAISHOU_ORIGIN,
  KuaishouError,
  applyKuaishouOwnerId,
  assertKuaishouIdentity,
  launchKuaishouHeadlessBrowser,
  parseKuaishouUserTarget,
  resolveKuaishouDirectory,
} from "./kuaishouApi.mjs";
import { renameRetrying } from "./renameRetrying.mjs";

const SNAPSHOT_FILE = "snapshot.json";
const SNAPSHOT_SCHEMA_VERSION = 1;
const SNAPSHOT_SOURCES = ["likes", "favorites", "history", "manual"];

// 快手网页版只有这两类。喜欢有不要签名的 GraphQL 可以直接请求；收藏只有带网页签名的接口，要登录后的页面自己去取。
// 观看历史没有开放：接口 404，GraphQL 里也没有这个字段
const RECORD_LISTS = {
  likes: { label: "喜欢", path: "/rest/v/feed/liked", tab: /^(?:点赞|喜欢)/u },
  favorites: { label: "收藏", path: "/rest/v/collect/list", tab: /^收藏/u },
};
const RECORD_KEYS = Object.keys(RECORD_LISTS);
// 快手回这几个结果码就是登录没了
const LOGIN_LOST_RESULTS = new Set([109, 100001, 401]);

function recordRefusal(result) {
  if (LOGIN_LOST_RESULTS.has(result)) return Object.assign(new KuaishouError("kuaishou_login_required", "快手登录已失效，请重新登录后再采集。"), { sessionExpired: true });
  if (result === 2 || result === 429) return new KuaishouError("rate_limited", "快手限制了读取，请稍后再试。", 429);
  return new KuaishouError("platform_rejected", "快手拒绝了本次读取，请在官方页面检查登录和验证状态。", 403);
}

const httpsUrl = (value) => (typeof value === "string" && /^https?:\/\//iu.test(value.trim())
  ? value.trim().replace(/^http:\/\//iu, "https://")
  : null);

function numericCount(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  const wan = /^([\d.]+)\s*[w万]$/iu.exec(text);
  if (wan) return Math.round(Number(wan[1]) * 10_000);
  const yi = /^([\d.]+)\s*亿$/iu.exec(text);
  if (yi) return Math.round(Number(yi[1]) * 100_000_000);
  const plain = Number(text.replace(/,/gu, ""));
  return Number.isFinite(plain) ? plain : null;
}

function isoTimestamp(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  const ms = number < 1e12 ? number * 1000 : number;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function likeTimestamp(value) {
  if (typeof value === "number" || (typeof value === "string" && /^\d+$/u.test(value))) return isoTimestamp(value);
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/u.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function parseMaybeJson(value) {
  if (!value) return null;
  if (typeof value === "object") return value;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return null; }
  }
  return null;
}

export function extractKuaishouMedia(photo) {
  const qualities = [];
  const seen = new Set();
  const pushQuality = (item) => {
    const url = httpsUrl(item?.url);
    if (!url || seen.has(url)) return;
    seen.add(url);
    qualities.push({
      key: String(item.key || `q_${qualities.length}`),
      label: String(item.label || "默认"),
      height: Number(item.height) || 0,
      width: Number(item.width) || 0,
      bitrate: Number(item.bitrate) || 0,
      codecs: item.codecs ? String(item.codecs) : null,
      url,
      backupUrls: Array.isArray(item.backupUrls) ? item.backupUrls.map(httpsUrl).filter(Boolean) : [],
    });
  };

  for (const rawManifest of [photo?.manifest, photo?.manifestH265, photo?.videoResource?.h264, photo?.videoResource?.hevc]) {
    const manifest = parseMaybeJson(rawManifest);
    const sets = Array.isArray(manifest?.adaptationSet) ? manifest.adaptationSet : [];
    for (const set of sets) {
      const reps = Array.isArray(set?.representation) ? set.representation : [];
      for (const rep of reps) {
        if (rep?.hidden === true) continue;
        pushQuality({
          key: rep.qualityType || rep.id || `${rep.height || 0}p`,
          label: rep.qualityLabel || (rep.height ? `${rep.height}P` : "高清"),
          height: rep.height,
          width: rep.width,
          bitrate: rep.avgBitrate || rep.maxBitrate,
          codecs: rep.codecs,
          url: rep.url,
          backupUrls: rep.backupUrl,
        });
      }
    }
  }
  if (photo?.photoUrl) pushQuality({ key: "default", label: "默认", url: photo.photoUrl });
  if (Array.isArray(photo?.photoUrls)) {
    for (const entry of photo.photoUrls) {
      if (entry?.url) pushQuality({ key: "default", label: "默认", url: entry.url });
    }
  }
  if (photo?.photoH265Url) pushQuality({ key: "h265", label: "H265", url: photo.photoH265Url });
  if (Array.isArray(photo?.photoH265Urls)) {
    for (const entry of photo.photoH265Urls) {
      if (entry?.url) pushQuality({ key: "h265", label: "H265", url: entry.url });
    }
  }
  qualities.sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));

  // 图文作品（Atlas）
  const extParams = parseMaybeJson(photo?.ext_params) ?? parseMaybeJson(photo?.extParams);
  const atlas = extParams?.atlas;
  const cdn = Array.isArray(atlas?.cdn) && atlas.cdn[0] ? String(atlas.cdn[0]).replace(/^https?:\/\//iu, "") : "tx2.a.kwimgs.com";
  const images = Array.isArray(atlas?.list)
    ? atlas.list.map((entry) => {
      const raw = typeof entry === "string" ? entry : entry?.url;
      if (!raw) return null;
      return /^https?:\/\//iu.test(raw) ? httpsUrl(raw) : `https://${cdn}${raw.startsWith("/") ? raw : `/${raw}`}`;
    }).filter(Boolean)
    : [];

  return {
    playUrl: qualities[0]?.url ?? null,
    qualities,
    isAtlas: images.length > 0,
    images,
  };
}

export function normalizeKuaishouVideo(entry) {
  const photo = entry?.photo ?? entry;
  const author = entry?.author ?? photo?.author ?? {};
  const photoId = String(photo?.id ?? photo?.photoId ?? photo?.photo_id ?? "").trim();
  if (!photoId) return null;
  const alreadyNormalized = Boolean(photo?.photo_id && !entry?.photo);
  const media = alreadyNormalized
    ? {
      playUrl: httpsUrl(photo.play_url),
      qualities: Array.isArray(photo.qualities) ? photo.qualities : [],
      isAtlas: Boolean(photo.is_atlas),
      images: Array.isArray(photo.images) ? photo.images.map(httpsUrl).filter(Boolean) : [],
    }
    : extractKuaishouMedia(photo);
  const authorId = author?.id ? String(author.id)
    : photo?.author_id ? String(photo.author_id)
      : photo?.userId ? String(photo.userId) : null;
  const coverUrl = httpsUrl(photo?.coverUrl ?? photo?.cover_url ?? photo?.overrideCoverUrl)
    ?? httpsUrl(photo?.coverUrls?.[0]?.url)
    ?? httpsUrl(photo?.animatedCoverUrl)
    ?? media.images[0]
    ?? null;
  const tags = Array.isArray(entry?.tags)
    ? entry.tags.map((tag) => (typeof tag === "string" ? tag.trim() : String(tag?.name ?? "").trim())).filter(Boolean)
    : [];
  const authorName = typeof author === "string"
    ? author.trim() || null
    : author?.name ? String(author.name).trim()
      : typeof photo?.author === "string" ? photo.author.trim() || null : null;
  return {
    photo_id: photoId,
    title: String(photo?.caption ?? photo?.originCaption ?? photo?.title ?? "").trim(),
    author: authorName,
    author_id: authorId,
    author_avatar: httpsUrl(author?.headerUrl ?? author?.headerUrls?.[0]?.url ?? photo?.author_avatar),
    author_url: authorId ? `${KUAISHOU_ORIGIN}/profile/${authorId}` : null,
    cover_url: coverUrl,
    play_url: media.playUrl,
    qualities: media.qualities,
    duration_ms: Number(photo?.duration ?? photo?.duration_ms) > 0 ? Number(photo?.duration ?? photo?.duration_ms) : null,
    like_count: numericCount(photo?.realLikeCount ?? photo?.likeCount ?? photo?.like_count),
    like_count_text: photo?.likeCount != null ? String(photo.likeCount) : (photo?.like_count_text ?? null),
    view_count: numericCount(photo?.viewCount ?? photo?.view_count),
    view_count_text: photo?.viewCount != null ? String(photo.viewCount) : (photo?.view_count_text ?? null),
    comment_count: numericCount(photo?.commentCount ?? photo?.comment_count),
    liked: typeof photo?.liked === "boolean" ? photo.liked : null,
    likedAt: likeTimestamp(entry?.likedAt ?? entry?.likeTime ?? photo?.likedAt ?? photo?.likeTime),
    published_at: photo?.published_at ?? isoTimestamp(photo?.timestamp),
    tags,
    is_atlas: media.isAtlas,
    images: media.images,
    url: httpsUrl(photo?.url) ?? `${KUAISHOU_ORIGIN}/short-video/${photoId}`,
  };
}

export function normalizeKuaishouComment(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.comment_id ?? raw.commentId ?? "").trim();
  if (!id) return null;
  const subList = Array.isArray(raw.subComments) ? raw.subComments.map(normalizeKuaishouComment).filter(Boolean) : [];
  return {
    comment_id: id,
    content: String(raw.content ?? "").trim(),
    author: String(raw.author_name ?? raw.authorName ?? "").trim() || null,
    author_id: String(raw.author_id ?? raw.authorId ?? "").trim() || null,
    author_avatar: httpsUrl(raw.headurl ?? raw.headUrl),
    liked_count: numericCount(raw.realLikedCount ?? raw.likedCount ?? raw.liked_count) ?? 0,
    create_time: isoTimestamp(raw.timestamp),
    reply_count: Number(raw.subCommentCount ?? raw.sub_comment_count ?? subList.length) || 0,
    has_sub_comments: Boolean(raw.hasSubComments) || Number(raw.subCommentCount ?? 0) > 0,
    reply_to: raw.replyTo ? String(raw.replyTo) : null,
    reply_to_name: raw.replyToUserName ? String(raw.replyToUserName) : null,
    sub_comments: subList,
  };
}

export function normalizeKuaishouProfile(userProfile, fallbackUserId = null) {
  const profile = userProfile?.profile ?? {};
  const counts = userProfile?.ownerCount ?? {};
  const userId = String(profile.user_id ?? fallbackUserId ?? "").trim();
  if (!userId) return null;
  return {
    user_id: userId,
    nickname: String(profile.user_name ?? "").trim(),
    avatar: httpsUrl(profile.headurl),
    background: httpsUrl(profile.user_profile_bg_url),
    bio: String(profile.user_text ?? "").trim(),
    gender: profile.gender ? String(profile.gender) : null,
    followers: numericCount(counts.fan),
    followers_text: counts.fan != null ? String(counts.fan) : null,
    following: numericCount(counts.follow),
    works: numericCount(counts.photo_public ?? counts.photo),
    is_following: typeof userProfile?.isFollowing === "boolean" ? userProfile.isFollowing : null,
    url: `${KUAISHOU_ORIGIN}/profile/${userId}`,
  };
}

function hasMoreCursor(pcursor, itemsLength) {
  if (!pcursor || pcursor === "no_more") return false;
  return itemsLength > 0;
}

export async function readKuaishouFeed(api, options = {}, { signal } = {}) {
  const hotChannelId = typeof options.hotChannelId === "string" && /^[\w-]{1,32}$/u.test(options.hotChannelId)
    ? options.hotChannelId : "00";
  const pcursor = typeof options.pcursor === "string" ? options.pcursor.slice(0, 200) : "";
  const data = await api.graphql("brilliantTypeDataQuery", {
    hotChannelId,
    page: "brilliant",
    pcursor,
  }, { referer: `${KUAISHOU_ORIGIN}/brilliant`, signal });
  const section = data?.brilliantTypeData;
  if (!section || !Array.isArray(section.feeds)) {
    throw new KuaishouError("schema_changed", "快手推荐流响应格式异常。", 502);
  }
  const videos = section.feeds.map(normalizeKuaishouVideo).filter(Boolean);
  const nextCursor = typeof section.pcursor === "string" ? section.pcursor : "no_more";
  return {
    hot_channel_id: hotChannelId,
    pcursor: nextCursor,
    has_more: hasMoreCursor(nextCursor, videos.length),
    videos,
  };
}

export async function searchKuaishou(api, options = {}, { signal } = {}) {
  const keyword = typeof options.keyword === "string" ? options.keyword.trim() : "";
  if (!keyword || keyword.length > 100) {
    throw new KuaishouError("invalid_request", "请输入 1–100 字的搜索关键词 keyword。", 400);
  }
  const pcursor = typeof options.pcursor === "string" ? options.pcursor.slice(0, 200) : "";
  const searchSessionId = typeof options.searchSessionId === "string" ? options.searchSessionId.slice(0, 200) : "";

  let section;
  if (api.signer) {
    try {
      section = await api.restV2("/rest/v/search/feed", {
        keyword,
        pcursor: pcursor || "1",
        page: "search",
        searchSessionId,
      }, { referer: `${KUAISHOU_ORIGIN}/search/video?searchKey=${encodeURIComponent(keyword)}`, signal, sign: true });
    } catch (error) {
      if (!["signature_required", "platform_rejected"].includes(error?.code)) throw error;
    }
  }
  if (!section) {
    const data = await api.graphql("visionSearchPhoto", {
      keyword,
      pcursor,
      page: "search",
      searchSessionId,
    }, { referer: `${KUAISHOU_ORIGIN}/search/video?searchKey=${encodeURIComponent(keyword)}`, signal });
    section = data?.visionSearchPhoto;
  }
  if (section && Number(section.result) === 50 && api.usesDefaultRequestFactory) {
    const browserResult = await searchKuaishouViaBrowser(api, { keyword, signal }).catch(() => null);
    if (browserResult) return browserResult;
  }
  if (!section || !Array.isArray(section.feeds)) {
    throw new KuaishouError("schema_changed", "快手搜索响应缺少视频列表。", 502);
  }
  const videos = section.feeds.map(normalizeKuaishouVideo).filter(Boolean);
  const nextCursor = typeof section.pcursor === "string" ? section.pcursor : "no_more";
  return {
    keyword,
    pcursor: nextCursor,
    search_session_id: section.searchSessionId ?? searchSessionId ?? "",
    has_more: hasMoreCursor(nextCursor, videos.length),
    videos,
  };
}

export async function readKuaishouDetail(api, options = {}, { signal } = {}) {
  const target = await api.resolveVideoId(options.url ?? options.photoId, { signal });
  const data = await api.graphql("visionVideoDetail", {
    photoId: target.photoId,
    page: "detail",
  }, { referer: target.url, signal });
  const detail = data?.visionVideoDetail;
  const video = normalizeKuaishouVideo(detail);
  if (!video) {
    throw new KuaishouError("video_unavailable", "未能读取该快手作品详情，作品可能已删除或不可见。", 404);
  }
  return {
    ...video,
    can_add_comment: detail?.commentLimit?.canAddComment ?? null,
    danmaku_switch: detail?.danmakuSwitch ?? null,
  };
}

export async function readKuaishouComments(api, options = {}, { signal } = {}) {
  const target = await api.resolveVideoId(options.url ?? options.photoId, { signal });
  const pcursor = typeof options.pcursor === "string" ? options.pcursor.slice(0, 200) : "";
  const rootCommentId = options.rootCommentId != null && String(options.rootCommentId).trim()
    ? String(options.rootCommentId).trim() : null;

  if (rootCommentId) {
    try {
      const numericRoot = /^\d+$/u.test(rootCommentId) ? Number(rootCommentId) : rootCommentId;
      const result = await api.restV2("/rest/v/photo/comment/sublist", {
        photoId: target.photoId,
        rootCommentId: numericRoot,
        pcursor,
      }, { referer: target.url, signal });
      const rawList = Array.isArray(result.subCommentsV2) ? result.subCommentsV2 : [];
      const nextCursor = typeof result.pcursorV2 === "string" ? result.pcursorV2 : "no_more";
      return {
        photo_id: target.photoId,
        root_comment_id: rootCommentId,
        pcursor: nextCursor,
        has_more: hasMoreCursor(nextCursor, rawList.length),
        comments: rawList.map(normalizeKuaishouComment).filter(Boolean),
      };
    } catch (error) {
      if (["kuaishou_login_required", "rate_limited"].includes(error?.code)) throw error;
    }
    const data = await api.graphql("visionSubCommentList", {
      photoId: target.photoId,
      rootCommentId,
      pcursor,
    }, { referer: target.url, signal });
    const section = data?.visionSubCommentList;
    const rawList = Array.isArray(section?.subComments) ? section.subComments : [];
    const nextCursor = typeof section?.pcursor === "string" ? section.pcursor : "no_more";
    return {
      photo_id: target.photoId,
      root_comment_id: rootCommentId,
      pcursor: nextCursor,
      has_more: hasMoreCursor(nextCursor, rawList.length),
      comments: rawList.map(normalizeKuaishouComment).filter(Boolean),
    };
  }

  try {
    const result = await api.restV2("/rest/v/photo/comment/list", {
      photoId: target.photoId,
      pcursor,
    }, { referer: target.url, signal });
    const rawList = Array.isArray(result.rootCommentsV2) ? result.rootCommentsV2 : [];
    const nextCursor = typeof result.pcursorV2 === "string" ? result.pcursorV2 : "no_more";
    return {
      photo_id: target.photoId,
      total_count: numericCount(result.commentCountV2 ?? result.commentCount),
      pcursor: nextCursor,
      has_more: hasMoreCursor(nextCursor, rawList.length),
      comments: rawList.map(normalizeKuaishouComment).filter(Boolean),
    };
  } catch (error) {
    if (["kuaishou_login_required", "rate_limited"].includes(error?.code)) throw error;
  }

  const data = await api.graphql("commentListQuery", {
    photoId: target.photoId,
    pcursor,
  }, { referer: target.url, signal });
  const section = data?.visionCommentList;
  if (!section || !Array.isArray(section.rootComments)) {
    throw new KuaishouError("schema_changed", "快手评论响应格式异常。", 502);
  }
  const nextCursor = typeof section.pcursor === "string" ? section.pcursor : "no_more";
  return {
    photo_id: target.photoId,
    total_count: numericCount(section.commentCount),
    pcursor: nextCursor,
    has_more: hasMoreCursor(nextCursor, section.rootComments.length),
    comments: section.rootComments.map(normalizeKuaishouComment).filter(Boolean),
  };
}

export async function readKuaishouProfile(api, options = {}, { signal } = {}) {
  const target = options.url || options.userId
    ? parseKuaishouUserTarget(options.url ?? options.userId)
    : api.session.uid
      ? { userId: api.session.uid, url: `${KUAISHOU_ORIGIN}/profile/${api.session.uid}` }
      : null;
  if (!target) {
    throw new KuaishouError("invalid_request", "未识别当前登录账号的用户 ID，请传入快手主页链接或重新登录。", 400);
  }
  const pcursor = typeof options.pcursor === "string" ? options.pcursor.slice(0, 200) : "";

  const fetchFeeds = async () => {
    if (api.signer) {
      try {
        return await api.restV2("/rest/v/profile/feed", {
          user_id: target.userId,
          pcursor,
          page: "profile",
        }, { referer: target.url, signal, sign: true });
      } catch (error) {
        if (!["signature_required", "platform_rejected"].includes(error?.code)) throw error;
      }
    }
    const payload = await api.graphql("visionProfilePhotoList", {
      userId: target.userId,
      pcursor,
      page: "profile",
    }, { referer: target.url, signal });
    return payload?.visionProfilePhotoList;
  };

  const [profilePayload, feedSection] = await Promise.all([
    pcursor ? Promise.resolve(null) : api.graphql("visionProfile", { userId: target.userId }, { referer: target.url, signal }),
    fetchFeeds(),
  ]);
  const profile = profilePayload
    ? normalizeKuaishouProfile(profilePayload?.visionProfile?.userProfile, target.userId)
    : { user_id: target.userId, url: target.url };
  const rawFeeds = Array.isArray(feedSection?.feeds) ? feedSection.feeds : [];
  const videos = rawFeeds.map(normalizeKuaishouVideo).filter(Boolean);
  const nextCursor = typeof feedSection?.pcursor === "string" ? feedSection.pcursor : "no_more";
  return {
    profile,
    pcursor: nextCursor,
    has_more: hasMoreCursor(nextCursor, videos.length),
    videos,
  };
}

export function validateKuaishouExportLists(lists) {
  const selected = lists === undefined ? RECORD_KEYS : lists;
  if (!Array.isArray(selected) || !selected.length || selected.some((key) => key !== "history" && !Object.hasOwn(RECORD_LISTS, key))) {
    throw new KuaishouError("invalid_request", "lists 应为包含 likes 或 favorites 的非空数组。", 400);
  }
  // 旧版页面还会带上观看历史：跳过它
  const readable = [...new Set(selected)].filter((key) => key !== "history");
  if (!readable.length) throw new KuaishouError("invalid_request", "快手网页版没有观看历史，请选择喜欢或收藏。", 400);
  return readable;
}

function snapshotItemOf(video, sources = [], savedAt = null) {
  const normalized = normalizeKuaishouVideo(video);
  if (!normalized) return null;
  const cleanSources = [...new Set(sources.filter((item) => SNAPSHOT_SOURCES.includes(item)))];
  return {
    ...normalized,
    key: `kuaishou:${normalized.photo_id}`,
    sources: cleanSources,
    likedAt: cleanSources.includes("likes") ? normalized.likedAt : null,
    savedAt: savedAt ?? video?.savedAt ?? null,
  };
}

export function normalizeKuaishouSnapshot(raw) {
  if (!raw || typeof raw !== "object" || raw.platform !== "kuaishou") return null;
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .map((item) => snapshotItemOf(item, Array.isArray(item?.sources) ? item.sources : [], item?.savedAt ?? null))
    .filter(Boolean);
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    platform: "kuaishou",
    fetchedAt: typeof raw.fetchedAt === "string" ? raw.fetchedAt : null,
    account: raw.account && typeof raw.account === "object"
      ? {
        accountId: typeof raw.account.accountId === "string" ? raw.account.accountId : "default",
        uid: raw.account.uid ?? null,
        eid: raw.account.eid ?? null,
        nickname: raw.account.nickname ?? null,
        avatar: raw.account.avatar ?? null,
      }
      : null,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((item) => typeof item === "string") : [],
    // 这一类之前读到过底没有：读到过，增量读取碰到整页都见过的就可以停；没有就得从头翻到底，免得中间留缺口
    complete: Object.fromEntries(RECORD_KEYS.map((key) => [key, raw.complete ? raw.complete[key] === true : items.some((item) => item.sources.includes(key))])),
    items,
  };
}

export async function readKuaishouSnapshot(accountDirectory) {
  try {
    const parsed = JSON.parse(await readFile(path.join(accountDirectory, SNAPSHOT_FILE), "utf8"));
    return normalizeKuaishouSnapshot(parsed);
  } catch {
    return null;
  }
}

export async function saveKuaishouSnapshot(accountDirectory, snapshot) {
  await mkdir(accountDirectory, { recursive: true, mode: 0o700 });
  const destination = path.join(accountDirectory, SNAPSHOT_FILE);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
  await renameRetrying(temporary, destination);
  await chmod(destination, 0o600);
  return snapshot;
}

export function mergeKuaishouSnapshot(existing, {
  account = null,
  fetchedAt = new Date().toISOString(),
  syncedLists = null,
  replacedSources = [],
  manualItem = null,
  warnings = [],
  complete = {},
} = {}) {
  const byId = new Map();
  const replaced = new Set(replacedSources);
  const previousLikeTimes = new Map();
  for (const item of existing?.items ?? []) {
    if (item.sources.includes("likes") && item.likedAt) previousLikeTimes.set(item.photo_id, item.likedAt);
    const remainingSources = item.sources.filter((source) => !replaced.has(source));
    if (remainingSources.length) {
      byId.set(item.photo_id, { ...item, sources: remainingSources, likedAt: remainingSources.includes("likes") ? item.likedAt : null });
    }
  }

  const upsert = (video, source, savedAt = null) => {
    const incoming = snapshotItemOf(video, [source], savedAt);
    if (!incoming) return null;
    if (source === "likes") incoming.likedAt ??= previousLikeTimes.get(incoming.photo_id) ?? null;
    const prev = byId.get(incoming.photo_id);
    if (!prev) {
      byId.set(incoming.photo_id, incoming);
      return incoming;
    }
    const merged = {
      ...prev,
      ...incoming,
      title: incoming.title || prev.title,
      author: incoming.author || prev.author,
      author_id: incoming.author_id || prev.author_id,
      author_avatar: incoming.author_avatar || prev.author_avatar,
      cover_url: incoming.cover_url || prev.cover_url,
      play_url: incoming.play_url || prev.play_url,
      qualities: incoming.qualities?.length ? incoming.qualities : prev.qualities,
      images: incoming.images?.length ? incoming.images : prev.images,
      sources: [...new Set([...prev.sources, ...incoming.sources])],
      savedAt: incoming.savedAt ?? prev.savedAt ?? null,
      likedAt: incoming.likedAt ?? prev.likedAt ?? null,
    };
    byId.set(merged.photo_id, merged);
    return merged;
  };

  if (syncedLists && typeof syncedLists === "object") {
    for (const [listKey, listData] of Object.entries(syncedLists)) {
      const listVideos = Array.isArray(listData) ? listData : listData?.videos;
      if (!Array.isArray(listVideos)) continue;
      for (const video of listVideos) upsert(video, listKey);
    }
  }

  let savedManual = null;
  if (manualItem) {
    savedManual = upsert(manualItem, "manual", manualItem.savedAt ?? fetchedAt);
  }

  const snapshot = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    platform: "kuaishou",
    fetchedAt,
    account: account ?? existing?.account ?? null,
    warnings: Array.isArray(warnings) ? warnings : [],
    complete: { ...existing?.complete, ...complete },
    items: [...byId.values()],
  };
  return { snapshot, savedManual };
}

export async function saveManualKuaishouItem(accountDirectory, { accountId = "default", account = null, video }) {
  const existing = await readKuaishouSnapshot(accountDirectory);
  if (account?.uid) assertKuaishouIdentity(account, existing?.account);
  const now = new Date().toISOString();
  const { snapshot, savedManual } = mergeKuaishouSnapshot(existing, {
    account: account?.uid
      ? { accountId, uid: account.uid, eid: account.eid ?? null, nickname: account.nickname ?? null, avatar: account.avatar ?? null }
      : existing?.account ?? { accountId, uid: null, nickname: null, avatar: null },
    fetchedAt: existing?.fetchedAt ?? now,
    manualItem: { ...video, savedAt: now },
    warnings: existing?.warnings ?? [],
  });
  if (!savedManual) throw new KuaishouError("invalid_request", "无效的快手作品信息。", 400);
  await saveKuaishouSnapshot(accountDirectory, snapshot);
  return { item: savedManual, snapshot };
}

async function searchKuaishouViaBrowser(api, { keyword, signal, launchBrowser = launchKuaishouHeadlessBrowser } = {}) {
  signal?.throwIfAborted();
  const browser = await launchBrowser();
  const close = () => browser.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });
  try {
    const context = await browser.newContext({
      userAgent: api.session.userAgent,
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
    });
    if (Array.isArray(api.session.cookies) && api.session.cookies.length) {
      await context.addCookies(api.session.cookies);
    }
    const page = await context.newPage();
    let captured = null;
    page.on("response", async (res) => {
      const url = res.url();
      if (!url.includes("/rest/v/search/feed") && !url.includes("/graphql")) return;
      const json = await res.json().catch(() => null);
      const section = json?.data?.visionSearchPhoto ?? (Array.isArray(json?.feeds) ? json : null);
      if (section && Array.isArray(section.feeds) && section.feeds.length) {
        captured = section;
      }
    });
    await page.goto(`${KUAISHOU_ORIGIN}/search/video?searchKey=${encodeURIComponent(keyword)}`, {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    }).catch(() => {});
    for (let i = 0; i < 20 && !captured; i += 1) {
      signal?.throwIfAborted();
      await delay(300, undefined, { signal });
    }
    if (!captured) return null;
    const videos = captured.feeds.map(normalizeKuaishouVideo).filter(Boolean);
    const nextCursor = typeof captured.pcursor === "string" ? captured.pcursor : "no_more";
    return {
      keyword,
      pcursor: nextCursor,
      search_session_id: captured.searchSessionId ?? "",
      has_more: hasMoreCursor(nextCursor, videos.length),
      videos,
    };
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}

const newListState = () => ({ videos: new Map(), seen: false, finished: false, pcursor: "", pages: 0, allKnown: false });

// 一页读到的放进这一类；碰到整页都见过就记下可以停
function takePage(state, feeds, pcursor, known) {
  const videos = feeds.map(normalizeKuaishouVideo).filter(Boolean);
  for (const video of videos) state.videos.set(video.photo_id, video);
  state.seen = true;
  // 非空页里一个作品都解析不出时，不能相信末页标记并清空原列表。
  const unreadable = feeds.length > 0 && !videos.length;
  state.pcursor = !unreadable && typeof pcursor === "string" && pcursor.trim() ? pcursor : null;
  state.pages += 1;
  state.allKnown = videos.length > 0 && videos.every((video) => known?.has(video.photo_id));
}
const reachedEnd = (state) => state.allKnown || state.pcursor === "no_more";

/** 直接请求读喜欢，不开浏览器。第一页就读不到或是空的（没登录也可能是空的）就不算数，交给页面那条路去读 */
async function collectKuaishouLikesViaApi(api, { maxPages, known, sink, onProgress, wait, signal }) {
  const state = newListState();
  const seenCursors = new Set();
  sink.lists.likes = state;
  while (state.pages < maxPages) {
    signal?.throwIfAborted();
    if (seenCursors.has(state.pcursor)) break;
    seenCursors.add(state.pcursor);
    const section = (await api.graphql("visionProfileLikePhotoList", { pcursor: state.pcursor, page: "profile" },
      { referer: `${KUAISHOU_ORIGIN}/profile/${api.session.eid ?? api.session.uid}`, signal }))?.visionProfileLikePhotoList;
    if (section?.result != null && Number(section.result) !== 1) throw recordRefusal(Number(section.result));
    if (!Array.isArray(section?.feeds) || (!state.pages && !section.feeds.length)) {
      throw new KuaishouError("schema_changed", "快手喜欢列表没有返回数据。", 502);
    }
    takePage(state, section.feeds, section.pcursor, known);
    onProgress(`正在读取喜欢，已读 ${state.videos.size} 条`);
    if (reachedEnd(state)) { state.finished = true; return; }
    if (!state.pcursor) break;
    await wait(600);
  }
}

/**
 * 通过无头浏览器会话读个人主页的点赞和收藏：官方页面自己带签名去取，这里只拦截它的 JSON 响应，读完立即关掉浏览器。
 * known 里是增量读取时已经有的作品编号，碰到整页都见过就停。读到的随时写进 sink，中途停下也拿得到已读的部分。
 */
export async function collectKuaishouRecordsViaBrowser(api, {
  lists = RECORD_KEYS,
  eid = null,
  maxPages = 200,
  known = {},
  sink = {},
  onProgress = () => {},
  signal,
  launchBrowser = launchKuaishouHeadlessBrowser,
  // 等页面的时间按这个倍数算，测试里调小
  pace = 1,
} = {}) {
  signal?.throwIfAborted();
  const wait = (ms) => delay(ms * pace, undefined, { signal });
  const wanted = lists.filter((key) => Object.hasOwn(RECORD_LISTS, key));
  sink.profile = null;
  sink.lists = { ...sink.lists, ...Object.fromEntries(wanted.map((key) => [key, newListState()])) };
  if (!wanted.length) return sink;
  const profileSlug = eid || api.session.eid || api.session.uid;
  if (!profileSlug) throw new KuaishouError("kuaishou_login_required", "未能识别当前快手账号主页 ID，请重新登录。");

  const browser = await launchBrowser();
  const close = () => browser.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });
  let refused;

  try {
    const context = await browser.newContext({
      userAgent: api.session.userAgent,
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
    });
    if (Array.isArray(api.session.cookies) && api.session.cookies.length) {
      await context.addCookies(api.session.cookies);
    }
    const page = await context.newPage();

    page.on("response", async (res) => {
      const url = new URL(res.url());
      if (refused || url.origin !== KUAISHOU_ORIGIN) return;
      const profileReply = url.pathname === "/rest/v/profile/get";
      const key = wanted.find((item) => url.pathname === RECORD_LISTS[item].path);
      if (!profileReply && !key) return;
      if (res.status() >= 400) { refused = recordRefusal(res.status()); return; }
      const json = await res.json().catch(() => null);
      if (!json) return;
      if (Number(json.result) !== 1) { refused = recordRefusal(Number(json.result)); return; }
      if (profileReply) {
        sink.profile = {
          eid: typeof json.eid === "string" && json.eid.trim() ? json.eid.trim() : null,
          nickname: typeof json.userName === "string" && json.userName.trim() ? json.userName.trim().slice(0, 120) : null,
          avatar: httpsUrl(json.headurl ?? json.avatar),
        };
        return;
      }
      if (!Array.isArray(json.feeds)) return;
      const state = sink.lists[key];
      takePage(state, json.feeds, json.pcursor, known[key]);
      onProgress(`正在读取${RECORD_LISTS[key].label}，已读 ${state.videos.size} 条`);
    });

    onProgress("正在打开快手个人主页…");
    await page.goto(`${KUAISHOU_ORIGIN}/profile/${profileSlug}`, {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    }).catch(() => {});
    await wait(2_200);

    for (const key of wanted) {
      signal?.throwIfAborted();
      if (refused) break;
      const state = sink.lists[key];
      const tab = page.locator(".tab-item, [class*='tab-item']").filter({ hasText: RECORD_LISTS[key].tab }).first();
      if (!await tab.isVisible().catch(() => false)) continue;
      await tab.click({ timeout: 5_000 }).catch(() => {});

      const waitFirstUntil = Date.now() + 8_000 * pace;
      while (!state.seen && !refused && Date.now() < waitFirstUntil) {
        signal?.throwIfAborted();
        await wait(250);
      }
      if (!state.seen) continue;

      // 滚动翻页，直到没有更多、碰到整页都见过的，或者到页数上限
      while (!refused && state.pcursor && !reachedEnd(state) && state.pages < maxPages) {
        signal?.throwIfAborted();
        const beforePages = state.pages;
        await page.evaluate(() => {
          window.scrollTo(0, document.body.scrollHeight);
        }).catch(() => {});
        const waitNextUntil = Date.now() + 3_500 * pace;
        while (!refused && state.pages === beforePages && Date.now() < waitNextUntil) {
          signal?.throwIfAborted();
          await wait(250);
        }
        if (state.pages === beforePages) break;
        await wait(300);
      }
      state.finished = reachedEnd(state);
    }

    if (refused) throw refused;
    return sink;
  } catch (error) {
    // 停下时浏览器先被关掉，页面上的操作会报各种错：都算停下
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}

/**
 * 读喜欢和收藏并写进快照。incremental：只读新的，碰到整页都见过就停，不删旧的；完整读取读到底才整份替换（取消的要跟着消失）。
 * 中途停下（signal）：已读到的照样并进快照，结果带 aborted。
 */
export async function exportKuaishouRecords(api, {
  dataDirectory,
  boundAccount,
  accountDirectory = null,
  accountId = "default",
  lists,
  maxPages = 200,
  incremental = false,
  writeExportFile = true,
  writeSnapshot = true,
  onProgress = () => {},
  launchBrowser = undefined,
  pace = 1,
  signal,
} = {}) {
  const selected = validateKuaishouExportLists(lists);
  const directory = resolveKuaishouDirectory(dataDirectory, accountDirectory);
  const existing = await readKuaishouSnapshot(directory);
  const checkIdentity = session => assertKuaishouIdentity(session, boundAccount, existing?.account);
  checkIdentity(api.session);

  // 先补全真实 3x... eid、昵称与头像；补不到也能接着读
  if (api.usesDefaultRequestFactory && (!api.session.eid || !api.session.nickname)) {
    try {
      const owner = (await api.graphql("visionOwnerInfo", {}, { signal }))?.visionOwnerInfo;
      if (owner) {
        applyKuaishouOwnerId(api.session, owner.id, boundAccount, existing?.account);
        if (typeof owner.name === "string" && owner.name.trim()) api.session.nickname = owner.name.trim().slice(0, 120);
        if (typeof owner.avatar === "string" && /^https?:\/\//iu.test(owner.avatar)) {
          api.session.avatar = owner.avatar.replace(/^http:\/\//iu, "https://").slice(0, 2048);
        }
        await api.persistSession?.().catch(() => {});
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code !== "schema_changed") throw error;
    }
  }

  const uid = api.session.eid || api.session.uid || api.cookie("userId");
  if (!uid) throw new KuaishouError("kuaishou_login_required", "缺少当前快手账号 userId，请重新登录后采集喜欢或收藏。");

  const knownOf = (key) => new Set((existing?.items ?? []).filter((item) => item.sources.includes(key)).map((item) => item.photo_id));
  const sink = { lists: {}, profile: null };
  const pages = Math.min(200, Math.max(1, Number(maxPages) || 200));
  const known = incremental ? Object.fromEntries(selected.filter((key) => existing?.complete?.[key]).map((key) => [key, knownOf(key)])) : {};
  let aborted = false;
  let pageError = null;
  try {
    if (selected.includes("likes")) {
      try {
        await collectKuaishouLikesViaApi(api, { maxPages: pages, known: known.likes, sink, onProgress, wait: (ms) => delay(ms * pace, undefined, { signal }), signal });
      } catch (error) {
        signal?.throwIfAborted();
        if (error.code !== "schema_changed" && !(sink.lists.likes?.seen && error.code === "request_failed")) throw error;
      }
    }
    const viaPage = selected.filter((key) => !sink.lists[key]?.seen);
    if (viaPage.length) await collectKuaishouRecordsViaBrowser(api, {
      lists: viaPage,
      eid: uid,
      maxPages: pages,
      known,
      sink,
      onProgress,
      signal,
      pace,
      ...(launchBrowser ? { launchBrowser } : {}),
    });
  } catch (error) {
    const seen = selected.some((key) => sink.lists[key]?.seen);
    // 喜欢已经直接读到了，收藏那边开不了浏览器之类的：喜欢照样存，收藏记成没读到；登录没了还是要说
    if (!seen || (!signal?.aborted && !(sink.lists.likes?.finished && error?.code === "kuaishou_browser_unavailable"))) throw error;
    aborted = Boolean(signal?.aborted);
    if (!aborted) pageError = error instanceof KuaishouError ? error.message : "没有读到，请过一会儿再试";
  }

  for (const key of selected) sink.lists[key] ??= newListState();
  const read = selected.filter((key) => sink.lists[key].seen);
  if (!read.length) throw new KuaishouError("kuaishou_records_unavailable", "没有读到快手的喜欢和收藏：个人主页上没出现这两个页签，请过一会儿再试。", 502);
  if (sink.profile) {
    if (sink.profile.eid) assertKuaishouIdentity({ ...api.session, eid: sink.profile.eid }, api.session, boundAccount, existing?.account);
    let dirty = false;
    for (const field of ["eid", "nickname", "avatar"]) {
      if (sink.profile[field] && !api.session[field]) { api.session[field] = sink.profile[field]; dirty = true; }
    }
    if (dirty) await api.persistSession?.().catch(() => {});
  }

  const exportedAt = new Date().toISOString();
  const warnings = selected.flatMap((key) => {
    const { label } = RECORD_LISTS[key];
    if (!sink.lists[key].seen) return aborted ? [] : [`${label}没有读到：${(pageError ?? "请过一会儿再试").replace(/。$/u, "")}`];
    return sink.lists[key].finished || aborted ? [] : [`${label}没有读到底，已有的记录都留着`];
  });
  const output = {
    exported_at: exportedAt,
    account: {
      accountId,
      user_id: api.session.uid ?? uid,
      uid: api.session.uid ?? uid,
      eid: api.session.eid ?? null,
      nickname: api.session.nickname ?? null,
      avatar: api.session.avatar ?? null,
    },
    lists: Object.fromEntries(selected.map((key) => {
      const videos = [...sink.lists[key].videos.values()];
      return [key, { count: videos.length, videos }];
    })),
    warnings,
  };
  const added = Object.fromEntries(read.map((key) => {
    const before = knownOf(key);
    return [key, output.lists[key].videos.filter((video) => !before.has(video.photo_id)).length];
  }));

  let snapshot = null;
  if (writeSnapshot) {
    checkIdentity(api.session);
    const merged = mergeKuaishouSnapshot(existing, {
      account: { accountId, uid: output.account.uid, eid: output.account.eid, nickname: output.account.nickname, avatar: output.account.avatar },
      fetchedAt: aborted || warnings.length ? existing?.fetchedAt ?? null : exportedAt,
      syncedLists: Object.fromEntries(read.map((key) => [key, output.lists[key]])),
      // 没读到底就不能当成全部：只并进去，不替换
      replacedSources: incremental ? [] : read.filter((key) => sink.lists[key].finished),
      warnings,
      complete: Object.fromEntries(read.map((key) => [key, sink.lists[key].finished])),
    });
    snapshot = await saveKuaishouSnapshot(directory, merged.snapshot);
  }

  let file = null;
  if (writeExportFile && !aborted) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    file = path.join(directory, `records-${randomUUID()}.json`);
    const temporary = `${file}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(output, null, 2) + "\n", { mode: 0o600, flag: "wx", signal });
      signal?.throwIfAborted();
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return { file, snapshot, added, aborted, ...output };
}
