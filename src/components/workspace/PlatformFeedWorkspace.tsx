import React, { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import type { ExploreConnection } from "../../services/explorer";
import type { PlatformFeed, PlatformFeedRecord } from "../../services/platformFeed";
import { isPlatformFeedRecord } from "../../services/platformFeed";
import { createMixedFeed } from "../../services/mixedFeed";
import { withLocalFeedSeen } from "../../services/contentLibrarySeen";
import { recordExploreWatch } from "./ExploreWorkspace";
import { zipVideoFiles } from "../../services/batchVideoDownload";
import { Empty, ErrorLine, Loading, SmallButton } from "./CreatorKit";
import type { RecordDownloadState } from "./LegacyContentWorkspace";
import { RecordVideoPlayer } from "./RecordVideoPlayer";
import { useGalleryPages } from "./useGalleryPages";

type Props = {
  connection: ExploreConnection; accountId: string;
  createSource: (connection: ExploreConnection, accountId: string) => PlatformFeed;
  additional?: { createSource: Props["createSource"]; accountId: string }[];
  onOpenRecord: (url: string) => Promise<void>;
  saveFile: (blob: Blob, fileName: string) => void;
  title: string;
  onLogin?: () => void;
};

export function PlatformFeedWorkspace({ connection, accountId, createSource, additional, onOpenRecord, saveFile, title, onLogin }: Props) {
  const accountKeys = JSON.stringify(additional?.map(s => s.accountId));
  const sources = useMemo(() => [withLocalFeedSeen(connection, createSource(connection, accountId)),
    ...(additional || []).map(s => withLocalFeedSeen(connection, s.createSource(connection, s.accountId)))], [connection.baseUrl, connection.token, accountId, createSource, accountKeys, additional?.[0]?.createSource, additional?.[1]?.createSource]);
  const scope = JSON.stringify([connection.baseUrl, connection.token, sources.map(s => [s.platform, s.accountId])]);
  const [warning, setWarning] = useState("");
  const mixed = useMemo(() => createMixedFeed(sources, setWarning), [sources]);
  useEffect(() => () => { for (const s of sources) s.close?.(); }, [sources]);
  const pages = useGalleryPages(scope, "", mixed.read, record => record.id);
  const retry = () => { mixed.retry(); pages.retry(); };
  const sourceOf = (record: PlatformFeedRecord) => sources.find(s => s.platform === record.platform)!;
  const [downloads, setDownloads] = useState<Record<string, RecordDownloadState>>({});
  const [downloadError, setDownloadError] = useState("");
  const requests = useRef(new Map<string, AbortController>());
  useEffect(() => () => { for (const request of requests.current.values()) request.abort(); requests.current.clear(); }, [scope]);
  const download = async (record: PlatformFeedRecord) => {
    if (requests.current.has(record.id)) return;
    const request = new AbortController();
    requests.current.set(record.id, request);
    setDownloadError(""); setDownloads(current => ({ ...current, [record.id]: "running" }));
    try {
      const media = await sourceOf(record).media(record, request.signal);
      const blob = async (url: string) => {
        const response = await fetch(url, { signal: request.signal, referrerPolicy: "no-referrer" });
        if (!response.ok) throw new Error("媒体下载失败，请重试。");
        return response.blob();
      };
      const name = (record.title || record.nativeId).replace(/[\\/:*?"<>|]/gu, "_").slice(0, 80);
      if (typeof media === "string") saveFile(await blob(media), name + ".mp4");
      else if ("article" in media) saveFile(new Blob([media.article.markdown], { type: "text/markdown" }), name + ".md");
      else {
        const files = [];
        for (const [index, image] of media.images.entries()) {
          const data = await blob(image.url);
          files.push({ blob: data, fileName: (index + 1) + "." + (data.type.split("/")[1] || "jpg") });
          if (image.live) files.push({ blob: await blob(image.live), fileName: (index + 1) + ".mp4" });
        }
        if (media.music) files.push({ blob: await blob(media.music), fileName: "配乐.mp3" });
        saveFile(await zipVideoFiles(files), name + ".zip");
      }
      setDownloads(current => ({ ...current, [record.id]: "complete" }));
    } catch (error) {
      if (!request.signal.aborted) {
        setDownloads(current => ({ ...current, [record.id]: "failed" }));
        setDownloadError(error instanceof Error ? error.message : "媒体下载失败");
      }
    } finally { requests.current.delete(record.id); request.abort(); }
  };
  const feed = pages.feed;
  const first = feed?.items[0];
  if (!first) return <View style={{ padding: 24, gap: 12, alignItems: "flex-start" }}>{feed?.error ? <><ErrorLine text={feed.error} onRetry={retry} />
    {onLogin && <SmallButton label="前往登录" onPress={onLogin} />}</>
    : feed && !feed.loading ? <Empty text="当前没有可播放的推荐作品。" /> : <Loading label={"正在读取" + title} />}</View>;
  return <View testID={(additional ? "all" : sources[0]!.platform) + "-feed-workspace"} style={{ flex: 1, minHeight: 0 }}>
    {downloadError && <ErrorLine text={downloadError} />}
    {warning && !feed.error && <ErrorLine text={warning} onRetry={retry} />}
    <RecordVideoPlayer key={scope} record={first} records={feed.items} title={title} feedSources={sources} accountId={accountId}
      commentsConnection={connection} onOpenRecord={onOpenRecord} downloadStates={downloads}
      onSeen={sources.some(s => s.platform === "douyin" && !s.offline) ? (item, previous) => recordExploreWatch(connection, item, previous) : undefined}
      onLoadVideo={(record, signal) => {
        if (!isPlatformFeedRecord(record)) throw new Error("作品来源无效。");
        return sourceOf(record).media(record, signal);
      }}
      onDownload={record => { if (isPlatformFeedRecord(record)) void download(record); }}
      feedError={feed.error} onReachEnd={feed.error ? retry : feed.hasMore ? pages.loadMore : undefined} />
  </View>;
}
