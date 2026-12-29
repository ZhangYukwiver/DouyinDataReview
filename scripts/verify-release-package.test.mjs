import { describe, expect, it } from "vitest";

import { assertPackagedFeedback, assertPackagedWebSocketManifest, assertPublicPackagePath, assertPublicUpdateMetadata } from "./verify-release-package.mjs";
import { appFeedbackEndpoint } from "../desktop/feedbackEndpoint.mjs";

describe("desktop release feedback", () => {
  const endpoint = "https://feedback.kwiverweb.top/v1/feedback";
  const source = [endpoint, "feedback-open", "feedback-send", "feedback-ticket", "settings-feedback-history"].join(" ");
  it("ships the official feedback service with no build-time configuration", () => {
    expect(appFeedbackEndpoint()).toBe(endpoint);
    expect(appFeedbackEndpoint("")).toBe(endpoint);
    assertPackagedFeedback({ endpoint }, source);
  });
  it("rejects a local test endpoint, missing action or server credentials", () => {
    const local = appFeedbackEndpoint("http://127.0.0.1:47860/v1/feedback");
    expect(local).toBe("http://127.0.0.1:47860/v1/feedback");
    expect(() => assertPackagedFeedback({ endpoint: local }, source)).toThrow();
    expect(() => assertPackagedFeedback({ endpoint }, source.replace("feedback-send", ""))).toThrow();
    expect(() => assertPackagedFeedback({ endpoint }, source + " FEEDBACK_ADMIN_TOKEN")).toThrow();
  });
});

describe("packaged WebSocket dependency", () => {
  const runtime = { name: "ws", version: "8.18.3", main: "index.js", exports: { ".": { import: "./wrapper.mjs", require: "./index.js" } } };
  const source = { ...runtime, scripts: { test: "mocha" }, keywords: ["WebSocket"], bugs: "https://github.com/websockets/ws/issues" };

  it("accepts electron-builder's removal of development metadata", () => {
    expect(() => assertPackagedWebSocketManifest(runtime, source)).not.toThrow();
  });

  it.each([
    { ...runtime, version: "8.18.2" },
    { ...runtime, exports: { ".": "./missing.js" } },
  ])("rejects a stale version or altered entry point", (packed) => {
    expect(() => assertPackagedWebSocketManifest(packed, source)).toThrow();
  });
});

describe("release privacy boundary", () => {
  it("accepts generated public updater metadata and rejects credentials", () => {
    const repository = process.env.GITHUB_REPOSITORY ?? "example/project";
    const [owner, repo] = repository.split("/");
    const metadata = `owner: ${owner}\nrepo: ${repo}\nprovider: github\nreleaseType: release\nupdaterCacheDirName: example-app-updater\n`;
    expect(() => assertPublicUpdateMetadata(metadata, "example-app")).not.toThrow();
    expect(() => assertPublicUpdateMetadata(`${metadata}token: private-value\n`, "example-app")).toThrow();
  });

  it.each([
    ".local-data/records.json",
    "collector/records.json",
    "dist/direct-history-template.json",
    "collector/direct-session.json",
    "collector/external-browser.json",
    "app.asar.unpacked/collector/external-browser.json.123-test.tmp",
    "app.asar.unpacked/collector/direct-session.json.123-test.tmp",
    "dist/accounts.json",
    "browser-profile/Default/Cookies",
    "app.asar.unpacked/browser-profile/Default/Network/Cookies",
    "dist/profile/Preferences",
    "dist/Local State",
    "dist/Login Data-journal",
    "dist/.env.local",
    "dist/../records.json",
    "collector\\records.json",
  ])("rejects personal runtime data at any package depth: %s", (name) => {
    expect(() => assertPublicPackagePath(name)).toThrow();
  });

  it.each([
    "collector/directHistory.mjs",
    "collector/douyinCollector.mjs",
    "collector/accounts.mjs",
    "app.asar.unpacked/collector/directSignerRunner.cjs",
    "node_modules/playwright-core/lib/server/cookieStore.js",
    "node_modules/ws/wrapper.mjs",
    "node_modules/electron-updater/out/AppUpdater.js",
    "node_modules/builder-util-runtime/out/index.js",
    "direct-signer/lib/runtime/bdms/env.js",
    "dist/_expo/static/js/web/AppEntry-example.js",
  ])("allows shipped application code: %s", (name) => {
    expect(() => assertPublicPackagePath(name)).not.toThrow();
  });
});
