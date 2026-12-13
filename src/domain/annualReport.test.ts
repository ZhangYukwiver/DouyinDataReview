import { describe, expect, it } from "vitest";

import {
  ANNUAL_CARD_IDS,
  buildAnnualIndex,
  buildAnnualReport,
  buildPersonalSummary,
  type AnnualCreatorsData,
  type AnnualHighlightsData,
  type AnnualInterestsData,
  type AnnualKeptData,
  type AnnualMonthlyData,
  type AnnualOverviewData,
  type AnnualRhythmData,
  type AnnualSummaryData,
} from "./annualReport";
import {
  createEmptyPersonalRecords,
  type PersonalRecordCollection,
  type PersonalRecordType,
  type PersonalVideoRecord,
} from "./personalRecords";

function record(
  id: string,
  occurredAt: string | null,
  extra: Partial<PersonalVideoRecord> = {},
): PersonalVideoRecord {
  return {
    id,
    title: `video ${id}`,
    author: null,
    occurredAt,
    url: null,
    ...extra,
  };
}

function recordsOf(
  values: Partial<Record<PersonalRecordType, PersonalVideoRecord[]>>,
): PersonalRecordCollection {
  return { ...createEmptyPersonalRecords(), ...values };
}

function cardData<T>(report: ReturnType<typeof buildAnnualReport>, id: string): T {
  return report.cards.find((card) => card.id === id)!.data as T;
}

describe("annual report domain", () => {
  it("breaks tied highlights by the merged event time and preserves the Shanghai year boundary", () => {
    const metadata = { durationSeconds: 60, stats: { diggCount: 9 } };
    const records = recordsOf({ watch_history: [
      record("early", "2025-12-31T15:59:59Z", { ...metadata, videoId: "repeat" }),
      record("mid", "2025-12-31T16:00:00Z", { ...metadata, videoId: "other" }),
      record("late", "2025-12-31T16:59:59Z", { ...metadata, videoId: "repeat" }),
    ] });
    const options = { source: "collector" };
    const index = buildAnnualIndex(records, options);
    expect(index.availableYears).toEqual([2025, 2026]);
    expect(index.entries.map(entry => entry.zoned?.hour)).toEqual([23, 0, 0]);
    const highlights = cardData<AnnualHighlightsData>(buildPersonalSummary(records, options), "highlights");
    expect(highlights.first?.title).toBe("video early");
    expect(highlights.last?.title).toBe("video late");
    expect(highlights.longest?.videoId).toBe("other");
    expect(highlights.mostEngaged?.videoId).toBe("other");
  });

  it("summarizes all current records without requiring dates", () => {
    const watch = Array.from({ length: 55 }, (_, index) => record(`watch-${index}`, null, {
      videoId: index === 0 ? "shared" : `watch-${index}`,
      author: "样本作者",
      authorId: "author-sample",
      occurredAtSource: "unknown",
      topics: ["旅行"],
      durationSeconds: index === 0 ? 180 : 30,
      stats: index === 0 ? { diggCount: 20, commentCount: 5 } : null,
    }));
    const summary = buildPersonalSummary(recordsOf({
      watch_history: watch,
      liked_videos: [record("liked-shared", null, {
        videoId: "shared",
        author: "样本作者",
        authorId: "author-sample",
        occurredAtSource: "unknown",
        topics: ["旅行"],
      })],
      favorite_videos: [record("favorite-shared", null, {
        videoId: "shared",
        author: "样本作者",
        authorId: "author-sample",
        occurredAtSource: "unknown",
      })],
    }));

    expect(summary.status).toBe("ok");
    expect(summary.periodLabel).toBe("当前样本");
    expect(summary.cards.map((card) => card.id)).toEqual(ANNUAL_CARD_IDS);
    const overview = cardData<AnnualOverviewData>(summary, "overview");
    const creators = cardData<AnnualCreatorsData>(summary, "creators");
    const interests = cardData<AnnualInterestsData>(summary, "interests");
    const kept = cardData<AnnualKeptData>(summary, "kept");
    const highlights = cardData<AnnualHighlightsData>(summary, "highlights");
    const recap = cardData<AnnualSummaryData>(summary, "summary");
    expect(overview.counts).toEqual({ watch: 55, liked: 1, favorite: 1, total: 55, watchEvents: 55, likedEvents: 1, favoriteEvents: 1 });
    expect(creators.top[0]).toMatchObject({ name: "样本作者", count: 55, events: 57 });
    expect(interests.topics[0]).toEqual({ name: "旅行", count: 1 });
    expect(kept.allThree).toBe(1);
    expect(highlights.longest?.videoId).toBe("shared");
    expect(highlights.mostEngaged?.videoId).toBe("shared");
    expect(recap.metrics.totalUniqueVideos).toBe(55);
    expect(summary.overview.status).toBe("ok");
    expect(summary.rhythm.status).toBe("insufficient");
    expect(summary.monthly.status).toBe("insufficient");
    expect(summary.highlights.status).toBe("ok");
    expect(summary.overview.notices).toContain("57 条记录已进入内容统计，但未进入时间图表");
  });

  it("keeps cross-year samples together while leaving annual charts unmerged", () => {
    const summary = buildPersonalSummary(recordsOf({
      watch_history: [
        record("older", "2024-05-01T00:00:00Z", { videoId: "older", occurredAtSource: "platform_action" }),
        record("newer", "2025-06-01T00:00:00Z", { videoId: "newer", occurredAtSource: "platform_action" }),
      ],
      liked_videos: [record("undated", null, { videoId: "undated", occurredAtSource: "unknown", topics: ["样本"] })],
    }));

    const overview = cardData<AnnualOverviewData>(summary, "overview");
    const highlights = cardData<AnnualHighlightsData>(summary, "highlights");
    expect(overview.counts.total).toBe(3);
    expect(overview.activeDays).toBe(2);
    expect(overview.dateRange).toMatchObject({ start: "2024-05-01", end: "2025-06-01" });
    expect(overview.calendar).toEqual([]);
    expect(summary.monthly).toMatchObject({ status: "insufficient", reason: "当前样本没有可按月比较的可靠喜欢或收藏时间" });
    expect(highlights.first?.videoId).toBe("older");
    expect(highlights.last?.videoId).toBe("newer");
  });

  it("buckets strict action times at the Asia/Shanghai year boundary", () => {
    const records = recordsOf({
      watch_history: [
        record("before", "2024-12-31T15:59:59.000Z", {
          videoId: "before",
          occurredAtSource: "platform_action",
        }),
        record("after", "2024-12-31T16:00:00.000Z", {
          videoId: "after",
          occurredAtSource: "archive_action",
        }),
        record("unknown", "2025-06-01T00:00:00.000Z", {
          videoId: "unknown",
          occurredAtSource: "unknown",
        }),
        record("published-only", null, {
          videoId: "published-only",
          publishedAt: "2025-02-01T00:00:00.000Z",
          occurredAtSource: "platform_action",
        }),
      ],
    });

    const index = buildAnnualIndex(records, { now: "2026-08-11T00:00:00+08:00" });
    expect(index.availableYears).toEqual([2024, 2025]);
    expect(index.defaultYear).toBe(2025);

    const report2025 = buildAnnualReport(index, 2025);
    const overview = cardData<AnnualOverviewData>(report2025, "overview");
    expect(overview.counts.watch).toBe(1);
    expect(overview.dateRange?.start).toBe("2025-01-01");
    expect(report2025.coverage.unknownSourceRecordCount).toBe(1);
    expect(report2025.snapshotCoverage.undatedRecordCount).toBe(1);
    expect(report2025.cards.map((card) => card.id)).toEqual(ANNUAL_CARD_IDS);
  });

  it("keeps watching out of preference changes and preference content", () => {
    const summary = buildPersonalSummary(recordsOf({
      watch_history: Array.from({ length: 20 }, (_, index) => record(`watch-${index}`, `2025-12-${String(index + 1).padStart(2, "0")}T00:00:00Z`, {
        videoId: `watch-${index}`,
        occurredAtSource: "platform_action",
        topics: ["不应进入偏好"],
      })),
      liked_videos: [
        record("liked-january", "2025-01-10T00:00:00Z", { videoId: "liked-january", occurredAtSource: "platform_action", topics: ["咖啡"] }),
        record("liked-february", "2025-02-10T00:00:00Z", { videoId: "liked-february", occurredAtSource: "platform_action", topics: ["手作"] }),
      ],
      favorite_videos: [
        record("favorite-february", "2025-02-11T00:00:00Z", { videoId: "favorite-february", occurredAtSource: "platform_action", topics: ["手作"] }),
      ],
    }));

    const monthly = cardData<AnnualMonthlyData>(summary, "monthly");
    const interests = cardData<AnnualInterestsData>(summary, "interests");
    expect(summary.monthly.status).toBe("ok");
    expect(monthly.seriesAvailability).toEqual({ liked: true, favorite: true });
    expect(monthly.peakMonth).toEqual({ month: 2, label: "2月", count: 2 });
    expect(monthly.months[11]).toMatchObject({ liked: 0, favorite: 0 });
    expect(interests.topics).toEqual([
      { name: "手作", count: 2 },
      { name: "咖啡", count: 1 },
    ]);
  });

  it("parses timestamps without an offset as Shanghai wall time", () => {
    const index = buildAnnualIndex(recordsOf({
      watch_history: [record("local", "2025-01-01 00:30:00", {
        videoId: "local",
        occurredAtSource: "archive_action",
      })],
    }), { now: "2026-01-01T00:00:00+08:00" });

    const entry = index.entries[0]!;
    expect(entry.occurredAt).toBe("2024-12-31T16:30:00.000Z");
    expect(entry.zoned?.date).toBe("2025-01-01");
  });

  it("uses all collected videoId sets for overlaps, not the selected annual rows", () => {
    const records = recordsOf({
      watch_history: [
        record("w-shared", "2025-01-10T00:00:00Z", {
          videoId: "shared",
          occurredAtSource: "platform_action",
        }),
        record("w-triple", "2024-01-10T00:00:00Z", {
          videoId: "triple",
          occurredAtSource: "platform_action",
        }),
        record("legacy-only", "2025-01-10T00:00:00Z", {
          occurredAtSource: "platform_action",
        }),
      ],
      liked_videos: [
        record("l-shared", null, { videoId: "shared" }),
        record("l-triple", null, { videoId: "triple" }),
      ],
      favorite_videos: [record("f-triple", null, { videoId: "triple" })],
    });
    const report = buildAnnualReport(buildAnnualIndex(records), 2025);
    const kept = cardData<AnnualKeptData>(report, "kept");

    expect(kept.scope).toBe("all_snapshot");
    expect(kept.pairwise).toEqual({ watchLiked: 2, watchFavorite: 1, likedFavorite: 1 });
    expect(kept.allThree).toBe(1);
    expect(kept.comparableVideoCount).toBe(2);
    expect(kept.unknownIdRecordCount).toBe(1);
  });

  it("degrades overlap when only legacy category ids are available", () => {
    const report = buildAnnualReport(buildAnnualIndex(recordsOf({
      watch_history: [record("watch_history-same", "2025-01-01T00:00:00Z", { occurredAtSource: "platform_action" })],
      liked_videos: [record("liked_videos-same", null)],
    })), 2025);

    const keptCard = report.cards.find((card) => card.id === "kept")!;
    expect(keptCard.status).toBe("insufficient");
    expect((keptCard.data as AnnualKeptData).comparableVideoCount).toBe(0);
  });

  it("creates a full leap-year calendar and withholds a rhythm persona below thresholds", () => {
    const report = buildAnnualReport(buildAnnualIndex(recordsOf({
      watch_history: [record("one", "2024-02-29T01:00:00Z", {
        videoId: "one",
        occurredAtSource: "platform_action",
      })],
    }), { now: "2025-01-01T00:00:00+08:00" }), 2024);

    const overview = cardData<AnnualOverviewData>(report, "overview");
    const rhythmCard = report.cards.find((card) => card.id === "rhythm")!;
    const rhythm = rhythmCard.data as AnnualRhythmData;
    expect(overview.calendar).toHaveLength(366);
    expect(overview.calendar.find((day) => day.date === "2024-02-29")?.count).toBe(1);
    expect(rhythmCard.status).toBe("insufficient");
    expect(rhythm.personality).toBeNull();
    expect(rhythm.heatmap).toHaveLength(168);
  });

  it("uses deterministic tie-breaking and reuses card results in Bento", () => {
    const watch: PersonalVideoRecord[] = [];
    for (let day = 1; day <= 14; day += 1) {
      const padded = String(day).padStart(2, "0");
      watch.push(record(`a-${day}`, `2025-01-${padded}T04:00:00Z`, {
        videoId: `a-${day}`,
        author: day % 2 ? "阿青" : "北川",
        authorId: day % 2 ? "author-a" : "author-b",
        occurredAtSource: "platform_action",
        topics: day === 1 ? ["旅行"] : [],
        durationSeconds: 30,
      }));
    }
    for (let index = 14; index < 20; index += 1) {
      watch.push(record(`extra-${index}`, "2025-01-14T04:00:00Z", {
        videoId: `extra-${index}`,
        author: index % 2 ? "阿青" : "北川",
        authorId: index % 2 ? "author-a" : "author-b",
        occurredAtSource: "platform_action",
        title: index === 14 ? "#旅行 的一天" : `video ${index}`,
      }));
    }

    const report = buildAnnualReport(buildAnnualIndex(recordsOf({
      watch_history: watch,
      liked_videos: [
        record("preference-a", "2025-01-01T04:00:00Z", { videoId: "preference-a", occurredAtSource: "platform_action", topics: ["旅行"] }),
        record("preference-b", "2025-01-02T04:00:00Z", { videoId: "preference-b", occurredAtSource: "platform_action", title: "#旅行 的一天" }),
      ],
    }), {
      now: "2026-01-01T00:00:00+08:00",
    }), 2025);
    const rhythm = cardData<AnnualRhythmData>(report, "rhythm");
    const creators = cardData<AnnualCreatorsData>(report, "creators");
    const interests = cardData<AnnualInterestsData>(report, "interests");
    const overview = cardData<AnnualOverviewData>(report, "overview");
    const summary = cardData<AnnualSummaryData>(report, "summary");

    expect(report.cards.find((card) => card.id === "rhythm")?.status).toBe("ok");
    expect(rhythm.personality).not.toBeNull();
    expect(creators.top.map((creator) => creator.name)).toEqual(["阿青", "北川"]);
    expect(interests.topics[0]).toEqual({ name: "旅行", count: 2 });
    expect(summary.metrics.activeDays).toBe(overview.activeDays);
    expect(summary.metrics.topCreator).toEqual(creators.top[0]);
    expect(summary.metrics.topTopic).toEqual(interests.topics[0]);
  });

  it("fills a missing authorId only from the same video", () => {
    const report = buildAnnualReport(buildAnnualIndex(recordsOf({
      watch_history: [
        record("known", "2025-01-01T00:00:00Z", { videoId: "shared", author: "同一作者", authorId: "author-a", occurredAtSource: "platform_action" }),
        record("alias", "2025-01-02T00:00:00Z", { videoId: "alias", author: "同一作者", occurredAtSource: "platform_action" }),
        record("same-name-a", "2025-01-03T00:00:00Z", { videoId: "same-name-a", author: "重名作者", authorId: "author-b", occurredAtSource: "platform_action" }),
        record("same-name-b", "2025-01-04T00:00:00Z", { videoId: "same-name-b", author: "重名作者", authorId: "author-c", occurredAtSource: "platform_action" }),
        record("name-only", "2025-01-05T00:00:00Z", { videoId: "name-only", author: "仅姓名作者", occurredAtSource: "platform_action" }),
      ],
      liked_videos: [
        record("shared-like", "2025-01-06T00:00:00Z", { videoId: "shared", author: "同一作者", occurredAtSource: "platform_action" }),
      ],
    })), 2025);
    const creators = cardData<AnnualCreatorsData>(report, "creators");

    expect(creators.creatorCount).toBe(5);
    expect(creators.top.find((creator) => creator.authorId === "author-a")).toMatchObject({ name: "同一作者", count: 1, events: 2 });
    expect(creators.top.filter((creator) => creator.name === "同一作者")).toHaveLength(2);
    expect(creators.top.filter((creator) => creator.name === "重名作者").map((creator) => creator.authorId)).toEqual(["author-b", "author-c"]);
  });

  it("returns explicit empty and current-year states", () => {
    const emptyIndex = buildAnnualIndex(createEmptyPersonalRecords(), {
      now: "2026-08-11T12:00:00+08:00",
      collectionState: "partial",
      warnings: ["watch history pagination incomplete"],
    });
    const report = buildAnnualReport(emptyIndex, 2026);

    expect(emptyIndex.defaultYear).toBeNull();
    expect(report.status).toBe("empty");
    expect(report.isCurrentPartialYear).toBe(true);
    expect(report.periodLabel).toContain("截至当前");
    expect(report.coverage.partial).toBe(true);
    expect(report.cards.every((card) => card.status === "insufficient")).toBe(true);
  });

  it("can explicitly classify legacy dates by snapshot source", () => {
    const archiveIndex = buildAnnualIndex(recordsOf({
      watch_history: [record("legacy", "2025-02-01T00:00:00Z")],
    }), { source: "archive", now: "2026-01-01T00:00:00+08:00" });
    expect(archiveIndex.availableYears).toEqual([2025]);

    const strictIndex = buildAnnualIndex(recordsOf({
      watch_history: [record("legacy", "2025-02-01T00:00:00Z")],
    }));
    expect(strictIndex.availableYears).toEqual([]);
  });

  it("merges duplicate metadata without discarding an existing valid action time", () => {
    const index = buildAnnualIndex(recordsOf({
      watch_history: [
        record("old", "2025-03-01T00:00:00Z", {
          title: "older title",
          videoId: "same-video",
          occurredAtSource: "platform_action",
          topics: ["topic-a"],
          stats: { diggCount: 1 },
        }),
        record("new", null, {
          title: "richer title",
          videoId: "same-video",
          occurredAtSource: "unknown",
          coverUrl: "https://p3.douyinpic.com/example.jpg",
          topics: ["topic-b"],
          stats: { diggCount: 3, commentCount: 2 },
        }),
      ],
    }));

    const merged = index.uniqueByType.watch_history[0]!;
    expect(merged.timestamp).not.toBeNull();
    expect(merged.occurredAtSource).toBe("platform_action");
    expect(merged.record.title).toBe("richer title");
    expect(merged.record.topics).toEqual(["topic-a", "topic-b"]);
    expect(merged.record.stats).toMatchObject({ diggCount: 3, commentCount: 2 });
  });
});
