import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { download } from "./setup-direct-signer.mjs";

vi.mock("../collector/directHistory.mjs", async () => ({
  DIRECT_SIGNER_COMMIT: "commit",
  DIRECT_SIGNER_FILES: { "a.js": (await import("node:crypto")).createHash("sha256").update("good").digest("hex") },
  verifyDirectSigner: async () => {},
}));

const unavailable = () => new Response("busy", { status: 503 });
beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("retries server errors, dropped connections and wrong content until the pinned file arrives", async () => {
  const fetch = vi.fn()
    .mockImplementationOnce(async () => unavailable())
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockImplementationOnce(async () => new Response("tampered"))
    .mockImplementation(async () => new Response("good"));
  vi.stubGlobal("fetch", fetch);
  expect((await download("a.js", 0)).toString()).toBe("good");
  expect(fetch).toHaveBeenCalledTimes(4);
});

it("gives up after five retries and never accepts content with the wrong hash", async () => {
  const fetch = vi.fn(async () => new Response("tampered"));
  vi.stubGlobal("fetch", fetch);
  await expect(download("a.js", 0)).rejects.toThrow("sha256_mismatch");
  expect(fetch).toHaveBeenCalledTimes(6);
});
