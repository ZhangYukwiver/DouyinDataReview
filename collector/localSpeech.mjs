import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { EmbeddingModel } from "./knowledgeBase.mjs";
import { extractSpeechWave } from "./videoAnalysisMedia.mjs";
import { renameRetrying } from "./renameRetrying.mjs";

const revision = "2365baeacb507f821a0c8120fcee3d484dba7a07";
const files = {
  "tokens.txt": [315894, "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc"],
  "model.int8.onnx": [239233841, "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"],
};

export async function ensureModel(model, signal) {
  signal.throwIfAborted();
  const state = await model.prepare();
  if (state.status !== "ready") {
    // 下载由同机多个任务共享，暂停单个任务不用等整个模型下载完。
    let cancel;
    try {
      await Promise.race([model.done, new Promise((_, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
        signal.throwIfAborted();
      })]);
    } finally { signal.removeEventListener("abort", cancel); }
    if (model.state.status !== "ready") throw Object.assign(new Error(model.state.message), { code: "model_download_failed" });
  }
  signal.throwIfAborted();
}

// 在 9–14 秒附近找能量最低的 100 毫秒切分，尽量不在词中间断开。
export function speechEnd(samples, start) {
  if (samples.length - start <= 15 * 16000) return samples.length;
  let quietest = Infinity, end = 0;
  for (let i = start + 9 * 16000; i < start + 14 * 16000; i += 1600) {
    let power = 0;
    for (let j = i; j < i + 1600; j++) power += samples[j] ** 2;
    if (power < quietest) { quietest = power; end = i + 800; }
  }
  return end;
}

export class LocalSpeech {
  constructor(directory) {
    this.model = new EmbeddingModel({ directory, folder: "speech-model", label: "本机转写模型", revision, files,
      repository: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17" });
  }

  async load() {
    const { OfflineRecognizer, readWave } = createRequire(import.meta.url)("sherpa-onnx-node");
    const recognizer = await OfflineRecognizer.createAsync({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: { senseVoice: { model: this.model.file("model.int8.onnx"), language: "auto", useInverseTextNormalization: 1 },
        tokens: this.model.file("tokens.txt"), numThreads: 2, provider: "cpu" },
    });
    return { recognizer, readWave };
  }

  async transcribe(source, dir, durationMs, signal, update) {
    update("asr", "正在准备本机转写模型");
    await ensureModel(this.model, signal);
    clearTimeout(this.release);
    this.loaded ??= this.load().catch(() => {
      this.loaded = null;
      throw Object.assign(new Error("本机转写组件加载失败，请检查安装包和模型。"), { code: "speech_unavailable" });
    });
    const { recognizer, readWave } = await this.loaded;
    const checkpoint = path.join(dir, "local-speech.json");
    const wav = path.join(dir, `.${randomUUID()}.wav`);
    const signature = `${revision}/${(await stat(source)).size}/${durationMs}`;
    const saved = await readFile(checkpoint, "utf8").then(JSON.parse, error => { if (error.code !== "ENOENT") throw error; });
    const state = saved?.signature === signature ? saved : { signature, offset: 0, entries: [] };
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      while (state.offset < durationMs) {
        signal.throwIfAborted();
        const offset = state.offset;
        update("asr", `本机转写 ${Math.floor(offset / 1000)} / ${Math.ceil(durationMs / 1000)} 秒`);
        await extractSpeechWave(source, wav, offset, signal);
        // Electron 的 V8 沙箱不能接收 native addon 创建的外部 ArrayBuffer。
        const { samples } = readWave(wav, false);
        for (let start = 0; start < samples.length;) {
          signal.throwIfAborted();
          const end = speechEnd(samples, start);
          const stream = recognizer.createStream();
          stream.acceptWaveform({ samples: samples.subarray(start, end), sampleRate: 16000 });
          const { text } = await recognizer.decodeAsync(stream);
          if (/[\p{L}\p{N}]/u.test(text) && new Set(text.trim()).size > 1) {
            state.entries.push({ startMs: offset + Math.round(start / 16), endMs: Math.min(durationMs, offset + Math.round(end / 16)), text: text.trim() });
          }
          start = end;
        }
        state.offset += 60000;
        await writeFile(`${checkpoint}.tmp`, JSON.stringify(state), { mode: 0o600 });
        await renameRetrying(`${checkpoint}.tmp`, checkpoint);
      }
      return state.entries;
    } finally {
      this.release = setTimeout(() => { this.loaded = null; }, 60000);
      this.release.unref();
      await rm(wav, { force: true });
    }
  }
}
