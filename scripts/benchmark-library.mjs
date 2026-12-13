// node scripts/benchmark-library.mjs [观看记录数] [带笔记的作品数]
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { startCollectorServer } from "../collector/server.mjs";

const count = Number(process.argv[2] ?? 100_000);
const notes = Number(process.argv[3] ?? 10);
assert(Number.isInteger(count) && count >= 800 && count <= 200_000);
assert(Number.isInteger(notes) && notes >= 0 && notes <= count);
const id = index => String(100000000 + index);
const pageSize = 40;
const root = await mkdtemp(path.join(tmpdir(), "library-benchmark-"));

async function seed() {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const watch_history = Array.from({ length: count }, (_, index) => ({
    id: "watch_history:" + id(index), videoId: id(index), title: index % 100 ? "今日作品" : "摄影教程",
    author: "作者" + index % 5000, url: "https://www.douyin.com/video/" + id(index),
    occurredAt: new Date(now - index * 60_000).toISOString(), occurredAtSource: "platform_action",
  }));
  await writeFile(path.join(root, "records.json"), JSON.stringify({
    schemaVersion: 2, records: { watch_history, liked_videos: [], favorite_videos: [] },
    chatMessages: [], chatConversations: [], warnings: [],
  }));
  for (let i = 0; i < notes; i++) {
    const dir = path.join(root, "video-analysis", id(i), "results");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "notes.json"), JSON.stringify({
      kind: "notes", key: "demo", article: { title: "笔记", overview: "柔光布景" },
      entries: [{ title: "步骤", text: "柔光布景" }],
    }));
  }
}

async function measure(name, runs, task) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await task(i);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(name, { runs, medianMs: +times[Math.floor(runs / 2)].toFixed(3), maxMs: +times.at(-1).toFixed(3) });
}

let server;
try {
  await seed();
  server = await startCollectorServer({ port: 0, dataDirectory: root, browserSources: [], desktopSupported: false });
  const { token } = await fetch(server.baseUrl + "/v1/pair", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: server.getPairingCode() }),
  }).then(response => response.json());
  const read = async (offset, query = "") => {
    const params = new URLSearchParams({ offset, limit: pageSize, signal: "watched", query });
    const response = await fetch(server.baseUrl + "/v1/library?" + params, { headers: { Authorization: "Bearer " + token } });
    assert.equal(response.status, 200);
    const { total, items } = await response.json();
    const stride = query === "摄影教程" ? 100 : 1;
    assert.equal(total, query === "柔光布景" ? notes : Math.ceil(count / stride));
    assert.equal(items.length, Math.min(pageSize, total - offset));
    items.forEach((item, i) => assert.equal(item.contentId, id((i + offset) * stride)));
  };
  console.log({ node: process.version, count, notes, pageSize });
  await measure("首次 HTTP 请求（含建库）", 1, () => read(0));
  await measure("连续翻页 HTTP 请求", 19, i => read((i + 1) * pageSize));
  await measure("标题与笔记交替搜索 HTTP 请求", 7, i => read(0, i % 2 ? "柔光布景" : "摄影教程"));
  await measure("指定作品问答选材（不调用模型）", 19, async i => {
    const key = "douyin:" + id(count - i - 1);
    const sources = await server.contentLibrary.questionSources({ scope: "item", key, query: "总结一下" });
    assert.equal(sources[0].entryKey, key);
  });
} finally {
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
