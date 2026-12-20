import { parentPort, workerData } from "node:worker_threads";
import { readFile } from "node:fs/promises";

// 只在这个独立线程适配浏览器版 transformers.js。复用搜索页的分词、模型、窗口和归一化。
const script = new URL(workerData.script);
globalThis.self = globalThis;
globalThis.location = { href: script.href };
globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
const nodeProcess = globalThis.process;
let library;
try {
  // 此构建不含 onnxruntime-node，必须让它按 Web 环境初始化 WASM 后端。
  globalThis.process = undefined;
  library = await import(new URL("./vendor/transformers.min.js", script));
} finally { globalThis.process = nodeProcess; }
library.env.backends.onnx.wasm.wasmBinary = await readFile(new URL("./vendor/ort-wasm-simd-threaded.jsep.wasm", script));
await import(script);
const files = {};
for (const [name, file] of Object.entries(workerData.files)) files[name] = new Uint8Array(await readFile(file)).buffer;
parentPort.on("message", data => self.onmessage({ data }));
self.onmessage({ data: { type: "init", files, id: 0 } });
