import React, { useCallback, useEffect, useRef, useState } from "react";
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Download, ExternalLink, Radio, RefreshCw, Search, UserRound } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import {
  closeKuaishouLiveRoom,
  fetchKuaishouDownloadFile,
  formatKuaishouCount,
  formatKuaishouDuration,
  getKuaishouDownload,
  KUAISHOU_HOT_CHANNELS,
  KUAISHOU_QUALITIES,
  listKuaishouDownloads,
  openKuaishouLiveRoom,
  readKuaishouFeed,
  readKuaishouLiveRoom,
  readKuaishouProfile,
  searchKuaishouVideos,
  startKuaishouDownload,
  triggerFileBlobDownload,
  type KuaishouDownloadJob,
  type KuaishouLiveMessage,
  type KuaishouLiveRoomState,
  type KuaishouProfile,
  type KuaishouQualityOption,
  type KuaishouVideo,
} from "../../services/kuaishou";
import { SaveContentControl } from "./SaveContentControl";
import { Empty, ErrorLine, kit, Loading, Panel, Segmented, SmallButton, Tabs } from "./CreatorKit";
import { contentStyles as style, SearchField } from "./ContentWorkspaceControls";
import { KuaishouVideoDetail } from "./KuaishouVideoDetail";
import { alpha, workspaceColors as color, workspaceRadii as radius } from "./workspaceTheme";

type SessionProps = {
  connection: ExploreConnection;
  accountId: string;
  onOpenAuthor?: (userId: string) => void;
};

type ExploreProps = SessionProps & {
  initialAuthor?: string | null;
  onUseInitialAuthor?: () => void;
};

type ExploreTab = "search" | "profile" | "downloads" | "live";

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

function VideoCard({
  video,
  connection,
  accountId,
  onOpenDetail,
  onOpenAuthor,
  onDownload,
}: {
  video: KuaishouVideo;
  connection: ExploreConnection;
  accountId: string;
  onOpenDetail: (video: KuaishouVideo) => void;
  onOpenAuthor?: (userId: string) => void;
  onDownload?: (video: KuaishouVideo) => void;
}) {
  return (
    <View style={styles.videoCard}>
      <Pressable style={styles.videoMain} onPress={() => onOpenDetail(video)}>
        {video.cover_url ? <Image source={{ uri: video.cover_url }} style={styles.thumb} resizeMode="cover" /> : <View style={styles.thumb} />}
        <View style={{ flex: 1, gap: 4 }}>
          <Text numberOfLines={2} style={style.title}>{video.title || video.photo_id}</Text>
          <Text style={kit.muted}>
            {[
              video.author,
              video.is_atlas ? `图文 ${video.images.length} 张` : formatKuaishouDuration(video.duration_ms),
              `赞 ${formatKuaishouCount(video.like_count, video.like_count_text)}`,
              `播放 ${formatKuaishouCount(video.view_count, video.view_count_text)}`,
            ].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </Pressable>
      <View style={kit.row}>
        <SmallButton label="详情与评论" onPress={() => onOpenDetail(video)} />
        {video.author_id && onOpenAuthor ? (
          <SmallButton label="作者主页" onPress={() => onOpenAuthor(video.author_id!)}>
            <UserRound size={14} color={color.text} />
          </SmallButton>
        ) : null}
        {onDownload ? (
          <SmallButton label="无水印下载" onPress={() => onDownload(video)}>
            <Download size={14} color={color.text} />
          </SmallButton>
        ) : null}
        <SmallButton label="原链接" onPress={() => void Linking.openURL(video.url).catch(() => undefined)}>
          <ExternalLink size={14} color={color.text} />
        </SmallButton>
      </View>
      <SaveContentControl
        connection={connection}
        item={{
          platform: "kuaishou",
          accountId,
          contentId: video.photo_id,
          title: video.title || video.photo_id,
          author: video.author,
          url: video.url,
          coverUrl: video.cover_url,
          mediaType: video.is_atlas ? "image" : "video",
        }}
      />
    </View>
  );
}

export function KuaishouFeedWorkspace({ connection, accountId, onOpenAuthor }: SessionProps) {
  const [channelId, setChannelId] = useState("00");
  const [videos, setVideos] = useState<KuaishouVideo[]>([]);
  const [pcursor, setPcursor] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [downloadNotice, setDownloadNotice] = useState("");
  const [selectedVideo, setSelectedVideo] = useState<KuaishouVideo | null>(null);

  const loadFeed = useCallback((hotChannelId: string, cursor = "", append = false) => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void readKuaishouFeed(connection, accountId, { hotChannelId, pcursor: cursor }, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setVideos((current) => {
        if (!append) return result.videos;
        const seen = new Set(current.map((item) => item.photo_id));
        return [...current, ...result.videos.filter((item) => !seen.has(item.photo_id))];
      });
      setPcursor(result.pcursor || "");
      setHasMore(result.has_more);
      setLoading(false);
    }, (err) => {
      if (controller.signal.aborted) return;
      setError(messageOf(err, "快手推荐流读取失败，请重试。"));
      setLoading(false);
    });
    return () => controller.abort();
  }, [accountId, connection]);

  useEffect(() => loadFeed(channelId, "", false), [channelId, loadFeed]);

  const handleQuickDownload = async (video: KuaishouVideo) => {
    setDownloadNotice("");
    try {
      await startKuaishouDownload(connection, accountId, video.url, "auto");
      setDownloadNotice(`已开始无水印下载：${video.title || video.photo_id}（可在「探索 → 作品与下载」或「内容库 → 快手」保存文件）`);
    } catch (err) {
      setError(messageOf(err, "启动下载失败。"));
    }
  };

  if (selectedVideo) {
    return (
      <KuaishouVideoDetail
        connection={connection}
        accountId={accountId}
        target={selectedVideo.photo_id}
        initialVideo={selectedVideo}
        onOpenAuthor={onOpenAuthor}
        onBack={() => setSelectedVideo(null)}
      />
    );
  }

  return (
    <ScrollView testID="kuaishou-feed-workspace" style={{ flex: 1 }} contentContainerStyle={style.page}>
      <Panel
        title="快手推荐流"
        subtitle={videos.length ? `已加载 ${videos.length} 条作品` : undefined}
        extra={<SmallButton label="换一批" disabled={loading} onPress={() => void loadFeed(channelId, "", false)}><RefreshCw size={14} color={color.text} /></SmallButton>}
      >
        <Segmented
          small
          value={channelId}
          options={KUAISHOU_HOT_CHANNELS.map((item) => ({ value: item.id, label: item.label }))}
          onChange={setChannelId}
        />
        {downloadNotice ? <Text style={kit.body}>{downloadNotice}</Text> : null}
        {error ? <ErrorLine text={error} onRetry={() => void loadFeed(channelId, "", false)} /> : null}
        {loading && !videos.length ? (
          <Loading label="正在读取快手推荐视频" />
        ) : videos.length ? (
          <View style={styles.list}>
            {videos.map((video) => (
              <VideoCard
                key={video.photo_id}
                video={video}
                connection={connection}
                accountId={accountId}
                onOpenDetail={setSelectedVideo}
                onOpenAuthor={onOpenAuthor}
                onDownload={(item) => void handleQuickDownload(item)}
              />
            ))}
          </View>
        ) : (
          <Empty small text="当前频道暂未返回推荐作品，可切换频道或稍后刷新。" />
        )}
        {hasMore ? (
          <View style={kit.row}>
            <SmallButton label={loading ? "加载中…" : "加载更多推荐"} disabled={loading} onPress={() => void loadFeed(channelId, pcursor, true)} />
          </View>
        ) : null}
      </Panel>
    </ScrollView>
  );
}

function LiveStreamVideo({ streamUrl }: { streamUrl: string | null }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playError, setPlayError] = useState("");

  useEffect(() => {
    setPlayError("");
    if (Platform.OS !== "web" || !streamUrl || !videoRef.current) return undefined;
    const video = videoRef.current;
    let hlsInstance: { destroy: () => void } | null = null;
    let cancelled = false;

    const attach = async () => {
      if (streamUrl.includes(".m3u8")) {
        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = streamUrl;
          void video.play().catch(() => undefined);
          return;
        }
        try {
          const mod = await import("hls.js");
          const Hls = mod.default;
          if (cancelled || !videoRef.current) return;
          if (Hls.isSupported()) {
            const hls = new Hls({ lowLatencyMode: true });
            hlsInstance = hls;
            hls.loadSource(streamUrl);
            hls.attachMedia(video);
            hls.on(Hls.Events.ERROR, (_event, data) => {
              if (data.fatal) setPlayError("HLS 播放中断，可尝试切换清晰度或重新进房。");
            });
            return;
          }
        } catch {
          // fall through to direct src
        }
      }
      video.src = streamUrl;
      void video.play().catch(() => undefined);
    };
    void attach();
    return () => {
      cancelled = true;
      hlsInstance?.destroy();
      video.removeAttribute("src");
      video.load();
    };
  }, [streamUrl]);

  if (Platform.OS !== "web" || !streamUrl) {
    return <Empty small text="当前直播间暂无可直接播放的 HLS/FLV 清晰度流。" />;
  }
  return (
    <View style={{ gap: 8 }}>
      <video ref={videoRef} controls autoPlay playsInline style={liveVideoStyle} />
      {playError ? <ErrorLine text={playError} /> : null}
    </View>
  );
}

export function KuaishouExploreWorkspace({
  connection,
  accountId,
  initialAuthor,
  onUseInitialAuthor,
}: ExploreProps) {
  const [tab, setTab] = useState<ExploreTab>("search");
  const [selectedVideo, setSelectedVideo] = useState<{ target: string; initial?: KuaishouVideo | null } | null>(null);

  // 搜索状态
  const [keyword, setKeyword] = useState("");
  const [searchVideos, setSearchVideos] = useState<KuaishouVideo[]>([]);
  const [searchCursor, setSearchCursor] = useState("");
  const [searchSessionId, setSearchSessionId] = useState("");
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");

  // 创作者主页状态
  const [authorQuery, setAuthorQuery] = useState("");
  const [profile, setProfile] = useState<KuaishouProfile | null>(null);
  const [profileVideos, setProfileVideos] = useState<KuaishouVideo[]>([]);
  const [profileCursor, setProfileCursor] = useState("");
  const [profileHasMore, setProfileHasMore] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");

  // 作品直达与下载队列状态
  const [downloadTarget, setDownloadTarget] = useState("");
  const [downloadQuality, setDownloadQuality] = useState<KuaishouQualityOption>("auto");
  const [downloads, setDownloads] = useState<KuaishouDownloadJob[]>([]);
  const [downloadError, setDownloadError] = useState("");
  const [downloadBusy, setDownloadBusy] = useState(false);

  // 直播间状态
  const [liveInput, setLiveInput] = useState("");
  const [liveState, setLiveState] = useState<KuaishouLiveRoomState | null>(null);
  const [liveMessages, setLiveMessages] = useState<KuaishouLiveMessage[]>([]);
  const [liveQualityUrl, setLiveQualityUrl] = useState<string | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState("");
  const liveCursorRef = useRef(-1);
  const liveIdRef = useRef<string | null>(null);

  const loadAuthorProfile = useCallback(async (target: string, pcursor = "", append = false) => {
    setProfileLoading(true);
    setProfileError("");
    try {
      const res = await readKuaishouProfile(connection, accountId, {
        ...(target.trim() ? { url: target.trim() } : {}),
        pcursor,
      });
      if (!append) setProfile(res.profile);
      setProfileVideos((current) => (append ? [...current, ...res.videos] : res.videos));
      setProfileCursor(res.pcursor || "");
      setProfileHasMore(res.has_more);
    } catch (err) {
      setProfileError(messageOf(err, "读取快手用户主页失败。"));
    } finally {
      setProfileLoading(false);
    }
  }, [accountId, connection]);

  useEffect(() => {
    if (!initialAuthor) return;
    setTab("profile");
    setSelectedVideo(null);
    setAuthorQuery(initialAuthor);
    void loadAuthorProfile(initialAuthor, "", false);
    onUseInitialAuthor?.();
  }, [initialAuthor, loadAuthorProfile, onUseInitialAuthor]);

  const refreshDownloads = useCallback(async () => {
    try {
      const res = await listKuaishouDownloads(connection, accountId);
      setDownloads(res.jobs);
    } catch { /* ignore */ }
  }, [accountId, connection]);

  useEffect(() => {
    if (tab === "downloads") void refreshDownloads();
  }, [refreshDownloads, tab]);

  const hasActiveDownloads = downloads.some((job) => job.status === "queued" || job.status === "running");
  useEffect(() => {
    if (!hasActiveDownloads) return undefined;
    const timer = setInterval(() => {
      void Promise.all(
        downloads
          .filter((job) => job.status === "queued" || job.status === "running")
          .map((job) => getKuaishouDownload(connection, accountId, job.id).then((res) => res.job).catch(() => job)),
      ).then((updated) => {
        const byId = new Map(updated.map((job) => [job.id, job]));
        setDownloads((current) => current.map((job) => byId.get(job.id) ?? job));
      });
    }, 900);
    return () => clearInterval(timer);
  }, [accountId, connection, downloads, hasActiveDownloads]);

  useEffect(() => {
    if (!liveState?.id || liveState.ended) return undefined;
    const roomId = liveState.id;
    const timer = setInterval(() => {
      void readKuaishouLiveRoom(connection, accountId, roomId, liveCursorRef.current).then((next) => {
        if (liveIdRef.current !== roomId) return;
        liveCursorRef.current = next.cursor;
        setLiveState(next);
        if (next.messages.length) {
          setLiveMessages((current) => [...current, ...next.messages].slice(-200));
        }
      }).catch((err) => {
        if (liveIdRef.current === roomId) setLiveError(messageOf(err, "直播弹幕轮询中断。"));
      });
    }, 1_800);
    return () => clearInterval(timer);
  }, [accountId, connection, liveState?.ended, liveState?.id]);

  useEffect(() => () => {
    if (liveIdRef.current) {
      void closeKuaishouLiveRoom(connection, accountId, liveIdRef.current).catch(() => undefined);
    }
  }, [accountId, connection]);

  const handleSearch = async (append = false) => {
    if (!keyword.trim()) return;
    setSearchLoading(true);
    setSearchError("");
    try {
      const res = await searchKuaishouVideos(connection, accountId, {
        keyword: keyword.trim(),
        pcursor: append ? searchCursor : "",
        searchSessionId: append ? searchSessionId : "",
      });
      setSearchVideos((current) => (append ? [...current, ...res.videos] : res.videos));
      setSearchCursor(res.pcursor || "");
      setSearchSessionId(res.search_session_id || "");
      setSearchHasMore(res.has_more);
    } catch (err) {
      setSearchError(messageOf(err, "快手搜索失败，请重试。"));
    } finally {
      setSearchLoading(false);
    }
  };

  const handleStartDownload = async (urlOrId: string) => {
    if (!urlOrId.trim() || downloadBusy) return;
    setDownloadBusy(true);
    setDownloadError("");
    try {
      const { job } = await startKuaishouDownload(connection, accountId, urlOrId.trim(), downloadQuality);
      setDownloads((current) => [job, ...current.filter((item) => item.id !== job.id)]);
      setTab("downloads");
    } catch (err) {
      setDownloadError(messageOf(err, "启动无水印下载失败。"));
    } finally {
      setDownloadBusy(false);
    }
  };

  const handleSaveDownloaded = async (job: KuaishouDownloadJob) => {
    setDownloadError("");
    try {
      const { blob, fileName } = await fetchKuaishouDownloadFile(connection, accountId, job.id, job.file_name || "kuaishou-video.mp4");
      triggerFileBlobDownload(blob, fileName);
    } catch (err) {
      setDownloadError(messageOf(err, "保存文件失败。"));
    }
  };

  const handleEnterLive = async () => {
    if (!liveInput.trim() || liveLoading) return;
    setLiveLoading(true);
    setLiveError("");
    try {
      if (liveIdRef.current) {
        await closeKuaishouLiveRoom(connection, accountId, liveIdRef.current).catch(() => undefined);
      }
      const next = await openKuaishouLiveRoom(connection, accountId, liveInput.trim());
      liveIdRef.current = next.id;
      liveCursorRef.current = next.cursor;
      setLiveState(next);
      setLiveMessages(next.messages);
      setLiveQualityUrl(next.room.qualities[0]?.url ?? null);
    } catch (err) {
      setLiveError(messageOf(err, "未能打开快手直播间。"));
    } finally {
      setLiveLoading(false);
    }
  };

  const handleLeaveLive = async () => {
    const id = liveIdRef.current;
    liveIdRef.current = null;
    liveCursorRef.current = -1;
    setLiveState(null);
    setLiveMessages([]);
    setLiveQualityUrl(null);
    if (id) await closeKuaishouLiveRoom(connection, accountId, id).catch(() => undefined);
  };

  const openAuthorFromChild = (userId: string) => {
    setSelectedVideo(null);
    setTab("profile");
    setAuthorQuery(userId);
    void loadAuthorProfile(userId, "", false);
  };

  if (selectedVideo) {
    return (
      <KuaishouVideoDetail
        connection={connection}
        accountId={accountId}
        target={selectedVideo.target}
        initialVideo={selectedVideo.initial}
        onOpenAuthor={openAuthorFromChild}
        onBack={() => setSelectedVideo(null)}
      />
    );
  }

  return (
    <ScrollView testID="kuaishou-explore-workspace" style={{ flex: 1 }} contentContainerStyle={style.page} keyboardShouldPersistTaps="handled">
      <Tabs<ExploreTab>
        value={tab}
        onChange={setTab}
        options={[
          { value: "search", label: "搜索作品" },
          { value: "profile", label: "创作者主页" },
          { value: "downloads", label: `作品与下载${downloads.length ? ` (${downloads.length})` : ""}` },
          { value: "live", label: "直播间与弹幕" },
        ]}
      />

      {tab === "search" ? (
        <Panel title="搜索快手作品">
          <View style={kit.row}>
            <SearchField label="搜索快手关键词" placeholder="输入关键词搜索快手作品" value={keyword} onChange={setKeyword} onSubmit={() => void handleSearch(false)} />
            <SmallButton label={searchLoading ? "搜索中…" : "搜索"} disabled={!keyword.trim() || searchLoading} onPress={() => void handleSearch(false)}>
              <Search size={14} color={color.text} />
            </SmallButton>
          </View>
          {searchError ? <ErrorLine text={searchError} onRetry={() => void handleSearch(false)} /> : null}
          {searchLoading && !searchVideos.length ? (
            <Loading label="正在搜索快手作品" />
          ) : searchVideos.length ? (
            <View style={styles.list}>
              {searchVideos.map((video) => (
                <VideoCard
                  key={video.photo_id}
                  video={video}
                  connection={connection}
                  accountId={accountId}
                  onOpenDetail={(item) => setSelectedVideo({ target: item.photo_id, initial: item })}
                  onOpenAuthor={openAuthorFromChild}
                  onDownload={(item) => void handleStartDownload(item.url)}
                />
              ))}
            </View>
          ) : (
            <Empty small text="输入关键词即可直连检索快手作品，支持保存进跨平台内容库、查看评论或无水印下载。" />
          )}
          {searchHasMore ? (
            <View style={kit.row}>
              <SmallButton label={searchLoading ? "加载中…" : "加载更多结果"} disabled={searchLoading} onPress={() => void handleSearch(true)} />
            </View>
          ) : null}
        </Panel>
      ) : null}

      {tab === "profile" ? (
        <Panel title="快手创作者主页">
          <View style={kit.row}>
            <SearchField
              label="快手用户主页链接或 ID"
              placeholder="留空读取当前账号主页，或输入 userId / kuaishou.com/profile/..."
              value={authorQuery}
              onChange={setAuthorQuery}
              onSubmit={() => void loadAuthorProfile(authorQuery, "", false)}
            />
            <SmallButton label={profileLoading ? "读取中…" : "读取主页"} disabled={profileLoading} onPress={() => void loadAuthorProfile(authorQuery, "", false)}>
              <UserRound size={14} color={color.text} />
            </SmallButton>
          </View>
          {profileError ? <ErrorLine text={profileError} onRetry={() => void loadAuthorProfile(authorQuery, "", false)} /> : null}
          {profile ? (
            <View style={styles.profileHeader}>
              {profile.avatar ? <Image source={{ uri: profile.avatar }} style={styles.avatar} /> : null}
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={kit.strong}>{profile.nickname || profile.user_id}</Text>
                {profile.bio ? <Text style={kit.body}>{profile.bio}</Text> : null}
                <Text style={kit.muted}>
                  粉丝 {formatKuaishouCount(profile.followers, profile.followers_text)} · 关注 {formatKuaishouCount(profile.following)} · 作品 {formatKuaishouCount(profile.works)}
                </Text>
              </View>
              <SmallButton label="打开主页" onPress={() => void Linking.openURL(profile.url).catch(() => undefined)}>
                <ExternalLink size={14} color={color.text} />
              </SmallButton>
            </View>
          ) : null}
          {profileLoading && !profileVideos.length ? (
            <Loading label="正在读取主页作品" />
          ) : profileVideos.length ? (
            <View style={styles.list}>
              {profileVideos.map((video) => (
                <VideoCard
                  key={video.photo_id}
                  video={video}
                  connection={connection}
                  accountId={accountId}
                  onOpenDetail={(item) => setSelectedVideo({ target: item.photo_id, initial: item })}
                  onOpenAuthor={openAuthorFromChild}
                  onDownload={(item) => void handleStartDownload(item.url)}
                />
              ))}
            </View>
          ) : (
            <Empty small text="输入创作者 ID / 主页链接，或直接点击「读取主页」查看当前账号主页作品。" />
          )}
          {profileHasMore ? (
            <View style={kit.row}>
              <SmallButton label={profileLoading ? "加载中…" : "加载更多作品"} disabled={profileLoading} onPress={() => void loadAuthorProfile(authorQuery, profileCursor, true)} />
            </View>
          ) : null}
        </Panel>
      ) : null}

      {tab === "downloads" ? (
        <Panel
          title="作品解析与无水印下载"
          subtitle="支持单视频多清晰度下载及图文作品自动打包 ZIP"
          extra={<SmallButton label="刷新队列" onPress={() => void refreshDownloads()}><RefreshCw size={14} color={color.text} /></SmallButton>}
        >
          <View style={kit.row}>
            <SearchField
              label="快手作品链接、分享口令或作品 ID"
              placeholder="粘贴 https://www.kuaishou.com/short-video/... 或 v.kuaishou.com 短链"
              value={downloadTarget}
              onChange={setDownloadTarget}
            />
          </View>
          <View style={kit.row}>
            <Segmented
              small
              value={downloadQuality}
              options={KUAISHOU_QUALITIES.map((q) => ({ value: q.value, label: q.label }))}
              onChange={setDownloadQuality}
            />
            <SmallButton
              label="查看作品详情"
              disabled={!downloadTarget.trim()}
              onPress={() => setSelectedVideo({ target: downloadTarget.trim() })}
            />
            <SmallButton
              label={downloadBusy ? "启动中…" : "无水印下载"}
              disabled={!downloadTarget.trim() || downloadBusy}
              onPress={() => void handleStartDownload(downloadTarget)}
            >
              <Download size={14} color={color.text} />
            </SmallButton>
          </View>
          {downloadError ? <ErrorLine text={downloadError} /> : null}
          {downloads.length ? (
            <View style={styles.list}>
              {downloads.map((job) => (
                <View key={job.id} style={styles.downloadItem}>
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text numberOfLines={1} style={kit.strong}>{job.title || job.photo_id || job.url}</Text>
                    <Text style={kit.muted}>
                      {job.status === "complete"
                        ? `下载完成 · ${job.file_name || ""}${job.selected_quality ? `（${job.selected_quality}）` : ""}${job.saved_path ? ` · 副本已存` : ""}`
                        : job.status === "failed"
                          ? `失败：${job.error || "未知错误"}`
                          : `进行中 ${job.progress}%`}
                    </Text>
                  </View>
                  {job.status === "complete" && Platform.OS === "web" ? (
                    <SmallButton label="保存到本地" onPress={() => void handleSaveDownloaded(job)}>
                      <Download size={14} color={color.text} />
                    </SmallButton>
                  ) : null}
                </View>
              ))}
            </View>
          ) : (
            <Empty small text="暂无快手下载任务。" />
          )}
        </Panel>
      ) : null}

      {tab === "live" ? (
        <Panel title="快手直播间与实时弹幕" subtitle="支持 live.kuaishou.com HLS 拉流与 WebSocket Protobuf 实时弹幕">
          <View style={kit.row}>
            <SearchField
              label="快手直播间链接或主播 ID"
              placeholder="粘贴 https://live.kuaishou.com/u/... 或主播 principalId"
              value={liveInput}
              onChange={setLiveInput}
              onSubmit={() => void handleEnterLive()}
            />
            <SmallButton label={liveLoading ? "进房中…" : "进入直播间"} disabled={!liveInput.trim() || liveLoading} onPress={() => void handleEnterLive()}>
              <Radio size={14} color={color.text} />
            </SmallButton>
            {liveState ? <SmallButton label="退出直播间" onPress={() => void handleLeaveLive()} /> : null}
          </View>
          {liveError ? <ErrorLine text={liveError} /> : null}
          {liveState ? (
            <View style={{ gap: 14 }}>
              <View style={kit.between}>
                <View style={{ gap: 4 }}>
                  <Text style={kit.strong}>{liveState.room.title}</Text>
                  <Text style={kit.muted}>
                    主播：{liveState.room.anchor.name} · {liveState.ended ? "直播已结束" : "直播中"}
                    {liveState.online != null ? ` · 在线 ${formatKuaishouCount(liveState.online)}` : ""}
                    {liveState.likes != null ? ` · 点赞 ${formatKuaishouCount(liveState.likes)}` : ""}
                  </Text>
                </View>
                {liveState.room.qualities.length > 1 ? (
                  <Segmented
                    small
                    value={liveQualityUrl ?? liveState.room.qualities[0]?.url ?? ""}
                    options={liveState.room.qualities.map((q) => ({ value: q.url, label: q.name }))}
                    onChange={setLiveQualityUrl}
                  />
                ) : null}
              </View>
              <LiveStreamVideo streamUrl={liveQualityUrl} />
              <View style={styles.danmakuBox}>
                <Text style={kit.subhead}>实时弹幕（最近 {liveMessages.length} 条）</Text>
                {liveMessages.length ? liveMessages.slice(-60).map((msg) => (
                  <Text key={msg.seq} style={msg.kind === "gift" ? styles.giftLine : kit.body}>
                    <Text style={kit.strong}>{msg.user}：</Text>{msg.text}
                  </Text>
                )) : (
                  <Text style={kit.muted}>已连接弹幕通道，等待新的弹幕消息…</Text>
                )}
              </View>
            </View>
          ) : (
            <Empty small text="输入快手直播间链接或主播 ID，即可在线观看直播并实时接收 Protobuf 弹幕。" />
          )}
        </Panel>
      ) : null}
    </ScrollView>
  );
}

const liveVideoStyle = {
  display: "block",
  width: "100%",
  height: "min(56vh, 460px)",
  backgroundColor: "#000",
  objectFit: "contain",
} as const;

const styles = StyleSheet.create({
  list: { gap: 10 },
  videoCard: { gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: color.borderSoft },
  videoMain: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  thumb: { width: 126, height: 78, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  profileHeader: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: radius.small, backgroundColor: color.surfaceRaised },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: color.surfaceMuted },
  downloadItem: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: color.borderSoft },
  danmakuBox: { gap: 6, padding: 12, borderRadius: radius.small, backgroundColor: color.surfaceRaised, maxHeight: 280, overflow: "scroll" as const },
  giftLine: { color: color.amber, fontSize: 13, lineHeight: 20, backgroundColor: alpha(color.amber, 0.08), paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
});
