import type { ExploreConnection } from "./explorer";
import { workspaceRequest } from "./contentWorkspace";
import type { PlatformFeed, PlatformFeedRecord } from "./platformFeed";

const LOCAL_SEEN_PLATFORMS = new Set(["bilibili", "kuaishou"]);

/**
 * Feed playback observations stay in the collector's local content index.
 * There is intentionally no platform API call here: leaving a card records
 * local history only and never changes the remote Bilibili/Kuaishou account.
 */
export async function recordPlatformFeedSeen(
  connection: ExploreConnection,
  source: Pick<PlatformFeed, "platform" | "accountId">,
  record: PlatformFeedRecord,
  positionSeconds: number,
  durationSeconds: number,
): Promise<void> {
  if (!LOCAL_SEEN_PLATFORMS.has(source.platform)) return;
  await workspaceRequest(connection, "/v1/library/seen", {
    method: "POST",
    body: {
      platform: source.platform,
      accountId: source.accountId,
      contentId: record.nativeId,
      title: record.title,
      author: record.author,
      authorId: record.authorId,
      url: record.url,
      coverUrl: record.coverUrl,
      mediaType: record.mediaType,
      publishedAt: record.publishedAt,
      durationSeconds,
      positionSeconds,
      stats: record.stats,
    },
  });
}

/** Attach local watch-history persistence without changing the platform feed implementation. */
export function withLocalFeedSeen(connection: ExploreConnection, source: PlatformFeed): PlatformFeed {
  if (!LOCAL_SEEN_PLATFORMS.has(source.platform)) return source;
  return {
    ...source,
    seen: (record, positionSeconds, durationSeconds) => recordPlatformFeedSeen(connection, source, record, positionSeconds, durationSeconds),
  };
}

