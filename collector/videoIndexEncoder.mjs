import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { MODEL_SIGNATURE } from "./knowledgeBase.mjs";
import { ensureModel } from "./localSpeech.mjs";

export class VideoIndexEncoder {
  constructor(knowledge, model) {
    this.knowledge = knowledge;
    this.model = model;
  }

  async embed(text, signal, query = false) {
    if (!this.worker) {
      await ensureModel(this.model, signal);
      const url = new URL("./videoIndexWorker.mjs", import.meta.url);
      const packaged = url.pathname.includes("/app.asar/");
      if (packaged) url.pathname = url.pathname.replace("/app.asar/", "/app.asar.unpacked/");
      const script = new URL(`../${packaged ? "dist" : "public"}/knowledge/embedding-worker.js`, url);
      const files = Object.fromEntries(Object.keys(this.model.files).map(name => [name, this.model.file(name)]));
      this.worker = new Worker(url, { workerData: { script: script.href, files }, execArgv: [] });
      await this.receive(signal);
    }
    signal.throwIfAborted();
    this.worker.postMessage({ type: "embed", text, query });
    return this.receive(signal);
  }

  // 单条队列串行调用，一次只等一个结果。
  receive(signal) {
    signal.throwIfAborted();
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const done = ({ error, result }) => {
        worker.off("message", done);
        worker.off("error", fail);
        worker.off("exit", fail);
        signal.removeEventListener("abort", fail);
        if (error) reject(new Error(error)); else resolve(result);
      };
      const fail = () => done({ error: "本机语义模型运行中断，请继续建索引。" });
      worker.once("message", done);
      worker.once("error", fail);
      worker.once("exit", fail);
      signal.addEventListener("abort", fail, { once: true });
    });
  }

  async index(texts, signal) {
    const unique = [...new Set(texts.filter(Boolean))];
    for (let i = 0; i < unique.length; i += 32) {
      signal.throwIfAborted();
      const batch = unique.slice(i, i + 32);
      const hashes = batch.map(text => createHash("sha256").update(text).digest("hex"));
      const { vectors } = await this.knowledge.videoVectors({ signature: MODEL_SIGNATURE, hashes });
      const items = [];
      for (const [at, hash] of hashes.entries()) {
        if (vectors[at]) continue;
        const vector = await this.embed(batch[at], signal);
        items.push({ hash, vector: Buffer.from(vector.buffer).toString("base64") });
      }
      signal.throwIfAborted();
      if (items.length) await this.knowledge.videoVectors({ signature: MODEL_SIGNATURE, items });
    }
  }

  async close() {
    await this.worker?.terminate();
    this.worker = null;
  }
}
