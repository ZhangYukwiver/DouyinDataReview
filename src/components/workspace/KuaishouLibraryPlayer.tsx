import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { workspaceRequest, type LibraryItem } from "../../services/contentWorkspace";
import type { ExploreConnection } from "../../services/explorer";
import { ErrorLine, Loading } from "./CreatorKit";

export function KuaishouLibraryPlayer({ connection, item, localVideo }: {
  connection: ExploreConnection; item: LibraryItem; localVideo?: string | null;
}) {
  const [renew, setRenew] = useState(0);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<{ attempt: number; url?: string }>();
  const saved = localVideo || item.media?.videoUrls[0];
  const lookup = item.mediaType !== "image" && (!saved || renew > 0);
  useEffect(() => {
    if (!lookup) return;
    const controller = new AbortController();
    workspaceRequest<{ item: LibraryItem }>(connection, "/v1/library/items/" + encodeURIComponent(item.key) + "?refreshMedia=1", { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ attempt: renew, url: data.item.media?.videoUrls[0] }); },
        () => { if (!controller.signal.aborted) setResult({ attempt: renew }); });
    return () => controller.abort();
  }, [lookup, renew, item.key, connection.baseUrl, connection.token]);
  if (item.mediaType === "image" && item.media?.images.length) return <View style={{ gap: 8 }}>
    {item.media.images.map((url, i) => <img key={url + i} src={url} alt={item.title + " · " + (i + 1)} style={{ maxWidth: "100%", maxHeight: 520, objectFit: "contain" }} />)}
  </View>;
  if (lookup && result?.attempt !== renew) return <Loading label="正在读取快手作品当前的播放地址" />;
  const src = lookup ? result?.url : saved;
  if (!src || failed) return <ErrorLine text="快手暂未返回可播放的媒体，可重试或打开原作品。" onRetry={() => { setFailed(false); setRenew(n => n + 1); }} />;
  return <video key={src} controls playsInline preload="metadata" aria-label={item.title + "，视频播放"} src={src} poster={item.coverUrl ?? undefined}
    style={{ width: "100%", height: "min(65vh, 520px)", background: "#111", objectFit: "contain" }}
    onError={() => { if (!lookup) setRenew(n => n + 1); else setFailed(true); }} />;
}
