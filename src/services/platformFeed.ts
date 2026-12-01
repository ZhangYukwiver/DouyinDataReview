import type { PersonalVideoRecord, PersonalVideoStats } from "../domain/personalRecords";
import type { ExploreOutcome, ExplorePage } from "./explorer";
import type { PlaybackMedia } from "./localCollector";

export type FeedPlatform = "douyin" | "bilibili" | "kuaishou";
export const feedPlatformNames = { douyin: "抖音", bilibili: "B 站", kuaishou: "快手" } as const;

export interface PlatformFeedRecord extends PersonalVideoRecord {
  platform: FeedPlatform;
  nativeId: string;
  liked?: boolean | null;
  collected?: boolean | null;
}

export interface FeedComments {
  read(): Promise<ExplorePage>;
  readReplies?(id: string): Promise<ExplorePage>;
  comment?(text: string, replyTo?: string): Promise<ExploreOutcome>;
  close(): void;
}

export interface FeedMarks {
  like: boolean | null;
  collect: boolean | null;
  stats?: PersonalVideoStats;
}

export interface PlatformFeed {
  platform: FeedPlatform;
  accountId: string;
  offline?: boolean;
  close?(): void;
  read(cursor: string | null, signal: AbortSignal): Promise<{ items: PlatformFeedRecord[]; next: string | null }>;
  media(record: PlatformFeedRecord, signal: AbortSignal): Promise<PlaybackMedia>;
  marks?(record: PlatformFeedRecord, signal: AbortSignal): Promise<FeedMarks>;
  react?(record: PlatformFeedRecord, action: "like" | "collect", desired: boolean, signal: AbortSignal): Promise<ExploreOutcome>;
  comments?(record: PlatformFeedRecord): FeedComments;
  seen?(record: PlatformFeedRecord, positionSeconds: number, durationSeconds: number): Promise<void>;
}

export function isPlatformFeedRecord(record: PersonalVideoRecord): record is PlatformFeedRecord {
  return "nativeId" in record && "platform" in record && (record.platform === "bilibili" || record.platform === "kuaishou" || record.platform === "douyin");
}
