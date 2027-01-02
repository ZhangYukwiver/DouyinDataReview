#!/usr/bin/env node

import { createReadStream } from "node:fs";
import { chmod, copyFile, link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, networkInterfaces } from "node:os";
import path from "node:path";
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

import { AccountRegistry, isAccountId } from "./accounts.mjs";
import { ClientBundleExport } from "./clientBundle.mjs";
import { PlatformAccountRegistry } from "./platformAccounts.mjs";
import { AssistantError, parseAssistantConfig } from "./assistant/chat.mjs";
import { createAssistant } from "./assistant/index.mjs";
import { createLocalAi } from "./localAi.mjs";
import { loadAnalysisBatch, VideoAnalysis } from "./videoAnalysis.mjs";
import { EmbeddingModel, KnowledgeBase } from "./knowledgeBase.mjs";
import { LocalSpeech } from "./localSpeech.mjs";
import { RecordChecks } from "./recordChecks.mjs";
import { BACKUP_FOLDER, OriginalBackup } from "./originalBackup.mjs";
import { VideoAutoIndex } from "./videoAutoIndex.mjs";
import { DouyinCollector } from "./douyinCollector.mjs";
import { BrowserConnectionError, browserDirectories, connectExternalBrowser, listBrowserSources, openBrowserPage } from "./browserConnection.mjs";
import { DesktopClientError, desktopDataDirectory, readDesktopIdentity, readDesktopSession } from "./desktopClient.mjs";
import { BROWSER_LOGIN_TIMEOUT_MS, readLoginQrCode, waitForBrowserLogin } from "./browserLogin.mjs";
import { importedReadPermissions, parseReadPermissions, PUBLIC_ACTIONS, readPermissionForRequest, WRITES_DISABLED_MESSAGE } from "./readPermissions.mjs";
import { ExplorerBridge } from "./explorerBridge.mjs";
import { ChatSendError } from "./chatSender.mjs";
import { DirectHistoryError } from "./directHistory.mjs";
import { CreatorCenterError } from "./creatorCenter.mjs";
import { LiveRoomError } from "./liveRoom.mjs";
import { CollectorStore } from "./store.mjs";
import { RecordFolderStore } from "./recordFolders.mjs";
import { mergeDouyinFolders, pushDouyinFolders } from "./douyinFolders.mjs";
import { FEED_FILTER_MODES, FEED_FILTER_ORIGINS, FeedFilterStore } from "./feedFilter.mjs";
import { fetchMediaStream } from "./videoDownloader.mjs";
import downloadQualities from "./downloadQualities.json" with { type: "json" };
import downloadModes from "./downloadModes.json" with { type: "json" };
import { saveVideoCopies } from "../desktop/videoDownloads.mjs";
import { UsageSessions } from "./usageSessions.mjs";
import { UsageAutoConnect, discoverUsageBrowser } from "./usageAutoConnect.mjs";
import { BrowserUsageMonitor, connectBrowserUsage } from "./browserUsage.mjs";
import { OPTIONAL_PLATFORMS, openPlatformPacks } from "./platformPacks.mjs";
import { platformFeedAnalysis } from "./platformFeedAnalysis.mjs";
import { ContentLibraryStore } from "./contentLibrary.mjs";
import { createContentLibraryRoutes, isContentLibraryPath } from "./contentLibraryRoutes.mjs";
import { renameRetrying } from "./renameRetrying.mjs";

const DEFAULT_PORT = 4765;
const MAX_BODY_BYTES = 4 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DOWNLOAD_JOB_ID_PATTERN = /^[0-9a-f-]{20,}$/iu;
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(moduleDirectory, "..");

function parseArguments(argv) {
  const options = { lan: false, port: DEFAULT_PORT, origins: [], help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--lan") options.lan = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--port") options.port = Number(argv[++index]);
    else if (argument === "--origin") options.origins.push(argv[++index]);
    else throw new Error(`未知参数: ${argument}`);
  }

  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65_535) {
    throw new Error("--port 必须是 1024 到 65535 之间的整数。");
  }
  if (options.origins.some((origin) => typeof origin !== "string" || !/^https?:\/\//u.test(origin))) {
    throw new Error("--origin 必须是完整的 http(s) 来源地址。");
  }
  return options;
}

function printHelp() {
  console.log(`用法: npm run collector -- [选项]

选项:
  --port <端口>       本地 API 端口，默认 ${DEFAULT_PORT}
  --lan               允许同一局域网内的手机连接
  --origin <地址>     允许的 Web 来源；可重复指定
  -h, --help          显示帮助

默认只监听 127.0.0.1。手机连接时使用 --lan，并在防火墙中仅允许专用网络。`);
}

function localLanAddresses() {
  const addresses = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
    }
  }
  return [...new Set(addresses)];
}

function isLoopbackAddress(value) {
  return value === "127.0.0.1" || value === "::1" || value === "::ffff:127.0.0.1";
}

function constantTimeStringEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

class PairingManager {
  constructor() {
    this.sessions = new Map();
    this.code = this.createCode();
    this.attempts = new Map();
  }

  createCode() {
    return String(randomInt(10_000_000, 100_000_000));
  }

  displayCode() {
    return this.code;
  }

  allowAttempt(address) {
    const now = Date.now();
    const recent = (this.attempts.get(address) ?? []).filter((timestamp) => now - timestamp < 60_000);
    recent.push(now);
    this.attempts.set(address, recent);
    return recent.length <= 5;
  }

  pair(code) {
    if (!constantTimeStringEqual(code, this.code)) return null;
    this.code = this.createCode();
    return this.issue();
  }

  // scope：app = 工作台；extension = 推荐流过滤扩展，只能用放给它的几个接口
  issue(scope = "app") {
    const token = randomBytes(32).toString("base64url");
    this.sessions.set(token, { expiry: Date.now() + SESSION_TTL_MS, scope });
    return token;
  }

  authorize(header) {
    if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
    const token = header.slice(7);
    const session = this.sessions.get(token);
    if (!session || session.expiry <= Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    // 闲置 12 小时才过期：托盘常驻每 3 小时补读一次，用着就一直有效
    session.expiry = Date.now() + SESSION_TTL_MS;
    return session.scope;
  }
}

function isAllowedOrigin(origin, explicitOrigins) {
  if (!origin) return true;
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/iu.test(origin)) return true;
  // 推荐流过滤扩展（固定 ID）；它能用的接口在下面另外收窄
  if (FEED_FILTER_ORIGINS.includes(origin)) return true;
  return explicitOrigins.includes(origin);
}

// 采集器地址上打开的页面（比如直接在浏览器里打开的视频流）不是工作台，不许它们取配对码、配对、调要配对的接口。
// 同源请求浏览器带 Sec-Fetch-Site: same-origin；页面换个主机名打回来（127.0.0.1 ↔ localhost / [::1] / 局域网地址）时
// 浏览器算 cross-site，但 Origin 的端口还是采集器自己的，也一样当成自己的页面。应用页面在 47651 端口或开发服务器上，
// 和采集器同在 127.0.0.1 监听，端口永远不会撞上；测试这类 Node 客户端两个头都不带，不受影响。
function fromOwnPage(request, ownPort) {
  if (request.headers["sec-fetch-site"] === "same-origin") return true;
  const origin = request.headers.origin;
  if (typeof origin !== "string" || !ownPort) return false;
  try {
    const { protocol, port } = new URL(origin);
    if (protocol !== "http:" && protocol !== "https:") return false;
    return Number(port || (protocol === "https:" ? 443 : 80)) === ownPort;
  } catch {
    return false;
  }
}

function applyHeaders(response, origin) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Access-Control-Allow-Private-Network", "true");
  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function sendVideoFile(response, filePath, fileName, playbackRequest = null) {
  let file;
  try {
    file = await stat(filePath);
  } catch {
    sendJson(response, 404, { error: "download_file_not_found" });
    return;
  }
  if (!file.isFile()) {
    sendJson(response, 404, { error: "download_file_not_found" });
    return;
  }
  const safeName = String(fileName || "douyin-video.mp4")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/gu, "_")
    .slice(0, 180) || "douyin-video.mp4";
  const range = playbackRequest?.headers.range;
  let start = 0, end = file.size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) start = Math.max(0, file.size - Number(match[2]));
    if (!match || (!match[1] && !match[2]) || start > end) {
      response.writeHead(416, { "Content-Range": `bytes */${file.size}` }); response.end(); return;
    }
  }
  response.writeHead(range ? 206 : 200, {
    "Content-Type": ({ ".zip": "application/zip", ".m4a": "audio/mp4", ".mp3": "audio/mpeg" })[path.extname(safeName)] ?? "video/mp4",
    "Content-Length": end - start + 1,
    ...(playbackRequest ? { "Accept-Ranges": "bytes" } : { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}` }),
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${file.size}` } : {}),
    "Cache-Control": "no-store",
  });
  const stream = createReadStream(filePath, range ? { start, end } : {});
  response.once("close", () => stream.destroy());
  stream.once("error", () => response.destroy());
  stream.pipe(response);
}

async function proxyMediaStream(request, response, stream) {
  const controller = new AbortController();
  response.once("close", () => controller.abort());
  const range = request.headers.range;
  try {
    const upstream = await fetchMediaStream({ ...stream, range: /^bytes=\d*-\d*$/u.test(range ?? "") ? range : undefined, signal: controller.signal });
    const type = upstream.headers.get("content-type") ?? "";
    response.writeHead(upstream.status, Object.fromEntries([
      ["Content-Type", /^(?:video|audio)\//iu.test(type) ? type : "video/mp4"],
      ["Accept-Ranges", "bytes"],
      ["Content-Length", upstream.headers.get("content-length")],
      ["Content-Range", upstream.headers.get("content-range")],
    ].filter(([, value]) => value)));
    await pipeline(Readable.fromWeb(upstream.body), response);
  } catch {
    if (!response.headersSent) sendJson(response, 502, { error: "media_unavailable" });
    else response.destroy();
  }
}

async function readJsonBody(request, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error("body_too_large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function mapWithConcurrency(values, limit, mapper) {
  const list = Array.from(values);
  const result = new Array(list.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= list.length) return;
      result[index] = await mapper(list[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return result;
}

export async function startCollectorServer({
  lan = false,
  port = DEFAULT_PORT,
  // 固定端口被占时改用随机端口（桌面版用）：应用照常能用，只是推荐流过滤扩展找不到它
  randomPortFallback = false,
  // 扩展文件夹里装的推荐流过滤扩展版本（桌面版给）；扩展发现比自己新就重新加载
  feedExtensionVersion = null,
  // 视频下载位置；桌面版给的是设置里选的那个
  videoDownloadDirectory = () => path.join(homedir(), "Downloads", "抖音视频"),
  saveDesktopDownload,
  saveExtensionDownload = saveDesktopDownload ?? ((files, signal) => saveVideoCopies(videoDownloadDirectory(), files, new Set(), signal)),
  saveMediaBundle,
  origins = [],
  dataDirectory = path.join(projectDirectory, ".local-data"),
  signerDirectory,
  browserSources = browserDirectories(),
  browserConnector = connectExternalBrowser,
  usageBrowserConnector = connectBrowserUsage,
  usageBrowserDiscovery = discoverUsageBrowser,
  heyboxFetch,
  bilibiliContext,
  bilibiliApi,
  bilibiliEnabled: allowBilibili = process.env.DY_BILIBILI_ENABLED !== "0",
  kuaishouOptions = {},
  kuaishouEnabled: allowKuaishou = process.env.DY_KUAISHOU_ENABLED !== "0",
  platformPackOptions,
  onPlatformPacksChanged,
  // 抖音桌面端的数据目录和登录态读取可替换，测试里用假的客户端目录
  desktopDirectory = desktopDataDirectory(),
  // 抖音电脑客户端有 Windows 和 Mac 版，别的系统上不列出这一项
  desktopSupported = ["win32", "darwin"].includes(process.platform),
  desktopConnector = async (source) => {
    const session = await readDesktopSession({ directory: source.directory });
    const identity = await readDesktopIdentity(session.cookies);
    return { ...session, identity };
  },
} = {}) {
  const options = { lan, port, origins };
  // 抖音桌面端和浏览器并列出现在登录来源里：它读本机客户端的登录态，不连调试端口
  const loginSources = [...browserSources, ...(desktopSupported
    ? [{ id: "desktop", label: "抖音桌面端", desktop: true, directory: desktopDirectory }] : [])];
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  await chmod(dataDirectory, 0o700);
  const usageSessions = await new UsageSessions(dataDirectory).initialize();
  const usageBrowser = new BrowserUsageMonitor(usageSessions, browserSources, { connector: usageBrowserConnector });
  const usageAutoConnect = await new UsageAutoConnect(dataDirectory, usageBrowser, { discover: usageBrowserDiscovery }).initialize();
  const accounts = new AccountRegistry(dataDirectory);
  await accounts.load();
  for (const account of accounts.list().accounts) loadAnalysisBatch(path.join(accounts.directory(account), "video-analysis"));
  // 点赞、收藏、关注、评论要先在设置里打开；所有账号共用这一个开关，默认关
  const writeSettingsFile = path.join(dataDirectory, "write-actions.json");
  let writesEnabled = await readFile(writeSettingsFile, "utf8").then((text) => JSON.parse(text).enabled === true).catch(() => false);
  // 推荐流控制：词条、过滤方式和处置记录所有账号共用；浏览器里由扩展照着做
  const feedFilter = new FeedFilterStore(dataDirectory);
  const localAi = createLocalAi({ dataDirectory });
  // 知识库的本机语义模型所有账号共用，第一次用时下载
  const embeddingModel = new EmbeddingModel({ directory: dataDirectory });
  // 每个账号一个采集器，各用自己目录里的登录态和记录；同一时间只开当前这一个
  const openCollector = async (account) => {
    const directory = accounts.directory(account);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const next = new DouyinCollector({
      dataDirectory: directory,
      signerDirectory,
      store: new CollectorStore(directory),
      account: { id: account.id, nickname: account.nickname, avatar: account.avatar, uid: account.uid },
      onAccountIdentity: (identity) => accounts.updateIdentity(account.id, identity).catch(() => undefined),
    });
    await next.initialize();
    next.subscribeStatus(status => {
      if (status.updatedAt) void accounts.update(account.id, { lastSyncedAt: status.updatedAt }).catch(() => undefined);
    });
    // 读取时读到的抖音收藏夹并进收藏栏的文件夹；没变就不写，免得打断正在整理的页面
    next.onDouyinFolders = async (remote) => {
      let changed = false;
      const saved = await foldersOf(next).update(({ lists }) => {
        const merged = mergeDouyinFolders(lists.favorite_videos, remote);
        changed = JSON.stringify(merged) !== JSON.stringify(lists.favorite_videos);
        return changed ? { ...lists, favorite_videos: merged } : lists;
      });
      if (changed) assistant.foldersChanged(saved.revision);
    };
    next.speech = new LocalSpeech(dataDirectory);
    next.videoAnalysis = new VideoAnalysis({ directory, localAi, speech: next.speech, readSubtitles: true,
      download: (id, signal) => next.downloadVideoForAnalysis(id, signal),
      downloadSpeech: (id, _temp, signal) => next.downloadVideoForAnalysis(id, signal, "audio") });
    next.knowledge = new KnowledgeBase({ analysisRoot: next.videoAnalysis.root, directory, localAi });
    next.autoIndex = new VideoAutoIndex(next, embeddingModel);
    await next.autoIndex.restore();
    next.recordChecks = new RecordChecks(next);
    await next.recordChecks.restore();
    next.originalBackup = new OriginalBackup(next, { directory: () => path.join(videoDownloadDirectory(), BACKUP_FOLDER, account.id) });
    await next.originalBackup.restore();
    return next;
  };
  let collector = await openCollector(accounts.active());
  const bundleExport = new ClientBundleExport(() => {
    const target = collector;
    return { save: saveMediaBundle, resolveSource: async (id, signal) => {
      target.assertReadPermission("videos");
      return (await target.videoAnalysis.cachedSource(id)) ?? target.downloadVideoForAnalysis(id, signal);
    } };
  });
  let explorer = new ExplorerBridge(collector);
  // 文件夹按账号目录各存一份；同一目录始终用同一个 store，写入才在一条队列里排
  const folderStores = new Map();
  const foldersOf = (target) => {
    let store = folderStores.get(target.dataDirectory);
    if (!store) folderStores.set(target.dataDirectory, store = new RecordFolderStore(target.dataDirectory));
    return store;
  };
  // 账号操作（切换、新建、删除）一次只做一个；切换期间旧采集器在关、新的还没接上
  let accountWork = null;
  // A sync owns its original collector, store and browser profile until its
  // final write. The foreground can switch without redirecting the job.
  const backgroundSyncs = new Map();
  function keepSyncing(id, runtime) {
    const entry = { runtime, closing: null };
    backgroundSyncs.set(id, entry);
    Promise.resolve(runtime.syncPromise).catch(() => {}).then(async () => {
      if (backgroundSyncs.get(id) !== entry) return;
      entry.closing = runtime.shutdown();
      try { await entry.closing; } finally { if (backgroundSyncs.get(id) === entry) backgroundSyncs.delete(id); }
    }).catch(error => console.warn("[background-sync]", error.code ?? error.name));
  }
  let switching = false;
  let browserWork = null;
  const bilibiliAccountRoot = path.join(dataDirectory, "bilibili");
  const bilibiliAccounts = new PlatformAccountRegistry(bilibiliAccountRoot, "bilibili");
  async function feedAccountDirectory(platform, id) {
    collector.assertReadPermission("videos");
    if (platform === "bilibili") {
      if (packs.get("bilibili")) {
        await loadBilibiliAccounts();
        if (id === bilibiliAccounts.activeId && bilibiliAccounts.get(id)) return bilibiliAccounts.directory(id);
      }
    } else {
      if (packs.get("kuaishou")) {
        await loadKuaishouAccounts();
        if (id === kuaishouAccounts.activeId && kuaishouAccounts.get(id)) return kuaishouAccounts.directory(id);
      }
    }
    throw Object.assign(new Error("当前平台账号已切换，请重新打开作品。"), { status: 409, code: "account_changed" });
  }
  async function resolvePlatformSource({ platform, id, accountId, streamKey, url: mediaUrl, destination, signal }) {
    if (platform === "bilibili") {
      const bilibili = packs.get("bilibili");
      if (!bilibili?.resolveAnalysisSource) {
        throw Object.assign(new Error("请先在「设置 → 平台」添加这个平台。"), { status: 404, code: "platform_not_installed" });
      }
      const { filePath, cleanup } = await bilibili.resolveAnalysisSource(accountId || bilibiliAccounts.activeId, id, { streamKey, signal });
      const temp = `${destination}.${randomUUID()}.tmp`;
      try {
        await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
        try { await link(filePath, temp); }
        catch (error) {
          if (!["EXDEV", "EPERM", "ENOTSUP", "EACCES"].includes(error.code)) throw error;
          await copyFile(filePath, temp);
        }
        signal?.throwIfAborted();
        await rename(temp, destination);
      } finally {
        await rm(temp, { force: true }).catch(() => {});
        await cleanup?.();
      }
      return;
    }
    const kuaishou = packs.get("kuaishou");
    if (!kuaishou?.downloadAnalysisSource) {
      throw Object.assign(new Error("请先在「设置 → 平台」添加这个平台。"), { status: 404, code: "platform_not_installed" });
    }
    if (typeof mediaUrl !== "string" || !mediaUrl.trim()) {
      throw Object.assign(new Error("请重新打开视频，读取原片后再解析。"), { status: 409, code: "source_url_missing" });
    }
    await kuaishou.downloadAnalysisSource(mediaUrl.trim(), destination, { signal });
  }
  const feedAnalysis = platformFeedAnalysis({ activeDirectory: feedAccountDirectory, localAi, resolveSource: resolvePlatformSource });
  let bilibiliAccountLoad;
  const loadBilibiliAccounts = () => bilibiliAccountLoad ??= bilibiliAccounts.load().catch(error => {
    bilibiliAccountLoad = null;
    throw error;
  });
  const kuaishouAccountRoot = path.join(dataDirectory, "kuaishou");
  const kuaishouAccounts = new PlatformAccountRegistry(kuaishouAccountRoot, "kuaishou");
  let kuaishouAccountLoad;
  const loadKuaishouAccounts = () => kuaishouAccountLoad ??= kuaishouAccounts.load().catch(error => {
    kuaishouAccountLoad = null;
    throw error;
  });
  const contentLibrary = new ContentLibraryStore(dataDirectory, { analysisRoot: path.join(dataDirectory, "video-analysis") });
  const packs = await openPlatformPacks({
    ...platformPackOptions, dataDirectory,
    disabled: [...(allowBilibili ? [] : ["bilibili"]), ...(allowKuaishou ? [] : ["kuaishou"])],
    async prepare(id, load) {
      if (id === "bilibili") {
        const { createBilibiliRoutes } = await load("bilibiliRoutes");
        return createBilibiliRoutes({ dataDirectory: bilibiliAccountRoot, accountRegistry: bilibiliAccounts, contentLibrary, enabled: true, openContext: bilibiliContext, openApi: bilibiliApi });
      }
      if (id === "kuaishou") {
        const [{ createKuaishouRoutes }, { createKuaishouFeedRoutes }, library, downloader] = await Promise.all(
          ["kuaishouRoutes", "kuaishouFeed", "kuaishouLibrary", "kuaishouDownloader"].map(load));
        return {
          routes: createKuaishouRoutes({ dataDirectory: kuaishouAccountRoot, accountRegistry: kuaishouAccounts, contentLibrary, enabled: true, kuaishouOptions }),
          feed: createKuaishouFeedRoutes({ dataDirectory, enabled: true }), library,
          downloadAnalysisSource: downloader.downloadKuaishouAnalysisSource,
        };
      }
      if (id === "heybox") return (await load("heybox")).createHeybox({ dataDirectory, ...(heyboxFetch && { fetch: heyboxFetch }) });
      throw new Error("未知平台：" + id);
    },
  });
  let contentLibraryRefresh = null;
  let contentLibrarySourceSignature = "";

  // 内容库从每个平台的本地快照重建。重建只更新平台账号关系，内容库本身的手动保存和专题始终留在 content-library.json。
  const listBilibiliSourceCandidates = async () => {
    if (!packs.get("bilibili")) return [];
    await loadBilibiliAccounts();
    return bilibiliAccounts.list().accounts.map(account => {
      const directory = bilibiliAccounts.directory(account);
      return { accountId: account.id, directory, file: path.join(directory, "snapshot.json") };
    });
  };
  const readBilibiliSnapshots = async (candidates) => {
    candidates ??= await listBilibiliSourceCandidates();
    const snapshots = [];
    for (const candidate of candidates) {
      const snapshot = await readFile(candidate.file, "utf8").then(value => JSON.parse(value)).catch(() => null);
      if (!snapshot || snapshot.platform !== "bilibili") continue;
      if (snapshot.account?.accountId && snapshot.account.accountId !== candidate.accountId) continue;
      const accountId = candidate.accountId;
      const items = Array.isArray(snapshot.items) ? snapshot.items : [];
      snapshots.push({
        platform: "bilibili", accountId, accountName: snapshot.account?.uname ?? null,
        updatedAt: snapshot.fetchedAt ?? null,
        records: { lists: {
          history: items.filter(item => item?.sources?.includes("history")),
          favorite: items.filter(item => item?.sources?.includes("favorite")),
          saved: items.filter(item => item?.sources?.includes("manual") || item?.savedAt),
        } },
        accountDirectory: candidate.directory,
        sourceFiles: [candidate.file],
      });
    }
    return snapshots;
  };
  const listKuaishouSourceCandidates = async () => {
    if (!packs.get("kuaishou")) return [];
    await loadKuaishouAccounts();
    return kuaishouAccounts.list().accounts.map(account => {
      const directory = kuaishouAccounts.directory(account);
      return { accountId: account.id, directory, file: path.join(directory, "snapshot.json") };
    });
  };
  const readKuaishouSnapshots = async (candidates) => {
    candidates ??= await listKuaishouSourceCandidates();
    const snapshots = [];
    for (const candidate of candidates) {
      const snapshot = await readFile(candidate.file, "utf8").then(value => JSON.parse(value)).catch(() => null);
      if (!snapshot || snapshot.platform !== "kuaishou") continue;
      if (snapshot.account?.accountId && snapshot.account.accountId !== candidate.accountId) continue;
      const accountId = candidate.accountId;
      const items = Array.isArray(snapshot.items) ? snapshot.items : [];
      snapshots.push({
        platform: "kuaishou", accountId, accountName: snapshot.account?.nickname ?? null,
        updatedAt: snapshot.fetchedAt ?? null,
        records: { lists: packs.get("kuaishou").library.kuaishouLists(items) },
        accountDirectory: candidate.directory,
        sourceFiles: [candidate.file],
      });
    }
    return snapshots;
  };
  const listContentLibrarySources = async () => {
    const sources = [
      { file: path.join(dataDirectory, "accounts.json") },
      { file: path.join(bilibiliAccountRoot, "accounts.json") },
      { file: path.join(kuaishouAccountRoot, "accounts.json") },
    ];
    for (const listed of accounts.list().accounts) {
      const account = accounts.get(listed.id);
      if (!account) continue;
      const directory = accounts.directory(account);
      sources.push({ platform: "douyin", accountId: account.id, file: path.join(directory, "records.json"), analysisDirectory: path.join(directory, "video-analysis") });
    }
    for (const candidate of await listBilibiliSourceCandidates()) sources.push({ platform: "bilibili", accountId: candidate.accountId, file: candidate.file });
    for (const candidate of await listKuaishouSourceCandidates()) sources.push({ platform: "kuaishou", accountId: candidate.accountId, file: candidate.file });
    sources.push(...(await packs.get("heybox")?.sourceFiles() ?? []));
    return sources;
  };
  const contentLibrarySourceSignatureOf = async (sources) => {
    const files = [...new Set(sources.flatMap(source => [source.file, source.identityFile].filter(Boolean)))];
    // 只跟踪会进入内容库的结果文件。下载、抽帧和转码中的临时文件不应触发整库重建。
    for (const directory of new Set(sources.map(source => source.analysisDirectory).filter(Boolean))) {
      for (const file of await contentLibrary.analysisSourceFiles(directory)) files.push(file);
    }
    const values = await mapWithConcurrency(files, 16, async file => {
      const info = await stat(file).catch(() => null);
      return `${file}:${info ? `${info.mtimeMs}:${info.size}` : "missing"}`;
    });
    return values.sort().join("|");
  };
  const readContentLibrarySnapshots = async () => {
    const snapshots = [];
    for (const listed of accounts.list().accounts) {
      const account = accounts.get(listed.id);
      if (!account) continue;
      const directory = accounts.directory(account);
      const stored = await new CollectorStore(directory).load();
      snapshots.push({ platform: "douyin", accountId: account.id, accountName: account.nickname, updatedAt: stored.updatedAt ?? null, records: stored, analysisDirectory: path.join(directory, "video-analysis"), sourceFiles: [path.join(directory, "records.json")] });
    }
    snapshots.push(...await readBilibiliSnapshots());
    snapshots.push(...await readKuaishouSnapshots());
    for (const { account, fetchedAt, history, favorites } of await packs.get("heybox")?.snapshots() ?? []) {
      snapshots.push({ platform: "heybox", accountId: account.id, accountName: account.name, updatedAt: fetchedAt, records: { lists: { history, favorites } } });
    }
    return snapshots;
  };
  const refreshContentLibrary = async ({ force = false } = {}) => {
    const sources = await listContentLibrarySources();
    const signature = await contentLibrarySourceSignatureOf(sources);
    if (!force && signature === contentLibrarySourceSignature) return;
    if (contentLibraryRefresh) return contentLibraryRefresh;
    contentLibraryRefresh = readContentLibrarySnapshots()
      .then(snapshots => contentLibrary.rebuildFromSnapshots(snapshots))
      .then(result => { contentLibrarySourceSignature = signature; return result; })
      .finally(() => { contentLibraryRefresh = null; });
    return contentLibraryRefresh;
  };
  const contentLibraryRoutes = createContentLibraryRoutes({
    library: contentLibrary, refresh: refreshContentLibrary, localAi,
    readItemMedia: (item, reload, signal) => packs.get("kuaishou")?.library.kuaishouMedia(kuaishouAccountRoot, item, reload, signal),
    async resolveAccount(platform, id) {
      if (platform === "douyin") return accounts.get(id);
      if (platform === "bilibili" && packs.get(platform)) { await loadBilibiliAccounts(); return bilibiliAccounts.get(id); }
      if (platform === "kuaishou" && packs.get(platform)) { await loadKuaishouAccounts(); return kuaishouAccounts.get(id); }
      return null;
    },
  });
  const detachContentLibraryAccount = async (accountId, platform) => {
    // Keep the legacy account-delete endpoint side-effect free for installations
    // that have never opened the cross-platform library.
    const hasLibrary = await stat(contentLibrary.filePath).then(() => true, () => false)
      || await stat(contentLibrary.metaFilePath).then(() => true, () => false);
    if (!hasLibrary) return { detached: false, removed: [] };
    const result = await contentLibrary.detachAccount(accountId, { platform, deleteOrphans: true });
    contentLibrarySourceSignature = "";
    return result;
  };
  let browserLoginController = null;
  // 正在等登录的那个页面：应用内登录时工作台从这里取二维码
  let browserLoginPage = null;
  // 正在登录或导入凭据的那个连接：工作台问它有没有弹出验证、要它把验证窗口亮出来
  let activeBrowserConnection = null;
  let pendingBrowser = null;
  const verificationConnection = () => activeBrowserConnection ?? pendingBrowser?.connection;
  const clearPendingBrowser = async (id) => {
    if (!pendingBrowser || (id && pendingBrowser.id !== id)) return;
    const pending = pendingBrowser; pendingBrowser = null;
    clearTimeout(pending.timer);
    await pending.connection?.disconnect();
  };
  const browserIdentity = async (connection, page, options = { timeoutMs: 15_000 }) => {
    options.signal?.throwIfAborted();
    if (!connection.connected) throw new BrowserConnectionError("browser_disconnected", "浏览器已断开，请重新连接。");
    if (page.isClosed()) throw new BrowserConnectionError("browser_page_closed", "抖音登录页面已关闭，请重新连接浏览器。");
    await page.goto("https://www.douyin.com/user/self", { waitUntil: "domcontentloaded", timeout: 30_000 });
    return waitForBrowserLogin(connection, page, (context, loginPage) => collector.hasLoginSession(context, loginPage), options);
  };
  // 当前账号有记录却没绑定抖音号（旧版或先并入了备份）：存着的凭据要么没有、要么就是浏览器里这个号的，才让用户归进来
  const canAdopt = async (identity) => {
    const active = accounts.active();
    if (active.uid) return false;
    let storedUid = null;
    try { storedUid = JSON.parse(await readFile(path.join(accounts.directory(active), "direct-session.json"), "utf8"))?.uid ?? null; }
    catch { /* 没存过凭据 */ }
    return !storedUid || storedUid === identity.uid;
  };
  const browserTarget = (identity) => {
    const existing = accounts.list().accounts.find(account => account.uid === identity.uid);
    if (existing) return existing;
    const active = accounts.active();
    const snapshot = collector.getSnapshot();
    if (!active.uid && !Object.values(snapshot.records).some(items => items.length) && !snapshot.chatMessages.length && !snapshot.chatConversations.length) return active;
    return null;
  };
  // 认出账号后先问用户确认：给哪个账号、读哪些。浏览器和桌面端共用这一份判断
  const browserCandidate = async (id, browser, identity) => {
    const target = browserTarget(identity);
    let readPermissions = { videos: true, chat: false };
    if (target) {
      try { readPermissions = importedReadPermissions(JSON.parse(await readFile(path.join(accounts.directory(target), "external-browser.json"), "utf8"))); }
      catch { /* A first import starts with video reading selected. */ }
    }
    const adoptable = !target && await canAdopt(identity);
    return { id, browser, nickname: identity.nickname, uid: identity.uid,
      accountId: target?.id ?? null, newAccount: !target, adoptable, readPermissions };
  };
  const pairing = new PairingManager();  const bindAddress = options.lan ? "0.0.0.0" : "127.0.0.1";
  // AI 助手：数据在进程里查，功能调自己的接口（server 在下面建好、监听后才会被用到）
  const assistant = createAssistant({
    dataDirectory,
    localAi,
    baseUrl: () => `http://127.0.0.1:${server.address().port}`,
    pairing,
    collector: () => collector,
    accounts: () => accounts.list(),
    writesEnabled: () => writesEnabled,
  });
  const statusWaiters = new Set();

  const waitForStatus = (response, revision) => {
    let timer;
    let unsubscribe = () => undefined;
    const cleanup = () => {
      clearTimeout(timer);
      unsubscribe();
      statusWaiters.delete(finish);
      response.off("close", cleanup);
    };
    const finish = (status = collector.getStatus()) => {
      cleanup();
      if (!response.destroyed && !response.writableEnded) sendJson(response, 200, status);
    };
    unsubscribe = collector.subscribeStatus(finish);
    statusWaiters.add(finish);
    response.once("close", cleanup);
    timer = setTimeout(finish, 8_000);
    const status = collector.getStatus();
    if (status.revision !== revision) finish(status);
  };

  const rejectWhileSwitching = (response) => {
    if (!switching) return false;
    sendJson(response, 409, { error: "collector_busy", message: "正在切换账号，请稍等。" });
    return true;
  };

  // 清除、并入这类改记录的请求会带上界面以为的当前账号（?account=）：另一个窗口已经切走了就不动，免得清错、并错
  const rejectStaleAccount = (response, url) => {
    const expected = url.searchParams.get("account");
    if (!expected || expected === accounts.activeId) return false;
    sendJson(response, 409, { error: "account_changed", message: "采集器已经换到另一个账号了，这次没有改动记录。界面已换成那个账号，看一眼再操作。" });
    return true;
  };

  const accountBusyMessage = (allowSync = false) => {
    if (accountWork) return "上一个账号操作还没做完，请稍等。";
    if (collector.syncPromise && !allowSync) return "正在读取记录，请等同步结束。";
    if (collector.chatSendPromise) return "正在发送消息，请等发完再切换账号。";
    if (collector.hasSavingVideoDownload()) return "正在下载视频，等下载完再切换账号。";
    if (explorer.busy) return "正在搜索或打开作品，等它结束再切换账号。";
    return null;
  };

  const clearDouyinLoginFiles = async account => {
    const directory = accounts.directory(account);
    await rm(path.join(directory, "browser-profile"), { recursive: true, force: true });
    await rm(path.join(directory, "direct-session.json"), { force: true });
    await rm(path.join(directory, "direct-history-template.json"), { force: true });
    await rm(path.join(directory, "external-browser.json"), { force: true });
  };

  // 退出当前抖音账号不能只改注册表：采集器里可能还开着旧 profile，先完整关掉再删登录态，
  // 然后给当前账号换一个没有登录态的采集器，保证之后的设置页仍可继续操作。
  const logoutActiveDouyin = async account => {
    const revision = collector.statusRevision;
    await clearPendingBrowser();
    await explorer.close();
    await bundleExport.stop(account.id);
    await collector.shutdown();
    await clearDouyinLoginFiles(account);
    await accounts.update(account.id, { loggedIn: false });
    const next = await openCollector(account);
    next.statusRevision = revision + 1;
    collector = next;
    explorer = new ExplorerBridge(next);
    const status = next.getStatus();
    for (const finish of [...statusWaiters]) finish(status);
    return status;
  };

  const platformBusyError = message => Object.assign(new Error(message), { code: "collector_busy", status: 409 });
  const platformAccountNotFound = platform => Object.assign(new Error(`没有这个${platform === "douyin" ? "抖音" : platform === "kuaishou" ? "快手" : "B 站"}账号。`), { code: "account_not_found", status: 404 });

  const platformAccountsOf = async platform => {
    if (platform === "douyin") {
      const listed = accounts.list();
      return { platform, activeId: listed.activeId, accounts: listed.accounts.map(account => ({ platform, ...account })) };
    }
    if (platform === "bilibili") return bilibiliAccounts.list();
    if (platform === "kuaishou") return kuaishouAccounts.list();
    throw Object.assign(new Error("这个平台还没有接入账号管理。"), { code: "platform_not_supported", status: 404 });
  };

  const platformAccountOf = async (platform, id) => {
    const listed = await platformAccountsOf(platform);
    const account = listed.accounts.find(item => item.id === id);
    if (!account) throw platformAccountNotFound(platform);
    return { listed, account };
  };

  const platformTaskBusyMessage = async (platform, id) => {
    if (platform === "douyin") {
      if (backgroundSyncs.has(id)) return "这个账号仍在后台同步。";
      if (id !== accounts.activeId) return null;
      if (collector.syncPromise) return "这个账号正在读取记录，请等同步结束。";
      if (collector.chatSendPromise) return "这个账号正在发送消息，请等发送结束。";
      if (collector.hasSavingVideoDownload()) return "这个账号正在下载视频，请等下载结束。";
      if (explorer.busy) return "这个账号正在搜索或打开作品，请等操作结束。";
      if (browserWork) return "这个账号正在登录或连接浏览器，请等操作结束。";
      return null;
    }
    if (platform === "bilibili") {
      return packs.get(platform).service.busy(id) ? "这个账号仍在 B 站任务中。" : null;
    }
    if (platform === "kuaishou") {
      return packs.get(platform).routes.service.busy(id) ? "这个账号仍在快手任务中。" : null;
    }
    return null;
  };

  const activatePlatformAccount = async (platform, account) => {
    if (platform === "douyin") {
      switching = true;
      try { return await switchTo(account); } finally { switching = false; }
    }
    if (platform === "bilibili") return bilibiliAccounts.setActive(account.id);
    if (platform === "kuaishou") return kuaishouAccounts.setActive(account.id);
    throw Object.assign(new Error("这个平台还没有接入账号管理。"), { code: "platform_not_supported", status: 404 });
  };

  const createPlatformAccount = async platform => {
    if (platform === "douyin") return accounts.create();
    if (platform === "bilibili") return bilibiliAccounts.create();
    if (platform === "kuaishou") return kuaishouAccounts.create();
    throw Object.assign(new Error("这个平台还没有接入账号管理。"), { code: "platform_not_supported", status: 404 });
  };

  const replacementFor = async (platform, listed, removingId) => {
    for (const candidate of listed.accounts.filter(item => item.id !== removingId)) {
      if (!await platformTaskBusyMessage(platform, candidate.id)) return { account: candidate, created: false };
    }
    return { account: await createPlatformAccount(platform), created: true };
  };

  const removePlatformAccount = (platform, id) => {
    // The legacy /v1/accounts route does not pass through the platform-route
    // guard, so reserve the same single-operation slot here as well.
    if (accountWork) return Promise.reject(platformBusyError("上一个账号操作还没做完，请稍等。"));
    return runAccountWork(async () => {
      const { listed, account } = await platformAccountOf(platform, id);
      const busy = await platformTaskBusyMessage(platform, id);
      if (busy) throw platformBusyError(busy);

      let replacement = null;
      if (listed.activeId === id) {
        replacement = await replacementFor(platform, listed, id);
        try {
          await activatePlatformAccount(platform, replacement.account);
        } catch (error) {
          if (replacement.created) {
            if (platform === "douyin") await accounts.remove(replacement.account.id).catch(() => undefined);
            else if (platform === "bilibili") await bilibiliAccounts.remove(replacement.account.id).catch(() => undefined);
            else if (platform === "kuaishou") await kuaishouAccounts.remove(replacement.account.id).catch(() => undefined);
          }
          throw error;
        }
      }

      const directory = platform === "douyin" ? accounts.directory(account) : null;
      // Clean up cross-platform content library references before removing the
      // account directory so a storage failure does not leave an already-deleted
      // account behind with unrecoverable orphaned entries.
      await detachContentLibraryAccount(id, platform);
      if (platform === "douyin") await accounts.remove(id);
      else if (platform === "bilibili") await bilibiliAccounts.remove(id);
      else if (platform === "kuaishou") { await packs.get(platform).routes.service.closeAccount(id); await kuaishouAccounts.remove(id); }
      else throw Object.assign(new Error("这个平台还没有接入账号管理。"), { code: "platform_not_supported", status: 404 });
      if (directory) folderStores.delete(directory);
      return platformAccountsOf(platform);
    });
  };

  const removeDouyinAccount = id => removePlatformAccount("douyin", id);

  const runAccountWork = (work) => {
    const promise = work().finally(() => {
      if (accountWork === promise) accountWork = null;
    });
    accountWork = promise;
    return promise;
  };

  // 切到另一个账号：收掉当前账号的浏览器和任务，换上那个账号目录的采集器，正在长轮询的状态请求直接拿新状态返回
  // 新采集器先建好再记成当前账号，中途失败时旧的还留着能用
  const switchTo = async (account) => {
    if (account.id === accounts.activeId) return collector.getStatus();
    await clearPendingBrowser();
    await explorer.close();
    const previous = collector;
    const previousId = accounts.activeId;
    await bundleExport.stop(previousId);
    const finishingSync = Boolean(previous.syncPromise);
    if (!finishingSync) await previous.shutdown();
    const background = backgroundSyncs.get(account.id);
    if (background) backgroundSyncs.delete(account.id);
    let next;
    try {
      if (background?.closing) await background.closing;
      next = background && !background.closing ? background.runtime : await openCollector(account);
      await accounts.setActive(account.id);
    } catch (error) {
      if (background && !background.closing) keepSyncing(account.id, background.runtime);
      else if (next) await next.shutdown();
      // 没换过去就留在原账号：静默停下的任务不改状态，这里复位，别还显示“正在接收”、浏览器开着
      if (!finishingSync) collector.updateStatus({ state: "idle", phase: null, progress: null, message: "没能切换账号，已留在原账号。", browserOpen: Boolean(collector.context) });
      throw error;
    }
    next.statusRevision = collector.statusRevision + 1;
    collector = next;
    explorer = new ExplorerBridge(next);
    if (finishingSync) keepSyncing(previousId, previous);
    const status = next.getStatus();
    for (const finish of [...statusWaiters]) finish(status);
    return status;
  };

  const server = createServer(async (request, response) => {
    try {
    const origin = typeof request.headers.origin === "string" ? request.headers.origin : "";
    if (!isAllowedOrigin(origin, options.origins)) {
      applyHeaders(response, "");
      sendJson(response, 403, { error: "origin_not_allowed" });
      return;
    }
    applyHeaders(response, origin);

    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Max-Age": "600",
      });
      response.end();
      return;
    }

    let url;
    try {
      const host = typeof request.headers.host === "string" && request.headers.host ? request.headers.host : "localhost";
      if (/[\s/\\@#?]/u.test(host)) throw new TypeError("Invalid Host header");
      url = new URL(request.url ?? "/", `http://${host}`);
    } catch {
      request.resume();
      sendJson(response, 400, { error: "invalid_request", message: "请求地址无效。" });
      return;
    }
    const ownPage = fromOwnPage(request, server.address()?.port);
    if (request.method === "GET" && url.pathname === "/v1/health") {
      sendJson(response, 200, { ok: true, version: 1 });
      return;
    }

    // 给用户自己的 AI 客户端（Claude Code、Codex 这类）接入的 MCP：设置 → AI 里给出接入命令，认数据目录里 mcp-token 的令牌，只给本机连
    if (url.pathname === "/mcp") {
      if (isLoopbackAddress(request.socket.remoteAddress ?? "")) await assistant.handleMcp(request, response);
      else { sendJson(response, 403, { error: "loopback_only" }); request.resume(); }
      return;
    }

    if (request.method === "GET" && url.pathname === "/v1/pairing-code") {
      const remoteAddress = request.socket.remoteAddress ?? "unknown";
      if (!isLoopbackAddress(remoteAddress) || ownPage) {
        sendJson(response, 403, { error: "pairing_code_local_only" });
        return;
      }
      sendJson(response, 200, { code: pairing.displayCode() });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/pair") {
      // 推荐流过滤扩展不用配对码：配对码用一次就换，扩展抢先用掉会让应用自己那次配对失败。
      // 来源是固定的扩展 ID（网页伪造不了 Origin），而且它拿到的令牌只能用下面放给它的几个接口
      if (FEED_FILTER_ORIGINS.includes(origin)) {
        if (!isLoopbackAddress(request.socket.remoteAddress ?? "")) sendJson(response, 403, { error: "loopback_only" });
        else sendJson(response, 200, { token: pairing.issue("extension"), expiresInSeconds: SESSION_TTL_MS / 1000 });
        return;
      }
      // 放在限次之前：页面乱试配对码也不占本机（和应用同一个地址）的尝试次数
      if (ownPage) {
        sendJson(response, 403, { error: "same_origin_not_allowed" });
        return;
      }
      const remoteAddress = request.socket.remoteAddress ?? "unknown";
      if (!pairing.allowAttempt(remoteAddress)) {
        sendJson(response, 429, { error: "too_many_attempts" });
        return;
      }
      try {
        const body = await readJsonBody(request);
        const token = pairing.pair(body.code);
        if (!token) {
          sendJson(response, 401, { error: "invalid_pairing_code" });
          return;
        }
        sendJson(response, 200, { token, expiresInSeconds: SESSION_TTL_MS / 1000 });
        console.log(`新的配对码: ${pairing.displayCode()}`);
      } catch {
        sendJson(response, 400, { error: "invalid_request" });
      }
      return;
    }

    if (request.method === "GET" && url.pathname === "/v1/bilibili/stream") {
      const bilibiliRoutes = packs.get("bilibili");
      if (!bilibiliRoutes) return sendJson(response, 404, { error: "platform_not_installed" });
      try {
        const reply = await bilibiliRoutes.stream({ method: request.method, pathname: url.pathname, searchParams: url.searchParams,
          loopback: isLoopbackAddress(request.socket.remoteAddress ?? ""), request, response });
        if (reply?.cachedFile && !response.destroyed) await sendVideoFile(response, reply.cachedFile, "play.mp4", request);
        else if (reply?.body && !response.headersSent && !response.destroyed) sendJson(response, reply.status, reply.body);
      } catch {
        if (!response.headersSent && !response.destroyed) sendJson(response, 502, { error: "playback_failed", message: "B 站播放失败，请重试。" });
        else if (!response.destroyed) response.destroy();
      }
      return;
    }
    const streamMatch = request.method === "GET" ? url.pathname.match(/^\/v1\/downloads\/([0-9a-f-]{20,})\/stream$/iu) : null;
    if (streamMatch) {
      const stream = collector.playbackStream(streamMatch[1], url.searchParams.get("key"), url.searchParams.get("live"));
      if (stream?.cachedFile) await sendVideoFile(response, stream.cachedFile, "source.mp4", request);
      else if (stream) await proxyMediaStream(request, response, stream);
      else sendJson(response, 404, { error: "download_job_not_found" });
      return;
    }

    // 往下要配对的接口，采集器地址上打开的页面就算拿到了 token 也不认
    if (ownPage) {
      sendJson(response, 403, { error: "same_origin_not_allowed" });
      return;
    }
    const scope = pairing.authorize(request.headers.authorization);
    if (!scope) {
      sendJson(response, 401, { error: "not_paired" });
      return;
    }
    // 按令牌认扩展（后台 GET 可能没有 Origin）。只放行推荐流、当前作品下载和扩展下载的进度。
    const fromExtension = scope === "extension" || FEED_FILTER_ORIGINS.includes(origin);
    if (fromExtension && !((request.method === "GET" && (["/v1/feed-filter", "/v1/feed-filter/events"].includes(url.pathname)
      || /^\/v1\/downloads\/[0-9a-f-]{36}$/u.test(url.pathname)))
      || (request.method === "POST" && ["/v1/feed-filter", "/v1/feed-filter/events", "/v1/feed-filter/removed", "/v1/downloads"].includes(url.pathname)))) {
      sendJson(response, 403, { error: "extension_not_allowed" });
      return;
    }

    const packRoute = /^\/v1\/platform-packs(?:\/([a-z]+))?$/u.exec(url.pathname);
    if (packRoute) {
      if (!isLoopbackAddress(request.socket.remoteAddress)) return sendJson(response, 403, { error: "loopback_only", message: "请在当前电脑管理平台。" });
      try {
        if (!packRoute[1] && request.method === "GET") return sendJson(response, 200, { packs: packs.list() });
        if (!packRoute[1] || !["POST", "DELETE"].includes(request.method)) return sendJson(response, 405, { error: "invalid_method" });
        const result = request.method === "DELETE" ? await packs.remove(packRoute[1])
          : await packs.install(packRoute[1], (await readJsonBody(request))?.source);
        onPlatformPacksChanged?.(packs);
        return sendJson(response, 200, { packs: result });
      } catch (e) {
        return sendJson(response, e.status ?? 400, { error: "platform_pack_failed", message: e.message });
      }
    }
    const platformId = /^\/v1\/(?:(?:platform-accounts|platform-video-analysis)\/)?([^/]+)/u.exec(url.pathname)?.[1];
    if (OPTIONAL_PLATFORMS.includes(platformId) && !packs.get(platformId)) {
      return sendJson(response, 404, { error: "platform_not_installed", message: "请先在「设置 → 平台」添加这个平台。" });
    }
    const bilibiliRoutes = packs.get("bilibili");
    const kuaishou = packs.get("kuaishou");
    const kuaishouRoutes = kuaishou?.routes;
    const kuaishouFeedRoutes = kuaishou?.feed;
    const heybox = packs.get("heybox");

    if (isContentLibraryPath(url.pathname)) {
      await contentLibraryRoutes({ request, response, url, readJsonBody, sendJson });
      return;
    }

    if (url.pathname.startsWith("/v1/platform-video-analysis/")) {
      await feedAnalysis.handle({ request, response, url, sendJson, readJsonBody });
      return;
    }
    if (kuaishouFeedRoutes?.matches(url.pathname)) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      response.once("close", abort);
      try {
        const body = request.method === "POST" ? await readJsonBody(request) : {};
        await feedAccountDirectory("kuaishou", body?.accountId || "default");
        const reply = await kuaishouFeedRoutes.handle({ method: request.method, pathname: url.pathname, body,
          loopback: isLoopbackAddress(request.socket.remoteAddress || ""), signal: controller.signal });
        if (!controller.signal.aborted) sendJson(response, reply.status, reply.body);
      } catch (error) {
        if (!controller.signal.aborted) sendJson(response, error.status || 400, { error: error.code || "invalid_request", message: error.message });
      } finally { response.off("close", abort); }
      return;
    }
    if (bilibiliRoutes?.matches(url.pathname)) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      response.once("close", abort);
      try {
        await loadBilibiliAccounts();
        const body = request.method === "POST" ? await readJsonBody(request) : null;
        const reply = await bilibiliRoutes.handle({
          method: request.method,
          pathname: url.pathname,
          searchParams: url.searchParams,
          body,
          loopback: isLoopbackAddress(request.socket.remoteAddress ?? ""),
          signal: controller.signal,
          accountChanging: Boolean(accountWork),
        });
        if (controller.signal.aborted) return;
        if (reply) sendJson(response, reply.status, reply.body);
        else sendJson(response, 404, { error: "not_found" });
      } catch (error) {
        if (controller.signal.aborted) return;
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        sendJson(response, malformed ? 400 : 500, { error: malformed ? "invalid_request" : "bilibili_failed", message: malformed ? "请求格式无效。" : "B 站操作失败，请稍后重试。" });
      } finally {
        response.off("close", abort);
      }
      return;
    }

    let heyboxBody;
    if (heybox && request.method === "POST" && ["/v1/heybox/login", "/v1/heybox/sync", "/v1/heybox/cancel"].includes(url.pathname)) {
      try { heyboxBody = await readJsonBody(request); }
      catch { sendJson(response, 400, { error: "invalid_request", message: "请求格式无效。" }); return; }
    }
    const heyboxReply = await heybox?.handle({ method: request.method, pathname: url.pathname, body: heyboxBody, loopback: isLoopbackAddress(request.socket.remoteAddress ?? "") });
    if (heyboxReply) {
      sendJson(response, heyboxReply.status, heyboxReply.body);
      return;
    }

    if (kuaishouRoutes?.matches(url.pathname)) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      response.once("close", abort);
      try {
        await loadKuaishouAccounts();
        const bodyLimit = url.pathname === "/v1/kuaishou/session" ? 64 * 1024 : 32 * 1024;
        const body = request.method === "POST" ? await readJsonBody(request, bodyLimit) : null;
        const reply = await kuaishouRoutes.handle({
          method: request.method,
          pathname: url.pathname,
          searchParams: url.searchParams,
          body,
          loopback: isLoopbackAddress(request.socket.remoteAddress ?? ""),
          signal: controller.signal,
          accountChanging: Boolean(accountWork),
        });
        if (controller.signal.aborted) return;
        if (reply?.file) {
          await sendVideoFile(response, reply.file.filePath, reply.file.fileName);
        } else if (reply) {
          sendJson(response, reply.status, reply.body);
        } else {
          sendJson(response, 404, { error: "not_found" });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        sendJson(response, malformed ? 400 : 500, { error: malformed ? "invalid_request" : "kuaishou_failed", message: malformed ? "请求格式无效。" : "快手操作失败，请稍后重试。" });
      } finally {
        response.off("close", abort);
      }
      return;
    }

    const platformAccountMatch = url.pathname.match(/^\/v1\/platform-accounts(?:\/([^/]+)(?:\/([^/]+)(\/activate|\/logout|\/impact)?)?)?$/u);
    if (platformAccountMatch) {
      const listing = request.method === "GET" && !platformAccountMatch[2];
      if (!listing && !isLoopbackAddress(request.socket.remoteAddress)) {
        sendJson(response, 403, { error: "loopback_only", message: "平台账号只能在当前电脑管理。" });
        return;
      }
      try {
        const platform = platformAccountMatch[1];
        if (bilibiliRoutes && (!platform || platform === "bilibili")) await loadBilibiliAccounts();
        if (kuaishouRoutes && (!platform || platform === "kuaishou")) await loadKuaishouAccounts();
        const id = platformAccountMatch[2];
        const suffix = platformAccountMatch[3];
        if (accountWork && (request.method !== "GET" || suffix === "/impact")) throw platformBusyError("上一个账号操作还没做完，请稍等。");
        const douyinAccounts = () => {
          const listed = accounts.list();
          return {
            platform: "douyin",
            activeId: listed.activeId,
            accounts: listed.accounts.map(account => ({ platform: "douyin", ...account })),
          };
        };
        const bilibiliAccountList = () => bilibiliRoutes
          ? bilibiliAccounts.list()
          : { platform: "bilibili", activeId: null, accounts: [] };
        const kuaishouAccountList = () => kuaishouRoutes
          ? kuaishouAccounts.list()
          : { platform: "kuaishou", activeId: null, accounts: [] };
        if (request.method === "GET" && !platform) {
          sendJson(response, 200, {
            platforms: {
              douyin: douyinAccounts(),
              bilibili: bilibiliAccountList(),
              kuaishou: kuaishouAccountList(),
              heybox: await heybox?.accounts() ?? { platform: "heybox", activeId: null, accounts: [] },
            },
            bilibiliEnabled: Boolean(bilibiliRoutes),
            kuaishouEnabled: Boolean(kuaishouRoutes),
            heyboxEnabled: Boolean(heybox),
          });
        } else if (!platform) {
          sendJson(response, 404, { error: "not_found" });
        } else if (platform === "douyin" && request.method === "GET" && !id) {
          sendJson(response, 200, douyinAccounts());
        } else if (platform === "douyin" && request.method === "POST" && !id) {
          const account = await accounts.create();
          sendJson(response, 201, { ...douyinAccounts(), account: { platform: "douyin", ...account } });
        } else if (platform === "douyin" && request.method === "POST" && id && suffix === "/activate") {
          const account = accounts.get(id);
          if (!account) throw Object.assign(new Error("没有这个账号。"), { code: "account_not_found", status: 404 });
          const busy = accountBusyMessage(true);
          if (busy) throw Object.assign(new Error(busy), { code: "collector_busy", status: 409 });
          const status = await runAccountWork(async () => {
            switching = true;
            try { return await switchTo(account); } finally { switching = false; }
          });
          sendJson(response, 200, { ...douyinAccounts(), status });
        } else if (platform === "douyin" && request.method === "POST" && id && suffix === "/logout") {
          if (backgroundSyncs.has(id)) throw Object.assign(new Error("这个账号仍在后台同步。"), { code: "collector_busy", status: 409 });
          const account = accounts.get(id);
          if (!account) throw Object.assign(new Error("没有这个账号。"), { code: "account_not_found", status: 404 });
          const busy = account.id === accounts.activeId ? accountBusyMessage() || (browserWork ? "正在登录或连接浏览器，请稍等。" : null) : null;
          if (busy) throw Object.assign(new Error(busy), { code: "collector_busy", status: 409 });
          const status = account.id === accounts.activeId
            ? await runAccountWork(() => logoutActiveDouyin(account))
            : (await clearDouyinLoginFiles(account), await accounts.update(id, { loggedIn: false }), null);
          sendJson(response, 200, { ...douyinAccounts(), ...(status ? { status } : {}) });
        } else if (platform === "douyin" && request.method === "PATCH" && id && !suffix) {
          const body = await readJsonBody(request);
          await accounts.update(id, { note: body?.note });
          sendJson(response, 200, douyinAccounts());
        } else if (platform === "douyin" && request.method === "GET" && id && suffix === "/impact") {
          const account = accounts.get(id);
          if (!account) throw Object.assign(new Error("没有这个账号。"), { code: "account_not_found", status: 404 });
          await refreshContentLibrary({ force: true });
          sendJson(response, 200, await contentLibrary.accountImpact(id, platform));
        } else if (platform === "douyin" && request.method === "DELETE" && id && !suffix) {
          sendJson(response, 200, await removeDouyinAccount(id));
        } else if (platform === "bilibili" && request.method === "GET" && !id) {
          sendJson(response, 200, bilibiliAccountList());
        } else if (platform === "bilibili" && request.method === "POST" && !id) {
          const account = await bilibiliAccounts.create();
          sendJson(response, 201, { ...bilibiliAccountList(), account });
        } else if (platform === "bilibili" && request.method === "POST" && id && suffix === "/activate") {
          await bilibiliAccounts.setActive(id);
          sendJson(response, 200, bilibiliAccountList());
        } else if (platform === "bilibili" && request.method === "POST" && id && suffix === "/logout") {
          await bilibiliRoutes.service.logout(id);
          sendJson(response, 200, bilibiliAccountList());
        } else if (platform === "bilibili" && request.method === "PATCH" && id && !suffix) {
          const body = await readJsonBody(request);
          await bilibiliAccounts.update(id, { note: body?.note });
          sendJson(response, 200, bilibiliAccountList());
        } else if (platform === "bilibili" && request.method === "GET" && id && suffix === "/impact") {
          await refreshContentLibrary({ force: true });
          sendJson(response, 200, await contentLibrary.accountImpact(id, platform));
        } else if (platform === "bilibili" && request.method === "DELETE" && id && !suffix) {
          sendJson(response, 200, await removePlatformAccount("bilibili", id));
        } else if (platform === "kuaishou" && request.method === "GET" && !id) {
          sendJson(response, 200, kuaishouAccountList());
        } else if (platform === "kuaishou" && request.method === "POST" && !id) {
          const account = await kuaishouAccounts.create();
          sendJson(response, 201, { ...kuaishouAccountList(), account });
        } else if (platform === "kuaishou" && request.method === "POST" && id && suffix === "/activate") {
          await kuaishouAccounts.setActive(id);
          sendJson(response, 200, kuaishouAccountList());
        } else if (platform === "kuaishou" && request.method === "POST" && id && suffix === "/logout") {
          await kuaishouRoutes.service.logout(id);
          sendJson(response, 200, kuaishouAccountList());
        } else if (platform === "kuaishou" && request.method === "PATCH" && id && !suffix) {
          const body = await readJsonBody(request);
          await kuaishouAccounts.update(id, { note: body?.note });
          sendJson(response, 200, kuaishouAccountList());
        } else if (platform === "kuaishou" && request.method === "GET" && id && suffix === "/impact") {
          await refreshContentLibrary({ force: true });
          sendJson(response, 200, await contentLibrary.accountImpact(id, platform));
        } else if (platform === "kuaishou" && request.method === "DELETE" && id && !suffix) {
          sendJson(response, 200, await removePlatformAccount("kuaishou", id));
        } else {
          sendJson(response, 404, { error: "platform_not_supported", message: "这个平台还没有接入账号管理。" });
        }
      } catch (error) {
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        sendJson(response, error?.status ?? (malformed ? 400 : 500), {
          error: error?.code ?? (malformed ? "invalid_request" : "platform_account_failed"),
          message: error?.status ? error.message : malformed ? "请求格式无效。" : "平台账号操作失败，请稍后重试。",
        });
      }
      return;
    }
    // 刷视频、探索、下载是人在等的：记一下时间，读取记录和聊天历史先给它们让路
    if (request.method === "POST" && /^\/v1\/(?:explore\/|downloads$|creator\/read$)/u.test(url.pathname)) collector.noteForeground();

    // 切换账号时只放行读状态和账号列表；等浏览器登录时还没换号（accountWork 为空），记录和文件夹照常能读，接收中的聊天页要一直拉
    const readable = request.method === "GET" && (url.pathname === "/v1/status" || url.pathname === "/v1/accounts" || (["/v1/records", "/v1/folders", "/v1/my-comments"].includes(url.pathname) && !accountWork));
    // 等扫码登录时（这时 switching 也是 true）工作台要一直取二维码，也可能要把登录窗口亮出来
    const loginWait = ["/v1/browser/login-qrcode", "/v1/browser/login-window", "/v1/browser/verification"].includes(url.pathname);
    // 操作开关存在根目录、所有账号共用，换号时也能读改
    const accountFree = url.pathname === "/v1/settings/writes" || url.pathname.startsWith("/v1/feed-filter") || url.pathname.startsWith("/v1/assistant") || url.pathname.startsWith("/v1/usage/") || url.pathname.startsWith("/v1/knowledge/model");
    if (!readable && !loginWait && !accountFree && rejectWhileSwitching(response)) return;

    const readPermission = readPermissionForRequest(request.method, url.pathname);
    if (readPermission) {
      try { collector.assertReadPermission(readPermission); }
      catch (error) { sendJson(response, error.status, { error: error.code, message: error.message }); return; }
    }

    if (request.method === "POST" && ["/v1/sync", "/v1/experimental/records-direct", "/v1/chat/observe", "/v1/downloads"].includes(url.pathname)) {
      if (explorer.busy) {
        sendJson(response, 409, { error: "collector_busy", message: "请等待当前探索操作完成后继续。" });
        return;
      }
      // 读取记录和聊天不关探索会话：刷视频、评论面板在读取时照常用，读取自己给它们让路。
      // Downloads decide after reading the body (see below).
      if (rejectWhileSwitching(response)) return;
    }

    if (url.pathname.startsWith("/v1/usage/")) {
      if (!isLoopbackAddress(request.socket.remoteAddress)) {
        sendJson(response, 403, { error: "loopback_only", message: "使用记录和浏览器计时只在当前电脑查看、连接。" });
        return;
      }
      try {
        if (request.method === "GET" && url.pathname === "/v1/usage/sessions") {
          const offset = Number(url.searchParams.get("offset") ?? 0);
          if (!Number.isSafeInteger(offset) || offset < 0) { sendJson(response, 400, { error: "invalid_request" }); return; }
          sendJson(response, 200, { ...await usageSessions.snapshot({ offset }), browser: usageBrowser.snapshot() });
        } else if (url.pathname === "/v1/usage/settings" && ["GET", "POST"].includes(request.method)) {
          const settings = request.method === "POST" ? await usageAutoConnect.configure(await readJsonBody(request)) : usageAutoConnect.snapshot();
          sendJson(response, 200, { settings });
        } else if (request.method === "POST" && url.pathname === "/v1/usage/browser") {
          const body = await readJsonBody(request);
          usageAutoConnect.manualAction();
          sendJson(response, 200, { browser: await usageBrowser.start(body?.browser) });
        } else if (request.method === "DELETE" && url.pathname === "/v1/usage/browser") {
          usageAutoConnect.manualAction();
          sendJson(response, 200, { browser: await usageBrowser.stop() });
        } else sendJson(response, 404, { error: "not_found" });
      } catch (error) {
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        sendJson(response, error?.status ?? (malformed ? 400 : 500), { error: error?.code ?? "usage_failed",
          message: error?.status ? error.message : malformed ? "请求格式无效。" : "使用记录暂时无法保存，请稍后重试。" });
      }
      return;
    }

    if (url.pathname.startsWith("/v1/browser/")) {
      if (!isLoopbackAddress(request.socket.remoteAddress)) {
        sendJson(response, 403, { error: "loopback_only", message: "浏览器登录只能在当前电脑连接。" });
        return;
      }
      try {
        if (request.method === "GET" && url.pathname === "/v1/browser/sources") {
          sendJson(response, 200, { sources: await listBrowserSources(loginSources), status: collector.getStatus() });
          return;
        }
        // 应用内登录等扫码时工作台来取二维码；要验证或想用验证码登录时，把藏着的登录窗口亮出来
        if (request.method === "GET" && url.pathname === "/v1/browser/login-qrcode") {
          sendJson(response, 200, { qrcode: await readLoginQrCode(browserLoginPage) });
          return;
        }
        if (request.method === "GET" && url.pathname === "/v1/browser/verification") {
          const state = await verificationConnection()?.verification?.().catch(() => null);
          sendJson(response, 200, { verifying: state?.verifying === true, sms: state?.verifying ? state.sms ?? null : null });
          return;
        }
        // 首屏上的「接收短信验证码」：选这种方式、获取验证码、提交用户自己填的验证码，都转给后台那一页去点
        if (request.method === "POST" && url.pathname === "/v1/browser/verification") {
          const body = await readJsonBody(request);
          if (!["choose", "send", "submit"].includes(body.action) || (body.action === "submit" && !/^\d{4,8}$/u.test(String(body.code ?? ""))))
            throw new BrowserConnectionError("verification_invalid", "验证码要填 4 到 8 位数字。", 400);
          const connection = verificationConnection();
          if (typeof connection?.smsVerify !== "function") throw new BrowserConnectionError("browser_login_not_running", "现在没有在等验证。");
          sendJson(response, 200, { ok: await connection.smsVerify(body.action, String(body.code ?? "")) });
          return;
        }
        if (request.method === "POST" && url.pathname === "/v1/browser/login-window") {
          const connection = verificationConnection();
          const page = browserLoginPage ?? pendingBrowser?.page;
          if (typeof connection?.revealVerification === "function") await connection.revealVerification();
          else if (typeof page?.reveal === "function") page.reveal();
          else throw new BrowserConnectionError("browser_login_not_running", "现在没有在等登录，请重新点扫码登录。");
          sendJson(response, 200, {});
          return;
        }
        if (!["POST", "DELETE"].includes(request.method)) { sendJson(response, 404, { error: "not_found" }); return; }
        const body = await readJsonBody(request);
        if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
        const cancel = url.pathname === "/v1/browser/pending" && request.method === "DELETE";
        if (cancel) {
          if (typeof body.id !== "string") throw new BrowserConnectionError("browser_candidate_invalid", "连接确认已过期，请重新连接。", 400);
          await clearPendingBrowser(body.id);
          sendJson(response, 200, { status: collector.getStatus() }); return;
        }
        const busy = accountBusyMessage() || (collector.chatSendPromise ? "正在发送消息，请等待完成。" : null);
        if (busy) throw new BrowserConnectionError("collector_busy", busy);
        if (request.method !== "POST" || !["/v1/browser/connect", "/v1/browser/confirm", "/v1/browser/disconnect"].includes(url.pathname)) {
          sendJson(response, 404, { error: "not_found" }); return;
        }
        switching = true;
        let finishBrowserWork;
        browserWork = new Promise(resolve => { finishBrowserWork = resolve; });
        const loginController = url.pathname === "/v1/browser/connect" ? new AbortController() : null;
        const cancelLogin = () => { if (!response.writableEnded) loginController?.abort(); };
        if (loginController) {
          browserLoginController = loginController;
          response.once("close", cancelLogin);
        }
        try {
          if (url.pathname === "/v1/browser/connect") {
            const source = loginSources.find(item => item.id === body.browser);
            if (!source) throw new BrowserConnectionError("browser_unsupported", "请选择 Chrome、Edge、Comet 或抖音桌面端。", 400);
            // fresh：应用内登录换个号扫码，先关掉待确认的窗口，连接器再清登录分区
            await clearPendingBrowser();
            // 抖音桌面端：不弹页面、不开调试端口，直接把客户端的登录态读出来
            if (source.desktop) {
              loginController.signal.throwIfAborted();
              const login = await desktopConnector(source);
              loginController.signal.throwIfAborted();
              const id = randomUUID();
              pendingBrowser = { id, identity: login.identity, desktop: { ...login, directory: source.directory } };
              sendJson(response, 200, { candidate: await browserCandidate(id, "desktop", login.identity) });
              return;
            }
            // 应用内登录窗口里还登着上次扫的别的号（刚添加账号、换到另一个号再登录）：别拿它当这次扫的，清掉登录状态重新出码
            for (const fresh of body.fresh === true ? [true] : [false, true]) {
              const connection = await browserConnector(source, { fresh });
              activeBrowserConnection = connection;
              try {
                loginController.signal.throwIfAborted();
                const page = await connection.context.newPage();
                browserLoginPage = page;
                await page.bringToFront?.();
                // 认出来时还是打开前那个登录会话，才是窗口里留下的号；扫码登录会换新会话，扫的是谁都照收。
                // 如果留着的是别的号，或当前账号凭据已标成需要重连，都清掉分区重新出码，避免反复复用已失效的旧会话。
                const session = async () => (await connection.context.cookies("https://www.douyin.com/")).find(cookie => cookie.name === "sessionid")?.value;
                const leftover = source.inApp && !fresh ? await session() : undefined;
                const identity = await browserIdentity(connection, page, { signal: loginController.signal, timeoutMs: BROWSER_LOGIN_TIMEOUT_MS });
                loginController.signal.throwIfAborted();
                if (leftover && leftover === await session() && (identity.uid !== accounts.active().uid || collector.externalSessionState === "reconnect_required")) { await connection.disconnect(); continue; }
                page.conceal?.();
                const id = randomUUID();
                const timer = setTimeout(() => { void clearPendingBrowser(id); }, 2 * 60_000); timer.unref();
                pendingBrowser = { id, connection, page, identity, timer };
                sendJson(response, 200, { candidate: await browserCandidate(id, connection.browser, identity) });
                break;
              } catch (error) { await connection.disconnect(); throw error; }
            }
          } else if (url.pathname === "/v1/browser/confirm") {
            const readPermissions = parseReadPermissions(body.readPermissions);
            const pending = pendingBrowser;
            if (!pending || pending.id !== body.id) throw new BrowserConnectionError("browser_candidate_expired", "连接确认已过期，请重新连接。");
            // 抖音桌面端：没有连接可接管，直接把读到的登录态和操作证书交给当前账号
            if (pending.desktop) {
              const { desktop } = pending;
              pendingBrowser = null;
              let created = null;
              try {
                const existing = browserTarget(desktop.identity);
                const adopt = !existing && body.adopt === true && await canAdopt(desktop.identity);
                const target = existing ?? (adopt ? accounts.active() : (created = await accounts.create()));
                if (target.id !== accounts.activeId) await runAccountWork(() => switchTo(target));
                else { await explorer.close(); await collector.shutdown(); }
                if (adopt) await collector.keepLocalLists();
                await collector.attachDesktopClient({ ...desktop, readPermissions });
                if (readPermissions.videos) collector.startSync({ mode: created ? "full_records" : "direct_records" });
                sendJson(response, 200, { ...accounts.list(), status: collector.getStatus() });
              } catch (error) {
                // Keep a newly created account recoverable; do not delete its data.
                if (created && created.id !== accounts.activeId) await accounts.remove(created.id).catch(() => undefined);
                throw error;
              }
              return;
            }
            activeBrowserConnection = pending.connection;
            browserLoginPage = pending.page;
            const identity = await browserIdentity(pending.connection, pending.page);
            if (identity.uid !== pending.identity.uid) { await clearPendingBrowser(); throw new BrowserConnectionError("account_mismatch", "浏览器里的账号已经变化，请重新连接并确认。"); }
            // Transfer ownership out of the pending slot before switching. The
            // switch shuts down only the old collector's connection.
            clearTimeout(pending.timer); pendingBrowser = null;
            let created = null;
            try {
              const existing = browserTarget(identity);
              const adopt = !existing && body.adopt === true && await canAdopt(identity);
              const target = existing ?? (adopt ? accounts.active() : (created = await accounts.create()));
              if (target.id !== accounts.activeId) await runAccountWork(() => switchTo(target));
              else { await explorer.close(); await collector.shutdown(); }
              if (adopt) await collector.keepLocalLists();
              await collector.attachExternalBrowser(pending.connection, identity, pending.page, readPermissions);
              // 已有账号重新导入只补新增；没读完过的分类 runDirectRecords 会自己退回整份读取
              if (readPermissions.videos) collector.startSync({ mode: created ? "full_records" : "direct_records" });
              sendJson(response, 200, { ...accounts.list(), status: collector.getStatus() });
            } catch (error) {
              await pending.connection.disconnect();
              // Keep a newly active account recoverable; do not delete its data.
              if (created && created.id !== accounts.activeId) await accounts.remove(created.id).catch(() => {});
              throw error;
            }
          } else {
            await clearPendingBrowser();
            await collector.disconnectExternalBrowser();
            sendJson(response, 200, { ...accounts.list(), status: collector.getStatus() });
          }
        } finally {
          response.off("close", cancelLogin);
          browserLoginController = null; browserLoginPage = null; activeBrowserConnection = null;
          switching = false; finishBrowserWork(); browserWork = null;
        }
      } catch (error) {
        const known = error instanceof BrowserConnectionError || error instanceof DirectHistoryError || error instanceof DesktopClientError;
        if (!response.headersSent && !response.destroyed) sendJson(response, known ? error.status || 409 : 500, { error: known ? error.code : "browser_connection_failed",
          message: known ? error.message : "登录来源没有连上，请检查登录和调试设置后重试。" });
      }
      return;
    }

    const accountMatch = url.pathname.match(/^\/v1\/accounts\/([^/]+)(\/activate)?$/u);
    if (url.pathname === "/v1/accounts" || accountMatch) {
      const account = accountMatch ? accounts.get(accountMatch[1]) : null;
      if (request.method === "GET" && !accountMatch) {
        sendJson(response, 200, accounts.list());
      } else if (accountMatch && (!isAccountId(accountMatch[1]) || !account)) {
        // 请求里的 id 先过格式校验再到列表里查，绝不拿来拼路径
        sendJson(response, 404, { error: "account_not_found", message: "没有这个账号。" });
      } else if (request.method === "DELETE" && accountMatch && !accountMatch[2]) {
        try {
          await removeDouyinAccount(account.id);
          sendJson(response, 200, accounts.list());
        } catch (error) {
          sendJson(response, error?.status ?? 500, {
            error: error?.code ?? "account_remove_failed",
            message: error?.status ? error.message : "没删干净，请稍后再试。",
          });
        }
      } else if (request.method === "POST" && (!accountMatch || accountMatch[2])) {
        if (account && account.id === accounts.activeId) {
          sendJson(response, 200, { ...accounts.list(), status: collector.getStatus() });
          return;
        }
        const busy = accountBusyMessage(Boolean(account));
        if (busy) {
          sendJson(response, 409, { error: "collector_busy", message: busy });
          return;
        }
        try {
          const status = await runAccountWork(async () => {
            switching = true;
            let created = null;
            try {
              return await switchTo(account ?? (created = await accounts.create()));
            } catch (error) {
              // 新建的号没切过去就别留个空壳在列表里
              if (created) await accounts.remove(created.id).catch(() => undefined);
              throw error;
            } finally {
              switching = false;
            }
          });
          sendJson(response, account ? 200 : 201, { ...accounts.list(), status });
        } catch {
          sendJson(response, 500, { error: "account_switch_failed", message: account ? "没能切换账号，请稍后再试。" : "没能添加账号，请稍后再试。" });
        }
      } else {
        sendJson(response, 404, { error: "not_found" });
      }
      return;
    }

    if (request.method === "POST" && ["/v1/explore/read", "/v1/explore/interact", "/v1/explore/react", "/v1/explore/seen", "/v1/explore/video", "/v1/explore/close"].includes(url.pathname)) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      response.once("close", abort);
      try {
        const body = await readJsonBody(request);
        if (rejectWhileSwitching(response)) return;
        const operation = url.pathname.split("/").at(-1);
        if (operation === "interact" && body?.action === "share") {
          sendJson(response, 403, { error: "chat_send_disabled", message: "私信分享功能已关闭。" });
          return;
        }
        if ((operation === "interact" || operation === "react") && PUBLIC_ACTIONS.has(body?.action) && !writesEnabled) {
          sendJson(response, 403, { error: "writes_disabled", message: WRITES_DISABLED_MESSAGE });
          return;
        }
        if (operation === "close") {
          if (!Array.isArray(body.sessionIds)) { sendJson(response, 400, { error: "invalid_request" }); return; }
          await explorer.close(body.sessionIds);
          sendJson(response, 200, { ok: true });
        } else {
          // 刷视频插词条的频率和屏蔽词条都在设置里改，这里每批现读
          if (operation === "read" && body?.kind === "feed") {
            const { pickEvery, rules, mode, pickHistory } = await feedFilter.read();
            Object.assign(body, { pickEvery, rules, mode, pickHistory });
          }
          const result = await explorer.run(body, operation, controller.signal);
          if (result?.filtered) {
            const { filtered } = result;
            delete result.filtered;
            await feedFilter.addEvents(filtered).catch(() => {}); // 记不上不耽误刷视频
          }
          if (result?.pickHistory) {
            const { pickHistory } = result;
            delete result.pickHistory;
            await feedFilter.setPickHistory(pickHistory).catch(() => {}); // 存不上只是下次可能重复
          }
          if (operation === "video") {
            response.once("close", () => void result.dispose());
            if (controller.signal.aborted) await result.dispose();
            else await sendVideoFile(response, result.filePath, result.fileName);
          } else if (!response.destroyed) sendJson(response, 200, result);
        }
      } catch (error) {
        if (!response.destroyed) sendJson(response, error?.status ?? (error instanceof SyntaxError ? 400 : 409), {
          error: error?.code ?? "explore_failed",
          message: error?.code ? error.message : "页面读取失败，请检查抖音浏览器后重试。",
        });
      } finally { response.off("close", abort); }
    } else if (url.pathname === "/v1/media-bundle") {
      if (!saveMediaBundle || !isLoopbackAddress(request.socket.remoteAddress ?? "")) return sendJson(response, 404, { error: "not_found" });
      if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
      const account = accounts.activeId;
      try {
        if (request.method === "GET") return sendJson(response, 200, { job: bundleExport.view(account) });
        if (request.method === "DELETE") {
          await bundleExport.stop(account);
          return sendJson(response, 200, { job: bundleExport.view(account) });
        }
        if (request.method !== "POST") return sendJson(response, 405, { error: "method_not_allowed" });
        const body = await readJsonBody(request, 64 * 1024);
        if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
        if (account !== accounts.activeId) return sendJson(response, 409, { error: "account_changed", message: "当前账号已切换，请重新选择素材。" });
        collector.assertReadPermission("videos");
        return sendJson(response, 202, { job: bundleExport.start(body?.items, account) });
      } catch (error) {
        const invalid = error instanceof SyntaxError || error?.message === "body_too_large";
        return sendJson(response, error.status || (invalid ? 400 : 500), { error: error.code || "bundle_export_failed",
          message: error.status ? error.message : invalid ? "素材选择有误。" : "无法导出素材包。" });
      }
    } else if (url.pathname === "/v1/video-analysis/batch/export"
        || /^\/v1\/video-analysis\/collections\/[^/]+\/export$/u.test(url.pathname)) {
      if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
      const target = collector;
      try {
        target.assertReadPermission("videos");
        if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
        const history = /^\/v1\/video-analysis\/collections\/([^/]+)\/export$/u.exec(url.pathname);
        const controller = new AbortController();
        const abort = () => controller.abort();
        response.once("close", abort);
        try {
          const archive = Buffer.from(await target.videoAnalysis.exportBatchZip(history?.[1], controller.signal));
          response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": archive.length,
            "Content-Disposition": 'attachment; filename="collection-digest.zip"', "Cache-Control": "no-store" });
          response.end(archive);
        } finally { response.off("close", abort); }
      } catch (error) {
        if (!response.destroyed && !response.headersSent) sendJson(response, error.status || 500, { error: error.code || "analysis_export_failed", message: error.status ? error.message : "无法导出收藏夹解析结果。" });
      }
    } else if (url.pathname.startsWith("/v1/video-analysis/collections/")) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
      if (rejectStaleAccount(response, url)) return;
      try {
        collector.assertReadPermission("videos");
        const id = decodeURIComponent(url.pathname.slice("/v1/video-analysis/collections/".length));
        sendJson(response, 200, { summary: await collector.videoAnalysis.collectionSummary(id) });
      } catch (error) {
        sendJson(response, error.status || 500, { error: error.code || "summary_read_failed", message: error.status ? error.message : "无法读取收藏夹主题综述。" });
      }
    } else if (url.pathname === "/v1/video-analysis/notes") {
      if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
      try {
        collector.assertReadPermission("videos");
        if (request.method !== "GET") {
          sendJson(response, 405, { error: "method_not_allowed" });
          return;
        }
        const history = await collector.videoAnalysis.listNotes();
        if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
        sendJson(response, 200, history);
      } catch (error) {
        sendJson(response, error.status || 500, { error: error.code || "analysis_error", message: error.status ? error.message : "无法读取视频笔记。" });
      }
    } else if (url.pathname === "/v1/video-auto-index") {
      const target = collector;
      if (rejectStaleAccount(response, url)) return;
      try {
        target.assertReadPermission("videos");
        if (request.method === "GET") sendJson(response, 200, target.autoIndex.view());
        else if (request.method === "POST") sendJson(response, 200, await target.autoIndex.action(await readJsonBody(request, 64 * 1024)));
        else sendJson(response, 405, { error: "method_not_allowed" });
      } catch (error) { sendJson(response, error.status || 500, { error: error.code || "video_index_error", message: error.message || "后台视频索引暂不可用。" }); }
    } else if (url.pathname === "/v1/record-checks") {
      const target = collector;
      if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
      try {
        if (request.method === "GET") sendJson(response, 200, target.recordChecks.view());
        else if (request.method === "POST") sendJson(response, 200, await target.recordChecks.action(await readJsonBody(request)));
        else sendJson(response, 405, { error: "method_not_allowed" });
      } catch (error) { sendJson(response, error.status || 500, { error: error.code || "record_checks_error", message: error.code ? error.message : "失效检查暂不可用。" }); }
    } else if (url.pathname === "/v1/original-backups") {
      try {
        const body = request.method === "POST" ? await readJsonBody(request, 2 * 1024 * 1024) : null;
        if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
        if (request.method === "GET") sendJson(response, 200, await collector.originalBackup.view(!url.searchParams.has("poll")));
        else if (request.method === "POST") sendJson(response, 200, await collector.originalBackup.action(body));
        else sendJson(response, 405, { error: "method_not_allowed" });
      } catch (error) { sendJson(response, error.status || 500, { error: error.code || "original_backup_error", message: error.status ? error.message : "原片备份暂不可用。" }); }
    } else if (url.pathname.startsWith("/v1/video-analysis/")) {
      const id = url.pathname.slice("/v1/video-analysis/".length);
      const target = collector;
      if (rejectStaleAccount(response, url)) return;
      try {
        target.assertReadPermission("videos");
        // /v1/video-analysis/batch 是批量那一队，其余是单条作品
        const batch = id === "batch";
        const subtitles = /^(\d{1,24})\/subtitles$/u.exec(id);
        if (request.method === "GET") sendJson(response, 200, batch ? target.videoAnalysis.batchView() : await target.videoAnalysis.view(id));
        else if (request.method === "DELETE") sendJson(response, 200, batch ? await target.videoAnalysis.cancelBatch() : await target.videoAnalysis.cancel(id));
        else if (request.method === "POST") {
          const body = await readJsonBody(request, subtitles ? 4 * 1024 * 1024 : batch ? 256 * 1024 : 8 * 1024);
          if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
          if (target !== collector) throw Object.assign(new Error("当前账号已切换，请重新打开作品。"), { code: "account_changed", status: 409 });
          target.assertReadPermission("videos");
          if (subtitles) {
            if (!url.searchParams.get("account")) throw new AssistantError("invalid_request", "缺少字幕所属账号。");
            sendJson(response, 200, await target.videoAnalysis.importSubtitles(subtitles[1], body));
          }
          else if (batch && body?.pause === true) sendJson(response, 200, await target.videoAnalysis.pauseBatch());
          else if (batch && body?.resume === true) sendJson(response, 202, target.videoAnalysis.resumeBatch(body.credentials));
          else sendJson(response, 202, batch ? target.videoAnalysis.startBatch(body) : await target.videoAnalysis.start(id, body));
        } else sendJson(response, 405, { error: "method_not_allowed" });
      } catch (error) {
        const invalid = error instanceof SyntaxError || error?.message === "body_too_large";
        sendJson(response, error.status || (invalid ? 400 : 500), { error: error.code || (invalid ? "invalid_request" : "analysis_error"),
          message: error.status ? error.message : invalid ? "解析请求格式无效。" : "无法读取视频解析结果。" });
      }
    } else if (url.pathname === "/v1/knowledge/model" || url.pathname.startsWith("/v1/knowledge/model/")) {
      try {
        if (url.pathname === "/v1/knowledge/model") {
          if (request.method === "GET") sendJson(response, 200, await embeddingModel.view());
          else if (request.method === "POST") sendJson(response, 202, await embeddingModel.prepare());
          else sendJson(response, 405, { error: "method_not_allowed" });
        } else if (request.method !== "GET") sendJson(response, 405, { error: "method_not_allowed" });
        else {
          let name = "";
          try { name = decodeURIComponent(url.pathname.slice("/v1/knowledge/model/".length)); } catch { /* 坏的 % 编码按没有这个文件 */ }
          const file = embeddingModel.file(name);
          if (!await embeddingModel.ready()) throw new AssistantError("model_not_ready", "语义模型还没下载好。", 409);
          response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": (await stat(file)).size });
          await pipeline(createReadStream(file), response);
        }
      } catch (error) {
        if (response.headersSent) response.destroy();
        else sendJson(response, error.status || 500, { error: error.code || "knowledge_error", message: error.status ? error.message : "语义模型读取失败。" });
      }
    } else if (url.pathname === "/v1/knowledge" || url.pathname.startsWith("/v1/knowledge/")) {
      if (rejectStaleAccount(response, url)) return;
      const target = collector;
      const abort = new AbortController();
      const stop = () => { if (!response.writableEnded) abort.abort(); };
      response.on("close", stop);
      try {
        target.assertReadPermission("videos");
        const route = `${request.method} ${url.pathname}`;
        const signature = url.searchParams.get("signature") ?? "";
        const body = request.method === "POST" ? await readJsonBody(request, route.endsWith("vectors") ? 512 * 1024 : 64 * 1024) : null;
        if (route === "GET /v1/knowledge") sendJson(response, 200, await target.knowledge.view(signature));
        else if (route === "GET /v1/knowledge/pending") sendJson(response, 200, await target.knowledge.pending(signature));
        else if (route === "POST /v1/knowledge/vectors") sendJson(response, 200, await target.knowledge.saveVectors(body?.signature, body?.items));
        else if (route === "POST /v1/knowledge/search") sendJson(response, 200, await target.knowledge.search(body ?? {}));
        else if (route === "POST /v1/knowledge/video-search") sendJson(response, 200, await target.knowledge.searchVideos(body ?? {}, abort.signal));
        else if (route === "GET /v1/knowledge/video-content") {
          if (!url.searchParams.get("account")) throw new AssistantError("invalid_request", "缺少作品索引所属账号。");
          const content = await target.knowledge.videoContent(abort.signal);
          if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
          sendJson(response, 200, content);
        }
        else if (route === "POST /v1/knowledge/video-vectors") {
          if (!url.searchParams.get("account")) throw new AssistantError("invalid_request", "缺少作品索引所属账号。");
          if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
          sendJson(response, 200, await target.knowledge.videoVectors(body ?? {}));
        }
        else if (route === "POST /v1/knowledge/ask") {
          const config = parseAssistantConfig(body?.config);
          sendJson(response, 200, await target.knowledge.ask({ ...body, config, signal: abort.signal }));
        } else sendJson(response, 404, { error: "not_found" });
      } catch (error) {
        const invalid = error instanceof SyntaxError || error?.message === "body_too_large";
        if (!abort.signal.aborted) sendJson(response, error.status || (invalid ? 400 : 500), { error: error.code || (invalid ? "invalid_request" : "knowledge_error"),
          message: error.status ? error.message : invalid ? "知识库请求格式无效。" : "知识库暂时不可用，请重试。" });
      } finally { response.off("close", stop); }
    } else if (request.method === "POST" && url.pathname === "/v1/downloads") {
      try {
        const body = await readJsonBody(request);
        const quality = body?.quality === undefined ? "auto" : body.quality;
        if (typeof quality !== "string" || !Object.hasOwn(downloadQualities, quality)) {
          sendJson(response, 400, { error: "invalid_quality", message: "请选择支持的下载清晰度。" });
          return;
        }
        const mode = body?.mode === undefined ? "combined" : body.mode;
        if (typeof mode !== "string" || !Object.hasOwn(downloadModes, mode)) {
          sendJson(response, 400, { error: "invalid_mode", message: "请选择支持的下载方式。" });
          return;
        }
        if (fromExtension) {
          if (typeof body?.videoId !== "string" || !/^\d{5,30}$/u.test(body.videoId)) {
            sendJson(response, 400, { error: "invalid_url", message: "未识别到当前作品。" });
            return;
          }
          if (rejectWhileSwitching(response)) return;
          const job = collector.startVideoDownload(`https://www.douyin.com/video/${body.videoId}`, { fromExtension: true, saveCopy: saveExtensionDownload, quality, mode });
          sendJson(response, 202, { job: { id: job.id, status: job.status } });
          return;
        }
        if (body?.playback !== true && body?.keepExplore !== true) await explorer.close();
        if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
        const playback = body?.playback === true;
        // 仅桌面壳提供保存函数，路径始终由本机设置决定。网页、批量打包和播放仍按原路径取文件。
        const saveCopy = !playback && body?.saveOnDesktop === true && isLoopbackAddress(request.socket.remoteAddress ?? "")
          ? saveDesktopDownload : undefined;
        const job = collector.startVideoDownload(body?.url, { playback, quality, mode, saveCopy });
        sendJson(response, 202, { job });
      } catch (error) {
        const code = ["invalid_url", "collector_busy"].includes(error?.code) ? error.code : "download_start_failed";
        sendJson(response, code === "invalid_url" ? 400 : 409, {
          error: code,
          message: error instanceof Error ? error.message : "无法开始视频下载。",
        });
      }
    } else if (request.method === "DELETE" && /^\/v1\/downloads\/[0-9a-f-]{20,}$/iu.test(url.pathname)) {
      const jobId = url.pathname.split("/").at(-1);
      // 播放任务是释放；存盘下载是取消（已经结束的取消不了）
      const released = collector.releaseVideoPlayback(jobId) || collector.cancelVideoDownload(jobId);
      sendJson(response, released ? 200 : 409, released ? { ok: true } : { error: "not_playback_job" });
    } else if (request.method === "GET" && /^\/v1\/downloads\/[^/]+(?:\/file)?$/u.test(url.pathname)) {
      const match = url.pathname.match(/^\/v1\/downloads\/([^/]+)(\/file)?$/u);
      let jobId = "";
      try {
        jobId = match ? decodeURIComponent(match[1]) : "";
      } catch {
        sendJson(response, 404, { error: "download_job_not_found" });
        return;
      }
      if (!DOWNLOAD_JOB_ID_PATTERN.test(jobId)) {
        sendJson(response, 404, { error: "download_job_not_found" });
        return;
      }
      const job = collector.getVideoDownloadJob(jobId, { extensionOnly: fromExtension });
      if (!job) {
        sendJson(response, 404, { error: "download_job_not_found" });
      } else if (match?.[2] === "/file") {
        if (job.status !== "complete") {
          sendJson(response, 409, { error: "download_not_complete", job });
          return;
        }
        const index = url.searchParams.get("index") ?? "0";
        const filePath = /^[01]$/u.test(index) && collector.getVideoDownloadFilePath(jobId, Number(index));
        if (!filePath) {
          sendJson(response, 404, { error: "download_file_not_found" });
          return;
        }
        await sendVideoFile(response, filePath, job.fileNames?.[Number(index)] ?? job.fileName);
      } else {
        sendJson(response, 200, { job });
      }
    } else if (url.pathname === "/v1/creator/read") {
      // 创作者中心的数据：工作台一次传一批白名单里的查询，原样带回抖音的结果（只读）
      try {
        if (request.method !== "POST") { sendJson(response, 405, { error: "method_not_allowed" }); return; }
        const requests = (await readJsonBody(request))?.requests;
        if (rejectWhileSwitching(response)) return;
        sendJson(response, 200, { results: await collector.creatorCenter.read(requests) });
      } catch (error) {
        const known = error instanceof CreatorCenterError;
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        if (!response.headersSent) sendJson(response, known ? error.status : malformed ? 400 : 500, {
          error: known ? error.code : malformed ? "invalid_request" : "creator_failed",
          message: known ? error.message : malformed ? "请求无效，请重试。" : "没读到创作者中心的数据，请稍后重试。",
        });
      }
    } else if (url.pathname === "/v1/live/following" || url.pathname === "/v1/live/rooms" || /^\/v1\/live\/rooms\/[0-9a-f-]{36}$/u.test(url.pathname)) {
      // 直播间：POST 进房（换台会收掉上一个），GET 取新弹幕，DELETE 退出；following 是关注的人谁在播
      const id = url.pathname.split("/")[4];
      try {
        if (request.method === "GET" && url.pathname === "/v1/live/following") sendJson(response, 200, { rooms: await collector.liveRooms.following({ refresh: url.searchParams.get("refresh") === "1" }) });
        else if (request.method === "POST" && url.pathname === "/v1/live/rooms") {
          // 先读完请求体再取采集器：读的时候账号可能换了，不能在旧账号的浏览器里进房
          const room = (await readJsonBody(request))?.room;
          if (rejectWhileSwitching(response)) return;
          sendJson(response, 200, await collector.liveRooms.open(room));
        }
        else if (request.method === "GET" && id) sendJson(response, 200, collector.liveRooms.read(id, Number(url.searchParams.get("after") ?? -1)));
        else if (request.method === "DELETE" && id) sendJson(response, 200, { closed: await collector.liveRooms.close(id) });
        else sendJson(response, 404, { error: "not_found" });
      } catch (error) {
        const known = error instanceof LiveRoomError;
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        if (!response.headersSent) sendJson(response, known ? error.status : malformed ? 400 : 500, {
          error: known ? error.code : malformed ? "invalid_request" : "live_failed",
          message: known ? error.message : malformed ? "请求无效，请重试。" : id || request.method === "POST" ? "直播间没打开，请稍后重试。" : "没读到关注的人的直播，请稍后重试。",
        });
      }
    } else if (url.pathname === "/v1/assistant" || url.pathname.startsWith("/v1/assistant/")) {
      try {
        if (request.method === "GET" && url.pathname === "/v1/assistant") {
          const after = url.searchParams.get("afterRevision");
          sendJson(response, 200, await assistant.wait(after !== null && /^\d+$/u.test(after) ? Number(after) : null));
        } else if (request.method === "POST" && url.pathname === "/v1/assistant/messages") {
          const body = await readJsonBody(request, 64 * 1024);
          sendJson(response, 200, await assistant.send(body?.text, body?.config, body?.currentVideo));
        } else if (request.method === "POST" && url.pathname === "/v1/assistant/stop") sendJson(response, 200, assistant.stop());
        else if (request.method === "DELETE" && url.pathname === "/v1/assistant") sendJson(response, 200, await assistant.reset());
        else if (request.method === "POST" && /^\/v1\/assistant\/confirm\/[0-9a-f]{16}$/u.test(url.pathname)) {
          const body = await readJsonBody(request);
          sendJson(response, 200, assistant.answer(url.pathname.split("/").at(-1), body?.allow === true));
        } else if (request.method === "GET" && url.pathname === "/v1/assistant/runtimes") sendJson(response, 200, await assistant.runtimes(url.searchParams.get("fresh") === "1"));
        else if (request.method === "GET" && url.pathname === "/v1/assistant/mcp") sendJson(response, 200, assistant.mcpClient(request.socket.localPort));
        else sendJson(response, 404, { error: "not_found" });
      } catch (error) {
        const known = error instanceof AssistantError;
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        if (!known && !malformed) console.error("AI 助手接口出错:", error);
        if (!response.headersSent) sendJson(response, known ? error.status : malformed ? 400 : 500, {
          error: known ? error.code : malformed ? "invalid_request" : "assistant_failed",
          message: known ? error.message : malformed ? "请求无效，请重试。" : "AI 助手出错了，请稍后再试。",
        });
      }
    } else if (url.pathname === "/v1/settings/writes" && ["GET", "POST"].includes(request.method)) {
      if (request.method === "POST") {
        let body;
        try { body = await readJsonBody(request); } catch { body = null; }
        if (typeof body?.enabled !== "boolean") { sendJson(response, 400, { error: "invalid_request" }); return; }
        const temporary = `${writeSettingsFile}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify({ enabled: body.enabled }), { mode: 0o600 });
          await renameRetrying(temporary, writeSettingsFile);
        } catch {
          sendJson(response, 500, { error: "settings_save_failed", message: "设置没存上，请稍后再试。" });
          return;
        }
        writesEnabled = body.enabled;
      }
      sendJson(response, 200, { enabled: writesEnabled });
    } else if (url.pathname.startsWith("/v1/feed-filter")) {
      const extensionState = ({ lastSeenAt, remove }) => ({ lastSeenAt, removing: remove });
      try {
        if (request.method === "GET" && url.pathname === "/v1/feed-filter") {
          if (fromExtension) {
            const { rules, mode, words, webPicks, pickEvery, remove } = await feedFilter.touch();
            const version = typeof feedExtensionVersion === "function" ? feedExtensionVersion() : feedExtensionVersion;
            sendJson(response, 200, { rules, mode, words, webPicks, pickEvery, remove, version, downloadQualities, downloadModes });
          } else {
            const value = await feedFilter.read();
            sendJson(response, 200, { rules: value.rules, mode: value.mode, words: value.words, webPicks: value.webPicks, pickEvery: value.pickEvery, extension: extensionState(value) });
          }
        } else if (request.method === "POST" && url.pathname === "/v1/feed-filter") {
          let body;
          try { body = await readJsonBody(request, 64 * 1024); } catch { body = null; }
          if (fromExtension && (!body || !Object.keys(body).length || Object.keys(body).some(key => !["rules", "words"].includes(key)))) {
            sendJson(response, 403, { error: "extension_not_allowed" });
            return;
          }
          if (!body || (body.rules !== undefined && typeof body.rules !== "string") || (body.mode !== undefined && !FEED_FILTER_MODES.includes(body.mode))
            || (body.words !== undefined && (typeof body.words !== "string" || body.words.length > 2000))
            || (body.webPicks !== undefined && typeof body.webPicks !== "boolean")
            || (body.pickEvery !== undefined && !(Number.isInteger(body.pickEvery) && body.pickEvery >= 0 && body.pickEvery <= 10))) {
            sendJson(response, 400, { error: "invalid_request" });
            return;
          }
          const value = await feedFilter.setSettings(body);
          sendJson(response, 200, { rules: value.rules, mode: value.mode, words: value.words, webPicks: value.webPicks, pickEvery: value.pickEvery, extension: extensionState(value), ...(fromExtension ? { downloadQualities, downloadModes } : {}) });
        } else if (request.method === "POST" && url.pathname === "/v1/feed-filter/remove") {
          // 点了移除：扩展下次来对接（一分钟内）时自己卸载；remove=false 是取消
          let body;
          try { body = await readJsonBody(request); } catch { body = null; }
          if (typeof body?.remove !== "boolean") {
            sendJson(response, 400, { error: "invalid_request" });
            return;
          }
          sendJson(response, 200, { extension: extensionState(await feedFilter.requestRemove(body.remove)) });
        } else if (request.method === "POST" && url.pathname === "/v1/feed-filter/removed") {
          await feedFilter.removed();
          sendJson(response, 200, { ok: true });
        } else if (request.method === "POST" && url.pathname === "/v1/feed-filter/open-extensions") {
          // 在用户的浏览器里打开扩展页：浏览器和网址都是本机写死的，和浏览器登录一样只许本机来
          if (!isLoopbackAddress(request.socket.remoteAddress)) {
            sendJson(response, 403, { error: "loopback_only", message: "只能在当前电脑上打开浏览器。" });
            return;
          }
          let body;
          try { body = await readJsonBody(request); } catch { body = null; }
          const source = browserSources.find((item) => !item.inApp && item.id === body?.browser);
          if (!source) throw new BrowserConnectionError("browser_unsupported", "请选择 Chrome、Edge 或 Comet。", 400);
          await openBrowserPage(source, "extensions");
          sendJson(response, 200, { ok: true });
        } else if (request.method === "POST" && url.pathname === "/v1/feed-filter/events") {
          // 每条带着视频信息（一两 KB），扩展一批最多送 20 条
          let body;
          try { body = await readJsonBody(request, 256 * 1024); } catch { body = null; }
          if (!Array.isArray(body?.events) || body.events.length > 50) {
            sendJson(response, 400, { error: "invalid_request" });
            return;
          }
          await feedFilter.addEvents(body.events);
          sendJson(response, 200, { ok: true });
        } else if (request.method === "GET" && url.pathname === "/v1/feed-filter/events") {
          sendJson(response, 200, { events: (await feedFilter.read()).events });
        } else if (request.method === "GET" && url.pathname === "/v1/feed-filter/videos") {
          // 内容库「推荐流挡掉的」：和观看记录一样的记录，多带命中的词条和处置结果
          sendJson(response, 200, { videos: (await feedFilter.read()).videos });
        } else if (request.method === "DELETE" && url.pathname === "/v1/feed-filter/events") {
          await feedFilter.clearEvents();
          sendJson(response, 200, { ok: true });
        } else sendJson(response, 404, { error: "not_found" });
      } catch (error) {
        if (error instanceof BrowserConnectionError) sendJson(response, error.status, { error: error.code, message: error.message });
        else sendJson(response, 500, { error: "feed_filter_failed", message: "推荐流过滤的设置没读写成功，请稍后再试。" });
      }
    } else if (request.method === "GET" && url.pathname === "/v1/status") {
      const requestedRevision = url.searchParams.get("afterRevision");
      if (requestedRevision === null) sendJson(response, 200, collector.getStatus());
      else if (!/^\d+$/u.test(requestedRevision) || !Number.isSafeInteger(Number(requestedRevision))) {
        sendJson(response, 400, { error: "invalid_revision" });
      } else waitForStatus(response, Number(requestedRevision));
    } else if (request.method === "GET" && url.pathname === "/v1/records") {
      const part = url.searchParams.get("part");
      if (part === "new") {
        const [run, after] = ["run", "after"].map((key) => url.searchParams.get(key) ?? "");
        if (!/^\d{1,12}$/u.test(run) || !/^\d{1,12}$/u.test(after)) sendJson(response, 400, { error: "invalid_revision" });
        else sendJson(response, 200, collector.getNewRecords(Number(run), Number(after)));
      } else sendJson(response, 200, part === "chat" ? collector.getChatSnapshot() : collector.getSnapshot());
    } else if (request.method === "GET" && url.pathname === "/v1/my-comments") {
      // 内容库「我的评论」：自己发出的评论和评论下面的回复，读取时从抖音通知里并进来
      if (rejectStaleAccount(response, url)) return;
      try {
        sendJson(response, 200, { comments: await collector.myComments.read() });
      } catch {
        sendJson(response, 500, { error: "my_comments_read_failed", message: "评论没读出来，请稍后再试。" });
      }
    } else if (request.method === "GET" && url.pathname === "/v1/folders") {
      if (rejectStaleAccount(response, url)) return;
      try {
        sendJson(response, 200, await foldersOf(collector).read());
      } catch {
        sendJson(response, 500, { error: "folders_read_failed", message: "文件夹没读出来，请稍后再试。" });
      }
    } else if (request.method === "POST" && url.pathname === "/v1/folders") {
      const target = collector;
      let body;
      try {
        body = await readJsonBody(request, 8 * 1024 * 1024);
      } catch {
        body = null;
      }
      // 请求体里得有 lists：缺了它清洗出来就是三栏全空，一个坏请求会把文件夹全抹掉
      if (!body?.lists || typeof body.lists !== "object" || Array.isArray(body.lists)) {
        sendJson(response, 400, { error: "invalid_request", message: "文件夹数据无效。" });
        return;
      }
      // 上传期间换了账号就不存，免得存进另一个账号
      if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
      if (collector !== target) {
        sendJson(response, 409, { error: "collector_busy", message: "账号已切换，请重新操作。" });
        return;
      }
      try {
        // 不回传整份文档：上万条归档时两头各多一次序列化，界面也用不上
        // 收藏栏里动到抖音收藏夹的，先改到抖音上再存
        const { revision } = await foldersOf(target).write(body, async (lists, current) => ({ ...lists,
          favorite_videos: await pushDouyinFolders(current.favorite_videos, lists.favorite_videos, {
            checked: body.revision !== undefined, enabled: () => writesEnabled, getApi: () => target.ensureDirectApi({ security: true }) }) }));
        assistant.foldersChanged(revision);
        sendJson(response, 200, { ok: true, revision });
      } catch (error) {
        const status = { folders_changed: 409, writes_disabled: 403, invalid_request: 400, login_required: 502, douyin_folders_failed: 502 }[error?.code];
        if (status) sendJson(response, status, { error: error.code, message: error.message });
        else sendJson(response, 500, { error: "folders_save_failed", message: "文件夹没存上，请稍后再试。" });
      }
    } else if (request.method === "POST" && url.pathname === "/v1/sync") {
      // 请求体 { types: [...] } 只读其中几类；读不出请求体就照旧三类都读
      const body = await readJsonBody(request).catch(() => null);
      const started = collector.startSync({ types: body?.types });
      sendJson(response, started ? 202 : 200, { started, status: collector.getStatus() });
    } else if (request.method === "POST" && url.pathname === "/v1/sync/stop") {
      const stopped = collector.stopSync();
      sendJson(response, 200, { stopped, status: collector.getStatus() });
    } else if (request.method === "POST" && url.pathname === "/v1/experimental/records-direct") {
      if (!isLoopbackAddress(request.socket.remoteAddress)) {
        sendJson(response, 403, { error: "loopback_only" });
        return;
      }
      const body = await readJsonBody(request).catch(() => null);
      const started = collector.startDirectRecords({ types: body?.types });
      sendJson(response, started ? 202 : 200, { started, status: collector.getStatus() });
    } else if (request.method === "POST" && url.pathname === "/v1/chat/observe") {
      const started = collector.startChatObservation();
      sendJson(response, started ? 202 : 200, { started, status: collector.getStatus() });
    } else if (request.method === "POST" && url.pathname === "/v1/chat/send") {
      sendJson(response, 403, { error: "chat_send_disabled", message: "私信发送功能已关闭。" });
    } else if (request.method === "POST" && ["/v1/chat/voice/transcribe", "/v1/chat/voice/audio", "/v1/chat/image", "/v1/chat/image/original", "/v1/chat/video"].includes(url.pathname)) {
      if (rejectStaleAccount(response, url)) return;
      const audio = url.pathname.endsWith("/audio");
      const originalOnly = url.pathname.endsWith("/original");
      const image = originalOnly || url.pathname.endsWith("/image");
      const video = url.pathname.endsWith("/video");
      const controller = new AbortController();
      const abort = () => controller.abort();
      response.once("close", abort);
      const timeout = setTimeout(abort, video ? 180_000 : 35_000);
      try {
        const body = await readJsonBody(request, 2_048);
        if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
        if (video) {
          const file = await collector.chatVideo(body, { signal: controller.signal });
          controller.signal.throwIfAborted();
          if (rejectStaleAccount(response, url)) return;
          response.setHeader("Cache-Control", "no-store");
          if (file.url) return await proxyMediaStream(request, response, file);
          response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": file.data.length });
          response.end(file.data);
          return;
        }
        if (image) {
          const { data, type } = await collector.chatImage(body, { signal: controller.signal, originalOnly });
          controller.signal.throwIfAborted();
          response.writeHead(200, { "Content-Type": type, "Content-Length": data.length, "Cache-Control": "no-store" });
          response.end(data);
          return;
        }
        if (audio) {
          // 聊天页点语音播放：解好密的音频原样给，工作台转成 blob 放
          const data = await collector.chatVoiceAudio(body, { signal: controller.signal });
          controller.signal.throwIfAborted();
          response.writeHead(200, { "Content-Type": data.subarray(4, 8).toString("latin1") === "ftyp" ? "audio/mp4" : "application/octet-stream", "Content-Length": data.length });
          response.end(data);
          return;
        }
        // messageIds 是一批（导出用），messageId 是单条（AI 助手的转写工具、聊天页的「转文字」）
        const result = Array.isArray(body?.messageIds)
          ? { results: await collector.transcribeChatVoices(body.messageIds, { signal: controller.signal }) }
          : await collector.transcribeChatVoice(body, { signal: controller.signal });
        controller.signal.throwIfAborted();
        sendJson(response, 200, result);
      } catch (error) {
        const known = error instanceof ChatSendError || error instanceof DirectHistoryError;
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        if (!response.destroyed) sendJson(response, known ? error.status || 409 : malformed ? 400 : 500, {
          error: known ? error.code : malformed ? "invalid_request" : image ? "chat_image_failed" : audio ? "voice_audio_failed" : "voice_transcription_failed",
          message: known ? error.message : malformed ? "消息请求无效。" : image ? "图片没取到，请稍后重试。" : audio ? "语音没取到，请稍后重试。" : "语音转写失败，请稍后重试。",
        });
      } finally { clearTimeout(timeout); response.off("close", abort); }
    } else if ((request.method === "POST" && url.pathname === "/v1/chat/messages") || (request.method === "GET" && ["/v1/chat/streaks", "/v1/chat/stickers"].includes(url.pathname))) {
      const controller = new AbortController();
      const stop = () => controller.abort();
      response.once("close", stop);
      try {
        const input = request.method === "POST" ? await readJsonBody(request) : null;
        if (request.method === "POST" && (rejectWhileSwitching(response) || rejectStaleAccount(response, url))) return;
        const result = url.pathname.endsWith("/streaks") ? await collector.readChatStreaks()
          : url.pathname.endsWith("/stickers") ? await collector.readChatStickers() : await collector.readChatMessages(input, { signal: controller.signal });
        if (!response.destroyed) sendJson(response, 200, result);
      } catch (error) {
        if (response.destroyed) return;
        const known = error instanceof ChatSendError || error instanceof DirectHistoryError;
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        sendJson(response, known ? error.status || 409 : malformed ? 400 : 500, {
          error: known ? error.code : malformed ? "invalid_request" : "chat_read_failed",
          message: known ? error.message : malformed ? "请求无效，请重试。" : "暂时读不到，请稍后再试。",
        });
      } finally { response.off("close", stop); }
    } else if (request.method === "POST" && url.pathname === "/v1/chat/observe/stop") {
      const stopped = await collector.stopChatObservation();
      sendJson(response, 200, { stopped, status: collector.getStatus() });
    } else if (request.method === "DELETE" && url.pathname.startsWith("/v1/chat/conversations/")) {
      if (rejectStaleAccount(response, url)) return;
      const target = collector;
      try {
        await target.deleteConversation(decodeURIComponent(url.pathname.slice("/v1/chat/conversations/".length)));
        sendJson(response, 200, { status: target.getStatus() });
      } catch (error) {
        const known = error instanceof ChatSendError;
        sendJson(response, known ? error.status : 500, { error: known ? error.code : "chat_delete_failed", message: known ? error.message : "会话没删掉，请稍后再试。" });
      }
    } else if (request.method === "DELETE" && url.pathname === "/v1/records") {
      if (rejectStaleAccount(response, url)) return;
      const target = collector;
      const cleared = await target.clearRecords();
      await target.knowledge.clearVideoVectors();
      sendJson(response, 200, cleared);
    } else if (request.method === "POST" && url.pathname === "/v1/records/import") {
      try {
        // 和应用里导入本应用导出文件的上限一致
        const target = collector;
        const body = await readJsonBody(request, 256 * 1024 * 1024);
        // 上传期间换了账号就不并了，免得并进另一个账号
        if (rejectWhileSwitching(response) || rejectStaleAccount(response, url)) return;
        if (collector !== target) {
          sendJson(response, 409, { error: "collector_busy", message: "账号已切换，请重新并入。" });
          return;
        }
        sendJson(response, 200, await target.importRecords(body));
      } catch (error) {
        const malformed = error instanceof SyntaxError || error?.message === "body_too_large";
        sendJson(response, error?.status ?? (malformed ? 400 : 500), {
          error: error?.code ?? (malformed ? "invalid_request" : "import_failed"),
          message: error?.status ? error.message : malformed ? "文件内容无效或超过 256 MB。" : "并入失败，请稍后再试。",
        });
      }
    } else {
      sendJson(response, 404, { error: "not_found" });
    }
    } catch (error) {
      console.error("[collector-server] unhandled request error:", error);
      request.resume();
      if (!response.headersSent && !response.destroyed && !response.writableEnded) {
        sendJson(response, 500, { error: "internal_error", message: "请求处理失败，请稍后重试。" });
      } else if (!response.destroyed && !response.writableEnded) {
        response.end();
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", (error) => {
      if (!randomPortFallback || !options.port || error?.syscall !== "listen") return reject(error);
      console.warn(`采集服务固定端口 ${options.port} 不可用（${error.code}），这次改用随机端口`);
      server.once("error", reject);
      server.listen(0, bindAddress, resolve);
    });
    server.listen(options.port, bindAddress, resolve);
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const background = [...backgroundSyncs.values()];
    backgroundSyncs.clear();
    await Promise.allSettled(background.map(entry => entry.closing ?? entry.runtime.shutdown()));
    await Promise.allSettled([packs.get("heybox")?.cancel(),
      packs.get("bilibili")?.service.close(), packs.get("kuaishou")?.routes.service.close(), feedAnalysis.stop()]);
    browserLoginController?.abort();
    await usageAutoConnect.close();
    await usageBrowser.stop().catch(() => {});
    await usageSessions.close().catch(() => {});
    for (const finish of statusWaiters) finish();
    try {
      // 正在切换就等它换完，关掉的才是最后接上的那个采集器
      await accountWork?.catch(() => undefined);
      await browserWork;
      await clearPendingBrowser();
      await collector.autoIndex?.suspend();
      await collector.recordChecks?.suspend();
      await collector.originalBackup?.suspend();
      await bundleExport.stop();
      await collector.videoAnalysis.stop();
      await assistant.close();
      await explorer.close();
      await collector.close();
    } finally {
      const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      // 页面一直在长轮询状态，不掐断的话 close 会一直等下去，退出应用就卡住
      server.closeAllConnections();
      await closed;
      // 状态订阅异步写入最后同步时间，退出前等已排队的账号更新落盘。
      await accounts.queue;
    }
  };

  const address = server.address();
  if (!address || typeof address === "string") {
    await shutdown();
    throw new Error("采集服务未能分配 TCP 端口。");
  }
  usageAutoConnect.start();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    dataDirectory,
    contentLibrary,
    refreshContentLibrary,
    platformPackAsset: packs.asset,
    getPairingCode: () => pairing.displayCode(),
    setAppUsageActive: active => usageSessions.setActive("app", active, { reason: "hidden" }),
    setUsageSuspended: suspended => usageSessions.setSuspended(suspended),
    getSavedBundlePath: () => bundleExport.view(accounts.activeId)?.saved?.filePath ?? null,
    close: shutdown,
  };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const runtime = await startCollectorServer(options);
  console.log(`本地采集服务: ${runtime.baseUrl}`);
  if (options.lan) {
    const port = new URL(runtime.baseUrl).port;
    for (const address of localLanAddresses()) console.log(`局域网地址: http://${address}:${port}`);
  }
  console.log(`配对码: ${runtime.getPairingCode()}`);
  console.log(`本地数据仅保存在: ${runtime.dataDirectory}`);

  process.once("SIGINT", () => void runtime.close().then(() => process.exit(0)));
  process.once("SIGTERM", () => void runtime.close().then(() => process.exit(0)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "采集服务启动失败。");
    process.exitCode = 1;
  });
}
