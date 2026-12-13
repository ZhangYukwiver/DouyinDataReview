// npx vitest bench --run scripts/benchmark-reports.bench.mjs
import { bench } from "vitest";
import { buildAnnualIndex, buildAnnualReport, buildPersonalSummary } from "../src/domain/annualReport";
import { buildLivingReport } from "../src/domain/livingReport";

const now = "2026-12-01T00:00:00.000Z";
const options = { source: "collector", now, collectionState: "complete", sourceUpdatedAt: now };
const timing = { iterations: 3, time: 500, warmupIterations: 1, warmupTime: 0 };

function sample(count, sharedTopic) {
  const start = Date.parse(now);
  const watch_history = Array.from({ length: count }, (_, i) => ({
    id: "watch_history:" + i, videoId: String(100000000 + i),
    title: "日常视频" + i + " #话题" + i % 320, author: "创作者" + i % 2417, authorId: "up" + i % 2417,
    topics: [sharedTopic ? "旅行" : "分类" + i % 50, "话题" + i % 320],
    durationSeconds: 5 + (i * 31) % 257, stats: { diggCount: i * 7919 % 521, shareCount: i % 103, commentCount: i % 47 },
    url: "https://www.douyin.com/video/" + (100000000 + i),
    occurredAt: new Date(start - i * 75_000).toISOString(), occurredAtSource: "platform_action",
    mediaType: "video", watchProgress: { percent: i % 101 },
  }));
  return {
    watch_history,
    liked_videos: watch_history.filter((_, i) => i % 10 === 0),
    favorite_videos: watch_history.filter((_, i) => i % 30 === 0),
  };
}

const regular = sample(20_000, false);
const shared = sample(12_000, true);
bench("个人摘要，2 万条", () => buildPersonalSummary(regular, options), timing);
bench("年度报告，2 万条", () => buildAnnualReport(buildAnnualIndex(regular, options), 2026), timing);
bench("近期变化，2 万条", () => buildLivingReport(regular, options), timing);
bench("近期变化，1.2 万条共同话题", () => buildLivingReport(shared, options), timing);
