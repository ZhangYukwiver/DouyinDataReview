import { normalizeRecord } from "../../../collector/normalizer.mjs";
import { buildAnnualIndex, buildPersonalSummary } from "../../../src/domain/annualReport.ts";
import { buildReportModel } from "../../../src/components/workspace/ReportWorkspace.tsx";
import { buildStoryData } from "../../../src/services/storyData.ts";

const types = ["watch_history", "liked_videos", "favorite_videos"];

export function annualStory(snapshot, requestedYear, fromFile) {
  const input = snapshot?.records ?? snapshot;
  if (!types.every(type => Array.isArray(input?.[type]))) throw new Error("invalid_records");
  const lists = {};
  for (const type of types) {
    lists[type] = fromFile ? input[type].map((row, index) => {
      if (!row || typeof row !== "object") throw new Error("invalid_records");
      return normalizeRecord({ ...row, id: row.id || type + ":" + (row.videoId ?? index) });
    }) : input[type];
  }
  const index = buildAnnualIndex(lists);
  const year = requestedYear ?? index.latestYear;
  const bucket = index.yearBuckets[year];
  const undated = index.coverage.recordCount - index.coverage.reliableRecordCount;
  const incomplete = types.filter(type => snapshot.directSync?.[type] === false);
  console.log(JSON.stringify({ availableYears: index.availableYears, undated, incomplete }));
  if (!bucket?.reliableEntries.length) throw new Error("no_dated_records");
  const records = { watch_history: [], liked_videos: [], favorite_videos: [] };
  for (const { type, record } of bucket.reliableEntries) records[type].push(record);

  const source = fromFile ? "archive" : "collector";
  const report = buildPersonalSummary(records, { source, partial: incomplete.length > 0 });
  const model = buildReportModel(records, [], report, []);
  const data = buildStoryData(model, {
    source, records, chatMessages: [], chatConversations: [],
    updatedAt: Number.isFinite(Date.parse(snapshot.updatedAt)) ? new Date(snapshot.updatedAt).toISOString() : null,
    warnings: incomplete,
  });
  // 未授权聊天时不能把未读当成一年零条。
  data.counts.chat = null;
  data.chat = data.lexicon.chat = data.lexicon.shared = null;
  if (data.year !== year || data.counts.events !== bucket.reliableEntries.length) throw new Error("year_mismatch");
  return data;
}
