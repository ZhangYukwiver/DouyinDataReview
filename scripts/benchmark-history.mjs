// node scripts/benchmark-history.mjs
// 模拟接口已返回的分页数据，只计本地处理。不会连接平台或登录账号。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DouyinCollector } from "../collector/douyinCollector.mjs";
import { RecordAccumulator, createEmptyRecords, matchDouyinEndpoint, normalizeDouyinResponse } from "../collector/normalizer.mjs";

const endpoint = matchDouyinEndpoint("https://www.douyin.com/aweme/v1/web/history/read/");
function page(offset, missingEvery) {
  const aweme_date = {};
  const aweme_list = Array.from({ length: 20 }, (_, i) => {
    const index = offset + i;
    const id = String(100000000 + index);
    if (!missingEvery || index % missingEvery) aweme_date[id] = 1_790_000_000 - index * 60;
    return { aweme_id: id, desc: "作品" + index, author: { nickname: "作者" + index % 500 } };
  });
  return { aweme_list, aweme_date, status_code: 0, has_more: 1, max_cursor: offset + 20 };
}

async function measure(name, runs, run) {
  const times = [];
  let digest;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    const result = await run();
    times.push(performance.now() - start);
    const hash = createHash("sha256").update(JSON.stringify(result)).digest("hex");
    digest ??= hash;
    assert.equal(hash, digest);
  }
  times.sort((a, b) => a - b);
  console.log(name, { runs, medianMs: +times[Math.floor(runs / 2)].toFixed(3), digest });
}

const head = page(0, 0);
const history = Array.from({ length: 5000 }, (_, i) => normalizeDouyinResponse(endpoint, page(i * 20, 0)).records).flat();
const collector = {
  snapshot: { records: { ...createEmptyRecords(), watch_history: history } },
  ensureDirectApi: async () => ({}),
  readDirectHistory: async () => head,
  saveSnapshot: () => assert.fail("相同的首屏不应触发保存"),
};
await measure("10 万条历史，刷新未变化的前 20 条", 9, async () => {
  await DouyinCollector.prototype.refreshWatchHistoryHead.call(collector);
  return collector.snapshot.records.watch_history.slice(0, 20);
});

for (const missingEvery of [0, 10, 1]) {
  const pages = Array.from({ length: 1000 }, (_, i) => page(i * 20, missingEvery));
  await measure(`合并 2 万条历史，缺少时间 ${missingEvery ? 100 / missingEvery : 0}%`, 3, () => {
    const accumulator = new RecordAccumulator();
    for (const response of pages) accumulator.addResponse(endpoint, response);
    const records = accumulator.records.watch_history;
    assert.equal(records.length, 20_000);
    assert.equal(records.filter(item => !item.occurredAt).length, missingEvery ? 20_000 / missingEvery : 0);
    return records;
  });
}
