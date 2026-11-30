import { closeExplore, readExplore, type ExploreConnection, type ExploreVideo } from "./explorer";
import { loadCollectorVideo, LocalCollectorError } from "./localCollector";
import { loadFeedWords } from "./appStyle";
import { readFeedPreferences } from "./feedPreferences";
import { waitForCollector } from "./videoFeed";
import type { PlatformFeed, PlatformFeedRecord } from "./platformFeed";

export function createDouyinFeed(connection: ExploreConnection, accountId: string): PlatformFeed {
  const sessions = new Set<string>();
  let current: string | undefined;
  let batch = 0;
  return {
    platform: "douyin", accountId,
    async read(_cursor, signal) {
      const words = loadFeedWords().split("\n").map(word => word.trim()).filter(Boolean);
      void readFeedPreferences(connection.baseUrl, connection.token).catch(() => {});
      const request = (sessionId?: string) => waitForCollector(() => readExplore(connection, { kind: "feed", sessionId, words }, signal), signal);
      const page = await request(current).catch(error => {
        if (current && error instanceof LocalCollectorError && error.code === "session_expired") return request();
        throw error;
      });
      sessions.add(page.sessionId);
      current = page.limited || page.hasMore === false ? undefined : page.sessionId;
      const items: PlatformFeedRecord[] = (page.items as ExploreVideo[]).flatMap(item => item.url && item.videoId && item.mediaType !== "live"
        ? [{ ...item, platform: "douyin", nativeId: item.videoId, id: "douyin:" + item.videoId }] : []);
      return { items, next: String(++batch) };
    },
    media: (item, signal) => loadCollectorVideo(connection.baseUrl, connection.token, item.url!, signal),
    close() { if (sessions.size) void closeExplore(connection, [...sessions]).catch(() => {}); sessions.clear(); },
  };
}
