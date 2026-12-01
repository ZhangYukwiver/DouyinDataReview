import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildPlatformPack } from "../scripts/build-platform-packs.mjs";
import { DOWNLOAD_MIRRORS, RELEASE_REPOSITORY } from "../docs/downloadSources.mjs";
import { startCollectorServer } from "./server.mjs";

let directory, runtime;
afterEach(async () => {
  await runtime?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

it("installs only a verified selected platform, restores it offline and keeps accounts across removal", async () => {
  directory = await mkdtemp(path.join(tmpdir(), "optional-platform-"));
  const { bytes, entry } = await buildPlatformPack("bilibili");
  const corrupt = Buffer.from(bytes);
  corrupt[0] ^= 1;
  const url = `https://github.com/${RELEASE_REPOSITORY}/releases/download/v1.0.0/platform-bilibili-1.0.0.zip`;
  const fetchImpl = vi.fn(async () => new Response(corrupt));
  const opts = { port: 0, dataDirectory: directory, browserSources: [], desktopSupported: false,
    platformPackOptions: { catalog: { version: "1.0.0", packs: { bilibili: entry } }, fetchImpl } };
  async function start() {
    runtime = await startCollectorServer(opts);
    const { token } = await fetch(runtime.baseUrl + "/v1/pair", { method: "POST", body: JSON.stringify({ code: runtime.getPairingCode() }) }).then(r => r.json());
    return (pathname, method = "GET", body) => fetch(runtime.baseUrl + pathname, { method,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
  const pack = "/v1/platform-packs/bilibili";
  const accounts = "/v1/platform-accounts";
  let call = await start();
  expect(await (await call(accounts)).json()).toMatchObject({ bilibiliEnabled: false, kuaishouEnabled: false, heyboxEnabled: false });
  for (const id of ["bilibili", "kuaishou", "heybox", "xiaohongshu"]) {
    expect((await call("/v1/" + id)).status).toBe(404);
    expect((await readdir(directory)).includes(id)).toBe(false);
  }
  expect(fetchImpl).not.toHaveBeenCalled();
  expect((await fetch(runtime.baseUrl + pack, { method: "POST" })).status).toBe(401);
  expect((await call(pack, "POST", { source: "https://invalid.test" })).status).toBe(400);
  expect((await call(pack, "POST", { source: "github" })).status).toBe(502);
  expect(fetchImpl.mock.calls[0][0]).toBe(url);
  expect(await readdir(directory)).not.toContain("platform-packs");
  expect((await call("/v1/bilibili/stream")).status).toBe(404);

  fetchImpl.mockImplementationOnce(async () => new Response(corrupt));
  fetchImpl.mockImplementation(async () => new Response(bytes));
  const installs = await Promise.all([1, 2].map(() => call(pack, "POST", { source: "mirror" })));
  expect(installs.map(r => r.status)).toEqual([200, 200]);
  expect(fetchImpl.mock.calls.map(([target]) => target)).toEqual([url, DOWNLOAD_MIRRORS[0] + url, DOWNLOAD_MIRRORS[1] + url]);
  expect((await (await call(accounts)).json()).bilibiliEnabled).toBe(true);
  const account = accounts + "/bilibili/default";
  expect((await call(account, "PATCH", { note: "我的旧账号" })).status).toBe(200);

  await runtime.close(); call = await start();
  expect((await (await call(accounts + "/bilibili")).json()).accounts[0].note).toBe("我的旧账号");
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  expect((await (await call(pack, "DELETE")).json()).packs.find(p => p.id === "bilibili").status).toBe("removing");
  await runtime.close(); call = await start();
  expect((await call(accounts + "/bilibili")).status).toBe(404);
  expect((await call(pack, "POST", { source: "github" })).status).toBe(200);
  expect((await (await call(accounts + "/bilibili")).json()).accounts[0].note).toBe("我的旧账号");
  await runtime.close();
  const archive = path.join(directory, "platform-packs/bilibili.zip");
  expect(await readFile(archive)).toEqual(bytes);
  await writeFile(archive, corrupt);
  call = await start();
  expect((await (await call("/v1/platform-packs")).json()).packs.find(p => p.id === "bilibili").status).toBe("update");
  expect((await call("/v1/bilibili")).status).toBe(404);
});
