#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

import { extractFile as extractArchiveFile, listPackage, statFile as statArchiveFile } from "@electron/asar";
import { DIRECT_SIGNER_FILES, verifyDirectSigner } from "../collector/directHistory.mjs";
import { OFFICIAL_FEEDBACK_URL } from "../desktop/feedbackEndpoint.mjs";
import { applicationCsp } from "../desktop/staticServer.mjs";

const projectDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const execFile = promisify(execFileCallback);
const privateNames = /^(?:\.local-data(?:-.*)?|browser-profile|profile|profiles|records(?:\.json)?|direct-history-template\.json|direct-session\.json(?:\.[^/]+\.tmp)?|external-browser\.json(?:\.[^/]+\.tmp)?|accounts\.json|cookies?(?:\.sqlite|\.db|\.json)?(?:-journal|-wal|-shm)?|login data(?:-journal|-wal|-shm)?|local state|web data(?:-journal|-wal|-shm)?|\.env(?:\..*)?|\.git|\.ssh)$/i;
const runtimeDependencyRoots = new Set([
  "ws",
  "fflate",
  "mediabunny",
  "electron-updater",
  "builder-util-runtime",
  "debug",
  "ms",
  "fs-extra",
  "graceful-fs",
  "jsonfile",
  "universalify",
  "js-yaml",
  "argparse",
  "sax",
  "lazy-val",
  "lodash.escaperegexp",
  "lodash.isequal",
  "semver",
  "tiny-typed-emitter",
]);
const extractFile = (archive, relative) => extractArchiveFile(archive, path.normalize(relative));
const statFile = (archive, relative) => statArchiveFile(archive, path.normalize(relative));

export function assertPublicPackagePath(value) {
  const parts = value.replaceAll("\\", "/").split("/").filter(Boolean);
  assert(parts.every((part) => part !== ".." && !privateNames.test(part)), `Private data path in package: ${value}`);
}

export function assertPublicUpdateMetadata(value, packageName) {
  const metadata = Object.fromEntries(value.trim().split(/\r?\n/u).map((line) => {
    const match = /^([A-Za-z]+): ([A-Za-z0-9_.-]+)$/u.exec(line);
    assert(match, "Unexpected updater metadata value");
    return [match[1], match[2]];
  }));
  assert.deepEqual(Object.keys(metadata).sort(), ["owner", "provider", "releaseType", "repo", "updaterCacheDirName"]);
  assert.equal(metadata.provider, "github");
  assert.equal(metadata.releaseType, "release");
  assert.equal(metadata.updaterCacheDirName, `${packageName}-updater`);
  if (process.env.GITHUB_REPOSITORY) {
    assert.equal(`${metadata.owner}/${metadata.repo}`, process.env.GITHUB_REPOSITORY);
  }
}

export function assertPackagedFeedback(manifest, webSource) {
  assert.deepEqual(manifest, { endpoint: OFFICIAL_FEEDBACK_URL }, "Release feedback must use the official endpoint only");
  const connections = applicationCsp(manifest.endpoint).split(";").find(rule => rule.trim().startsWith("connect-src "));
  assert(connections?.split(/\s+/).includes(OFFICIAL_FEEDBACK_URL), "Desktop CSP blocks feedback");
  for (const marker of [OFFICIAL_FEEDBACK_URL, "feedback-open", "feedback-send", "feedback-ticket", "settings-feedback-history"]) {
    assert(webSource.includes(marker), "Release web bundle is missing " + marker);
  }
  assert(!/FEEDBACK_(?:SMTP_PASS|ADMIN_TOKEN|WEBHOOK_TOKEN)/.test(webSource), "Server credentials must stay out of the web bundle");
}

export function assertPackagedWebSocketManifest(packed, source) {
  // electron-builder strips these development metadata fields from ws.
  const { scripts, keywords, bugs, ...expected } = source;
  assert.deepEqual(packed, expected, "Packaged ws manifest differs from source runtime metadata");
}

async function filesUnder(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    assert(!entry.isSymbolicLink(), `Unexpected symlink: ${relative}`);
    if (entry.isDirectory()) files.push(...await filesUnder(path.join(directory, entry.name), relative));
    else files.push(relative);
  }
  return files;
}

export async function verifyReleasePackage(resourcesDirectory, { sourceDirectory = projectDirectory, tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined } = {}) {
  const resources = path.resolve(resourcesDirectory);
  const archive = path.join(resources, "app.asar");
  const sourcePackage = JSON.parse(await readFile(path.join(sourceDirectory, "package.json"), "utf8"));
  const packedPackage = JSON.parse(extractFile(archive, "package.json").toString("utf8"));
  assert.equal(packedPackage.version, sourcePackage.version, "Packaged version differs from source");
  assert.equal(packedPackage.main, "desktop/main.mjs");
  if (tag) assert.equal(tag, `v${sourcePackage.version}`, "Tag differs from packaged version");

  const entries = listPackage(archive).map((entry) => entry.replaceAll("\\", "/").replace(/^\//, ""));
  for (const entry of entries) {
    assertPublicPackagePath(entry);
    assert(/^(?:desktop|collector|dist|build|node_modules)(?:\/|$)|^package\.json$|^extension(?:\/filter\.js)?$|^docs(?:\/downloadSources\.mjs)?$/.test(entry), `Unexpected archive path: ${entry}`);
    assert(!entry.startsWith("collector/fixtures/") && !entry.endsWith(".test.mjs"), `Test fixture in package: ${entry}`);
    assert(!/^collector\/(?:bilibili|kuaishou|heybox|xiaohongshu).*\.mjs$|(?:bilibili|kuaishou|heybox)Pack-[\da-f]+\.js$|platform-.*\.zip$/u.test(entry),
      `Optional platform implementation in base installer: ${entry}`);
    if (entry.startsWith("node_modules/")) {
      const dependencyRoot = entry.split("/")[1];
      // 本机转写：sherpa-onnx-node 和按平台装上的那一个原生包
      assert(dependencyRoot === "playwright-core" || runtimeDependencyRoots.has(dependencyRoot)
        || /^sherpa-onnx-(?:node|(?:darwin|linux|win)-(?:arm64|x64|ia32))$/u.test(dependencyRoot), `Unexpected runtime dependency: ${entry}`);
    }
  }
  assert(!entries.some((entry) => entry.startsWith("node_modules/@ffmpeg-installer/") || entry.startsWith("node_modules/@ffprobe-installer/")),
    "Media binaries must be shipped as exact extra resources, not duplicated in app.asar");

  for (const relative of [
    "collector/directHistory.mjs", "collector/douyinCollector.mjs",
    "collector/videoAnalysis.mjs", "collector/videoAnalysisMedia.mjs", "collector/videoAnalysisModel.mjs", "collector/videoAnalysisAsr.mjs",
    "collector/directApi.mjs", "collector/directChat.mjs", "collector/directCredentials.mjs",
    "collector/directExplorer.mjs", "collector/directLive.mjs", "collector/directProto.mjs",
    "collector/directWrites.mjs", "collector/nativeSignature.mjs", "collector/sm3.mjs",
    "collector/browserConnection.mjs", "collector/readPermissions.mjs", "collector/openBrowserDebugging.ps1", "collector/server.mjs",
    "collector/licenses/abogus-Apache-2.0.txt", "desktop/main.mjs", "desktop/inAppBrowser.mjs", "desktop/feedExtension.mjs",
    "extension/filter.js", // 刷视频和扩展共用的词条匹配，采集器一启动就要加载
    "desktop/updateProvider.mjs", "docs/downloadSources.mjs", "collector/platformPacks.mjs", "build/platform-packs.json",
    "desktop/feedbackEndpoint.mjs", "desktop/startupFeedback.mjs", "desktop/staticServer.mjs",
    "node_modules/ws/index.js",
    "collector/downloadModes.json", "node_modules/mediabunny/dist/modules/src/index.js",
    "node_modules/ws/wrapper.mjs", "node_modules/ws/lib/websocket.js",
  ]) {
    assert.deepEqual(extractFile(archive, relative), await readFile(path.join(sourceDirectory, relative)), `Outdated packaged source: ${relative}`);
  }
  assert.equal(statFile(archive, "collector/openBrowserDebugging.ps1").unpacked, true, "Browser debugging helper must be unpacked for PowerShell");
  assertPackagedWebSocketManifest(
    JSON.parse(extractFile(archive, "node_modules/ws/package.json").toString("utf8")),
    JSON.parse(await readFile(path.join(sourceDirectory, "node_modules/ws/package.json"), "utf8")),
  );

  const distFiles = await filesUnder(path.join(sourceDirectory, "dist"));
  assert(distFiles.includes("index.html"), "Web build is missing index.html");
  const packedDist = entries.filter((entry) => entry.startsWith("dist/") && !("files" in statFile(archive, entry)));
  assert.deepEqual(packedDist.sort(), distFiles.map((entry) => `dist/${entry}`).sort(), "Packaged web file list differs from current build");
  let credentialImportBundled = false;
  const feedbackManifest = JSON.parse(extractFile(archive, "dist/feedback.json").toString("utf8"));
  let appEntry;
  for (const relative of distFiles) {
    const contents = extractFile(archive, `dist/${relative}`);
    assert.deepEqual(contents, await readFile(path.join(sourceDirectory, "dist", relative)), `Outdated packaged web asset: ${relative}`);
    if (relative.endsWith(".js")) {
      const source = contents.toString("utf8");
      if (/^AppEntry-.*\.js$/.test(path.basename(relative))) appEntry = source;
      credentialImportBundled ||= ["browser-login-connect", "browser-login-confirm", "browser-login-status", "browser_reconnect_required",
        "browser-read-videos", "browser-read-chat", "data-export-dialog", "data-export-confirm"]
        .every(marker => source.includes(marker));
      assert(!source.includes("browser-login-independent"), "Web bundle still exposes the removed dedicated browser");
      assert(!/["']\/v1\/observe(?:\/stop)?["']/u.test(source), "Web bundle still calls the removed manual observation API");
    }
  }
  assert(credentialImportBundled, "Web bundle is missing CDP credential import and reconnection guidance");
  assertPackagedFeedback(feedbackManifest, appEntry ?? "");
  assert(!extractFile(archive, "collector/douyinCollector.mjs").toString("utf8").includes("launchPersistentContext"),
    "Collector still launches a dedicated browser");

  const runner = "collector/directSignerRunner.cjs";
  assert.equal(statFile(archive, runner).unpacked, true, "Signer runner must be unpacked");
  assert.deepEqual(await readFile(path.join(resources, "app.asar.unpacked", runner)), await readFile(path.join(sourceDirectory, runner)));
  for (const relative of ["node_modules/playwright-core/package.json", "node_modules/playwright-core/index.js"]) {
    assert.equal(statFile(archive, relative).unpacked, true, "Playwright must be unpacked");
    assert.deepEqual(await readFile(path.join(resources, "app.asar.unpacked", relative)), await readFile(path.join(sourceDirectory, relative)));
  }
  const signerDirectory = path.join(resources, "direct-signer");
  assert.deepEqual((await filesUnder(signerDirectory)).sort(), Object.keys(DIRECT_SIGNER_FILES).sort(), "Unexpected file in bundled signer");
  await verifyDirectSigner(signerDirectory);

  const packagedFiles = await filesUnder(resources);
  for (const relative of ["manifest.json", "filter.js", "page.js", "bridge.js", "background.js"])
    assert(packagedFiles.includes(`extension/${relative}`), `Feed filter extension is missing ${relative}`);
  for (const relative of packagedFiles) {
    assertPublicPackagePath(relative);
    // package-type 和 apparmor-profile 是 electron-builder 打 deb 时写进来的
    assert(relative === "app.asar" || relative === "app-update.yml" || relative === "default_app.asar" || relative === "elevate.exe" || relative === "icon.icns" || relative === "package-type" || relative === "apparmor-profile" || /^[^/]+\.lproj\/(?:locale\.pak|InfoPlist\.strings)$/.test(relative) || relative.startsWith("app.asar.unpacked/") || relative.startsWith("extension/") || relative.startsWith("direct-signer/") || relative.startsWith("media-tools/"), `Unexpected resource: ${relative}`);
    // 推荐流过滤扩展原样带上（浏览器从拷出去的这份加载），不许多出或改动文件
    if (relative.startsWith("extension/")) {
      assert(!relative.startsWith("extension/bili"), `Optional Bilibili extension in base installer: ${relative}`);
      assert(!relative.endsWith(".test.mjs"), `Test file in package: ${relative}`);
      assert.deepEqual(await readFile(path.join(resources, relative)), await readFile(path.join(sourceDirectory, relative)), `Extension file differs from source: ${relative}`);
    }
    if (relative === "app-update.yml") {
      assertPublicUpdateMetadata(await readFile(path.join(resources, relative), "utf8"), sourcePackage.name);
    }
    if (relative === "default_app.asar") {
      const electronResources = process.platform === "darwin" ? "Electron.app/Contents/Resources" : "resources";
      assert.deepEqual(await readFile(path.join(resources, relative)), await readFile(path.join(sourceDirectory, "node_modules/electron/dist", electronResources, relative)), "Unexpected Electron default archive");
    }
    if (relative.startsWith("app.asar.unpacked/")) {
      const archiveRelative = relative.slice("app.asar.unpacked/".length);
      assert.equal(statFile(archive, archiveRelative).unpacked, true, `Untracked unpacked resource: ${relative}`);
    }
  }
  const mediaDirectory = path.join(resources, "media-tools");
  const mediaFiles = await filesUnder(mediaDirectory);
  const targetDirectories = [...new Set(mediaFiles.filter((relative) => relative.includes("/")).map((relative) => relative.split("/")[0]))];
  assert.equal(targetDirectories.length, 1, "Media resources must contain one target platform directory");
  const target = targetDirectories[0];
  assert.match(target, /^(?:darwin-arm64|win32-x64|linux-x64)$/u, "Unexpected media tool platform");
  if (target.startsWith("win32-")) {
    assert(packagedFiles.includes("app-update.yml"), "Windows installer is missing resources/app-update.yml");
  }
  const extension = target.startsWith("win32-") ? ".exe" : "";
  assert.deepEqual(mediaFiles.sort(), ["LICENSES.txt", `${target}/ffmpeg${extension}`, `${target}/ffprobe${extension}`].sort(), "Unexpected media resource files");
  assert.deepEqual(await readFile(path.join(mediaDirectory, "LICENSES.txt")), await readFile(path.join(sourceDirectory, "build/media-tools/LICENSES.txt")), "Media license notice differs from source");
  if (target === `${process.platform}-${process.arch}`) {
    const ffmpegPath = path.join(mediaDirectory, target, `ffmpeg${extension}`);
    const ffprobePath = path.join(mediaDirectory, target, `ffprobe${extension}`);
    await execFile(ffmpegPath, ["-version"]);
    await execFile(ffprobePath, ["-version"]);
    const { stdout, stderr } = await execFile(ffmpegPath, ["-L"]);
    assert.match(stdout, /GNU\s+Lesser\s+General\s+Public\s+License|LGPL/u, "FFmpeg must report an LGPL build");
    assert(!/enable-(?:gpl|nonfree)|not legally redistributable/iu.test(stdout + stderr), "FFmpeg contains GPL or nonfree components");
    await execFile(process.execPath, [path.join(sourceDirectory, "scripts/verify-packaged-media.mjs"), resources], {
      env: { ...process.env, PATH: process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32") : "/usr/bin:/bin" },
    });
  }
  return { version: packedPackage.version, webFiles: distFiles.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error("Usage: node scripts/verify-release-package.mjs <packaged resources directory>");
  const result = await verifyReleasePackage(process.argv[2]);
  console.log(`Verified release ${result.version}: current collector, ${result.webFiles} web assets, CDP import flow, signer and no private data paths.`);
}
