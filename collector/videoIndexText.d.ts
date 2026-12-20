import type { PersonalVideoRecord } from "../src/domain/personalRecords";
import type { VideoTrack } from "../src/services/knowledge";

export function videoDescription(record: PersonalVideoRecord): string;
export function videoSegments(kind: VideoTrack["kind"], lines: VideoTrack["lines"]): Array<VideoTrack["lines"][number] & { kind: VideoTrack["kind"] }>;
