import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, session, shell, Tray } from "electron";
import electronUpdater from "electron-updater";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MCP_BRIDGE } from "../collector/assistant/index.mjs";
import { browserDirectories, connectExternalBrowser } from "../collector/browserConnection.mjs";
import { startCollectorServer } from "../collector/server.mjs";
import { createAppUpdateController } from "./appUpdater.mjs";
import { DesktopUpdateProvider } from "./updateProvider.mjs";
import { DOWNLOAD_MIRRORS, RELEASE_REPOSITORY } from "../docs/downloadSources.mjs";
import { extensionVersion, syncFeedExtension } from "./feedExtension.mjs";
import { createInAppBrowserConnector } from "./inAppBrowser.mjs";
import { startStaticServer } from "./staticServer.mjs";
import { startupFeedback } from "./startupFeedback.mjs";
import { isVideoDownload, readVideoDownloadDirectory, saveClientBundle, saveVideoCopies, uniqueSavePath, writeVideoDownloadDirectory } from "./videoDownloads.mjs";
import { isSameOriginUrl, isStoryUrl, openExternalUrl } from "./windowPolicy.mjs";

// 旧 MCP 配置可能漏传 ELECTRON_RUN_AS_NODE。macOS 在初始化桌面会话前换成后台进程，
// 只运行应用自带的转发脚本，不执行命令行指定的文件。
const mcpLaunch = process.argv.some(arg => path.basename(arg) === "mcpStdio.mjs");
if (mcpLaunch && process.platform === "darwin") {
  process.execve(process.helperExecPath, [process.helperExecPath, MCP_BRIDGE], { ...process.env, ELECTRON_RUN_AS_NODE: "1" });
}

const APP_ID = "com.zhangyukwiver.contentinsights";
const APP_NAME = "DouyinDataReview";
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(moduleDirectory, "..");
const ICON_PATH = path.join(projectDirectory, "build", "icon.png");
// 用 `electron desktop/main.mjs` 起的时候 app.getVersion() 是 Electron 自己的版本（诊断里出现过 43.8.3），直接读项目的 package.json
const APP_VERSION = (() => {
  try { return JSON.parse(readFileSync(path.join(projectDirectory, "package.json"), "utf8")).version || app.getVersion(); }
  catch { return app.getVersion(); }
})();
// 抖音网页只给最近一段观看历史，几天不开就会断档；托盘里隔几个小时读一次把它接上
const BACKGROUND_SYNC_MS = 3 * 60 * 60 * 1000;
// Windows 的开机启动项靠这个参数认出自己，读写登录项设置时也要带同一组参数
const HIDDEN_ARG = "--hidden";
const LOGIN_ITEM = { args: [HIDDEN_ARG] };
// 登录项只有 macOS 和 Windows 有；Linux 上托盘菜单和设置面板都不显示「开机后在后台运行」
const LOGIN_ITEM_SUPPORTED = process.platform === "darwin" || process.platform === "win32";
// 页面的设置（风格、自动补读等）存在 localStorage 里，而 localStorage 按 origin（含端口）分开存：
// 端口每次随机的话，重启后就读不到上次的设置。所以页面服务优先用固定端口，绑不上（被占用、被系统保留）才退回随机端口。
const WEB_PORT = 47651;
// 推荐流过滤扩展按这个端口找采集器；和页面服务的 47651 挨着，被占时退回随机端口（扩展就连不上了）
const COLLECTOR_PORT = 47652;

let mainWindow = null;
let desktopRuntime = null;
let appUpdateController = null;
let updateInstallRequested = false;
let shutdownStarted = false;
let quitting = false;
let tray = null;
let backgroundBlockedNotified = false;
// 后台启动时窗口还没建好就被点了图标，建好后要直接显示
let showRequested = false;
// 这次是不是开机后台启动：窗口还没 show/hide 过时，页面问「窗口在不在屏幕上」按它回答
let launchedHidden = false;
// 通知对象被回收后点它就没反应了，显示期间留着引用
const liveNotifications = new Set();
const storyWindows = new Set();

// 保留旧版的数据和 Chromium 会话目录，应用改名后继续读取已有记录、凭据和设置。
const userDataDirectory = path.join(app.getPath("appData"), "内容数据工作台");
mkdirSync(userDataDirectory, { recursive: true });
app.setPath("userData", userDataDirectory);
app.setPath("sessionData", userDataDirectory);
app.setName(APP_NAME);
app.setAppUserModelId(APP_ID);

const videoDownloadSettings = path.join(userDataDirectory, "video-downloads.json");
const videoDownloadDirectory = () => readVideoDownloadDirectory(videoDownloadSettings, path.join(app.getPath("downloads"), "抖音视频"));
const savingVideos = new Set();

// 「关闭窗口时退出应用」：和 tray-notice-shown 一样，用一个空文件当开关，有这个文件就是开着
const quitOnCloseMarker = path.join(userDataDirectory, "quit-on-close");
const quitOnClose = () => existsSync(quitOnCloseMarker);
function setQuitOnClose(enabled) {
  try {
    if (enabled) writeFileSync(quitOnCloseMarker, "");
    else rmSync(quitOnCloseMarker, { force: true });
  } catch {
    // 没写成就按磁盘上实际的状态回答，页面会把开关拨回去
  }
  return quitOnClose();
}

function openStoryWindow(url, appUrl) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 640,
    show: false,
    title: "年度报告",
    icon: ICON_PATH,
    webPreferences: {
      session: mainWindow.webContents.session,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  storyWindows.add(window);
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isStoryUrl(target, appUrl)) openStoryWindow(target, appUrl);
    else openExternalUrl(target, shell);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, target) => {
    if (isStoryUrl(target, appUrl)) return;
    event.preventDefault();
    openExternalUrl(target, shell);
  });
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => storyWindows.delete(window));
  void window.loadURL(url);
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    showRequested = true;
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  syncWindowVisibility(mainWindow);
}

function isOnScreen(window) {
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized());
}

// 窗口收进托盘后页面的 visibilityState 不一定会变，直接告诉页面窗口在不在屏幕上。
// macOS 的 show/hide 事件跟着遮挡状态走：被盖住时会多发，被盖住后再收起又不发，
// 所以收起、叫回时自己同步一次，并且只在真变了的时候才发
let lastOnScreen = null;
function syncWindowVisibility(window) {
  if (window.isDestroyed()) return;
  const onScreen = isOnScreen(window);
  if (onScreen === lastOnScreen) return;
  lastOnScreen = onScreen;
  void desktopRuntime?.collector.setAppUsageActive(onScreen).catch(() => {});
  if (onScreen) backgroundBlockedNotified = false; // 用户看到窗口了，下次再出问题还要提醒
  window.webContents.send("desktop:window-visibility", onScreen);
}

function showNotification(body) {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title: APP_NAME, body });
  liveNotifications.add(notification);
  const release = () => liveNotifications.delete(notification);
  notification.on("click", () => { release(); showMainWindow(); });
  notification.on("close", release);
  notification.on("failed", release);
  notification.show();
}

function requestBackgroundSync({ manual = false } = {}) {
  // 读不读由页面决定：它知道有没有连接、是不是正在下载，和窗口可见时的自动读取走同一套判断；
  // 托盘里手动点的那次不受「自动补读」开关限制
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:background-sync", { manual });
}

// 第一次关窗时说一声还在托盘里，不然会以为关不掉或者已经退出了
function noticeTrayOnce() {
  const marker = path.join(app.getPath("userData"), "tray-notice-shown");
  if (existsSync(marker)) return;
  try {
    writeFileSync(marker, "");
  } catch {
    return;
  }
  showNotification(`窗口收进${process.platform === "darwin" ? "菜单栏" : "托盘"}了，应用还在后台补读新记录。要完全退出，在图标菜单里点「退出」。`);
}

function openedAtLogin() {
  return process.argv.includes(HIDDEN_ARG)
    || (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin);
}

// 「开机后在后台运行」：托盘菜单和页面设置面板读写同一个登录项，改完把托盘里的勾重画一遍
function openAtLogin() {
  return app.getLoginItemSettings(LOGIN_ITEM).openAtLogin;
}

function setOpenAtLogin(enabled) {
  app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: enabled });
  refreshTrayMenu();
  return openAtLogin();
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: "打开工作台", click: showMainWindow },
    { label: "现在读取一次新记录", click: () => requestBackgroundSync({ manual: true }) },
    { type: "separator" },
    ...(LOGIN_ITEM_SUPPORTED ? [{
      label: "开机后在后台运行",
      type: "checkbox",
      checked: openAtLogin(),
      click: (item) => setOpenAtLogin(item.checked),
    }, { type: "separator" }] : []),
    { label: "退出", click: () => app.quit() },
  ]);
}

function refreshTrayMenu() {
  tray?.setContextMenu(buildTrayMenu());
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON_PATH).resize({ width: 16, height: 16 }));
  tray.setToolTip(APP_NAME);
  refreshTrayMenu();
  // macOS 点图标本来就弹菜单；Windows 习惯左键直接打开窗口
  if (process.platform === "win32") tray.on("click", showMainWindow);
}

function createMainWindow(appUrl, { hidden = false } = {}) {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    icon: ICON_PATH,
    backgroundColor: "#F4F5F6",
    webPreferences: {
      preload: path.join(moduleDirectory, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isStoryUrl(url, appUrl)) openStoryWindow(url, appUrl);
    else openExternalUrl(url, shell);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (isSameOriginUrl(url, appUrl)) return;
    event.preventDefault();
    openExternalUrl(url, shell);
  });
  if (!hidden) window.once("ready-to-show", () => window.show());
  for (const event of ["show", "hide", "minimize", "restore"]) window.on(event, () => syncWindowVisibility(window));
  const hideToTray = () => {
    window.hide();
    syncWindowVisibility(window);
  };
  // 关窗默认只是收进托盘，后台读取和聊天接收接着跑；真正退出走托盘菜单或 ⌘Q。
  // 设置里开了「关闭窗口时退出应用」就放它关掉：closed → window-all-closed → app.quit()，照常走 before-quit 收尾
  window.on("close", (event) => {
    if (quitting || quitOnClose()) return;
    event.preventDefault();
    // macOS 全屏时直接隐藏会留下一整块黑屏，先退出全屏再收起来
    if (window.isFullScreen()) {
      window.once("leave-full-screen", hideToTray);
      window.setFullScreen(false);
    } else {
      hideToTray();
    }
    noticeTrayOnce();
  });
  // Windows 关机、重启、注销时不能拦着关窗
  window.on("session-end", () => { quitting = true; });
  window.on("closed", () => {
    if (mainWindow !== window) return;
    void desktopRuntime?.collector.setAppUsageActive(false).catch(() => {});
    mainWindow = null;
    for (const storyWindow of storyWindows) storyWindow.destroy();
  });
  void window.loadURL(appUrl);
  return window;
}

async function startDesktopRuntime() {
  // 应用内登录碰到验证时，把验证框结构（打码后）存在本机采集器数据目录里，只给排查用，不上传
  const diagnostics = path.join(app.getPath("userData"), "collector", "diagnostics");
  const connectInApp = createInAppBrowserConnector({ BrowserWindow, session, focusApp: showMainWindow,
    saveDiagnostic: async (html, url) => {
      mkdirSync(diagnostics, { recursive: true });
      writeFileSync(path.join(diagnostics, `verify-${Date.now()}.html`), `<!-- ${url.replace(/--/gu, "")} -->\n${html}`, { mode: 0o600 });
    } });
  // 装过扩展的话，应用带了新版本就换进文件夹；文件夹里实际是哪个版本交给采集器，扩展发现比自己新会自己重新加载
  const refreshExtension = asset => {
    if (existsSync(feedExtensionDirectory())) {
      try { syncFeedExtension(feedExtensionSource(), feedExtensionDirectory(), asset); } catch (e) { console.warn("推荐流扩展更新失败", e.message); }
    }
  };
  const collector = await startCollectorServer({
    port: COLLECTOR_PORT,
    feedExtensionVersion: () => extensionVersion(feedExtensionDirectory()),
    onPlatformPacksChanged: packs => refreshExtension(packs.asset),
    videoDownloadDirectory,
    saveDesktopDownload: (files, signal) => saveVideoCopies(videoDownloadDirectory(), files, savingVideos, signal),
    saveMediaBundle: (file, name, signal) => saveClientBundle(videoDownloadDirectory(), file, name, signal, savingVideos),
    randomPortFallback: true,
    dataDirectory: path.join(app.getPath("userData"), "collector"),
    signerDirectory: app.isPackaged ? path.join(process.resourcesPath, "direct-signer") : undefined,
    // 「在应用里登录」排第一个；Chrome/Edge/Comet 远程调试留作备选
    browserSources: [{ id: "app", label: "应用内登录", inApp: true }, ...browserDirectories()],
    browserConnector: (source, options) => (source.inApp ? connectInApp(source, options) : connectExternalBrowser(source)),
  });
  try {
    refreshExtension(collector.platformPackAsset);
    const rootDirectory = path.join(projectDirectory, "dist");
    const webOptions = { rootDirectory, platformPackAsset: collector.platformPackAsset };
    const web = await startStaticServer({ ...webOptions, port: WEB_PORT })
      .catch((error) => {
        // Windows 上端口落在 Hyper-V / WinNAT 保留段或被独占时报的是 EACCES，不只 EADDRINUSE；
        // 只认 listen 失败，dist 缺文件（ENOENT）这类错误照常抛出
        if (error?.syscall !== "listen") throw error;
        console.warn(`页面服务固定端口 ${WEB_PORT} 不可用（${error.code}），这次改用随机端口，设置不会跨重启保留`);
        return startStaticServer(webOptions);
      });
    return { collector, web };
  } catch (error) {
    await collector.close();
    throw error;
  }
}

async function stopDesktopRuntime() {
  if (!desktopRuntime) return;
  const runtime = desktopRuntime;
  desktopRuntime = null;
  await Promise.allSettled([runtime.web.close(), runtime.collector.close()]);
}

// 推荐流过滤扩展：从应用包里拷到 userData 下一个固定的普通文件夹，浏览器从这里加载。
// 位置固定才不怕应用挪地方（Mac 上没放进「应用程序」时路径每次都变）
const feedExtensionDirectory = () => path.join(app.getPath("userData"), "browser-extension");
const feedExtensionSource = () => path.join(app.isPackaged ? process.resourcesPath : projectDirectory, "extension");

async function launch() {
  // macOS needs an app menu for ⌘Q and ⌘C/⌘V in text fields; Windows keeps no menu bar.
  Menu.setApplicationMenu(process.platform === "darwin"
    ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }])
    : null);
  desktopRuntime = await startDesktopRuntime();
  // electron-updater must be created after Electron is ready. In development
  // we intentionally do not touch its singleton, so `npm run desktop` never
  // tries to read a missing app-update.yml.
  const updater = app.isPackaged ? electronUpdater.autoUpdater : null;
  if (updater) {
    const updateSession = session.fromPartition("electron-updater", { cache: false });
    const [owner, repo] = RELEASE_REPOSITORY.split("/");
    updater.setFeedURL({
      provider: "custom", updateProvider: DesktopUpdateProvider, owner, repo,
      fetch: (url, options) => updateSession.fetch(url, options),
    });
    if (process.platform === "win32") {
      // 应用内下载沿用官方清单里的 sha512 校验安装包。
      updateSession.webRequest.onBeforeRequest(
        { urls: [`https://github.com/${RELEASE_REPOSITORY}/releases/download/*`] },
        ({ url }, callback) => callback(url.endsWith(".exe") ? { redirectURL: DOWNLOAD_MIRRORS[0] + url } : {}),
      );
    }
  }
  appUpdateController = createAppUpdateController({
    updater,
    isPackaged: app.isPackaged,
    platform: process.platform,
    currentVersion: APP_VERSION,
    hasUpdateConfig: () => existsSync(path.join(process.resourcesPath, "app-update.yml")),
    emit: (state) => {
      if (state.phase === "error") updateInstallRequested = false;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:app-update-state", state);
    },
    openDownloadPage: url => shell.openExternal(url),
    beforeInstall: async () => {
      // The updater schedules app.quit() only after it has accepted the
      // downloaded installer. Stop the local services from before-quit so a
      // failed installer launch leaves the current session usable.
      updateInstallRequested = true;
    },
  });
  // 设置页上的扩展图标被拖起来：把扩展文件夹交给系统拖放，用户放进浏览器扩展页就装上了（开发者模式下浏览器认拖进来的文件夹）
  ipcMain.on("desktop:start-extension-drag", (event) => {
    try {
      syncFeedExtension(feedExtensionSource(), feedExtensionDirectory(), desktopRuntime?.collector.platformPackAsset);
      event.sender.startDrag({ file: feedExtensionDirectory(), icon: nativeImage.createFromPath(path.join(feedExtensionDirectory(), "icon-128.png")).resize({ width: 64 }) });
    } catch { /* 拖不起来就什么都不做 */ }
  });
  // 单条媒体和 ZIP 都存到设置 → 数据里选的目录。
  session.defaultSession.on("will-download", (_event, item) => {
    if (!isVideoDownload(item.getFilename())) return;
    try {
      const target = uniqueSavePath(videoDownloadDirectory(), item.getFilename(), savingVideos);
      savingVideos.add(target);
      item.once("done", () => savingVideos.delete(target));
      item.setSavePath(target);
    } catch { /* 文件夹建不了就照旧弹框让用户选 */ }
  });
  ipcMain.handle("desktop:get-video-download-directory", () => videoDownloadDirectory());
  ipcMain.handle("desktop:choose-video-download-directory", async (event) => {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: "选择视频下载位置",
      defaultPath: videoDownloadDirectory(),
      properties: ["openDirectory", "createDirectory"],
    });
    if (!result.canceled && result.filePaths[0]) writeVideoDownloadDirectory(videoDownloadSettings, result.filePaths[0]);
    return videoDownloadDirectory();
  });
  ipcMain.handle("desktop:open-video-download-directory", async () => {
    const directory = videoDownloadDirectory();
    mkdirSync(directory, { recursive: true });
    return (await shell.openPath(directory)) === "";
  });
  ipcMain.handle("desktop:open-media-bundle-directory", async (event, savedPath) => {
    if (event.sender !== mainWindow?.webContents || typeof savedPath !== "string"
        || savedPath !== desktopRuntime?.collector.getSavedBundlePath() || !existsSync(savedPath)) return false;
    return (await shell.openPath(path.dirname(savedPath))) === "";
  });
  ipcMain.handle("desktop:get-collector-config", () => ({
    baseUrl: desktopRuntime?.collector.baseUrl,
    pairingCode: desktopRuntime?.collector.getPairingCode(),
  }));
  ipcMain.handle("desktop:get-app-update-state", () => appUpdateController?.getState() ?? null);
  ipcMain.handle("desktop:check-for-app-updates", () => appUpdateController?.check() ?? null);
  ipcMain.handle("desktop:download-app-update", () => appUpdateController?.download() ?? null);
  ipcMain.handle("desktop:install-app-update", () => appUpdateController?.install() ?? false);
  // 正常启动时页面挂载比窗口 show() 早，这时直接看 isVisible() 会答「不可见」，被当成后台启动
  ipcMain.handle("desktop:is-window-visible", () => lastOnScreen ?? !launchedHidden);
  // 设置面板里的「开机后在后台运行」；不支持登录项的平台答 null，页面就不显示这一行
  ipcMain.handle("desktop:get-open-at-login", () => (LOGIN_ITEM_SUPPORTED ? openAtLogin() : null));
  ipcMain.handle("desktop:set-open-at-login", (_event, enabled) => {
    if (!LOGIN_ITEM_SUPPORTED) return null;
    if (typeof enabled !== "boolean") return openAtLogin();
    return setOpenAtLogin(enabled);
  });
  ipcMain.handle("desktop:get-quit-on-close", () => quitOnClose());
  ipcMain.handle("desktop:set-quit-on-close", (_event, enabled) => (typeof enabled === "boolean" ? setQuitOnClose(enabled) : quitOnClose()));
  // 后台读取碰到要重新登录、要可见浏览器的情况，不替用户弹浏览器，只提醒一次，等用户打开窗口再处理
  ipcMain.on("desktop:background-sync-blocked", (_event, message) => {
    if (isOnScreen(mainWindow) || backgroundBlockedNotified) return;
    backgroundBlockedNotified = true;
    showNotification(typeof message === "string" && message.trim() ? message.trim() : "后台读取暂停了，打开工作台看看。");
  });
  launchedHidden = openedAtLogin() && !showRequested;
  mainWindow = createMainWindow(desktopRuntime.web.url, { hidden: launchedHidden });
  createTray();
  // ponytail: 醒着时按固定间隔触发，睡眠唤醒后补一次，不记上次读取时间。平时多读一次只是增量；
  // 上一轮观看历史被打断过的话这一轮会整段重读（约等于第一次读的量），要省就记下中断时存的新记录只跳过它们
  setInterval(() => requestBackgroundSync(), BACKGROUND_SYNC_MS);
  powerMonitor.on("resume", () => setTimeout(() => requestBackgroundSync(), 60_000));
  // 使用记录按实际打开的窗口/网页计时；睡眠和锁屏期间暂停，恢复后另起一段。
  let usageAsleep = false, usageLocked = false;
  const syncUsagePower = () => { void desktopRuntime?.collector.setUsageSuspended(usageAsleep || usageLocked).catch(() => {}); };
  powerMonitor.on("suspend", () => { usageAsleep = true; syncUsagePower(); });
  powerMonitor.on("resume", () => { usageAsleep = false; syncUsagePower(); });
  powerMonitor.on("lock-screen", () => { usageLocked = true; syncUsagePower(); });
  powerMonitor.on("unlock-screen", () => { usageLocked = false; syncUsagePower(); });
  appUpdateController.start();
}

// 其他平台的旧 MCP 配置也不申请单实例锁，不唤醒已有窗口。
if (mcpLaunch) {
  await import("../collector/mcpStdio.mjs");
  process.stdin.once("end", () => app.quit());
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // macOS 点程序坞、从访达重新打开都走 activate。命令行重复启动不代表用户要切回窗口。
  if (process.platform === "darwin") app.on("activate", showMainWindow);
  else app.on("second-instance", (_event, argv) => {
    if (!argv.includes(HIDDEN_ARG)) showMainWindow();
  });

  app.whenReady().then(launch).catch(async error => {
    try {
      if (openedAtLogin() && !showRequested) showNotification("启动失败，请手动打开工作台重试。");
      else await startupFeedback({ dialog, error, version: APP_VERSION, root: path.join(projectDirectory, "dist") });
    } catch { dialog.showErrorBox(APP_NAME, "应用启动失败，请检查安装目录及访问权限。"); }
    finally { app.quit(); }
  });
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
  quitting = true;
  if (shutdownStarted || !desktopRuntime) return;
  event.preventDefault();
  shutdownStarted = true;
  appUpdateController?.dispose();
  void stopDesktopRuntime().finally(() => {
    if (updateInstallRequested) app.quit();
    else app.exit(0);
  });
});
