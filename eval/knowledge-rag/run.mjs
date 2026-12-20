// Runs the collector and browser embedding worker unmodified; all writes are isolated.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { KnowledgeBase, MODEL_FILES, MODEL_SIGNATURE, hybridSearch } from "../../collector/knowledgeBase.mjs";
import { knowledgeQuery } from "../../collector/knowledgeQuery.mjs";
import { createLocalAi } from "../../collector/localAi.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const [seed, modelDir, output, videoRoot, videoCases] = process.argv.slice(2);
assert(seed && modelDir && output && Boolean(videoRoot) === Boolean(videoCases),
  "node eval/knowledge-rag/run.mjs SEED_DIR MODEL_DIR OUTPUT_JSON [VIDEO_ANALYSIS_DIR VIDEO_CASES_JSON]");
const sha = data => createHash("sha256").update(data).digest("hex");
const pinned = {
  "corpus.md": "c5b56c8319cac0d1aa5012f0a47dd9a5c1366fd5111f41270b57b3e4d1ebd477",
  "dataset.jsonl": "0579fd3cc99926bbba843623daef4ef2605a20ca2b7f014d879c1f0d6f1a0565",
  "suites.json": "0b4dbf2ee552b22941cc982e5515c7ad4727cd7594098be03a2a37ffbdae86e2",
};
for (const [name, hash] of Object.entries(pinned)) assert.equal(sha(await readFile(path.join(seed, name))), hash, name);
for (const [name, [, hash]] of Object.entries(MODEL_FILES)) assert.equal(sha(await readFile(path.join(modelDir, name))), hash, name);
const data = name => readFile(path.join(seed, name), "utf8");
const main = (await data("dataset.jsonl")).trim().split("\n").map(s => JSON.parse(s));
const suites = JSON.parse(await data("suites.json")).suites;
const cases = [...main.map(q => ({ ...q, suite: "main" })),
  ...main.filter(q => q.history?.length).map(q => ({ ...q, id: q.id + "-history", suite: "history-control", previousQuestion: q.history.join(" ") })),
  ...suites.filter(s => ["截断", "Agent 区分题"].includes(s.name)).flatMap(s => s.items.map((q, i) => ({
    ...q, suite: s.name, id: (s.name === "截断" ? "tail" : "multi") + String(i + 1).padStart(2, "0"), answerable: true
  })))];

const scratch = await mkdtemp(path.join(tmpdir(), "dy-knowledge-eval-"));
const generatedFile = output.replace(/\.json$/, "") + "-answers.jsonl";
const generate = process.env.RAG_GENERATE === "1";
const generationConfig = process.env.RAG_CONFIG_FILE
  ? JSON.parse(await readFile(process.env.RAG_CONFIG_FILE, "utf8")) : {runtime:"codex",model:""};
const localAi = generate ? createLocalAi({dataDirectory:path.join(scratch,"runtime")}) : null;
const generationJobs = [];
const selectedIds = new Set((process.env.RAG_GENERATE_IDS || "").split(",").filter(Boolean));
// Only expose the worker, its exact dependencies and the five public model files.
const routes = new Map();
for (const name of ["embedding-worker.js","vendor/transformers.min.js","vendor/ort-wasm-simd-threaded.jsep.mjs","vendor/ort-wasm-simd-threaded.jsep.wasm"])
  routes.set("/knowledge/" + name, path.join(project, "public/knowledge", name));
for (const name of Object.keys(MODEL_FILES)) routes.set("/model/" + name, path.join(modelDir, name));
const server = createServer((req, res) => {
  if (req.url === "/") { res.setHeader("Content-Type","text/html"); return res.end("<!doctype html><title>RAG eval</title>"); }
  const file = routes.get(req.url);
  if (!file) { res.writeHead(404); return res.end(); }
  res.setHeader("Content-Type", file.endsWith("wasm") ? "application/wasm" : /\.m?js$/.test(file) ? "text/javascript" : "application/octet-stream");
  createReadStream(file).on("error", err => res.destroy(err)).pipe(res);
});
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({channel:"chrome", headless:true});
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.evaluate(async names => {
    const worker = new Worker("/knowledge/embedding-worker.js", {type:"module"});
    let id = 0;
    const rpc = message => new Promise((resolve, reject) => {
      worker.onmessage = e => e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.result);
      worker.onerror = e => reject(new Error(e.message));
      worker.postMessage({...message, id:++id});
    });
    const files = Object.fromEntries(await Promise.all(names.map(async n => [n, await (await fetch("/model/" + n)).arrayBuffer()])));
    await rpc({type:"init", files});
    window.embed = async (text, query) => Array.from(await rpc({type:"embed", text, query}));
  }, Object.keys(MODEL_FILES));
  const embed = (text, query) => page.evaluate(([s, q]) => window.embed(s, q), [text, query]);

  const dir = path.join(scratch, "article/1/results");
  await mkdir(dir, {recursive:true});
  // A single transcript entry preserves the benchmark verbatim. The product adds [0:00].
  await writeFile(path.join(dir, "transcript.json"),JSON.stringify({kind:"transcript", title:"投资的本质：段永平讲述投资的底层逻辑",
    createdAt:"2026-01-01T00:00:00Z", entries:[{startMs:0,text:await data("corpus.md")}]}));
  const result = { signature: MODEL_SIGNATURE, chrome:browser.version(), startedAt:new Date().toISOString(), seedSha256:pinned,
    sourceSha256:sha(await readFile(path.join(project,"collector/knowledgeBase.mjs"))),
    evidenceSourceSha256:sha(await readFile(path.join(project,"collector/knowledgeEvidence.mjs"))),
    generation:generate, generationRuntime:generationConfig.runtime, generationModel:generationConfig.model || "local default", sets:{} };
  for (const [set, analysisRoot, questions] of [
    ["article", path.join(scratch,"article"), cases],
    ...(videoRoot ? [["videos",videoRoot,JSON.parse(await readFile(videoCases,"utf8"))]] : []),
  ]) {
    const kb = new KnowledgeBase({analysisRoot, directory:path.join(scratch, "cache-" + set), localAi});
    const index = await kb.index();
    const docInfo = index.documents.map(d => ({id:d.id, bodySha256:sha(d.text), chars:d.text.length}));
    const rows = [];
    result.sets[set] = {documents:docInfo, chunks:index.chunks.length, rows};
    // Resolve the labels before running any query. Alternatives can occur in a transcript or notes.
    function locate(q) {
      assert.equal(q.answerable, q.evidence.length > 0, q.id);
      return q.evidence.map(raw => {
        const spans = [];
        for (const needle of raw.split(" || ")) for (const [doc, d] of index.documents.entries()) {
          if (q.videoId && d.videoId !== q.videoId) continue;
          for (let start = d.text.indexOf(needle); start >= 0; start = d.text.indexOf(needle, start + needle.length))
            spans.push({doc,start,end:start + needle.length});
        }
        assert(spans.length, q.id + ": unresolved evidence: " + raw);
        return spans;
      });
    }
    const labels = questions.map(locate);
    for (;;) {
      const {items} = await kb.pending(MODEL_SIGNATURE);
      if (!items.length) break;
      const batch = [];
      for (const {hash,text} of items) {
        const v = Float32Array.from(await embed(text,false));
        batch.push({hash,vector:Buffer.from(v.buffer).toString("base64")});
      }
      await kb.saveVectors(MODEL_SIGNATURE,batch);
    }
    const vectors = await kb.loadVectors(MODEL_SIGNATURE);
    assert(index.chunks.every(c=>vectors.has(c.hash)));
    const byId = new Map(index.chunks.map(c=>[c.id,c]));
    const answers = new Map();
    for (const [i,q] of questions.entries()) {
      const gold = labels[i];
      // Each evidence group is required; alternatives within a group are interchangeable.
      const covered = ranked => gold.filter(alts => alts.some(({doc,start,end}) => {
        let until = start;
        for (const c of ranked.filter(c=>c.doc===doc).sort((a,b)=>a.start-b.start)) {
          if (c.start > until) break;
          until = Math.max(until,c.end);
        }
        return until >= end;
      })).length;
      const query = knowledgeQuery(q.question, q.previousQuestion);
      const row = {id:q.id,suite:q.suite,group:q.type,split:q.split,question:q.question,query,answerable:q.answerable,gold,methods:{}};
      if (!answers.has(query)) answers.set(query,await embed(query,true));
      const vector = answers.get(query);
      for (const [method,v] of [["bm25",null],["hybrid",vector]]) {
        const task = await kb.prepareQuestion({question:q.question,previousQuestion:q.previousQuestion,vector:v,signature:MODEL_SIGNATURE});
        const top = task.sources.map(s=>byId.get(s.id));
        const candidates = hybridSearch(index,query,v,vectors,index.chunks.length);
        assert.deepEqual(top.map(c=>c.id), candidates.slice(0,top.length).map(c=>c.id));
        const first = gold.length ? top.findIndex((_c,n)=>covered(top.slice(0,n+1)) === gold.length)+1 : null;
        row.methods[method] = {first,covered:covered(top),retrievalAvailable:top.length>0,candidateCovered:covered(candidates),
          top:top.map(({id,doc,start,end})=>({id,doc,start,end}))};
      }
      rows.push(row);
      if (generate && (!selectedIds.size || selectedIds.has(q.id))) generationJobs.push(async () => {
        const started = Date.now();
        const entry = {set,id:q.id,answerable:q.answerable,question:q.question,first:row.methods.hybrid.first};
        try {
          entry.reply = await kb.ask({question:q.question,previousQuestion:q.previousQuestion,
            vector,signature:MODEL_SIGNATURE,config:generationConfig,signal:AbortSignal.timeout(600_000)});
          const finalSources = entry.reply.sources.map(source => ({ ...source,
            doc: index.documents.findIndex(doc => doc.id === source.documentId) }));
          entry.finalEvidence = { covered: covered(finalSources), required: gold.length,
            characters: finalSources.reduce((sum, source) => sum + source.quote.length, 0) };
        } catch (error) {
          entry.error = {code:error.code,message:error.message};
        }
        entry.elapsedMs = Date.now()-started;
        await appendFile(generatedFile,JSON.stringify(entry)+"\n",{mode:0o600});
        console.log(set + "/" + q.id + ": " + (entry.reply?.status || entry.error?.code || "error"));
      });
    }
    console.log(set + ": " + docInfo.length + " documents, " + index.chunks.length + " chunks, " + rows.length + " questions");
  }
  await mkdir(path.dirname(output),{recursive:true});
  await writeFile(output,JSON.stringify(result,null,2) + "\n");
  if (generate) {
    await writeFile(generatedFile,"",{mode:0o600});
    // Two concurrent product requests, each with independent ephemeral CLI run state.
    let next = 0;
    await Promise.all(Array.from({length:2},async () => {
      while (next < generationJobs.length) await generationJobs[next++]();
    }));
  }
} finally {
  await localAi?.close();
  await browser?.close(); server.close(); await rm(scratch,{recursive:true,force:true});
}
