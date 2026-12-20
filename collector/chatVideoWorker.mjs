import { parentPort, workerData } from "node:worker_threads";
import vm from "node:vm";

// 给官方 Web Worker 提供消息接口。只加载已校验的脚本，不传入账号凭据或 Node 的文件、网络接口。
const { sdk, bytes, skey } = workerData;
let receive;
const send = packet => receive({ data: { ...packet, ____CORS_WORKER____: true }, stopImmediatePropagation() {} });
const context = vm.createContext({
  Blob, TextEncoder, TextDecoder, setTimeout, clearTimeout, atob, btoa, URL, performance, crypto,
  navigator: { userAgent: navigator.userAgent },
  importScripts(...urls) {
    for (const url of urls) {
      if (!sdk.imports.has(url)) throw new Error("Unexpected player script");
      vm.runInContext(sdk.imports.get(url), context);
    }
  },
  addEventListener(event, fn) {
    if (event !== "message") return;
    receive = fn;
    queueMicrotask(() => send({ type: "context", id: 1, context: {} }));
  },
  removeEventListener() {},
  async postMessage(message) {
    if (message.status !== "success") return parentPort.postMessage(null);
    if (message.type === "context") send({ type: "request", id: 2, handler: "decryptVideo", arguments: [skey, bytes] });
    if (message.type === "response") {
      const output = await message.body.arrayBuffer();
      parentPort.postMessage(output, [output]);
    }
  },
}, { codeGeneration: { strings: false, wasm: true } });
context.self = context;
vm.runInContext(sdk.entry, context);
