import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeDownloadProgress } from "../../services/downloadProgress";
import { Image, Linking, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { ArrowLeft, Download, ExternalLink, MessageCircle, RefreshCw, UserRound } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import {
  fetchKuaishouDownloadFile,
  formatKuaishouCount,
  formatKuaishouDuration,
  getKuaishouDownload,
  KUAISHOU_QUALITIES,
  readKuaishouComments,
  readKuaishouDetail,
  startKuaishouDownload,
  triggerFileBlobDownload,
  type KuaishouComment,
  type KuaishouDownloadJob,
  type KuaishouQualityOption,
  type KuaishouVideo,
} from "../../services/kuaishou";
import { SaveContentControl } from "./SaveContentControl";
import { Empty, ErrorLine, kit, Loading, Panel, Segmented, SmallButton } from "./CreatorKit";
import { workspaceColors as color, workspaceRadii as radius } from "./workspaceTheme";

export type KuaishouVideoDetailProps = {
  connection: ExploreConnection;
  accountId: string;
  target: string;
  initialVideo?: KuaishouVideo | null;
  onOpenAuthor?: (userId: string) => void;
  onBack?: () => void;
};

const isAbortError = (error: unknown) =>
  Boolean(error && typeof error === "object" && "name" in error && (error as { name?: unknown }).name === "AbortError");
const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

function CommentRow({
  comment,
  expanded,
  subComments,
  loading,
  onToggleReplies,
}: {
  comment: KuaishouComment;
  expanded: boolean;
  subComments?: KuaishouComment[];
  loading: boolean;
  onToggleReplies: () => void;
}) {
  const replies = subComments ?? comment.sub_comments;
  return (
    <View style={styles.comment}>
      <View style={kit.between}>
        <Text style={kit.strong}>{comment.author || "快手用户"}</Text>
        <Text style={kit.muted}>{comment.create_time ? new Date(comment.create_time).toLocaleString("zh-CN") : ""}</Text>
      </View>
      <Text selectable style={kit.body}>{comment.content || "（无内容）"}</Text>
      <View style={kit.row}>
        <Text style={kit.muted}>赞 {comment.liked_count.toLocaleString("zh-CN")}</Text>
        {(comment.reply_count > 0 || comment.has_sub_comments) ? (
          <SmallButton
            label={`${expanded ? "收起" : "查看"} ${comment.reply_count || "更多"} 条回复`}
            disabled={loading}
            onPress={onToggleReplies}
          >
            <MessageCircle size={14} color={color.text} />
          </SmallButton>
        ) : null}
      </View>
      {expanded ? (
        <View style={styles.replies}>
          {replies.length ? replies.map((reply) => (
            <View key={reply.comment_id} style={styles.reply}>
              <Text style={kit.strong}>
                {reply.author || "快手用户"}
                {reply.reply_to_name ? ` 回复 ${reply.reply_to_name}` : ""}
              </Text>
              <Text selectable style={kit.body}>{reply.content}</Text>
            </View>
          )) : (
            <Text style={kit.muted}>{loading ? "正在读取楼中楼…" : "暂无二级回复。"}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

export function KuaishouVideoDetail({
  connection,
  accountId,
  target,
  initialVideo = null,
  onOpenAuthor,
  onBack,
}: KuaishouVideoDetailProps) {
  const [detail, setDetail] = useState<KuaishouVideo | null>(initialVideo);
  const [detailLoading, setDetailLoading] = useState(!initialVideo);
  const [detailError, setDetailError] = useState("");
  const [selectedStreamUrl, setSelectedStreamUrl] = useState<string | null>(initialVideo?.play_url ?? null);
  const [downloadQuality, setDownloadQuality] = useState<KuaishouQualityOption>("auto");
  const [downloadJob, setDownloadJob] = useState<KuaishouDownloadJob | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  const [comments, setComments] = useState<KuaishouComment[]>([]);
  const [commentsCursor, setCommentsCursor] = useState("");
  const [commentsHasMore, setCommentsHasMore] = useState(false);
  const [commentsTotal, setCommentsTotal] = useState<number | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState("");
  const [expandedComment, setExpandedComment] = useState<string | null>(null);
  const [subComments, setSubComments] = useState<Record<string, KuaishouComment[]>>({});
  const [subLoading, setSubLoading] = useState<string | null>(null);
  const requestsRef = useRef<Set<AbortController>>(new Set());

  const runRead = useCallback(async <T,>(task: (signal: AbortSignal) => Promise<T>) => {
    const controller = new AbortController();
    requestsRef.current.add(controller);
    try {
      return await task(controller.signal);
    } finally {
      requestsRef.current.delete(controller);
    }
  }, []);

  const loadDetail = useCallback(() => {
    setDetailLoading(true);
    setDetailError("");
    void runRead((signal) => readKuaishouDetail(connection, accountId, target, signal)).then((video) => {
      setDetail(video);
      setSelectedStreamUrl(video.play_url ?? video.qualities[0]?.url ?? null);
      setDetailLoading(false);
    }, (error) => {
      if (isAbortError(error)) return;
      setDetailError(messageOf(error, "快手作品详情读取失败，请重试。"));
      setDetailLoading(false);
    });
  }, [accountId, connection, runRead, target]);

  useEffect(() => {
    setDetail(initialVideo);
    setSelectedStreamUrl(initialVideo?.play_url ?? initialVideo?.qualities?.[0]?.url ?? null);
    setComments([]);
    setCommentsCursor("");
    setCommentsHasMore(false);
    setCommentsTotal(null);
    setCommentsError("");
    setExpandedComment(null);
    setSubComments({});
    setDownloadJob(null);
    setDownloadError("");
    loadDetail();
    return () => {
      for (const controller of requestsRef.current) controller.abort();
      requestsRef.current.clear();
    };
  }, [accountId, connection, initialVideo, loadDetail, target]);

  const loadComments = useCallback((pcursor = "", append = false) => {
    const photoId = detail?.photo_id || target;
    setCommentsLoading(true);
    setCommentsError("");
    void runRead((signal) => readKuaishouComments(connection, accountId, { photoId, pcursor }, signal)).then((result) => {
      setComments((current) => (append ? [...current, ...result.comments] : result.comments));
      setCommentsCursor(result.pcursor || "");
      setCommentsHasMore(result.has_more);
      if (result.total_count != null) setCommentsTotal(result.total_count);
      setCommentsLoading(false);
    }, (error) => {
      if (isAbortError(error)) return;
      setCommentsError(messageOf(error, "评论读取失败，请重试。"));
      setCommentsLoading(false);
    });
  }, [accountId, connection, detail?.photo_id, runRead, target]);

  useEffect(() => {
    if (detail?.photo_id) loadComments("", false);
  }, [detail?.photo_id, loadComments]);

  useEffect(() => {
    if (!downloadJob || !["queued", "running"].includes(downloadJob.status)) return undefined;
    const timer = setInterval(() => {
      void getKuaishouDownload(connection, accountId, downloadJob.id).then((res) => {
        setDownloadJob(res.job);
      }).catch(() => undefined);
    }, 900);
    return () => clearInterval(timer);
  }, [accountId, connection, downloadJob]);

  const toggleReplies = (comment: KuaishouComment) => {
    if (expandedComment === comment.comment_id) {
      setExpandedComment(null);
      return;
    }
    setExpandedComment(comment.comment_id);
    if (subComments[comment.comment_id] || !detail?.photo_id) return;
    setSubLoading(comment.comment_id);
    void runRead((signal) => readKuaishouComments(connection, accountId, {
      photoId: detail.photo_id,
      rootCommentId: comment.comment_id,
    }, signal)).then((result) => {
      setSubComments((current) => ({ ...current, [comment.comment_id]: result.comments }));
      setSubLoading(null);
    }, (error) => {
      if (isAbortError(error)) return;
      setCommentsError(messageOf(error, "楼中楼读取失败。"));
      setSubLoading(null);
    });
  };

  const handleStartDownload = async () => {
    if (downloadBusy) return;
    setDownloadBusy(true);
    setDownloadError("");
    try {
      const { job } = await startKuaishouDownload(connection, accountId, detail?.url || target, downloadQuality);
      setDownloadJob(job);
    } catch (error) {
      setDownloadError(messageOf(error, "无法开始无水印下载。"));
    } finally {
      setDownloadBusy(false);
    }
  };

  const handleSaveDownloadedFile = async () => {
    if (!downloadJob || downloadJob.status !== "complete") return;
    setDownloadError("");
    try {
      const { blob, fileName } = await fetchKuaishouDownloadFile(
        connection,
        accountId,
        downloadJob.id,
        downloadJob.file_name || "kuaishou-video.mp4",
      );
      triggerFileBlobDownload(blob, fileName);
    } catch (error) {
      setDownloadError(messageOf(error, "浏览器保存文件失败。"));
    }
  };

  const sourceUrl = detail?.url || `https://www.kuaishou.com/short-video/${encodeURIComponent(target)}`;
  const saveItem = useMemo(() => ({
    platform: "kuaishou" as const,
    accountId,
    contentId: detail?.photo_id || target,
    title: detail?.title || detail?.photo_id || target,
    body: detail?.tags?.length ? detail.tags.map((tag) => `#${tag}`).join(" ") : null,
    author: detail?.author ?? null,
    url: sourceUrl,
    coverUrl: detail?.cover_url ?? null,
    mediaType: detail?.is_atlas ? "image" : "video",
  }), [accountId, detail, sourceUrl, target]);

  const header = (
    <View style={kit.between}>
      <View style={kit.row}>
        {onBack ? <SmallButton label="返回" onPress={onBack}><ArrowLeft size={14} color={color.text} /></SmallButton> : null}
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={styles.title}>{detail?.title || detail?.photo_id || target}</Text>
          <Text style={kit.muted}>
            {[
              detail?.photo_id || target,
              detail?.author,
              detail?.duration_ms ? formatKuaishouDuration(detail.duration_ms) : "",
              detail?.published_at ? `发布于 ${new Date(detail.published_at).toLocaleDateString("zh-CN")}` : "",
            ].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </View>
      <View style={kit.row}>
        <SmallButton label="打开快手" onPress={() => void Linking.openURL(sourceUrl).catch(() => undefined)}>
          <ExternalLink size={14} color={color.text} />
        </SmallButton>
        {detail?.author_id && onOpenAuthor ? (
          <SmallButton label="查看作者" onPress={() => onOpenAuthor(detail.author_id!)}>
            <UserRound size={14} color={color.text} />
          </SmallButton>
        ) : null}
      </View>
    </View>
  );

  if (detailLoading && !detail) {
    return <View style={[styles.root, styles.stateRoot]}>{header}<Loading label="正在读取快手作品详情" /></View>;
  }
  if (detailError && !detail) {
    return <View style={[styles.root, styles.stateRoot]}>{header}<ErrorLine text={detailError} onRetry={loadDetail} /></View>;
  }
  if (!detail) {
    return <View style={[styles.root, styles.stateRoot]}>{header}<Empty text="没有找到这个快手作品。" /></View>;
  }

  return (
    <ScrollView testID="kuaishou-video-detail" style={styles.root} contentContainerStyle={styles.content}>
      {header}
      {detailError ? <ErrorLine text={detailError} onRetry={loadDetail} /> : null}

      <View style={styles.hero}>
        {detail.cover_url ? <Image source={{ uri: detail.cover_url }} style={styles.cover} resizeMode="cover" /> : null}
        <View style={styles.heroCopy}>
          <Text style={kit.muted}>
            赞 {formatKuaishouCount(detail.like_count, detail.like_count_text)} · 播放 {formatKuaishouCount(detail.view_count, detail.view_count_text)} · 评论 {formatKuaishouCount(detail.comment_count)}
          </Text>
          {detail.tags.length ? (
            <View style={kit.row}>
              {detail.tags.map((tag) => <Text key={tag} style={styles.tag}>#{tag}</Text>)}
            </View>
          ) : null}
          <Text style={kit.muted}>作品地址：{sourceUrl}</Text>
          <SaveContentControl connection={connection} item={saveItem} />
        </View>
      </View>

      <Panel
        title={detail.is_atlas ? "图文画廊" : "播放预览"}
        subtitle={detail.is_atlas ? `共 ${detail.images.length} 张图片` : `${detail.qualities.length || 1} 路清晰度`}
        extra={<SmallButton label="刷新详情" disabled={detailLoading} onPress={loadDetail}><RefreshCw size={14} color={color.text} /></SmallButton>}
      >
        {detail.is_atlas && detail.images.length ? (
          <View style={styles.atlasGrid}>
            {detail.images.map((uri, index) => (
              <Image key={`${uri}-${index}`} source={{ uri }} style={styles.atlasImage} resizeMode="cover" />
            ))}
          </View>
        ) : (
          <>
            {detail.qualities.length > 1 ? (
              <Segmented
                small
                value={selectedStreamUrl ?? detail.qualities[0]?.url ?? ""}
                options={detail.qualities.map((q) => ({ value: q.url, label: q.label || q.key }))}
                onChange={setSelectedStreamUrl}
              />
            ) : null}
            {Platform.OS === "web" && (selectedStreamUrl || detail.play_url) ? (
              <video
                aria-label={`${detail.title || detail.photo_id}，视频播放`}
                controls
                playsInline
                poster={detail.cover_url ?? undefined}
                src={selectedStreamUrl || detail.play_url || undefined}
                style={videoStyle}
              />
            ) : (
              <Empty small text="当前作品暂无可直接预览的视频直链，可点击「打开快手」或尝试无水印下载。" />
            )}
          </>
        )}
      </Panel>

      <Panel title="无水印下载" subtitle={detail.is_atlas ? "图文作品将自动打包为 ZIP" : "支持多清晰度选择"}>
        <View style={kit.row}>
          {!detail.is_atlas ? (
            <Segmented
              small
              value={downloadQuality}
              options={KUAISHOU_QUALITIES.map((q) => ({ value: q.value, label: q.label }))}
              onChange={setDownloadQuality}
            />
          ) : null}
          <SmallButton
            label={downloadBusy ? "正在启动…" : detail.is_atlas ? "打包下载图文 ZIP" : "开始无水印下载"}
            disabled={downloadBusy}
            onPress={() => void handleStartDownload()}
          >
            <Download size={14} color={color.text} />
          </SmallButton>
          {downloadJob?.status === "complete" && Platform.OS === "web" ? (
            <SmallButton label="保存到本地" onPress={() => void handleSaveDownloadedFile()}>
              <Download size={14} color={color.accent} />
            </SmallButton>
          ) : null}
        </View>
        {downloadJob ? (
          <Text style={kit.muted}>
            {downloadJob.status === "complete"
              ? `下载完成：${downloadJob.file_name || ""}${downloadJob.selected_quality ? `（${downloadJob.selected_quality}）` : ""}${downloadJob.saved_path ? ` · 已存副本：${downloadJob.saved_path}` : ""}`
              : downloadJob.status === "failed"
                ? `下载失败：${downloadJob.error || "未知错误"}`
                : `下载中 · ${describeDownloadProgress(downloadJob.received_bytes, downloadJob.total_bytes).text}`}
          </Text>
        ) : null}
        {downloadError ? <ErrorLine feedback={{ operation: "download", platform: "kuaishou" }} text={downloadError} /> : null}
      </Panel>

      <Panel
        title="评论"
        subtitle={commentsTotal != null ? `共 ${commentsTotal.toLocaleString("zh-CN")} 条` : undefined}
        extra={<SmallButton label="刷新评论" disabled={commentsLoading} onPress={() => loadComments("", false)} />}
      >
        {commentsError ? <ErrorLine text={commentsError} onRetry={() => loadComments("", false)} /> : null}
        {commentsLoading && !comments.length ? (
          <Loading label="正在读取快手评论" />
        ) : comments.length ? (
          <View style={styles.commentList}>
            {comments.map((comment) => (
              <CommentRow
                key={comment.comment_id}
                comment={comment}
                expanded={expandedComment === comment.comment_id}
                subComments={subComments[comment.comment_id]}
                loading={subLoading === comment.comment_id}
                onToggleReplies={() => toggleReplies(comment)}
              />
            ))}
          </View>
        ) : (
          <Empty small text="暂时没有读取到评论。" />
        )}
        {commentsHasMore ? (
          <View style={kit.row}>
            <SmallButton
              label={commentsLoading ? "加载中…" : "加载更多评论"}
              disabled={commentsLoading}
              onPress={() => loadComments(commentsCursor, true)}
            />
          </View>
        ) : null}
      </Panel>
    </ScrollView>
  );
}

const videoStyle = {
  display: "block",
  width: "100%",
  height: "min(62vh, 480px)",
  backgroundColor: "#000",
  objectFit: "contain",
} as const;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  stateRoot: { padding: 28, gap: 18 },
  content: { maxWidth: 1100, width: "100%", alignSelf: "center", padding: 28, gap: 18 },
  title: { color: color.text, fontSize: 22, fontWeight: "700", maxWidth: 760 },
  hero: { flexDirection: "row", alignItems: "flex-start", flexWrap: "wrap", gap: 16, padding: 16, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  cover: { width: 220, height: 146, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  heroCopy: { flex: 1, minWidth: 260, gap: 10 },
  tag: { color: color.cyan, fontSize: 12, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: color.surfaceRaised },
  atlasGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  atlasImage: { width: 180, height: 220, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  commentList: { gap: 2 },
  comment: { gap: 7, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: color.borderSoft },
  replies: { gap: 8, marginLeft: 20, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: color.border },
  reply: { gap: 3, paddingVertical: 5 },
});
