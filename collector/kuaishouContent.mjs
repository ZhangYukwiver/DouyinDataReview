import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  KUAISHOU_ORIGIN,
  KuaishouError,
  launchKuaishouHeadlessBrowser,
  parseKuaishouUserTarget,
  resolveKuaishouDirectory,
} from "./kuaishouApi.mjs";

const SNAPSHOT_FILE = "snapshot.json";
const SNAPSHOT_SCHEMA_VERSION = 1;
const SNAPSHOT_SOURCES = ["likes", "favorites", "history", "manual"];

const EXPORT_LIST_CONFIG = {
  likes: {
    label: "喜欢",
    operationName: "visionProfileLikePhotoList",
    dataKey: "visionProfileLikePhotoList",
    referer: (uid) => `${KUAISHOU_ORIGIN}/profile/${uid}`,
  },
  favorites: {
    label: "收藏",
    operationName: "visionProfileCollectPhotoList",
    dataKey: "visionProfileCollectPhotoList",
    referer: (uid) => `${KUAISHOU_ORIGIN}/profile/${uid}`,
  },
  history: {
    label: "观看历史",
    operationName: "visionWatchHistory",
    dataKey: "visionWatchHistory",
    referer: () => `${KUAISHOU_ORIGIN}/`,
  },
};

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
  const selected = lists === undefined ? ["likes", "favorites", "history"] : lists;
  if (!Array.isArray(selected) || !selected.length || selected.some((key) => typeof key !== "string" || !Object.hasOwn(EXPORT_LIST_CONFIG, key))) {
    throw new KuaishouError("invalid_request", "lists 应为包含 likes、favorites 或 history 的非空数组。", 400);
  }
  return [...new Set(selected)];
}

async function collectRecordList(api, key, uid, { maxPages, signal }) {
  const config = EXPORT_LIST_CONFIG[key];
  const seenCursors = new Set();
  const videos = new Map();
  let pcursor = "";
  for (let page = 0; page < maxPages; page += 1) {
    signal?.throwIfAborted();
    if (seenCursors.has(pcursor)) break;
    seenCursors.add(pcursor);
    const variables = key === "history"
      ? { pcursor, page: "history" }
      : { userId: uid, pcursor, page: "profile" };
    const data = await api.graphql(config.operationName, variables, {
      referer: config.referer(uid),
      signal,
    });
    const section = data?.[config.dataKey];
    if (!section || !Array.isArray(section.feeds)) {
      throw new KuaishouError("schema_changed", `快手${config.label}列表返回结构异常。`, 502);
    }
    for (const raw of section.feeds) {
      const normalized = normalizeKuaishouVideo(raw);
      if (normalized) videos.set(normalized.photo_id, normalized);
    }
    const nextCursor = typeof section.pcursor === "string" ? section.pcursor : "no_more";
    if (!hasMoreCursor(nextCursor, section.feeds.length)) break;
    pcursor = nextCursor;
    await delay(250, undefined, { signal });
  }
  return [...videos.values()];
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
        nickname: raw.account.nickname ?? null,
        avatar: raw.account.avatar ?? null,
      }
      : null,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((item) => typeof item === "string") : [],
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
  await rename(temporary, destination);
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
    items: [...byId.values()],
  };
  return { snapshot, savedManual };
}

export async function saveManualKuaishouItem(accountDirectory, { accountId = "default", account = null, video }) {
  const existing = await readKuaishouSnapshot(accountDirectory);
  const now = new Date().toISOString();
  const { snapshot, savedManual } = mergeKuaishouSnapshot(existing, {
    account: account
      ? { accountId, uid: account.uid ?? null, nickname: account.nickname ?? null, avatar: account.avatar ?? null }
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

/**
 * 通过无头浏览器会话采集快手个人主页的点赞（/rest/v/feed/liked）和收藏（/rest/v/collect/list）。
 * 快手网页版对上述接口启用了浏览器侧 __NS_hxfalcon 签名校验；采用官方页面原生加载并拦截 JSON 响应，
 * 无需逆向签名算法，且采集完成后立即关闭无头浏览器。
 */
export async function collectKuaishouRecordsViaBrowser(api, {
  lists = ["likes", "favorites"],
  eid = null,
  maxPages = 20,
  signal,
  launchBrowser = launchKuaishouHeadlessBrowser,
} = {}) {
  signal?.throwIfAborted();
  const wanted = lists.filter((key) => key === "likes" || key === "favorites");
  if (!wanted.length) return { lists: {}, profile: null };

  const browser = await launchBrowser();
  const close = () => browser.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });

  const collected = {
    likes: new Map(),
    favorites: new Map(),
  };
  const cursorState = {
    likes: { seen: false, pcursor: "", pages: 0, lastAt: 0 },
    favorites: { seen: false, pcursor: "", pages: 0, lastAt: 0 },
  };
  let discoveredProfile = null;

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
      const url = res.url();
      if (url.includes("/rest/v/profile/get")) {
        const json = await res.json().catch(() => null);
        if (json && Number(json.result) === 1) {
          discoveredProfile = {
            eid: typeof json.eid === "string" && json.eid.trim() ? json.eid.trim() : null,
            nickname: typeof json.userName === "string" && json.userName.trim() ? json.userName.trim().slice(0, 120) : null,
            avatar: httpsUrl(json.headurl ?? json.avatar),
          };
        }
        return;
      }
      const key = url.includes("/rest/v/feed/liked")
        ? "likes"
        : url.includes("/rest/v/collect/list")
          ? "favorites"
          : null;
      if (!key) return;
      const json = await res.json().catch(() => null);
      if (!json || Number(json.result) !== 1 || !Array.isArray(json.feeds)) return;
      for (const raw of json.feeds) {
        const normalized = normalizeKuaishouVideo(raw);
        if (normalized) collected[key].set(normalized.photo_id, normalized);
      }
      const nextCursor = typeof json.pcursor === "string" ? json.pcursor : "no_more";
      cursorState[key].seen = true;
      cursorState[key].pcursor = nextCursor;
      cursorState[key].pages += 1;
      cursorState[key].lastAt = Date.now();
    });

    const profileSlug = eid || api.session.eid || api.session.uid;
    if (!profileSlug) {
      throw new KuaishouError("kuaishou_login_required", "未能识别当前快手账号主页 ID，请重新登录。");
    }
    await page.goto(`${KUAISHOU_ORIGIN}/profile/${profileSlug}`, {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    }).catch(() => {});
    await delay(2_200, undefined, { signal });

    const tabPattern = {
      likes: /^(?:点赞|喜欢)/u,
      favorites: /^收藏/u,
    };

    for (const key of wanted) {
      signal?.throwIfAborted();
      const tab = page.locator(".tab-item, [class*='tab-item']").filter({ hasText: tabPattern[key] }).first();
      const visible = await tab.isVisible().catch(() => false);
      if (!visible) continue;
      await tab.click({ timeout: 5_000 }).catch(() => {});

      const waitFirstUntil = Date.now() + 8_000;
      while (!cursorState[key].seen && Date.now() < waitFirstUntil) {
        signal?.throwIfAborted();
        await delay(250, undefined, { signal });
      }
      if (!cursorState[key].seen) continue;

      // 分页滚动加载，直到 pcursor === "no_more" 或达到 maxPages
      while (
        cursorState[key].pcursor
        && cursorState[key].pcursor !== "no_more"
        && cursorState[key].pages < maxPages
      ) {
        signal?.throwIfAborted();
        const beforePages = cursorState[key].pages;
        await page.evaluate(() => {
          window.scrollTo(0, document.body.scrollHeight);
        }).catch(() => {});
        const waitNextUntil = Date.now() + 3_500;
        while (cursorState[key].pages === beforePages && Date.now() < waitNextUntil) {
          signal?.throwIfAborted();
          await delay(250, undefined, { signal });
        }
        if (cursorState[key].pages === beforePages) break;
        await delay(300, undefined, { signal });
      }
    }

    return {
      lists: Object.fromEntries(wanted.map((key) => [key, [...collected[key].values()]])),
      seen: Object.fromEntries(wanted.map((key) => [key, cursorState[key].seen])),
      profile: discoveredProfile,
    };
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}

export async function exportKuaishouRecords(api, {
  dataDirectory,
  accountDirectory = null,
  accountId = "default",
  lists,
  maxPages = 50,
  writeExportFile = true,
  writeSnapshot = true,
  browserFallback = true,
  launchBrowser = undefined,
  signal,
} = {}) {
  const selected = validateKuaishouExportLists(lists);
  const clampedPages = Math.min(200, Math.max(1, Number(maxPages) || 50));

  // 先尝试通过 visionOwnerInfo 补全真实 3x... eid、昵称与头像
  if (api.usesDefaultRequestFactory && (!api.session.eid || !api.session.nickname)) {
    try {
      const ownerPayload = await api.graphql("visionOwnerInfo", {}, { signal });
      const owner = ownerPayload?.visionOwnerInfo;
      if (owner) {
        if (typeof owner.id === "string" && owner.id.trim()) api.session.eid = owner.id.trim();
        if (typeof owner.name === "string" && owner.name.trim()) api.session.nickname = owner.name.trim().slice(0, 120);
        if (typeof owner.avatar === "string" && /^https?:\/\//iu.test(owner.avatar)) {
          api.session.avatar = owner.avatar.replace(/^http:\/\//iu, "https://").slice(0, 2048);
        }
        await api.persistSession?.().catch(() => {});
      }
    } catch { /* ignore owner info failure; fallback below */ }
  }

  const uid = api.session.eid || api.session.uid || api.cookie("userId");
  if (!uid && selected.some((key) => key !== "history")) {
    throw new KuaishouError("kuaishou_login_required", "缺少当前快手账号 userId，请重新登录后导出喜欢或收藏。");
  }

  const exportedAt = new Date().toISOString();
  const output = {
    exported_at: exportedAt,
    account: {
      accountId,
      user_id: api.session.uid ?? uid ?? null,
      uid: api.session.uid ?? uid ?? null,
      eid: api.session.eid ?? null,
      nickname: api.session.nickname ?? null,
      avatar: api.session.avatar ?? null,
    },
    lists: {},
    warnings: [],
  };

  const succeededLists = [];
  const failedForBrowser = [];
  const warningByList = new Map();

  for (const key of selected) {
    signal?.throwIfAborted();
    try {
      const items = await collectRecordList(api, key, uid, { maxPages: clampedPages, signal });
      output.lists[key] = { count: items.length, videos: items };
      succeededLists.push(key);
    } catch (error) {
      if (signal?.aborted || error?.code === "kuaishou_login_required") throw error;
      output.lists[key] = { count: 0, videos: [] };
      if (key === "likes" || key === "favorites") {
        failedForBrowser.push(key);
      }
      warningByList.set(key, `${EXPORT_LIST_CONFIG[key].label}读取失败：${error instanceof Error ? error.message : "接口暂不可用"}`);
    }
  }

  // 快手网页端新版个人喜欢/收藏接口走 __NS_hxfalcon 签名；GraphQL 失败时自动通过无头浏览器采集
  const canUseBrowser = browserFallback !== false && (typeof launchBrowser === "function" || api.usesDefaultRequestFactory);
  if (failedForBrowser.length && canUseBrowser) {
    try {
      const browserData = await collectKuaishouRecordsViaBrowser(api, {
        lists: failedForBrowser,
        eid: api.session.eid || uid,
        maxPages: Math.min(clampedPages, 30),
        signal,
        ...(typeof launchBrowser === "function" ? { launchBrowser } : {}),
      });
      if (browserData.profile) {
        let dirty = false;
        if (browserData.profile.eid && !api.session.eid) { api.session.eid = browserData.profile.eid; dirty = true; }
        if (browserData.profile.nickname && !api.session.nickname) { api.session.nickname = browserData.profile.nickname; dirty = true; }
        if (browserData.profile.avatar && !api.session.avatar) { api.session.avatar = browserData.profile.avatar; dirty = true; }
        if (dirty) {
          output.account.eid = api.session.eid ?? null;
          output.account.nickname = api.session.nickname ?? null;
          output.account.avatar = api.session.avatar ?? null;
          await api.persistSession?.().catch(() => {});
        }
      }
      for (const key of failedForBrowser) {
        if (browserData.seen?.[key]) {
          const videos = browserData.lists[key] ?? [];
          output.lists[key] = { count: videos.length, videos };
          succeededLists.push(key);
          warningByList.delete(key);
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      // 浏览器回退失败则保留原有警告信息
    }
  }

  // 快手网页版未开放观看历史列表时，用温和提示替代 400/502 接口报错
  if (warningByList.has("history") && canUseBrowser && succeededLists.length > 0) {
    warningByList.set("history", "快手网页版暂未开放观看历史列表，本次已同步点赞与收藏。");
  }
  output.warnings = [...warningByList.values()];

  const directory = resolveKuaishouDirectory(dataDirectory, accountDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });

  let snapshot = null;
  if (writeSnapshot) {
    const existing = await readKuaishouSnapshot(directory);
    const merged = mergeKuaishouSnapshot(existing, {
      account: { accountId, uid: output.account.uid, nickname: output.account.nickname, avatar: output.account.avatar },
      fetchedAt: exportedAt,
      syncedLists: Object.fromEntries(succeededLists.map((key) => [key, output.lists[key]])),
      replacedSources: succeededLists,
      warnings: output.warnings,
    });
    snapshot = await saveKuaishouSnapshot(directory, merged.snapshot);
  }

  let file = null;
  if (writeExportFile) {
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
  return { file, snapshot, ...output };
}
