import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AppState,
  Alert,
  Linking,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { StatusBar } from "expo-status-bar";
import { installDemoCollector } from "./src/demo/demoCollector";

// 在线体验版（npm run build:demo）：用合成数据冒充本机采集器
if (process.env.EXPO_PUBLIC_DEMO === "1" && Platform.OS === "web") installDemoCollector();
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ChatStudio } from "./src/components/workspace/ChatStudio";
import {
  ContentWorkspace,
  CredentialBanner,
  LegacyContentWorkspace,
  SettingsDialog,
  SetupWorkspace,
  SiteNoticeBanner,
  StoryFrame,
  ensureThemeStyles,
  type LegacyWorkspaceViewKey,
  type RecordDownloadState,
  type SettingsSection,
  workspaceColors,
} from "./src/components/workspace";
import { accountBlockedReason, activeAccountName, credentialsExpired, isCollectorSyncing } from "./src/components/workspace/setupModel";
import { buildPersonalSummary } from "./src/domain/annualReport";
import {
  describeArchiveInspection,
  type PersonalArchiveInspection,
} from "./src/domain/fileFormat";
import {
  countPersonalRecords,
  createEmptyPersonalRecords,
  PERSONAL_RECORD_TYPES,
  type PersonalArchiveData,
  type PersonalRecordCollection,
  type PersonalRecordType,
  type PersonalVideoRecord,
} from "./src/domain/personalRecords";
import { countChatMessages, type ChatConversationSummary, type ChatMessage } from "./src/domain/chatRecords";
import {
  activateCollectorAccount,
  addCollectorAccount,
  checkCollectorHealth,
  clearCollectorRecords,
  deleteCollectorConversation,
  collectorAccountName,
  getCollectorAccounts,
  getCollectorPairingCode,
  getCollectorChat,
  getCollectorNewRecords,
  getCollectorRecords,
  getCollectorStatus,
  getCollectorVideoDownload,
  cancelCollectorVideoDownload,
  getDefaultCollectorBaseUrl,
  importCollectorRecords,
  LocalCollectorError,
  isChatReceiving,
  loadCollectorVideo,
  normalizeCollectorBaseUrl,
  parseLaunchPairingCode,
  pairCollector,
  startCollectorSync,
  startDirectRecordsSync,
  startCollectorChatObservation,
  startCollectorVideoDownload,
  stopCollectorSync,
  stopCollectorChatObservation,
  fetchCollectorVideoFiles,
  setCollectorTokenRenewal,
  type CollectorAccounts,
  canReadCollector,
  type CollectorAccountChange,
  collectorFeedFilterEvents,
  collectorMyComments,
  type CollectorImportResult,
  type CollectorSnapshot,
  type FeedFilterEvent,
  type CollectorStatus,
  type PlaybackMedia,
  type VideoDownloadJob,
} from "./src/services/localCollector";
import {
  describePersonalArchiveError,
  importPersonalArchive,
} from "./src/services/importPersonalArchive";
import {
  checkDesktopUpdates,
  downloadDesktopUpdate,
  getDesktopCollectorConfig,
  getDesktopUpdateState,
  installDesktopUpdate,
  isDesktopApp,
  isDesktopWindowHidden,
  notifyDesktopBackgroundSyncBlocked,
  subscribeDesktopBackgroundSync,
  subscribeDesktopUpdateState,
  trackDesktopWindowVisibility,
  type DesktopUpdateState,
} from "./src/desktopRuntime";
import { shouldAutoSync, shouldSuppressBrowserLoginAutoSync } from "./src/services/autoSync";
import { createChatAutomaticRequestTracker, createChatStartupRequest } from "./src/services/chatStartup";
import { sparkRenewJob } from "./src/services/sparkRenew";
import { commentDmJob } from "./src/services/commentDm";
import { applyAppPalette, applyAppStyle, buildAllCanvasUrl, buildPosterStoryUrl, buildStoryEntryUrl, loadAppPalette, loadAppStyle, loadAssistantFabShown, loadIdentity, saveAppPalette, saveIdentity, loadAssistantInstalled, loadAutoSync, loadFeedShown, loadReadTypes, loadStoryStyle, resolveStoryStyle, saveAppStyle, saveAssistantFabShown, saveAssistantInstalled, saveAutoSync, saveFeedShown, saveReadTypes, saveStoryStyle, type AppPalette, type AppStyle, type StoryStyle, type UserIdentity } from "./src/services/appStyle";
import { getAssistant, type AssistantVideo, type AssistantView } from "./src/services/assistant";
import { loadDismissedNotices, loadSiteNotices, saveDismissedNotices, type SiteNotices } from "./src/services/siteNotice";
import { RELEASE_NOTES } from "./src/components/workspace/releaseNotes";
import { AssistantDock, AssistantWorkspace } from "./src/components/workspace/AssistantWorkspace";
import { PlaybackContext } from "./src/components/workspace/PlaybackContext";
import { buildStoryData, clearStoryData, writeStoryData, type StoryData } from "./src/services/storyData";
import { buildAllTotals, clearAllTotals, writeAllTotals, type AllTotals } from "./src/services/allTotals";
import { ALL_PAGE_BACKGROUND, AllBoardFrame } from "./src/components/workspace/AllBoardFrame";
import type { BilibiliSnapshot } from "./src/services/bilibili";
import type { KuaishouSnapshot } from "./src/services/kuaishou";
import { buildReportModel } from "./src/components/workspace/ReportWorkspace";
import { ExploreWorkspace, FeedWorkspace } from "./src/components/workspace/ExploreWorkspace";
import { DataExportDialog } from "./src/components/workspace/DataExportDialog";
import { LocalChatReportProvider } from "./src/components/workspace/LocalChatReport";
import { READ_TYPE_NAMES } from "./src/components/workspace/ReadTypePicker";
import { SingleDownloadDialog, type DownloadOptions } from "./src/components/workspace/DownloadOptionsPicker";
import { zipVideoFiles } from "./src/services/batchVideoDownload";
import { downloadErrorText, isDownloadCancelled } from "./src/services/downloadProgress";
import { DownloadTray } from "./src/components/workspace/DownloadTray";
import { countAchievement, noteAchievementWorks, syncDataAchievements, unlockAchievement } from "./src/components/workspace/achievements";
import { buildDataExportWithVoice, type DataExportSelection } from "./src/services/exportData";
import type { ChatExportContent } from "./src/services/chatExportContent";
import { saveChatFiles, withMediaFiles, type ChatExportProgress } from "./src/services/chatMediaExport";
import { readRecordFolders, type RecordFolders } from "./src/services/recordFolders";
import { CreatorWorkspace } from "./src/components/workspace/CreatorWorkspace";
import { CollectorFailure, FeedbackHost, reportableAlert } from "./src/components/workspace/Feedback";
import { rememberFailure, type Failure, type FeedbackEntry } from "./src/services/feedback";
import { collectorFacts, downloadTrace, FeedbackTrace } from "./src/services/feedbackTrace";
import { KnowledgeWorkspace } from "./src/components/workspace/KnowledgeWorkspace";
import { workspacePacks, useWorkspacePack } from "./src/platforms/workspacePacks";
import { PlatformFeedWorkspace } from "./src/components/workspace/PlatformFeedWorkspace";
import { createDouyinFeed } from "./src/services/douyinFeed";
import { collectKey, collectPlatform, CollectCooldownError, COLLECT_LISTS, COLLECT_PLATFORMS, loadCollectPrefs, saveCollectPrefs, shouldAutoCollect, type CollectControl, type CollectPlatform, type CollectState } from "./src/services/platformCollect";
import { CatalogWorkspace } from "./src/components/workspace/CatalogWorkspace";
import { activeAccount, PlatformSwitcher, accountPath, type SetupPlatforms } from "./src/components/workspace/PlatformAccountList";
import { LoginGate, useWorkspaceRead } from "./src/components/workspace/ContentWorkspaceControls";
import { isBilibiliSpace, isDouyinSpace, isKuaishouSpace } from "./src/components/workspace/LegacyContentWorkspace";
import { hasMultiPlatformConnected, isPlatformAccountConnected } from "./src/components/workspace/workspaceViews";
import { libraryPlatforms, platformLabels, withPlatform, type AccountGroup, type LoginPlatform, type PlatformDirectory, type WorkspacePlatform, workspaceRequest } from "./src/services/contentWorkspace";
import { clearCreatorCache, Empty, ErrorLine, Loading, SmallButton } from "./src/components/workspace/CreatorKit";
// @ts-expect-error react-native-web 没给内部模块出类型
import VirtualizedList from "react-native-web/dist/vendor/react-native/VirtualizedList";

// react-native-web 给每个列表都挂一个非被动的 wheel 监听，只为支持倒序列表（这里没有）。有它在，滚轮每一下都得等主线程，
// 浏览器没法在合成线程上滚；主线程一忙（排版新出现的行、来消息重渲染），整个滚动就跟着一顿一顿
if (Platform.OS === "web") {
  const setup = VirtualizedList.prototype.setupWebWheelHandler;
  VirtualizedList.prototype.setupWebWheelHandler = function (this: { props: { inverted?: boolean | null } }) {
    if (this.props.inverted) setup.call(this);
  };
}

type ViewKey = "summary" | "highlights" | "records" | "chat" | "sources";
// 官方档案没有聊天字段：每次渲染都给新的 []，按引用记忆的报告模型（上万条记录要算两百毫秒）就会跟着白算
const NO_CHAT_MESSAGES: ChatMessage[] = [];
const NO_CHAT_CONVERSATIONS: ChatConversationSummary[] = [];
type AllExtras = { bilibili?: BilibiliSnapshot | null; kuaishou?: KuaishouSnapshot | null; feedEvents?: FeedFilterEvent[] };
// 读取范围里的一类对应合计里的哪份清单
const UNREAD_LIST = { watch_history: "watch", liked_videos: "liked", favorite_videos: "favorite" } as const satisfies Record<PersonalRecordType, string>;

// 进度靠轮询本机采集服务拿，这个间隔也就是界面刷新进度的节流
const DOWNLOAD_JOB_POLL_INTERVAL_MS = 250;
const DOWNLOAD_JOB_TIMEOUT_MS = 15 * 60 * 1_000;

interface SelectedArchive {
  name: string;
  mimeType: string | null;
  inspection: PersonalArchiveInspection;
  data: PersonalArchiveData | null;
}

interface DisplaySnapshot {
  source: "collector" | "archive";
  records: PersonalRecordCollection;
  chatMessages: ChatMessage[];
  chatConversations: ChatConversationSummary[];
  warnings: string[];
  updatedAt: string | null;
}

interface CollectorConnectionOptions {
  baseUrl?: string;
  pairingCode?: string;
  revealSources?: boolean;
  automaticPairing?: boolean;
}

const TERMINAL_COLLECTOR_STATES = new Set(["idle", "complete", "partial", "error"]);
const RECONNECT_NOTICE = "抖音登录凭据失效了，打开工作台，在「账号与采集」里重新登录后才能接着读取。";

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function prepareVideoDownload(baseUrl: string, token: string, job: VideoDownloadJob, deadline?: number) {
  if (job.savedOnDesktop) return [];
  const files = await fetchCollectorVideoFiles(baseUrl, token, job, deadline);
  if (files.length === 1 || isDesktopApp()) return files;
  const fileName = (job.fileName ?? "抖音视频").replace(/-画面\.mp4$/u, "") + "-音画分离.zip";
  return [{ blob: await zipVideoFiles(files), fileName }];
}

function triggerBrowserDownload(blob: Blob, fileName: string | null): void {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof URL === "undefined") {
    throw new LocalCollectorError("download_unsupported", "当前平台不支持直接保存视频文件。请在桌面 Web 工作台中重试。");
  }
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName?.trim() || "douyin-video.mp4";
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
  }, 0);
}

// 窗口收在托盘里或最小化了，用户看不到页面
function pageHidden() {
  return isDesktopWindowHidden()
    || (Platform.OS === "web" && typeof document !== "undefined" && document.visibilityState === "hidden");
}

function showAlert(title: string, message: string, failure?: Failure) {
  if (failure && Platform.OS === "web" && typeof window !== "undefined") {
    reportableAlert(title, message, { platform: "douyin", ...failure }, pageHidden());
    return;
  }
  // 隐藏时的 alert 会把整个页面卡住，等用户打开窗口才能点掉；错误照样留在页面上
  if (pageHidden()) return;
  if (Platform.OS === "web" && typeof window !== "undefined") {
    window.alert(`${title}\n\n${message}`);
    return;
  }
  Alert.alert(title, message);
}

function confirmAlert(
  title: string,
  message: string,
  confirmText: string,
  onDecision: (confirmed: boolean) => void,
  destructive = false,
) {
  let settled = false;
  const settle = (confirmed: boolean) => {
    if (settled) return;
    settled = true;
    onDecision(confirmed);
  };
  if (Platform.OS === "web" && typeof window !== "undefined") {
    settle(window.confirm(`${title}\n\n${message}`));
    return;
  }
  Alert.alert(title, message, [
    { text: "取消", style: "cancel", onPress: () => settle(false) },
    { text: confirmText, style: destructive ? "destructive" : "default", onPress: () => settle(true) },
  ], { cancelable: true, onDismiss: () => settle(false) });
}

// 「5,086 条观看、1,377 条喜欢和 766 条聊天」，为 0 的不列
function countList(counts: [number, string][]): string {
  const parts = counts.filter(([count]) => count > 0).map(([count, label]) => `${count.toLocaleString("zh-CN")} 条${label}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join("、")}和 ${parts[parts.length - 1]}` : parts[0] ?? "";
}

// 导入后卡片上的说明：读到了什么，报告现在用哪份，接下来能做什么
function describeImportedArchive(data: PersonalArchiveData, connected: boolean): string {
  const list = countList([
    [data.records.watch_history.length, "观看"],
    [data.records.liked_videos.length, "喜欢"],
    [data.records.favorite_videos.length, "收藏"],
    [countChatMessages(data.chatMessages ?? [], data.chatConversations ?? []), "聊天"],
  ]);
  if (!connected) return `读到 ${list}。报告和工作台现在用这份文件，关掉应用后要重新导入。`;
  return data.fromCollector
    ? `读到 ${list}。报告和工作台现在用这份文件。点「并入本机记录」会把它加进采集器，之后增量读取接着往上加；点「移除」换回采集器的数据。`
    : `读到 ${list}。报告和工作台现在用这份文件，点「移除」就换回采集器的数据。`;
}

function collectorErrorMessage(error: unknown): string {
  return error instanceof LocalCollectorError ? error.message : "本地采集服务暂时不可用。";
}

function opensExploreFromUrl(): boolean {
  return Platform.OS === "web" && typeof window !== "undefined"
    && new URLSearchParams(window.location.search).get("workspace") === "explore";
}

function AppContent() {
  const [activeView, setActiveView] = useState<ViewKey>(Platform.OS === "web" ? "summary" : "sources");
  const [dashboardOpen, setDashboardOpen] = useState(Platform.OS === "web");
  const [dashboardView, setDashboardView] = useState<LegacyWorkspaceViewKey>(() => opensExploreFromUrl() ? "explore" : Platform.OS === "web" && loadAppStyle() === "minimal" ? "home" : "catalog");
  const returnAfterConnect = useRef<LegacyWorkspaceViewKey | null>(null);
  const [privacy, setPrivacy] = useState(false);
  const [selectedArchive, setSelectedArchive] = useState<SelectedArchive | null>(null);
  const [pickingArchive, setPickingArchive] = useState(false);
  const [collectorUrl, setCollectorUrl] = useState(getDefaultCollectorBaseUrl());
  const [pairingCode, setPairingCode] = useState("");
  const [collectorToken, setCollectorToken] = useState<string | null>(null);
  const [collectorStatus, setCollectorStatus] = useState<CollectorStatus | null>(null);
  const loginExpired = credentialsExpired(collectorToken !== null, collectorStatus);
  // 「稍后」只收起这一次失效的提示，登录好了再失效还会出来
  const [loginNoticeHidden, setLoginNoticeHidden] = useState(false);
  useEffect(() => { if (!loginExpired) setLoginNoticeHidden(false); }, [loginExpired]);
  // 启动时读一次下载站的公告和问卷地址；当前版本号取打进包里的本版更新说明（有测试保证等于 package.json）
  const [siteNotices, setSiteNotices] = useState<SiteNotices | null>(null);
  const [dismissedNotices, setDismissedNotices] = useState(loadDismissedNotices);
  useEffect(() => { void loadSiteNotices(RELEASE_NOTES[0]?.version ?? "").then(setSiteNotices, () => undefined); }, []);
  const siteNotice = siteNotices?.notices.find((item) => !dismissedNotices.includes(item.id)) ?? null;
  const dismissSiteNotice = (id: string) => {
    // 只留还挂在文件里的编号，免得记录越攒越多
    const next = [...dismissedNotices.filter((item) => siteNotices?.notices.some((notice) => notice.id === item)), id];
    setDismissedNotices(next);
    saveDismissedNotices(next);
  };
  const [collectorSnapshot, setCollectorSnapshot] = useState<CollectorSnapshot | null>(null);
  const [exportSnapshot, setExportSnapshot] = useState<CollectorSnapshot | null>(null);
  const [exportProgress, setExportProgress] = useState<ChatExportProgress | null>(null);
  // 导出成功的轻提示：不用 alert，桌面版这时正弹着系统保存框，两个模态会叠在一起
  const [exportToast, setExportToast] = useState<string | null>(null);
  useEffect(() => { if (!exportToast) return; const timer = setTimeout(() => setExportToast(null), 3_500); return () => clearTimeout(timer); }, [exportToast]);
  const exportControllerRef = useRef<AbortController | null>(null);
  const exportAccountRef = useRef<string | null>(null);
  const currentExportAccountRef = useRef<string | null>(null);
  const exportFoldersRef = useRef<RecordFolders | null>(null);
  currentExportAccountRef.current = collectorStatus?.account?.id ?? null;
  useEffect(() => {
    exportControllerRef.current?.abort();
    exportControllerRef.current = null;
    setExportProgress(null);
    setExportSnapshot(null);
    return () => { exportControllerRef.current?.abort(); };
  }, [collectorStatus?.account?.id, collectorUrl]);
  const [collectorBusy, setCollectorBusy] = useState(false);
  const [chatBusy, setChatBusy] = useState(false);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(() => (Platform.OS === "web" ? loadAutoSync() : true));
  // 读哪几类：增量、完整和自动补读都照这个读
  const [readTypes, setReadTypes] = useState(() => loadReadTypes());
  const [stoppingSync, setStoppingSync] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  // 首屏正在扫码登录或导入凭据（桌面版）：同样挡住读取和换号，但界面上不写成「正在切换账号」
  const [loggingIn, setLoggingIn] = useState(false);
  const [collectorAccounts, setCollectorAccounts] = useState<CollectorAccounts | null>(null);
  const workspaceConnection = useMemo(() => collectorToken ? { baseUrl: collectorUrl, token: collectorToken } : null, [collectorUrl, collectorToken]);
  const [directoryRevision, setDirectoryRevision] = useState(0);
  const [platformSwitching, setPlatformSwitching] = useState(false);
  // 「账号与采集」选中的平台，和正开着登录浮窗的平台
  const [setupPlatform, setSetupPlatform] = useState<LoginPlatform>("douyin");
  const [loginTarget, setLoginTarget] = useState<LoginPlatform | null>(null);
  const [collecting, setCollecting] = useState<Record<string, CollectState>>({});
  const [collectPrefs, setCollectPrefs] = useState(() => loadCollectPrefs());
  const collectInFlightRef = useRef(new Map<string, CollectControl>());
  const collectTriedRef = useRef(new Map<string, number>());
  const autoCollectRef = useRef<(only?: CollectPlatform) => void>(() => undefined);
  const [platformSelection, setPlatformSelection] = useState<{ platform: "bilibili" | "kuaishou"; connection: typeof workspaceConnection; previousId: string | null; group: AccountGroup }>();
  const [biliAuthorTarget, setBiliAuthorTarget] = useState<string | null>(null);
  const [ksAuthorTarget, setKsAuthorTarget] = useState<string | null>(null);
  const refreshDirectory = () => setDirectoryRevision(v => v + 1);
  const directoryResult = useWorkspaceRead<{ platforms: PlatformDirectory; bilibiliEnabled?: boolean; kuaishouEnabled?: boolean; heyboxEnabled?: boolean }>(workspaceConnection, "/v1/platform-accounts", directoryRevision);
  const loadedDirectory = directoryResult?.value?.platforms;
  const awaitingDirectory = platformSelection && platformSelection.connection === workspaceConnection
    && loadedDirectory?.[platformSelection.platform]?.activeId === platformSelection.previousId;
  const directory = awaitingDirectory && loadedDirectory && platformSelection
    ? { ...loadedDirectory, [platformSelection.platform]: platformSelection.group } : loadedDirectory;
  useEffect(() => { if (platformSelection && !awaitingDirectory) setPlatformSelection(undefined); }, [platformSelection, awaitingDirectory]);
  const biliEnabled = directoryResult?.value?.bilibiliEnabled === true;
  const heyboxEnabled = directoryResult?.value?.heyboxEnabled === true;
  const kuaishouEnabled = directoryResult?.value?.kuaishouEnabled === true;
  const biliPack = useWorkspacePack(biliEnabled, workspacePacks.bilibili, directoryRevision);
  const ksPack = useWorkspacePack(kuaishouEnabled, workspacePacks.kuaishou, directoryRevision);
  const heyboxPack = useWorkspacePack(heyboxEnabled, workspacePacks.heybox, directoryRevision);
  const HeyboxWorkspace = heyboxPack.module?.HeyboxWorkspace;
  // 每换一次账号加一，让「自动补读」像刚连上时那样对新账号再跑一次
  const [accountEpoch, setAccountEpoch] = useState(0);
  const sparkRenewing = useSyncExternalStore(sparkRenewJob.subscribe, sparkRenewJob.snapshot)?.running === true;
  const [collectorError, setCollectorError] = useState<string | null>(null);
  const [connectionFailure, setConnectionFailure] = useState<FeedbackEntry>();
  const [downloadStates, setDownloadStates] = useState<Record<string, RecordDownloadState>>({});
  const [downloadJobs, setDownloadJobs] = useState<Record<string, VideoDownloadJob>>({});
  // 右下角下载浮层里的条目：标题和失败原因；进度取自上面两份状态
  const [downloadNotes, setDownloadNotes] = useState<Record<string, { title: string; error?: string; cancelled?: boolean; feedback?: FeedbackEntry }>>({});
  const [downloadChoice, setDownloadChoice] = useState<{ record: PersonalVideoRecord; keepExplore: boolean } | null>(null);
  const [batchDownloadActive, setBatchDownloadActive] = useState(false);
  const [appStyle, setAppStyle] = useState<AppStyle>(() => (Platform.OS === "web" ? loadAppStyle() : "minimal"));
  const [appPalette, setAppPalette] = useState<AppPalette>(() => (Platform.OS === "web" ? loadAppPalette() : "douyin"));
  // 第一次打开问一次「你主要想用它做什么」；null = 还没选
  const [identity, setIdentity] = useState<UserIdentity[] | null>(() => (Platform.OS === "web" ? loadIdentity() : ["viewer"]));
  // 顶栏「去抖音搜」带进探索页的词
  const [exploreQuery, setExploreQuery] = useState<{ text: string; key: number } | null>(null);
  const [appUpdate, setAppUpdate] = useState<DesktopUpdateState | null>(null);
  // 内容年志入口卡的地址；非空时以应用内 iframe 盖在工作台上（见 StoryFrame）
  const [storySrc, setStorySrc] = useState<string | null>(null);
  // 盖在工作台上的那一页的标题和首帧底色：年度回顾是浅色页，别先闪一下内容年志的深色底
  const [storyLook, setStoryLook] = useState<{ title: string; background: string } | null>(null);
  // 报告 › 全部：多平台合计（ALL）。只在看「全部」或打开年度回顾时算，算好写进 content-insights.all（见 loadAllTotals）。
  // inputs 记下这份是按哪份输入算的：输入换了（读完一轮、换了别的平台的数据）就当还没算好，仪表台先不挂旧的
  const [allTotals, setAllTotals] = useState<{ all: AllTotals | null; inputs: { records: unknown; key: string } } | null>(null);
  // 「全部」页点刷新、等不到读取结束时补一次：别的平台的数据重取
  const [allRevision, setAllRevision] = useState(0);
  // 每作废一次合计加一：换的若只是账号目录里看不出来的东西，也得在「全部」上重算
  const [allEpoch, setAllEpoch] = useState(0);
  const allEpochRef = useRef(0);
  const allRequestRef = useRef(0);
  // 正在算的那一次（最新的）：被后一次顶掉的调用跟着等它，不空手返回
  const allFlightRef = useRef<Promise<AllTotals | null | undefined> | null>(null);
  // 「全部」页点了刷新、读取已经开始：读完那次重算时连别的平台的数据一起重取，只合一次、只写一次
  const allRefreshRef = useRef(false);
  // 别的平台取到的数据（B站/快手快照、推荐流处置）按账号和刷新次数留着：GET /v1/bilibili 等不是纯读，别每次重算都去请求。
  // 留的是取数的 Promise：取到一半又来一次合计，就等同一次取数，不拿旧数据抢先写
  const allExtrasRef = useRef<{ key: string; promise: Promise<AllExtras> } | null>(null);
  // 按输入缓存：记录、聊天、别的平台的数据都没换就不重算
  const allCacheRef = useRef<{ inputs: unknown[]; all: AllTotals } | null>(null);
  // 仪表台挂过一次以后再挂（从年度回顾回来、切走再切回）就跳过开场
  const allBoardSeenRef = useRef(false);
  // 采集进行中，报告与内容库用这次采集开始前的快照；采集结束（busy 落下）再换成新数据
  const [frozenSnapshot, setFrozenSnapshot] = useState<CollectorSnapshot | null>(null);
  // 冻结那一刻的采集状态：显示的是读取前那份记录，完整度也按那时的算
  const [frozenState, setFrozenState] = useState<CollectorStatus["state"] | undefined>(undefined);
  // 读取中这一轮新读到的记录：只给内容库列表边读边出，报告还用冻结那份，读完整份拉回来再一起算
  const [liveRecords, setLiveRecords] = useState<PersonalRecordCollection | null>(null);
  // 极简风格没有自己的报告页，打开报告时借用这里选的一套（设置面板里改）
  const [storyStyle, setStoryStyle] = useState<StoryStyle>(() => (Platform.OS === "web" ? loadStoryStyle() : "trace"));
  // 设置面板开着时是要先滚到的那一节，关着是 null
  const [preferences, setPreferences] = useState<SettingsSection | null>(null);
  // AI 助手（可选功能）。连着采集器就长轮询它的状态：README 里写的外部 AI（MCP）不装助手也能用，
  // 它要发私信、点赞时的确认卡片和「切到某一页」都从这里来
  const [assistantInstalled, setAssistantInstalled] = useState(() => Platform.OS === "web" && loadAssistantInstalled());
  // 刷视频能在设置里隐藏（默认显示）：隐藏了侧栏就没有它，进工作台去持续报告
  const [feedShown, setFeedShown] = useState(loadFeedShown);
  const [assistantFab, setAssistantFab] = useState(loadAssistantFabShown);
  const [assistantView, setAssistantView] = useState<AssistantView | null>(null);
  const [assistantPanel, setAssistantPanel] = useState(false);
  const [libraryAskRequest, requestLibraryQuestion] = useState(0);
  const inLibrary = activeView !== "sources" && ["catalog", "topics", "knowledge"].includes(dashboardView);
  const toggleAssistantPanel = useCallback(() => {
    if (inLibrary && !assistantPanel) { requestLibraryQuestion(v => v + 1); return; }
    setAssistantPanel(open => !open);
  }, [assistantPanel, inLibrary]);
  const assistantUiSeq = useRef<number | null>(null);
  // 内容年志开着时读的是打开那一刻写好的数据，外层先不拉整份快照（见 pollCollector），关掉时补一次
  const storyOpenRef = useRef(false);
  const storySnapshotStaleRef = useRef(false);
  // 内容库和报告正用着读取前冻结的那份记录（见 frozenSnapshot），pollCollector 这时不用拉新记录
  const recordsFrozenRef = useRef(false);
  // 界面手上这份记录是采集器第几版拉来的；轮询每次重开都靠它判断，别把没换的记录再整份拉一遍。
  // 别处换掉快照时记录数组也跟着换，对不上引用就当没拉过
  const loadedRecordsRef = useRef<{ records: PersonalRecordCollection; revision: number } | null>(null);
  const collectorRecordsRef = useRef<PersonalRecordCollection | undefined>(undefined);
  // liveRecords 是采集器第几轮读取的、已经取到第几条；轮询按它接着往下取
  const liveRecordsRef = useRef<{ run: number; received: number; records: PersonalRecordCollection } | null>(null);
  const importRequest = useRef(0);
  const pollRequest = useRef(0);
  const syncTrace = useRef<FeedbackTrace | undefined>(undefined);
  const chatTrace = useRef<FeedbackTrace | undefined>(undefined);
  const statusPollAbortRef = useRef<AbortController | null>(null);
  const downloadRequestRef = useRef(0);
  const downloadInFlightRef = useRef(new Set<string>());
  const connectingRef = useRef(false);
  const collectorTokenRef = useRef(collectorToken);
  collectorTokenRef.current = collectorToken;
  const syncConfirmationOpenRef = useRef(false);
  // 账号列表可能同时有几次在拉，只认最后发出的那次
  const accountsRequestRef = useRef(0);
  const autoSyncInFlightRef = useRef(false);
  const skipBrowserLoginAutoSyncRef = useRef(false);
  const autoSyncTriggerRef = useRef<(options?: { manual?: boolean; timer?: boolean }) => void>(() => undefined);
  // 托盘定时读取发起的这一轮：失败了也不弹浏览器，等用户回到窗口那次再说
  const timerSyncRef = useRef(false);
  // 托盘里点的「现在读取一次」碰上还没连接，连上以后要接着按手动读
  const pendingManualSyncRef = useRef(false);
  // 用户自己点过「断开连接」，后台就别再偷偷连回去
  const userDisconnectedRef = useRef(false);
  // 停止读取后聊天接收会自动重启并换掉 pollRequest，「正在停止」要按自己的编号收尾，不然会一直挡着自动读取
  const stopRequestRef = useRef(0);
  const chatStartupRef = useRef(createChatStartupRequest());
  // Keep the origin of the active chat run after take() consumes the
  // automatic startup request, so an asynchronous collector error can re-arm
  // only that automatic path.
  const chatAutomaticRequestRef = useRef(createChatAutomaticRequestTracker());
  const chatCollectionInFlightRef = useRef(false);
  const chatPollRequestRef = useRef<number | null>(null);
  const chatBusyRequestRef = useRef<number | null>(null);
  const appUpdateActionRef = useRef(false);

  // 只记录新增探索页的位置；刷新可直接回来，原有页面的启动流程保持不变。
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const exploring = activeView !== "sources" && dashboardOpen && dashboardView === "explore" && !storySrc;
    if (exploring) url.searchParams.set("workspace", "explore");
    else if (url.searchParams.get("workspace") === "explore") url.searchParams.delete("workspace");
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  }, [activeView, dashboardOpen, dashboardView, storySrc]);
  useEffect(() => () => {
    pollRequest.current += 1;
    statusPollAbortRef.current?.abort();
    importRequest.current += 1;
    chatStartupRef.current.cancel();
    chatAutomaticRequestRef.current.clear();
    chatCollectionInFlightRef.current = false;
    chatPollRequestRef.current = null;
    chatBusyRequestRef.current = null;
    downloadRequestRef.current += 1;
    downloadInFlightRef.current.clear();
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeDesktopUpdateState((state) => {
      if (active) setAppUpdate(state);
    });
    void getDesktopUpdateState().then((state) => {
      if (active && state) setAppUpdate(state);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  async function checkForAppUpdates() {
    if (appUpdateActionRef.current) return;
    appUpdateActionRef.current = true;
    try {
      const state = await checkDesktopUpdates();
      if (state) setAppUpdate(state);
    } finally {
      appUpdateActionRef.current = false;
    }
  }

  async function downloadAppUpdate() {
    if (appUpdateActionRef.current) return;
    appUpdateActionRef.current = true;
    try {
      const state = await downloadDesktopUpdate();
      if (state) setAppUpdate(state);
    } finally {
      appUpdateActionRef.current = false;
    }
  }

  async function installAppUpdate() {
    if (appUpdateActionRef.current) return;
    appUpdateActionRef.current = true;
    try {
      await installDesktopUpdate();
    } finally {
      appUpdateActionRef.current = false;
    }
  }

  // 整体风格：主题 CSS 变量挂在 <html data-style> 上，内容库与持续报告一起换；采集器页在极简下换成极简版式，其余风格是那套手绘纸面。
  // 用 layout effect 是为了在首帧绘制前就把变量表和 data-style 挂上，否则第一帧没有颜色。
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    ensureThemeStyles();
    applyAppStyle(appStyle);
    applyAppPalette(appPalette);
  }, [appStyle, appPalette]);

  // 内容年志卷尾的「进入持续报告」与导航上的「工作台」从 iframe 里回到应用
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return undefined;
    const onMessage = (event: MessageEvent) => {
      const type = event.origin === window.location.origin ? (event.data as { type?: unknown } | null)?.type : null;
      // 故事页存好分享图或导出整页以后发上来，记成就「年度报告导出」
      if (type === "trace:exported") countAchievement("report");
      if (type !== "trace:open-dashboard") return;
      setStorySrc(null);
      // 多平台的年度回顾带 view: "reportAll" 回到报告 › 全部；内容年志、海报不带，照旧回持续报告
      setDashboardView((event.data as { view?: unknown }).view === "reportAll" ? "reportAll" : "summary");
      setDashboardOpen(true);
      setActiveView("summary");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    storyOpenRef.current = storySrc !== null;
    if (storySrc !== null || !storySnapshotStaleRef.current || !collectorToken) return;
    storySnapshotStaleRef.current = false;
    void refreshCollectorSnapshot(collectorUrl, collectorToken).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storySrc]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return undefined;
    const styleId = "content-workspace-focus-styles";
    if (document.getElementById(styleId)) return undefined;
    const focusStyles = document.createElement("style");
    focusStyles.id = styleId;
    focusStyles.textContent = `
      button:focus-visible,
      input:focus-visible,
      [role="button"]:focus-visible,
      [role="tab"]:focus-visible,
      [role="switch"]:focus-visible,
      [role="link"]:focus-visible {
        outline: 2px solid ${workspaceColors.cyan} !important;
        outline-offset: 2px !important;
      }
      [data-focus-treatment="scale"]:focus-visible {
        outline: none !important;
        outline-offset: 0 !important;
        transform: scale(1.04);
      }
    `;
    document.head.appendChild(focusStyles);
    return () => focusStyles.remove();
  }, []);

  useEffect(() => {
    // 只在 busy 翻转时取值：翻成 true 的那一刻 collectorSnapshot 还是采集前的数据
    setFrozenSnapshot(collectorBusy ? collectorSnapshot : null);
    setFrozenState(collectorBusy ? collectorStatus?.state : undefined);
    liveRecordsRef.current = null;
    setLiveRecords(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectorBusy]);

  // 冻结的样本只在采集器忙的时候用；忙完那一帧 effect 还没清掉它，别让旧数字闪回来
  const shownSnapshot = (collectorBusy && frozenSnapshot) || collectorSnapshot;
  const recordsFrozen = Boolean(collectorBusy && frozenSnapshot);
  recordsFrozenRef.current = recordsFrozen;
  collectorRecordsRef.current = collectorSnapshot?.records;
  // 导入的文件是用户刚明确选的，连着采集器也先用它；移除文件就换回采集器的数据
  const displaySnapshot: DisplaySnapshot | null = selectedArchive?.data
    ? {
        source: "archive",
        records: selectedArchive.data.records,
        chatMessages: selectedArchive.data.chatMessages ?? NO_CHAT_MESSAGES,
        chatConversations: selectedArchive.data.chatConversations ?? NO_CHAT_CONVERSATIONS,
        warnings: selectedArchive.data.warnings,
        updatedAt: selectedArchive.data.updatedAt ?? null,
      }
    : shownSnapshot
      ? {
          source: "collector",
          records: shownSnapshot.records,
          chatMessages: collectorSnapshot?.chatMessages ?? shownSnapshot.chatMessages,
          chatConversations: collectorSnapshot?.chatConversations ?? shownSnapshot.chatConversations,
          warnings: shownSnapshot.warnings,
          updatedAt: shownSnapshot.updatedAt,
        }
      : null;
  // 数据页和故事入口显示的聊天条数：采集器用服务端计数，导入的文件按同一个口径（好友消息加群聊统计）自己数
  const chatCount = displaySnapshot?.source === "archive" ? countChatMessages(displaySnapshot.chatMessages, displaySnapshot.chatConversations) : collectorStatus?.counts.chat_messages ?? null;
  // 成就的数据类：采集器读到的或导入的真实记录，按当前条数算
  const achievementRecords = displaySnapshot?.records;
  useEffect(() => {
    if (!achievementRecords) return;
    syncDataAchievements({
      watch: achievementRecords.watch_history.length, likes: achievementRecords.liked_videos.length,
      favorites: achievementRecords.favorite_videos.length, chat: chatCount ?? 0,
    });
  }, [achievementRecords, chatCount]);
  // 记录文件坏过、采集器从空记录重新开始：告诉用户一声，坏文件留在哪
  const brokenRecordsNotice = collectorSnapshot?.warnings.find((warning) => warning.startsWith("本地记录文件损坏")) ?? null;
  // 开机后台启动时窗口还没出来：先记着，等窗口出来再说，免得第一次读取把提示换掉以后就再也看不到
  const brokenNoticeRef = useRef<{ pending: string | null; shown: string | null }>({ pending: null, shown: null });
  const flushBrokenNotice = () => {
    const notice = brokenNoticeRef.current.pending;
    if (!notice || pageHidden()) return;
    brokenNoticeRef.current = { pending: null, shown: notice };
    showAlert("本地记录已重置", notice);
  };
  useEffect(() => {
    if (brokenRecordsNotice && brokenNoticeRef.current.shown !== brokenRecordsNotice) brokenNoticeRef.current.pending = brokenRecordsNotice;
    flushBrokenNotice();
  }, [brokenRecordsNotice]);

  // 冻结期间记录没换，沿用冻结时的状态，避免采集开始和结束时重复生成摘要。
  const shownState = collectorBusy && frozenSnapshot ? frozenState : collectorStatus?.state;
  const collectionState = displaySnapshot?.source !== "collector"
    ? "unknown"
    : shownState === "complete"
      ? "complete"
      : shownState && ["partial", "error", "collecting", "launching_browser", "awaiting_login", "observing"].includes(shownState)
        ? "partial"
        : "unknown";

  const personalSummary = useMemo(() => {
    if (!displaySnapshot) return null;
    return buildPersonalSummary(displaySnapshot.records, {
      source: displaySnapshot?.source,
      collectionState,
      warnings: displaySnapshot?.warnings ?? [],
    });
  }, [collectionState, displaySnapshot?.records, displaySnapshot?.source, displaySnapshot?.warnings]);

  // 只在打开时读一次；切走再回到窗口不自动读
  useEffect(() => {
    if (Platform.OS !== "web") {
      if (AppState.currentState === "active") autoSyncTriggerRef.current();
      return undefined;
    }
    if (typeof document === "undefined") return undefined;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") flushBrokenNotice();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (document.visibilityState === "visible") autoSyncTriggerRef.current();
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  // 配对闲置过期（电脑睡过一夜）时悄悄重新配对，不用用户先断开再连
  useEffect(() => {
    setCollectorTokenRenewal(async (expired) => {
      // 只续正在用的那个；用户自己断开过就不偷偷连回去
      if (expired !== collectorTokenRef.current) return null;
      const desktop = await getDesktopCollectorConfig();
      const baseUrl = desktop?.baseUrl ?? collectorUrl;
      const token = await pairCollector(baseUrl, desktop?.pairingCode ?? await getCollectorPairingCode(baseUrl));
      if (expired !== collectorTokenRef.current) return null;
      collectorTokenRef.current = token;
      setCollectorToken(token);
      return token;
    });
    return () => setCollectorTokenRenewal(null);
  }, [collectorUrl]);
  // 桌面版一打开就在后台连上自带的采集器：首屏要靠它出扫码登录的二维码，不用再点「连接采集器」
  useEffect(() => {
    if (isDesktopApp()) void connectCollector({ automaticPairing: true, revealSources: false });
    // 在线体验版直接连上演示数据、进工作台
    else if (process.env.EXPO_PUBLIC_DEMO === "1") void connectCollector({ automaticPairing: true, revealSources: false }).then(openDashboard);
  }, []);
  useEffect(() => subscribeDesktopBackgroundSync((manual) => autoSyncTriggerRef.current({ manual, timer: !manual })), []);
  // 从托盘叫回窗口不自动读；开机后台启动时窗口一直不出来，要先连上采集器读一次
  useEffect(() => trackDesktopWindowVisibility(flushBrokenNotice, () => autoSyncTriggerRef.current()), []);

  useEffect(() => {
    if (shouldSuppressBrowserLoginAutoSync(skipBrowserLoginAutoSyncRef.current, false)) return;
    if (collectorToken && displaySnapshot?.source === "collector") autoSyncTriggerRef.current();
  }, [accountEpoch, autoSyncEnabled, collectorToken, displaySnapshot?.source]);
  useEffect(() => {
    skipBrowserLoginAutoSyncRef.current = false;
  }, [accountEpoch]);

  // 连上了、换了账号，或者采集器刚认出昵称头像，都把账号列表重新拉一遍
  const accountIdentity = collectorStatus?.account ? JSON.stringify(collectorStatus.account) : null;
  useEffect(() => {
    if (collectorToken && accountIdentity) void refreshCollectorAccounts(collectorUrl, collectorToken);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountIdentity, collectorToken]);

  useEffect(() => {
    if (!collectorToken || displaySnapshot?.source !== "collector" || !chatStartupRef.current.isReady()) return undefined;
    if (collectorStatus?.browserSource?.credentials === "reconnect_required") return undefined;
    if (!canReadCollector(collectorStatus, "chat")) return undefined;
    if (collectorBusy || switchingAccount || autoSyncInFlightRef.current || chatCollectionInFlightRef.current) return undefined;
    if (collectorStatus && !TERMINAL_COLLECTOR_STATES.has(collectorStatus.state)) return undefined;

    // Resume reception after a completed collector operation.
    const timer = setTimeout(() => {
      if (!chatStartupRef.current.isReady() || !collectorToken || collectorBusy || switchingAccount || autoSyncInFlightRef.current || chatCollectionInFlightRef.current) return;
      void beginChatObservation(collectorUrl, collectorToken, true);
    }, 0);
    return () => clearTimeout(timer);
  }, [collectorBusy, collectorStatus?.state, collectorStatus?.readPermissions?.chat, collectorToken, collectorUrl, displaySnapshot?.source, switchingAccount]);

  async function refreshCollectorSnapshot(baseUrl: string, token: string, requestId?: number): Promise<CollectorSnapshot | null> {
    const snapshot = await getCollectorRecords(baseUrl, token);
    if (requestId !== undefined && pollRequest.current !== requestId) return null;
    setCollectorSnapshot(snapshot);
    return snapshot;
  }

  // 记录没换、只来了聊天：记录数组和时间原样留着，报告、画像这些按记录算的东西就不会每条消息重算一遍
  async function refreshCollectorChat(baseUrl: string, token: string, requestId: number): Promise<boolean> {
    const chat = await getCollectorChat(baseUrl, token);
    if (pollRequest.current !== requestId) return false;
    setCollectorSnapshot((current) => current && {
      ...current,
      chatMessages: chat.chatMessages,
      chatConversations: chat.chatConversations,
      warnings: current.warnings.join("\n") === chat.warnings.join("\n") ? current.warnings : chat.warnings,
    });
    return true;
  }

  // 只取这一轮新读到、还没取过的那几条接在后面；采集器换了一轮就从头接。只是给列表先看的，取不到就等读完那次整份刷新
  async function refreshLiveRecords(baseUrl: string, token: string, requestId: number, { run, count }: { run: number; count: number }) {
    const held = liveRecordsRef.current?.run === run ? liveRecordsRef.current : null;
    if (held && held.received >= count) return;
    const batch = await getCollectorNewRecords(baseUrl, token, run, held?.received ?? 0).catch(() => null);
    if (!batch || pollRequest.current !== requestId) return;
    const current = liveRecordsRef.current;
    // 同一轮却接不上：采集器刚读完、已经清掉了，手上这些留着等读完那次整份刷新
    const prior = current?.run === batch.run ? current.records : null;
    if ((prior && batch.after !== current!.received) || batch.received === 0) return;
    const records = prior
      ? Object.fromEntries((Object.keys(prior) as PersonalRecordType[]).map((type) => [
        type, batch.records[type].length ? [...prior[type], ...batch.records[type]] : prior[type],
      ])) as PersonalRecordCollection
      : batch.records;
    liveRecordsRef.current = { run: batch.run, received: batch.after + batch.received, records };
    setLiveRecords(records);
  }

  async function pollCollector(baseUrl: string, token: string, requestId: number) {
    statusPollAbortRef.current?.abort();
    const controller = new AbortController();
    statusPollAbortRef.current = controller;
    // A shared record operation can replace the chat poll before the next
    // status response arrives. Bind that handoff immediately so an
    // asynchronous chat error is still attributed to the automatic run.
    if (chatAutomaticRequestRef.current.isActive()) chatAutomaticRequestRef.current.rebind(requestId);
    let revision: number | undefined;
    let snapshotVersion: string | undefined;
    try {
      while (pollRequest.current === requestId) {
        const status = await getCollectorStatus(baseUrl, token, revision, controller.signal);
        if (pollRequest.current !== requestId) return;
        revision = status.revision;
        if (syncTrace.current) {
          syncTrace.current.set(collectorFacts(status, false)).mark(status.phase);
          if (status.state === "idle" || status.state === "complete") syncTrace.current = undefined;
        }
        if (chatTrace.current) {
          chatTrace.current.set(collectorFacts(status, true)).mark("chat_messages");
          if (status.chat.state === "idle") chatTrace.current = undefined;
        }
        setCollectorStatus(status);
        const chatPollOwnsRequest = chatPollRequestRef.current === requestId;
        const receiving = isChatReceiving(status);
        if (status.browserSource?.credentials === "reconnect_required") chatStartupRef.current.cancel();
        const automaticChatFailure = chatAutomaticRequestRef.current.matches(requestId)
          && status.chat.state === "error";
        // A record poll can replace the chat poll while the automatic chat
        // run is still starting. Treat its terminal error as belonging to
        // the chat operation for retry scheduling purposes.
        const chatOperation = chatPollOwnsRequest || automaticChatFailure;
        if (receiving) {
          // A direct-records poll can take over while the same chat run is
          // still alive. Keep both poll ids associated with that automatic
          // run so a later nested chat error can still re-arm it.
          chatAutomaticRequestRef.current.rebind(requestId);
          chatStartupRef.current.cancel();
          chatCollectionInFlightRef.current = true;
          chatPollRequestRef.current = requestId;
        }
        // 读取是边读边存的，计数或时间一变就把新快照取回来，不用等整轮结束。内容年志开着时例外：
        // 每次都是几 MB 的解析和重算，会让同一主线程上的年志一卡几百毫秒，等它关掉再补
        const nextVersion = JSON.stringify([status.updatedAt, status.counts]);
        if (snapshotVersion !== nextVersion && storyOpenRef.current) {
          storySnapshotStaleRef.current = true; // 关掉年志时那一次补拉会带上这个版本
          snapshotVersion = nextVersion;
        } else if (!storyOpenRef.current) {
          // 记录换了才整份重拉，只来了聊天就只取聊天。读取进行中报告和内容库用的是读取前那份，
          // 新记录拉回来也不显示，等读完（终态）再一次拉齐；老版本采集器没有 recordsRevision，照旧整份拉
          const recordsRevision = status.recordsRevision;
          const loaded = loadedRecordsRef.current;
          const recordsStale = recordsRevision === undefined
            ? snapshotVersion !== nextVersion
            : loaded?.revision !== recordsRevision || loaded.records !== collectorRecordsRef.current;
          const holdRecords = recordsRevision !== undefined && recordsFrozenRef.current && !TERMINAL_COLLECTOR_STATES.has(status.state);
          if (recordsStale && !holdRecords) {
            const snapshot = await refreshCollectorSnapshot(baseUrl, token, requestId);
            if (!snapshot) return;
            if (recordsRevision !== undefined) loadedRecordsRef.current = { records: snapshot.records, revision: recordsRevision };
          } else if (snapshotVersion !== nextVersion) {
            if (!await refreshCollectorChat(baseUrl, token, requestId)) return;
          }
          if (holdRecords && status.newRecords) await refreshLiveRecords(baseUrl, token, requestId, status.newRecords);
          snapshotVersion = nextVersion;
        }
        if (pollRequest.current !== requestId) return;
        if (automaticChatFailure) {
          // The start endpoint may acknowledge the run before login or
          // navigation fails asynchronously in the collector. Handle the
          // nested chat terminal state even while a record task owns the
          // top-level collector state.
          setCollectorError(status.chat.message?.trim() || "聊天读取启动失败，请稍后重试。");
          chatStartupRef.current.defer();
          chatAutomaticRequestRef.current.takeFailure(requestId);
          chatCollectionInFlightRef.current = false;
          chatPollRequestRef.current = null;
        }
        if (status.state === "observing") setCollectorBusy(false);
        if (TERMINAL_COLLECTOR_STATES.has(status.state)) {
          setCollectorBusy(false);
          // 聊天还在收时这个轮询不会退出，等它返回的 endSync 收不了尾，「正在停止」要在这里落下，不然之后的自动补读全被挡住
          setStoppingSync(false);
          autoSyncInFlightRef.current = false;
          // 托盘定时或收在托盘里的那次读取碰上凭据失效：不弹窗，发系统通知（主进程只在窗口不在屏幕上时发，一次）
          if (status.browserSource?.credentials === "reconnect_required" && (pageHidden() || timerSyncRef.current)) {
            notifyDesktopBackgroundSyncBlocked(RECONNECT_NOTICE);
          }
          timerSyncRef.current = false;
          if (!receiving && chatPollRequestRef.current === requestId) {
            chatCollectionInFlightRef.current = false;
            chatPollRequestRef.current = null;
          }
          if (!chatOperation && chatStartupRef.current.isPending()) chatStartupRef.current.retry();
          if (chatStartupRef.current.isReady() && !chatCollectionInFlightRef.current) {
            void beginChatObservation(baseUrl, token, true);
            return;
          }
          // 聊天还在接收就接着看着它，记录读取结束不代表没事可做了
          if (!receiving) return;
        }
        // Older collectors do not support a revision cursor.
        if (revision === undefined) await delay(1_000);
      }
    } catch (error) {
      if (pollRequest.current !== requestId || controller.signal.aborted) return;
      if (error instanceof LocalCollectorError && ["timeout", "unreachable"].includes(error.code)) {
        setCollectorBusy(false);
        setCollectorStatus((current) => current && isChatReceiving(current)
          ? { ...current, chatConnection: "reconnecting", chat: { ...current.chat, connection: "reconnecting" as const } }
          : current);
        await delay(1_500);
        if (pollRequest.current === requestId) void pollCollector(baseUrl, token, requestId);
        return;
      }
      setCollectorBusy(false);
      autoSyncInFlightRef.current = false;
      const automaticChatPollFailure = chatAutomaticRequestRef.current.matches(requestId);
      if (chatPollRequestRef.current === requestId || automaticChatPollFailure) {
        if (automaticChatPollFailure) {
          chatStartupRef.current.defer();
          chatAutomaticRequestRef.current.clear();
        } else {
          chatAutomaticRequestRef.current.clear(requestId);
        }
        chatCollectionInFlightRef.current = false;
        chatPollRequestRef.current = null;
      }
      const message = collectorErrorMessage(error);
      setCollectorError(message);
      showAlert("无法读取同步状态", message, { operation: "sync", stage: "status", trace: syncTrace.current, cause: error });
    } finally {
      if (statusPollAbortRef.current === controller) statusPollAbortRef.current = null;
    }
  }

  function resetChatControlBusy() {
    chatBusyRequestRef.current = null;
    setChatBusy(false);
  }

  async function beginSync(baseUrl: string, token: string, incremental = false, { timer = false }: { timer?: boolean } = {}) {
    if (!canReadCollector(collectorStatus, "videos")) {
      if (!timer) openLogin();
      return;
    }
    if (collectorStatus?.browserSource?.credentials === "reconnect_required") {
      setCollectorError("请先连接浏览器并导入登录凭据。");
      if (!timer) openLogin();
      return;
    }
    timerSyncRef.current = timer;
    const trace = new FeedbackTrace("request").set({ listCount: readTypes.length });
    syncTrace.current = trace;
    const requestId = pollRequest.current + 1;
    pollRequest.current = requestId;
    setCollectorBusy(true);
    setStoppingSync(false);
    setCollectorError(null);
    try {
      const status = incremental
        ? await startDirectRecordsSync(baseUrl, token, readTypes)
        : await startCollectorSync(baseUrl, token, readTypes);
      if (pollRequest.current !== requestId) return;
      setCollectorStatus(status);
      void pollCollector(baseUrl, token, requestId);
    } catch (error) {
      if (pollRequest.current !== requestId) return;
      setCollectorBusy(false);
      autoSyncInFlightRef.current = false;
      const message = collectorErrorMessage(error);
      setCollectorError(message);
      showAlert(incremental ? "无法增量读取记录" : "无法完整读取记录", message, { operation: "sync", trace, stage: "request", mode: incremental ? "incremental" : "full", cause: error });
    }
  }

  function triggerAutoSync(options: { manual?: boolean; timer?: boolean } = {}) {
    if (!canReadCollector(collectorStatus, "videos")) {
      pendingManualSyncRef.current = false;
      if (options.manual) notifyDesktopBackgroundSyncBlocked("当前账号未开启视频读取，请在「账号与采集」里重新登录并勾选读取视频。");
      return;
    }
    const manual = options.manual === true || pendingManualSyncRef.current;
    const suppressForBrowserLogin = shouldSuppressBrowserLoginAutoSync(skipBrowserLoginAutoSyncRef.current, manual);
    if (manual) skipBrowserLoginAutoSyncRef.current = false;
    if (suppressForBrowserLogin) return;
    if (batchDownloadActive) return;
    // 正在刷视频、探索时不自己开读取（读取会给它们让路，但能不抢就不抢）。窗口收在托盘里时没人在看，照常读
    if (!pageHidden() && activeView !== "sources" && dashboardOpen && (dashboardView === "explore" || dashboardView === "feed") && !storySrc) return;
    const token = collectorToken;
    if (collectorStatus?.browserSource?.credentials === "reconnect_required") {
      if (manual || pageHidden()) notifyDesktopBackgroundSyncBlocked(RECONNECT_NOTICE);
      return;
    }
    // 桌面版每次启动都是新端口新配对码，开机后台启动或没点连接就关窗时，后台读取得自己先连上；
    // 连上后监听 collectorToken 的那个 effect 会接着读
    if (!token && isDesktopApp() && (manual || (pageHidden() && autoSyncEnabled && !userDisconnectedRef.current))) {
      if (manual) {
        pendingManualSyncRef.current = true;
        userDisconnectedRef.current = false;
      }
      void connectCollector({ automaticPairing: true, revealSources: false });
      return;
    }
    if (!token || !shouldAutoSync({
      enabled: autoSyncEnabled || manual,
      connected: Boolean(token),
      source: displaySnapshot?.source ?? null,
      busy: collectorBusy,
      inFlight: autoSyncInFlightRef.current,
      switchingAccount,
      stoppingSync,
      state: collectorStatus?.phase === "chat_messages" && isChatReceiving(collectorStatus)
        ? "idle"
        : collectorStatus?.state ?? null,
    })) return;
    autoSyncInFlightRef.current = true;
    pendingManualSyncRef.current = false;
    void beginSync(collectorUrl, token, true, { timer: options.timer === true });
  }

  autoSyncTriggerRef.current = (options) => {
    triggerAutoSync(options);
    autoCollectRef.current();
  };

  // 聊天这条线自己的忙：正在起停、正在整理历史，或者可见浏览器被别的任务占着
  const chatControlBusy = chatBusy
    || (isChatReceiving(collectorStatus) && (
      (collectorStatus?.chat.state !== "idle" && collectorStatus?.chat.state !== "observing")
      || collectorStatus?.chat.progress !== null
    ))

;

  async function endSync(baseUrl: string, token: string) {
    const requestId = pollRequest.current + 1;
    pollRequest.current = requestId;
    const stopId = stopRequestRef.current + 1;
    stopRequestRef.current = stopId;
    setCollectorBusy(true);
    setStoppingSync(true);
    setCollectorError(null);
    try {
      const status = await stopCollectorSync(baseUrl, token);
      if (pollRequest.current !== requestId) return;
      setCollectorStatus(status);
      if (TERMINAL_COLLECTOR_STATES.has(status.state)) {
        await refreshCollectorSnapshot(baseUrl, token, requestId);
        if (pollRequest.current !== requestId) return;
        autoSyncInFlightRef.current = false;
        if (chatStartupRef.current.isPending()) chatStartupRef.current.retry();
        setCollectorBusy(false);
      } else {
        await pollCollector(baseUrl, token, requestId);
      }
    } catch (error) {
      if (pollRequest.current !== requestId) return;
      setCollectorBusy(false);
      const message = collectorErrorMessage(error);
      setCollectorError(message);
      showAlert("无法停止读取", message, { operation: "sync", stage: "stop", cause: error });
    } finally {
      if (stopRequestRef.current === stopId) setStoppingSync(false);
    }
  }

  async function beginChatObservation(baseUrl: string, token: string, automatic = false) {
    if (!canReadCollector(collectorStatus, "chat")) {
      chatStartupRef.current.cancel();
      if (!automatic) openLogin();
      return;
    }
    if (chatCollectionInFlightRef.current || switchingAccount) return;
    if (automatic && !chatStartupRef.current.take()) return;
    chatCollectionInFlightRef.current = true;
    const requestId = pollRequest.current + 1;
    pollRequest.current = requestId;
    chatPollRequestRef.current = requestId;
    if (automatic) chatAutomaticRequestRef.current.mark(requestId);
    else chatAutomaticRequestRef.current.clear();
    chatBusyRequestRef.current = requestId;
    setChatBusy(true);
    setCollectorError(null);
    const trace = new FeedbackTrace("request");
    chatTrace.current = trace;
    try {
      const status = await startCollectorChatObservation(baseUrl, token);
      if (pollRequest.current !== requestId) {
        // A newer shared-browser poll will reconcile an automatic run's
        // eventual chat state. Explicit pause/disconnect paths clear this
        // tracker before superseding the request, so leave it intact here.
        if (automatic && chatAutomaticRequestRef.current.matches(requestId)) {
          if (!isChatReceiving(status)) chatStartupRef.current.defer();
        } else if (!automatic) {
          chatAutomaticRequestRef.current.clear(requestId);
        }
        if (chatPollRequestRef.current === requestId) {
          chatCollectionInFlightRef.current = false;
          chatPollRequestRef.current = null;
        }
        return;
      }
      setCollectorStatus(status);
      if (automatic && !isChatReceiving(status)) {
        // Preserve the automatic request, but wait for a later record/login
        // operation before retrying a terminal startup failure.
        chatStartupRef.current.defer();
        chatAutomaticRequestRef.current.clear();
      }
      void pollCollector(baseUrl, token, requestId);
    } catch (error) {
      if (pollRequest.current !== requestId) {
        if (automatic && chatAutomaticRequestRef.current.matches(requestId)) chatStartupRef.current.defer();
        if (!automatic) chatAutomaticRequestRef.current.clear(requestId);
        if (chatPollRequestRef.current === requestId) {
          chatCollectionInFlightRef.current = false;
          chatPollRequestRef.current = null;
        }
        return;
      }
      if (chatPollRequestRef.current === requestId) {
        chatCollectionInFlightRef.current = false;
        chatPollRequestRef.current = null;
      }
      if (automatic) chatStartupRef.current.defer();
      chatAutomaticRequestRef.current.clear();
      const message = collectorErrorMessage(error);
      setCollectorError(message);
      showAlert("无法开始接收消息", message, { operation: "chat", trace, stage: "request", cause: error });
    } finally {
      finishChatControl(requestId);
    }
  }

  async function endChatObservation(baseUrl: string, token: string): Promise<boolean> {
    // 换号期间采集器会自己停掉旧账号的接收；这时再发停止会被 409 挡回，还会把换号的结果作废
    if (switchingAccount) return false;
    chatStartupRef.current.cancel();
    chatAutomaticRequestRef.current.clear();
    const requestId = pollRequest.current + 1;
    pollRequest.current = requestId;
    chatBusyRequestRef.current = requestId;
    setChatBusy(true);
    setCollectorError(null);
    try {
      const status = await stopCollectorChatObservation(baseUrl, token);
      if (pollRequest.current !== requestId) return false;
      setCollectorStatus(status);
      await refreshCollectorSnapshot(baseUrl, token, requestId);
      if (pollRequest.current !== requestId) return false;
      chatCollectionInFlightRef.current = false;
      chatPollRequestRef.current = null;
      // 记录读取可能还在跑，接着盯着它；没事做的话轮询自己会退出
      void pollCollector(baseUrl, token, requestId);
      return true;
    } catch (error) {
      if (pollRequest.current !== requestId) return false;
      chatCollectionInFlightRef.current = false;
      chatPollRequestRef.current = null;
      const message = collectorErrorMessage(error);
      setCollectorError(message);
      showAlert("无法暂停实时接收", message, { operation: "chat", stage: "stop", cause: error });
      return false;
    } finally {
      finishChatControl(requestId);
    }
  }

  function finishChatControl(requestId: number) {
    // Busy state belongs to the request that started the chat control. A
    // newer chat request or an explicit shared-browser operation may replace
    // it before the old promise settles; neither should clear the newer
    // request's spinner.
    if (chatBusyRequestRef.current !== requestId) return;
    chatBusyRequestRef.current = null;
    setChatBusy(false);
  }

  async function collectChatHistory(baseUrl: string, token: string) {
    if (!canReadCollector(collectorStatus, "chat")) { openLogin(); return; }
    if (switchingAccount || chatBusy) return;
    chatStartupRef.current.cancel();
    chatAutomaticRequestRef.current.clear();
    // The collector's chat endpoint performs the history sweep only when a
    // run starts. Restart an existing run so this explicit action really
    // re-collects history, then let the same run continue receiving pushes.
    if (chatCollectionInFlightRef.current || isChatReceiving(collectorStatus)) {
      if (!await endChatObservation(baseUrl, token)) return;
    }
    await beginChatObservation(baseUrl, token);
  }

  async function connectCollector(options: CollectorConnectionOptions = {}) {
    if (collectorToken || connectingRef.current) return;
    connectingRef.current = true;
    let requestedUrl = options.baseUrl ?? collectorUrl;
    let requestedPairingCode = options.pairingCode ?? pairingCode;
    const revealSources = options.revealSources ?? true;
    if (revealSources) setActiveView("sources");
    const requestId = pollRequest.current + 1;
    pollRequest.current = requestId;
    let normalizedUrl: string | null = null;
    let pairedToken: string | null = null;
    let healthChecked = false;
    const trace = new FeedbackTrace("health");
    setCollectorBusy(true);
    setCollectorError(null);
    setConnectionFailure(undefined);
    try {
      if (options.automaticPairing) {
        const desktopConfig = await getDesktopCollectorConfig();
        if (desktopConfig) {
          requestedUrl = desktopConfig.baseUrl;
          requestedPairingCode = desktopConfig.pairingCode;
        } else {
          let launchCode: string | null = null;
          if (Platform.OS === "web" && typeof window !== "undefined") {
            const hostname = window.location.hostname.replace(/^\[|\]$/gu, "");
            launchCode = ["localhost", "127.0.0.1", "::1"].includes(hostname)
              ? parseLaunchPairingCode(window.location.hash)
              : null;
            if (launchCode) {
              window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
            }
          }

          normalizedUrl = normalizeCollectorBaseUrl(requestedUrl);
          await checkCollectorHealth(normalizedUrl);
          healthChecked = true;
          trace.mark("pairing");
          if (launchCode) {
            requestedPairingCode = launchCode;
          } else {
            try {
              requestedPairingCode = await getCollectorPairingCode(normalizedUrl);
            } catch (error) {
              if (!/^\d{8}$/u.test(pairingCode.trim())) throw error;
              requestedPairingCode = pairingCode.trim();
            }
          }
        }
        if (pollRequest.current !== requestId) return;
        setCollectorUrl(requestedUrl);
        setPairingCode(requestedPairingCode);
      }

      normalizedUrl ??= normalizeCollectorBaseUrl(requestedUrl);
      if (!healthChecked) {
        await checkCollectorHealth(normalizedUrl);
        healthChecked = true;
      }
      trace.mark("pairing");
      pairedToken = await pairCollector(normalizedUrl, requestedPairingCode);
      trace.mark("status");
      if (pollRequest.current !== requestId) return;
      setCollectorUrl(normalizedUrl);
      setCollectorToken(pairedToken);
      setPairingCode("");
      const status = await adoptCollector(normalizedUrl, pairedToken, requestId);
      if (revealSources && returnAfterConnect.current && status) {
        const view = returnAfterConnect.current;
        returnAfterConnect.current = null;
        changeDashboardView(view);
      } else if (revealSources && status?.browserSource?.credentials === "reconnect_required") openLogin();
    } catch (error) {
      if (pollRequest.current !== requestId) return;
      if (!pairedToken) {
        chatStartupRef.current.cancel();
        chatAutomaticRequestRef.current.clear();
      }
      chatCollectionInFlightRef.current = false;
      chatPollRequestRef.current = null;
      setCollectorBusy(false);
      const message = collectorErrorMessage(error);
      setCollectorError(pairedToken
        ? `${message} 配对已完成，稍后可从此页面继续操作。`
        : message);
      if (Platform.OS === "web") setConnectionFailure(rememberFailure({
        operation: "connect", trace, cause: error,
      }));
      setActiveView("sources");
    } finally {
      connectingRef.current = false;
    }
  }

  // 刚连上、换了账号或者换号没成：把采集器眼下的状态和记录接过来。聊天在收就接着盯，没在收就排上自动开始
  async function adoptCollector(baseUrl: string, token: string, requestId: number): Promise<CollectorStatus | null> {
    const [status, snapshot] = await Promise.all([
      getCollectorStatus(baseUrl, token),
      getCollectorRecords(baseUrl, token),
    ]);
    if (pollRequest.current !== requestId) return null;
    setCollectorStatus(status);
    setCollectorSnapshot(snapshot);
    clearStoryData();
    forgetAllTotals();
    if (isChatReceiving(status)) {
      chatStartupRef.current.cancel();
      chatAutomaticRequestRef.current.clear();
      chatCollectionInFlightRef.current = true;
      chatPollRequestRef.current = requestId;
    } else if (status.browserSource?.credentials === "reconnect_required") {
      chatStartupRef.current.cancel();
      // 桌面版首屏就是扫码登录，不用再写一句去设置
      if (!isDesktopApp()) setCollectorError("请先登录抖音并导入凭据。");
    } else if (canReadCollector(status, "chat")) {
      chatStartupRef.current.request();
    } else {
      chatStartupRef.current.cancel();
    }
    if (TERMINAL_COLLECTOR_STATES.has(status.state) && !isChatReceiving(status)) {
      setCollectorBusy(false);
    } else {
      void pollCollector(baseUrl, token, requestId);
    }
    return status;
  }

  const readTypeNames = readTypes.map((type) => READ_TYPE_NAMES[type]).join("、").replace(/、([^、]*)$/u, "和$1");

  function confirmFullSync() {
    if (!collectorToken || collectorBusy || syncConfirmationOpenRef.current) return;
    if (!canReadCollector(collectorStatus, "videos")) { openLogin(); return; }
    if (collectorStatus?.browserSource?.credentials === "reconnect_required") { openLogin(); return; }
    syncConfirmationOpenRef.current = true;
    confirmAlert(
      "开始读取全部可见记录",
      `使用已导入的凭据，通过接口分页读取${readTypeNames}，全程无需打开浏览器。`,
      "开始",
      (confirmed) => {
        syncConfirmationOpenRef.current = false;
        if (!confirmed) return;
        leaveArchiveView();
        void beginSync(collectorUrl, collectorToken);
      },
    );
  }

  /** onStarted：确认开始读取以后（点了取消、没开始读就不调） */
  function confirmIncrementalSync(onStarted?: () => void) {
    if (!collectorToken || collectorBusy || syncConfirmationOpenRef.current) return;
    if (!canReadCollector(collectorStatus, "videos")) { openLogin(); return; }
    if (collectorStatus?.browserSource?.credentials === "reconnect_required") { openLogin(); return; }
    syncConfirmationOpenRef.current = true;
    confirmAlert(
      "增量读取",
      `这次读${readTypeNames}。尚未建立边界的分类会读取全部可见记录；已有边界的分类只读取到本地已知记录为止。使用已导入的凭据读取，凭据失效时请到「账号与采集」里重新登录。`,
      "读取新记录",
      (confirmed) => {
        syncConfirmationOpenRef.current = false;
        if (!confirmed) return;
        leaveArchiveView();
        onStarted?.();
        void beginSync(collectorUrl, collectorToken, true);
      },
    );
  }

  async function disconnectCollector() {
    const token = collectorToken;
    if (!token) return;
    userDisconnectedRef.current = true;
    setDownloadChoice(null);
    pendingManualSyncRef.current = false;
    pollRequest.current += 1;
    downloadRequestRef.current += 1;
    downloadInFlightRef.current.clear();
    autoSyncInFlightRef.current = false;
    chatStartupRef.current.cancel();
    chatAutomaticRequestRef.current.clear();
    chatCollectionInFlightRef.current = false;
    chatPollRequestRef.current = null;
    chatBusyRequestRef.current = null;
    resetChatControlBusy();
    setCollectorBusy(true);
    let stopError: string | null = null;
    try {
      await stopCollectorChatObservation(collectorUrl, token);
    } catch (error) {
      stopError = collectorErrorMessage(error);
    } finally {
      setCollectorToken(null);
      setCollectorStatus(null);
      setCollectorSnapshot(null);
      accountsRequestRef.current += 1;
      setCollectorAccounts(null);
      setStoppingSync(false);
      setCollectorBusy(false);
      setDownloadStates({});
      setDownloadJobs({});
      setDownloadNotes({});
      setCollectorError(stopError
        ? `已断开应用，但无法确认采集任务已停止：${stopError}`
        : null);
    }
  }

  function applyCollectorAccounts(accounts: CollectorAccounts) {
    accountsRequestRef.current += 1;
    setCollectorAccounts(accounts);
  }

  async function refreshCollectorAccounts(baseUrl: string, token: string) {
    const requestId = accountsRequestRef.current + 1;
    accountsRequestRef.current = requestId;
    try {
      const accounts = await getCollectorAccounts(baseUrl, token);
      if (accountsRequestRef.current === requestId) setCollectorAccounts(accounts);
    } catch {
      // 老版本采集器没有账号列表，账号按钮就只显示当前这一个
    }
  }

  // 这些活跟着当前账号走，换号会把它们悄悄丢掉，采集器那边又看不全（取文件、续火花都在前端），所以前端先拦
  function accountChangeBlocker(): string | null {
    if (downloadInFlightRef.current.size > 0 || batchDownloadActive) return "正在下载视频，等下完再切换账号。";
    if (sparkRenewJob.snapshot()?.running) return "正在续火花，等发完或先停下再切换账号。";
    return null;
  }

  // 已经换到别的账号了：旧账号留在前端的东西（下载、续火花、报告、导入的文件、冻结的旧样本）收掉，免得串到新账号上
  function forgetPreviousAccount() {
    clearCreatorCache();
    setDownloadChoice(null);
    downloadRequestRef.current += 1;
    downloadInFlightRef.current.clear();
    sparkRenewJob.reset();
    commentDmJob.reset();
    storySnapshotStaleRef.current = false;
    setStorySrc(null);
    // 导入的文件会盖住新账号的数据，也会让自动补读一直不跑
    removeArchive();
    setFrozenSnapshot(null);
    setDownloadStates({});
    setDownloadJobs({});
    setDownloadNotes({});
  }

  // 切换或新建账号。请求前只停掉轮询和自动任务（被拒时接回来就行），采集器答应了才清旧账号的东西
  async function changeAccount(target: { add: true } | { id: string }) {
    const token = collectorToken;
    const baseUrl = collectorUrl;
    if (!token || switchingAccount || (collectorBusy && !isCollectorSyncing(true, collectorStatus))) return;
    const adding = "add" in target;
    const blocker = accountChangeBlocker();
    if (blocker) {
      showAlert(adding ? "无法添加账号" : "无法切换账号", blocker);
      return;
    }
    const previousId = collectorStatus?.account?.id ?? null;
    const requestId = pollRequest.current + 1;
    pollRequest.current = requestId;
    statusPollAbortRef.current?.abort();
    stopRequestRef.current += 1;
    autoSyncInFlightRef.current = false;
    pendingManualSyncRef.current = false;
    timerSyncRef.current = false;
    chatStartupRef.current.cancel();
    chatAutomaticRequestRef.current.clear();
    chatCollectionInFlightRef.current = false;
    chatPollRequestRef.current = null;
    resetChatControlBusy();
    setSwitchingAccount(true);
    setCollectorBusy(true);
    setStoppingSync(false);
    setCollectorError(null);
    try {
      const change = adding
        ? await addCollectorAccount(baseUrl, token)
        : await activateCollectorAccount(baseUrl, token, target.id);
      if (pollRequest.current !== requestId) return;
      forgetPreviousAccount();
      setCollectorSnapshot(null);
      applyCollectorAccounts(change.accounts);
      if (adding) {
        const snapshot = await getCollectorRecords(baseUrl, token).catch(() => null);
        if (pollRequest.current !== requestId) return;
        setCollectorStatus(change.status);
        setCollectorSnapshot(snapshot);
        chatStartupRef.current.cancel();
        setCollectorBusy(false);
        setAccountEpoch((value) => value + 1);
        openLogin();
        return;
      }
      if (await adoptCollector(baseUrl, token, requestId)) setAccountEpoch((value) => value + 1);
    } catch (error) {
      if (pollRequest.current !== requestId) return;
      const message = collectorErrorMessage(error);
      setCollectorError(message);
      showAlert(adding ? "无法添加账号" : "无法切换账号", message, { operation: "account", cause: error });
      void recoverAfterAccountChange(baseUrl, token, requestId, previousId);
    } finally {
      setSwitchingAccount(false);
    }
  }

  // 换号没成：采集器拒绝时那边什么都没动，接回原账号就行；请求超时的话它可能还在换，这时读记录会被 409 挡回来，
  // 就隔一秒再接。接上以后发现账号已经变了，按换成处理
  async function recoverAfterAccountChange(baseUrl: string, token: string, requestId: number, previousId: string | null) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        const status = await adoptCollector(baseUrl, token, requestId);
        if (!status) return;
        if (status.account && status.account.id !== previousId) {
          forgetPreviousAccount();
          setAccountEpoch((value) => value + 1);
        }
        void refreshCollectorAccounts(baseUrl, token);
        return;
      } catch (error) {
        if (pollRequest.current !== requestId) return;
        if (!(error instanceof LocalCollectorError && error.code === "collector_busy")) break;
        await delay(1_000);
        if (pollRequest.current !== requestId) return;
      }
    }
    setCollectorBusy(false);
    void refreshCollectorAccounts(baseUrl, token);
  }

  async function adoptBrowserLogin(change: CollectorAccountChange) {
    const token = collectorToken;
    if (!token) return;
    setCollectorError(null);
    const requestId = ++pollRequest.current;
    statusPollAbortRef.current?.abort();
    chatStartupRef.current.cancel();
    chatAutomaticRequestRef.current.clear();
    autoSyncInFlightRef.current = false;
    const accountChanged = change.accounts.activeId !== collectorStatus?.account?.id;
    // Skip a duplicate incremental read when the imported video permission
    // already started the full read. Chat-only imports have no record task.
    skipBrowserLoginAutoSyncRef.current = true;
    if (accountChanged) {
      forgetPreviousAccount();
      setCollectorSnapshot(null);
    }
    applyCollectorAccounts(change.accounts);
    setCollectorStatus(change.status);
    setCollectorBusy(isCollectorSyncing(true, change.status));
    setStoppingSync(false);
    timerSyncRef.current = false;
    let adoptedStatus = change.status;
    try { adoptedStatus = await adoptCollector(collectorUrl, token, requestId) ?? change.status; }
    catch (error) {
      skipBrowserLoginAutoSyncRef.current = false;
      setCollectorBusy(false);
      throw error;
    }
    if (!canReadCollector(adoptedStatus, "chat") || isChatReceiving(adoptedStatus)) chatStartupRef.current.cancel();
    else if (isCollectorSyncing(true, adoptedStatus)) chatStartupRef.current.defer();
    else chatStartupRef.current.request();
    setAccountEpoch(value => value + 1);
  }

  async function pickArchive() {
    const trace = new FeedbackTrace("select_file");
    const requestId = importRequest.current + 1;
    importRequest.current = requestId;
    setPickingArchive(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: "*/*",
        copyToCacheDirectory: true,
        multiple: false,
        base64: false,
      });
      if (!result.canceled && result.assets[0]) {
        const asset = result.assets[0];
        const archive: SelectedArchive = {
          name: asset.name,
          mimeType: asset.mimeType ?? null,
          inspection: { status: "inspecting" },
          data: null,
        };
        // 重新选择期间继续展示上次成功导入的档案，只有新文件可用才切换。
        const inspect = (next: SelectedArchive) => setSelectedArchive(current => current?.data ? current : next);
        inspect(archive);
        try {
          const data = await importPersonalArchive(asset, trace);
          if (importRequest.current !== requestId) return;
          // 一条都没认出来就别顶掉正在用的数据
          if (countPersonalRecords(data.records) === 0 && !data.chatMessages?.length) {
            inspect({ ...archive, inspection: { status: "failed" } });
            showAlert("没有读到记录", "文件里没有认出观看、喜欢、收藏或聊天记录。请选抖音官方下载的个人信息文件，或者这个应用导出的数据文件。",
              { operation: "import", trace, code: data.format === "zip" && !data.parsedFileCount ? "zip_empty" : "empty_archive" });
            return;
          }
          clearStoryData();
          forgetAllTotals();
          setSelectedArchive({ ...archive, inspection: { status: "complete", format: data.format }, data });
          if (data.fromCollector !== undefined) unlockAchievement("restore");
        } catch (error) {
          if (importRequest.current !== requestId) return;
          inspect({ ...archive, inspection: { status: "failed" } });
          showAlert("无法读取备用文件", describePersonalArchiveError(error), { operation: "import", trace, cause: error,
            code: trace.stage === "read_file" ? "read_failed" : undefined });
        }
      }
    } catch {
      showAlert("无法选择文件", "请检查文件访问权限后重试。", { operation: "import", trace, code: "read_failed", symptom: "access" });
    } finally {
      if (importRequest.current === requestId) setPickingArchive(false);
    }
  }

  function clearCurrentRecords() {
    // 存着好几个账号时写明清的是哪个；请求里也带上它，采集器已经被别的窗口切走就不清
    const accountId = collectorStatus?.account?.id ?? null;
    const rows = collectorAccounts?.accounts ?? [];
    const index = rows.findIndex((row) => row.id === accountId);
    const name = collectorStatus?.account?.nickname ?? (index >= 0 ? collectorAccountName(rows[index]!, index) : null);
    const whose = rows.length > 1 && name ? `「${name}」` : "";
    confirmAlert(
      "清除本地缓存",
      `将清除${whose}本地保存的观看、喜欢和收藏记录。抖音登录状态、Cookie 和账号中的记录不会受影响；下一次读取将重新获取全部可见记录。`,
      "清除缓存",
      (confirmed) => {
        if (!confirmed) return;
        autoSyncInFlightRef.current = false;
        clearStoryData();
        forgetAllTotals();
        dropArchive();
        void changeCollectorRecords((token) => clearCollectorRecords(collectorUrl, token, accountId), "无法清除记录");
      },
      true,
    );
  }

  function deleteConversation(id: string, name: string) {
    const token = collectorToken;
    if (!token) return;
    const accountId = collectorStatus?.account?.id ?? null;
    confirmAlert(
      "删除会话",
      `将删除本机保存的「${name}」聊天记录，抖音上的聊天不受影响。以后读取不会再读回这些旧消息，有新消息时会话会重新出现。需要留底的话，先用「导出记录」。`,
      "删除",
      (confirmed) => {
        if (!confirmed) return;
        deleteCollectorConversation(collectorUrl, token, id, accountId).then((status) => {
          setCollectorStatus(status);
          setCollectorSnapshot((current) => current && {
            ...current,
            chatMessages: current.chatMessages.filter((message) => message.conversationId !== id),
            chatConversations: current.chatConversations.filter((conversation) => conversation.id !== id),
          });
        }).catch((error) => showAlert("没能删除会话", collectorErrorMessage(error), { operation: "chat", cause: error }));
      },
      true,
    );
  }

  // 清除和并入都要改采集器的本地记录：采集器会先停下聊天接收，这里先记下，改完自动接上
  async function changeCollectorRecords(operation: (token: string) => Promise<CollectorSnapshot>, failureTitle: string): Promise<boolean> {
    const token = collectorToken;
    if (!token) return false;
    chatStartupRef.current.request();
    chatAutomaticRequestRef.current.clear();
    chatCollectionInFlightRef.current = false;
    chatPollRequestRef.current = null;
    resetChatControlBusy();
    const requestId = pollRequest.current + 1;
    pollRequest.current = requestId;
    setCollectorBusy(true);
    setCollectorError(null);
    try {
      const snapshot = await operation(token);
      if (pollRequest.current !== requestId) return false;
      setCollectorSnapshot(snapshot);
      const status = await getCollectorStatus(collectorUrl, token);
      if (pollRequest.current !== requestId) return false;
      setCollectorStatus(status);
      return true;
    } catch (error) {
      if (pollRequest.current !== requestId) return false;
      const message = collectorErrorMessage(error);
      setCollectorError(message);
      showAlert(failureTitle, message, { operation: "account", cause: error });
      // 另一个窗口已经把采集器换到别的账号了：这边也换过去，别再停在旧账号上
      if (error instanceof LocalCollectorError && error.code === "account_changed") {
        forgetPreviousAccount();
        setCollectorSnapshot(null);
        void adoptCollector(collectorUrl, token, requestId)
          .then((status) => { if (status) setAccountEpoch((value) => value + 1); })
          .catch(() => undefined);
        void refreshCollectorAccounts(collectorUrl, token);
      }
      return false;
    } finally {
      if (pollRequest.current === requestId) setCollectorBusy(false);
    }
  }

  // 把导入的文件并进采集器的本地记录，之后增量读取就在这份基础上接着往上加
  function mergeArchive() {
    const data = selectedArchive?.data;
    if (!data?.fromCollector || !collectorToken || collectorBusy) return;
    confirmAlert(
      "并入本机记录",
      "把文件里本机还没有的观看、喜欢、收藏和聊天记录加进采集器，两边都有的以本机为准。观看历史会一直留着；喜欢和收藏以抖音当前的列表为准，下次完整读取时，已经取消的会去掉。请确认这份文件来自当前登录的抖音账号。",
      "并入",
      (confirmed) => {
        if (!confirmed) return;
        let added: CollectorImportResult["added"] | null = null;
        const accountId = collectorStatus?.account?.id ?? null;
        void changeCollectorRecords(async (token) => {
          const result = await importCollectorRecords(collectorUrl, token, {
            records: data.records,
            chatMessages: data.chatMessages ?? [],
            chatConversations: data.chatConversations ?? [],
          }, accountId);
          added = result.added;
          return result.snapshot;
        }, "无法并入本机记录").then((merged) => {
          if (!merged || !added) return;
          removeArchive();
          const list = countList([[added.watch_history, "观看"], [added.liked_videos, "喜欢"], [added.favorite_videos, "收藏"], [added.chat_messages, "聊天"]]);
          showAlert("已并入本机记录", list
            ? `新增 ${list}，其余的本机已经有了。之后增量读取会在这份基础上接着往上加。`
            : "文件里的记录本机都已经有了，这次没有新增。");
        });
      },
    );
  }

  function dropArchive() {
    importRequest.current += 1;
    setPickingArchive(false);
    setSelectedArchive(null);
  }

  function removeArchive() {
    clearStoryData();
    forgetAllTotals();
    dropArchive();
  }

  // 换了数据来源（换号、导入、清记录、移除导入文件、切平台账号）：多平台合计作废，免得串到下一个账号；正在算的那次也作废
  function forgetAllTotals() {
    clearAllTotals();
    allRequestRef.current += 1;
    allEpochRef.current += 1;
    allFlightRef.current = null;
    allExtrasRef.current = null;
    allCacheRef.current = null;
    allBoardSeenRef.current = false;
    allRefreshRef.current = false;
    setAllTotals(null);
    setAllEpoch((value) => value + 1);
  }

  // 看导入文件时手动开始读取，就换回采集器的数据，读到的新记录才看得见
  function leaveArchiveView() {
    if (selectedArchive?.data) removeArchive();
  }

  // 导出直接找采集器要最新的一份：界面这会儿可能在看导入的文件，或者采集中用的是冻结的旧样本
  async function exportCurrentData() {
    if (!collectorToken) return;
    const accountId = currentExportAccountRef.current;
    try {
      // 文件夹读不到（采集器太旧、文件坏了）照样导出记录，只是不带文件夹
      const [snapshot, folders] = await Promise.all([
        getCollectorRecords(collectorUrl, collectorToken),
        readRecordFolders({ baseUrl: collectorUrl, token: collectorToken }, accountId ?? undefined).catch(() => null),
      ]);
      if (accountId !== currentExportAccountRef.current) return;
      exportAccountRef.current = accountId;
      exportFoldersRef.current = folders?.lists ?? null;
      setPreferences(null);
      setExportSnapshot(snapshot);
    } catch (error) {
      showAlert("无法导出数据", collectorErrorMessage(error), { operation: "export", stage: "prepare", cause: error });
    }
  }

  function closeDataExport() {
    exportControllerRef.current?.abort();
    exportControllerRef.current = null;
    setExportProgress(null);
    setExportSnapshot(null);
  }

  async function exportSelectedData(selection: DataExportSelection, since: string | null, chatContent: ChatExportContent, downloadVideos: boolean) {
    if (!exportSnapshot || exportControllerRef.current) return;
    const controller = new AbortController();
    exportControllerRef.current = controller;
    const trace = new FeedbackTrace("prepare");
    const onProgress = (progress: ChatExportProgress) => {
      trace.set({ completed: progress.completed, total: progress.total })
        .mark(progress.phase === "zip" ? "archive" : progress.phase === "media" ? "media" : "asr");
      setExportProgress(progress);
    };
    try {
      const connection = collectorToken ? { baseUrl: collectorUrl, token: collectorToken } : null;
      const accountId = exportAccountRef.current;
      const data = await buildDataExportWithVoice(exportSnapshot, selection, {
        connection, accountId, signal: controller.signal,
        chatContent, downloadVideos, selfId: collectorStatus?.account?.uid ?? null,
        onProgress, since, folders: exportFoldersRef.current,
      });
      controller.signal.throwIfAborted();
      // 带到秒：同一天导出多次不重名（文件名里不能有冒号）
      const fileName = `抖音数据_${new Date().toLocaleString("sv-SE").replace(" ", "_").replace(/:/g, "-")}.json`;
      trace.mark("archive");
      const { failed, zip, parts } = await saveChatFiles(data.chatMessages, chatContent, {
        target: connection ? { connection, accountId } : null, downloadVideos,
        signal: controller.signal, onProgress,
      }, {
        name: fileName, save: triggerBrowserDownload,
        record: files => new Blob([JSON.stringify(withMediaFiles(data, files))], { type: "application/json" }),
      });
      countAchievement("export");
      setExportSnapshot(null);
      if (failed) data.warnings.push(`${failed} 项媒体下载失败，详见压缩包内的下载失败.txt。`);
      if (parts) data.warnings.push(`请将 ${parts} 个 ZIP 解压到同一目录。`);
      if (data.warnings.length) showAlert("导出完成", data.warnings.join("\n"), failed ? { operation: "export", trace, stage: "media", symptom: "partial", facts: { failedCount: failed } } : undefined);
      else setExportToast(`已导出 ${zip ? fileName.replace(/\.json$/u, ".zip") : fileName}`);
    } catch (error) {
      if (!controller.signal.aborted) showAlert("无法导出数据", error instanceof LocalCollectorError ? error.message : "导出文件未完成，请检查保存位置和可用空间后重试。", { operation: "export", trace, cause: error });
    }
    finally {
      if (exportControllerRef.current === controller) {
        exportControllerRef.current = null;
        setExportProgress(null);
      }
    }
  }

  async function openRecord(url: string) {
    try {
      if (!(await Linking.canOpenURL(url))) throw new Error("unsupported_url");
      await Linking.openURL(url);
    } catch {
      showAlert("无法打开视频", "该记录中的链接当前不可用。", { operation: "playback", code: "invalid_url" });
    }
  }

  async function loadRecordVideo(record: PersonalVideoRecord, signal: AbortSignal, onProgress?: (message: string) => void): Promise<PlaybackMedia> {
    if (!collectorToken) {
      throw new LocalCollectorError("not_paired", "请先在“账号与采集”页面连接本地采集服务，再播放视频。");
    }
    return loadCollectorVideo(collectorUrl, collectorToken, record, signal, onProgress);
  }

  function rememberDownloadJob(recordId: string, job: VideoDownloadJob) {
    // 250ms 轮询一次：没变化就不换对象，省得整个工作台白白重渲染
    setDownloadJobs((current) => {
      const previous = current[recordId];
      return previous?.id === job.id && previous.status === job.status && previous.bytes === job.bytes && previous.totalBytes === job.totalBytes
        ? current : { ...current, [recordId]: job };
    });
    setDownloadStates((current) => current[recordId] === job.status ? current : { ...current, [recordId]: job.status });
  }

  function markDownloadState(recordId: string, state: RecordDownloadState) {
    setDownloadStates((current) => ({ ...current, [recordId]: state }));
  }

  async function downloadRecord(record: PersonalVideoRecord, keepExplore = false, options?: DownloadOptions): Promise<void> {
    if (Platform.OS !== "web") {
      showAlert("暂不支持下载", "请在桌面 Web 工作台中将视频保存到本地。");
      return;
    }
    const sourceUrl = record.url?.trim();
    if (!sourceUrl) {
      showAlert("无法下载视频", "该记录没有可用的抖音链接。", { operation: "download", code: "invalid_url" });
      return;
    }
    const token = collectorToken;
    const baseUrl = collectorUrl;
    if (!token) {
      showAlert("需要连接采集器", "请先在“账号与采集”页面连接本地采集服务，再下载视频。");
      return;
    }
    if (downloadInFlightRef.current.has(record.id)) return;
    const existing = downloadJobs[record.id];
    if (existing?.status === "queued" || existing?.status === "running") return;
    if (!options && record.mediaType !== "image") {
      setDownloadChoice({ record, keepExplore });
      return;
    }

    const requestId = downloadRequestRef.current;
    downloadInFlightRef.current.add(record.id);
    markDownloadState(record.id, "queued");
    const note = { title: record.title };
    setDownloadNotes((current) => ({ ...current, [record.id]: note }));
    const trace = new FeedbackTrace("request").set({ media: record.mediaType === "image" ? "image" : "video",
      tracks: options?.mode ?? "combined", quality: options?.quality ?? "auto" });
    let latest: VideoDownloadJob | undefined;
    try {
      const desktop = isDesktopApp();
      let job = await startCollectorVideoDownload(baseUrl, token, sourceUrl, undefined, false, keepExplore, options?.mode, options?.quality,
        collectorStatus?.account?.id, desktop);
      if (downloadRequestRef.current !== requestId) return;
      rememberDownloadJob(record.id, job);
      latest = job;
      if (job.status === "queued") trace.mark("queue");

      // 桌面直存允许 30 分钟下载原片，另留时间给本地保存。
      const deadline = Date.now() + (desktop ? 32 * 60_000 : DOWNLOAD_JOB_TIMEOUT_MS);
      while (job.status === "queued" || job.status === "running") {
        if (Date.now() >= deadline) {
          void cancelCollectorVideoDownload(baseUrl, token, job.id).catch(() => undefined);
          throw new LocalCollectorError("timeout", "视频下载超时，请稍后重试。");
        }
        await delay(DOWNLOAD_JOB_POLL_INTERVAL_MS);
        if (downloadRequestRef.current !== requestId) return;
        job = await getCollectorVideoDownload(baseUrl, token, job.id);
        if (downloadRequestRef.current !== requestId) return;
        rememberDownloadJob(record.id, job);
        latest = job;
      }
      downloadTrace(trace, job);
      if (job.status !== "complete") {
        throw new LocalCollectorError(job.errorCode ?? "download_failed", job.error ?? "视频下载失败，请稍后重试。");
      }

      trace.mark("save");
      const files = await prepareVideoDownload(baseUrl, token, job, deadline);
      if (downloadRequestRef.current !== requestId) return;
      for (const file of files) triggerBrowserDownload(file.blob, file.fileName);
      markDownloadState(record.id, "complete");
      noteAchievementWorks("download", [record.videoId || record.id]);
      // 完成的提示留 8 秒自己收起；期间又重新下载的话条目已换新，不动它
      setTimeout(() => setDownloadNotes((current) => {
        if (current[record.id] !== note) return current;
        const { [record.id]: _done, ...rest } = current;
        return rest;
      }), 8_000);
    } catch (error) {
      if (downloadRequestRef.current !== requestId) return;
      if (error instanceof LocalCollectorError && isDownloadCancelled(error.code)) {
        // 自己取消的不算失败：按钮回到「下载」，浮层留一条「已取消」
        markDownloadState(record.id, "idle");
        setDownloadJobs(({ [record.id]: _cancelled, ...rest }) => rest);
        setDownloadNotes((current) => ({ ...current, [record.id]: { ...note, cancelled: true } }));
        return;
      }
      markDownloadState(record.id, "failed");
      setDownloadJobs((current) => {
        const previous = current[record.id];
        if (!previous) return current;
        return {
          ...current,
          [record.id]: {
            ...previous,
            status: "failed",
            errorCode: error instanceof LocalCollectorError ? error.code : "download_failed",
            error: error instanceof LocalCollectorError ? error.message : "视频下载失败，请稍后重试。",
            updatedAt: new Date().toISOString(),
          },
        };
      });
      // 失败原因留在下载浮层里（不弹 alert 挡操作），点 × 才收起
      const code = error instanceof LocalCollectorError ? error.code : null;
      const reason = downloadErrorText(code, error instanceof Error ? error.message : null);
      if (latest && (latest.status === "queued" || latest.status === "running")) {
        downloadTrace(trace, latest).mark("status");
      }
      const feedback = rememberFailure({ operation: "download", platform: "douyin", trace, cause: error });
      setDownloadNotes((current) => ({ ...current, [record.id]: { ...note, error: reason, feedback } }));
    } finally {
      downloadInFlightRef.current.delete(record.id);
    }
  }

  // 只发取消请求；状态由上面的轮询读到「已取消」后再改，避免两头各改一遍
  function cancelDownload(recordId: string) {
    const job = downloadJobs[recordId];
    if (!job || !collectorToken) return;
    void cancelCollectorVideoDownload(collectorUrl, collectorToken, job.id).catch(() => { /* 刚好下完就取消不了，照常完成 */ });
  }

  const workspaceRecords = displaySnapshot?.records ?? createEmptyPersonalRecords();
  const sourceLabel = displaySnapshot?.source === "collector"
    ? "本地浏览器采集"
    : displaySnapshot?.source === "archive"
      ? "备用文件导入"
      : "本地内容";
  const archiveInfo = selectedArchive
    ? {
        name: selectedArchive.name,
        detail: selectedArchive.data
          ? describeImportedArchive(selectedArchive.data, collectorToken !== null)
          : describeArchiveInspection(selectedArchive.inspection),
        loaded: selectedArchive.data !== null,
        mergeable: Boolean(selectedArchive.data?.fromCollector) && collectorToken !== null,
      }
    : null;

  // web 上两种风格的报告都是 /story 下的静态页，以 iframe 盖在工作台上；native 仍走应用内分页报告
  const storyMode = Platform.OS === "web";

  // 抖音 v1 快照的原料：内容年志、海报和多平台合计用同一份（合计只读它，不改它）
  const storySource = {
    records: workspaceRecords,
    chatMessages: displaySnapshot?.chatMessages ?? NO_CHAT_MESSAGES,
    chatConversations: displaySnapshot?.chatConversations ?? NO_CHAT_CONVERSATIONS,
    report: personalSummary,
    source: displaySnapshot?.source ?? "archive",
    updatedAt: displaySnapshot?.updatedAt ?? null,
    warnings: displaySnapshot?.warnings ?? [],
    archive: displaySnapshot?.source === "archive" && selectedArchive?.data ? { parsedFileCount: selectedArchive.data.parsedFileCount, ignoredFileCount: selectedArchive.data.ignoredFileCount } : null,
  } as const;
  const storySourceRef = useRef(storySource);
  storySourceRef.current = storySource;
  function buildCurrentStory(input: typeof storySource): StoryData {
    const model = buildReportModel(input.records, input.chatMessages, input.report, input.chatConversations);
    return buildStoryData(model, {
      records: input.records,
      chatMessages: input.chatMessages,
      chatConversations: input.chatConversations,
      source: input.source,
      updatedAt: input.updatedAt,
      warnings: input.warnings,
      archive: input.archive,
    });
  }

  function enterWorkspace() {
    if (storyMode) {
      // The story pages are static HTML under /story, shown in a same-origin iframe so this session's
      // collector token and records stay alive. They read one aggregated snapshot from localStorage.
      const story = buildCurrentStory(storySource);
      writeStoryData(story);
      if (displaySnapshot && countPersonalRecords(workspaceRecords) > 0) unlockAchievement("my-year");
      // 极简没有自己的报告页，借用设置里选的那套
      const page = resolveStoryStyle(appStyle, storyStyle);
      setStoryLook(null);
      setStorySrc(page === "poster" ? buildPosterStoryUrl({ motion: "full" }) : buildStoryEntryUrl({
        watch: workspaceRecords.watch_history.length,
        liked: workspaceRecords.liked_videos.length,
        favorite: workspaceRecords.favorite_videos.length,
        chat: chatCount,
      }, story.year, { motion: "full" }));
      return;
    }
    setDashboardOpen(false);
    setActiveView("summary");
  }

  // ---- 报告 › 多平台总览看板：抖音 + B站 + 快手合起来的一份 ALL（allTotals.ts），看板和多平台年度报告都只读 content-insights.all ----
  // 导入文件时只算导入的抖音，不混当前其他平台；B站/快手账号在对应平台包开启且用过（登录或同步过）时才去取快照
  const archiveMode = displaySnapshot?.source === "archive";
  const biliTotalsAccount = biliEnabled && !archiveMode ? directory?.bilibili.accounts.find((item) => item.id === directory.bilibili.activeId) : undefined;
  const biliTotalsId = biliTotalsAccount && isPlatformAccountConnected(biliTotalsAccount) ? biliTotalsAccount.id : null;
  const ksTotalsAccount = kuaishouEnabled && !archiveMode ? directory?.kuaishou?.accounts.find((item) => item.id === directory.kuaishou?.activeId) : undefined;
  const ksTotalsId = ksTotalsAccount && isPlatformAccountConnected(ksTotalsAccount) ? ksTotalsAccount.id : null;
  const douyinConnected = Boolean(
    collectorStatus?.account
    || countPersonalRecords(workspaceRecords) > 0
    || (displaySnapshot?.chatMessages.length ?? 0) > 0,
  );
  const multiPlatformConnected = hasMultiPlatformConnected({
    archiveMode,
    douyinConnected,
    biliEnabled,
    kuaishouEnabled,
    directory,
  });
  // 这几样变了才重取别的平台的数据；B站/快手同步过以后账号的 lastSyncedAt 会变
  const allExtrasKey = [
    collectorUrl, collectorToken ?? "", archiveMode ? "archive" : "",
    biliTotalsId ?? "", biliTotalsAccount?.lastSyncedAt ?? "",
    ksTotalsId ?? "", ksTotalsAccount?.lastSyncedAt ?? "",
    allRevision,
  ].join("|");
  // 合计里「最近一次读到」取账号目录里各平台当前账号的同步时间：抖音读完一轮它也会变
  const allSyncedKey = directory ? Object.values(directory).map((group) => group?.accounts.find((item) => item.id === group.activeId)?.lastSyncedAt ?? "").join("|") : "";
  // 设置里没勾的几类（以及未授权读取私信时），手上也没有就算「没读过」（null），不算 0。导入的文件不管这个
  const allUnread: Array<"watch" | "liked" | "favorite" | "chat"> = archiveMode
    ? []
    : [
      ...PERSONAL_RECORD_TYPES.filter((type) => !readTypes.includes(type.id)).map((type) => UNREAD_LIST[type.id]),
      ...(!canReadCollector(collectorStatus, "chat") ? (["chat"] as const) : []),
    ];

  // 聊天历史读完以后重算一次（照抖音卡片墙，读取中不跟）。读完那一刻算一次；最后一批聊天要是晚一拍才拉回来，10 秒内到的再算一次。
  // 之后实时收到的消息不触发（每条都重算，仪表台就得一下下重载），等下次进「全部」、刷新或者记录换了再带上
  const chatReading = Boolean(collectorStatus?.chat.progress);
  const allChatRef = useRef<{ reading: boolean; round: number; messages: unknown; until: number }>({ reading: false, round: 0, messages: null, until: 0 });
  {
    const mark = allChatRef.current;
    const messages = displaySnapshot?.chatMessages;
    if (chatReading) mark.reading = true;
    else if (mark.reading) Object.assign(mark, { reading: false, round: mark.round + 1, messages, until: Date.now() + 10_000 });
    else if (mark.until && messages !== mark.messages) Object.assign(mark, { round: Date.now() < mark.until ? mark.round + 1 : mark.round, messages, until: 0 });
  }
  const allChatRound = allChatRef.current.round;
  // 一份合计对应的输入：记录（读完一轮整份换）、别的平台的数据、作废次数、聊天读完的轮次、读取范围
  const allInputsKey = [allExtrasKey, allEpoch, allChatRound, allUnread.join(",")].join("#");
  const allRecords = displaySnapshot?.records;
  const allFresh = allTotals && allTotals.inputs.records === allRecords && allTotals.inputs.key === allInputsKey ? allTotals : null;

  // 连着采集器时等账号目录到了再算，免得先算出一份只有抖音的、马上又换
  const allWanted = storyMode && activeView !== "sources" && dashboardView === "reportAll" && !storySrc && (!workspaceConnection || directoryResult !== undefined);
  // 等合计的那几秒里用户切走了：回顾就别再弹出来
  const allViewRef = useRef({ onAll: false, story: false });
  allViewRef.current = { onAll: activeView !== "sources" && dashboardView === "reportAll", story: storySrc !== null };

  async function platformFeeds(): Promise<AllExtras> {
    // 每样最多等 3 秒；取不到（超时、局域网配对的 403、在线体验版没有这个接口、同步抛错）就当这个平台没接，不报错
    const within = <T,>(work: () => Promise<T>) => new Promise<T | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), 3_000);
      Promise.resolve().then(work).then((value) => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(undefined); });
    });
    const connection = workspaceConnection;
    const token = collectorToken;
    const [bilibili, kuaishou, feedEvents] = await Promise.all([
      connection && biliTotalsId
        ? within(() => (biliPack.module
          ? biliPack.module.api.getBilibiliStatus(connection, biliTotalsId).then((status) => status.snapshot)
          : workspaceRequest<{ snapshot?: BilibiliSnapshot | null }>(connection, `/v1/bilibili?account=${encodeURIComponent(biliTotalsId)}`).then((status) => status.snapshot ?? null)))
        : Promise.resolve(undefined),
      connection && ksTotalsId
        ? within(() => (ksPack.module
          ? ksPack.module.api.getKuaishouStatus(connection, ksTotalsId).then((status) => status.snapshot)
          : workspaceRequest<{ snapshot?: KuaishouSnapshot | null }>(connection, `/v1/kuaishou?account=${encodeURIComponent(ksTotalsId)}`).then((status) => status.snapshot ?? null)))
        : Promise.resolve(undefined),
      token && !archiveMode ? within(() => collectorFeedFilterEvents(collectorUrl, token)) : Promise.resolve(undefined),
    ]);
    return { bilibili, kuaishou, feedEvents };
  }

  /** 算一份并写进 localStorage（数没变就不重写）。undefined = 被后一次请求顶掉了；null = 没算出来 */
  async function computeAllTotals(requestId: number, stamp: { records: unknown; key: string }): Promise<AllTotals | null | undefined> {
    const latest = () => allRequestRef.current === requestId;
    try {
      let fetching = allExtrasRef.current;
      if (fetching?.key !== allExtrasKey || allRefreshRef.current) {
        allRefreshRef.current = false;
        fetching = { key: allExtrasKey, promise: platformFeeds().catch((): AllExtras => ({})) };
        allExtrasRef.current = fetching;
      }
      const extras = await fetching.promise;
      if (!latest()) return undefined;
      // 取数等了一会儿：记录和聊天用这会儿最新的（读取进行中还是冻结的那份）
      const input = storySourceRef.current;
      const inputs = [input.records, input.chatMessages, input.chatConversations, input.report, input.source, extras, allSyncedKey, allUnread.join(",")];
      const cached = allCacheRef.current;
      let all = cached && cached.inputs.every((value, index) => value === inputs[index]) ? cached.all : null;
      if (!all) {
        all = buildAllTotals({
          story: buildCurrentStory(input),
          feeds: {
            douyin: input.records,
            ...(extras.bilibili !== undefined ? { bilibili: extras.bilibili } : {}),
            ...(extras.kuaishou !== undefined ? { kuaishou: extras.kuaishou } : {}),
          },
          feedEvents: extras.feedEvents,
          unread: { douyin: allUnread },
          directory,
        });
        allCacheRef.current = { inputs, all };
      }
      if (!latest()) return undefined;
      writeAllTotals(all);
      setAllTotals({ all, inputs: stamp });
      return all;
    } catch (error) {
      // 不该出现：抖音报告模型本身算崩了。仪表台说一句没算出来，不一直转「正在合计」
      console.error("[all totals] failed", error);
      if (!latest()) return undefined;
      setAllTotals({ all: null, inputs: stamp });
      return null;
    }
  }

  /** 拿到一份最新的合计。被同一份数据的后一次请求顶掉时跟着等那一次；中途换了数据来源（作废过）才返回 null */
  async function loadAllTotals(): Promise<AllTotals | null> {
    const epoch = allEpochRef.current;
    let flight = computeAllTotals(++allRequestRef.current, { records: allRecords, key: allInputsKey });
    allFlightRef.current = flight;
    let value = await flight;
    while (value === undefined && allEpochRef.current === epoch && allFlightRef.current && allFlightRef.current !== flight) {
      flight = allFlightRef.current;
      value = await flight;
    }
    return value && allEpochRef.current === epoch ? value : null;
  }

  useEffect(() => {
    if (allWanted) void loadAllTotals();
    // 只在进「全部」、换了别的平台的数据、记录整份换了（读完、换号、导入）、聊天历史读完时重算；
    // 聊天一条条进来不重算，页面也就不跟着重载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allWanted, allInputsKey, allRecords]);
  // 「全部」页点了刷新，读取结束了却没换记录（重算没跑）：补一次，别的平台的数据照样重取
  const collectorBusyRef = useRef(collectorBusy);
  useEffect(() => {
    if (collectorBusyRef.current && !collectorBusy && allRefreshRef.current) setAllRevision((value) => value + 1);
    collectorBusyRef.current = collectorBusy;
  }, [collectorBusy]);
  const allShown = allWanted && Boolean(allFresh?.all && !allFresh.all.empty);
  useEffect(() => { if (allShown) allBoardSeenRef.current = true; }, [allShown]);

  async function openAllCanvas() {
    if (!storyMode) return;
    const epoch = allEpochRef.current;
    // 先确保 localStorage 里是最新的合计（输入没变就用缓存，不重算）
    const all = await loadAllTotals();
    if (!all || all.empty || allEpochRef.current !== epoch) return;
    // 等的这几秒里切到了别的页、或者已经开了别的报告：不再弹
    if (!allViewRef.current.onAll || allViewRef.current.story) return;
    unlockAchievement("my-year");
    setStoryLook({ title: "多平台年度报告", background: ALL_PAGE_BACKGROUND });
    setStorySrc(buildAllCanvasUrl({ privacy }));
  }

  function replayStory() {
    if (storyMode) {
      enterWorkspace();
      return;
    }
    setDashboardOpen(false);
    setActiveView("summary");
  }

  function openDashboard() {
    setStorySrc(null);
    setDashboardView(appStyle === "minimal" ? "home" : "catalog");
    setDashboardOpen(true);
    setActiveView("summary");
  }

  // 「账号与采集」：回到采集器页（历史上叫 settings，各页的「去连接」按钮都调它）。从哪个平台的页面过来，就先选哪个平台
  function openSettings() {
    if (space) setSetupPlatform(space);
    else if (activeView !== "sources" && dashboardView === "heybox") setSetupPlatform("heybox");
    returnAfterConnect.current = !collectorToken && !isDouyinSpace(dashboardView) ? dashboardView : null;
    setStorySrc(null);
    setDashboardOpen(false);
    setActiveView("sources");
  }

  /** 各平台的登录、换号、退出和采集都在「账号与采集」；login 为真时直接把登录浮窗打开 */
  const openAccounts = (platform: LoginPlatform, login = false) => {
    setPreferences(null);
    openSettings();
    setSetupPlatform(platform);
    if (login) setLoginTarget(platform);
  };
  useEffect(() => { if (activeView !== "sources") setLoginTarget(null); }, [activeView]);

  // 设置面板：采集器页和工作台共用一个 App 级模态
  // 「账号」不在设置里了：在「账号与采集」，老入口照样带过去
  const openPreferences = (section: SettingsSection = "appearance") => {
    if (section === "account") openAccounts(space ?? "douyin");
    else setPreferences(section);
  };

  useEffect(() => {
    if (Platform.OS !== "web" || !collectorToken) { setAssistantView(null); return; }
    const connection = { baseUrl: collectorUrl, token: collectorToken };
    const controller = new AbortController();
    void (async () => {
      let revision: number | null = null;
      // 成就「AI 助手」：这次连上以后新出来的回答才算一轮，以前的不追算
      let replies: number | null = null;
      while (!controller.signal.aborted) {
        try {
          const next = await getAssistant(connection, revision, controller.signal);
          revision = next.revision;
          const answered = next.messages.filter((item) => item.role === "assistant" && item.text.trim()).length;
          if (replies !== null && answered > replies) countAchievement("assistant", answered - replies);
          replies = answered;
          setAssistantView(next);
        } catch {
          if (controller.signal.aborted) return;
          revision = null;
          await delay(3_000);
        }
      }
    })();
    return () => controller.abort();
  }, [collectorToken, collectorUrl]);

  // AI 叫应用切页面：只认这次打开后新来的（上次留下的那条不重放）
  const assistantUi = assistantView?.ui ?? null;
  useEffect(() => {
    if (!assistantView) return;
    const seq = assistantUi?.seq ?? 0;
    if (assistantUiSeq.current === null || seq < assistantUiSeq.current) { assistantUiSeq.current = seq; return; }
    if (seq === assistantUiSeq.current || !assistantUi) return;
    assistantUiSeq.current = seq;
    if (assistantUi.view === "settings") { setPreferences("appearance"); return; }
    setStorySrc(null);
    setDashboardView(assistantUi.view === "feed" && !feedShown ? "summary" : assistantUi.view as LegacyWorkspaceViewKey);
    setDashboardOpen(true);
    setActiveView("summary");
  }, [assistantView, assistantUi, feedShown]);

  // 在对话页时右下角的浮动面板让位；进对话页就把它收起，回别的页面不再自己弹出来
  const onAssistantPage = activeView !== "sources" && (dashboardOpen || storyMode) && !storySrc && dashboardView === "assistant";
  useEffect(() => { if (onAssistantPage) setAssistantPanel(false); }, [onAssistantPage]);

  const toggleAssistant = () => {
    const next = !assistantInstalled;
    setAssistantInstalled(next);
    saveAssistantInstalled(next);
    if (!next && dashboardView === "assistant") setDashboardView("summary");
  };

  const toggleAssistantFab = () => {
    setAssistantFab(!assistantFab);
    saveAssistantFabShown(!assistantFab);
  };

  const toggleFeed = () => {
    const next = !feedShown;
    setFeedShown(next);
    saveFeedShown(next);
    if (!next && ["feed", "allFeed", "bilibiliFeed", "kuaishouFeed"].includes(dashboardView)) setDashboardView("summary");
  };

  async function saveAssistantDownload(id: string, fileName: string | null) {
    if (!collectorToken) return;
    try {
      const job = await getCollectorVideoDownload(collectorUrl, collectorToken, id);
      const files = await prepareVideoDownload(collectorUrl, collectorToken, job);
      for (const file of files) triggerBrowserDownload(file.blob, file.fileName ?? fileName);
    } catch (error) {
      showAlert("没保存下来", collectorErrorMessage(error), { operation: "download", stage: "save", cause: error });
    }
  }
  // 要登录抖音或重新导入凭据：桌面版在页面里扫码，网页版是连浏览器的浮窗
  const openLogin = () => openAccounts("douyin", true);
  const toggleAutoSync = () => setAutoSyncEnabled((value) => {
    saveAutoSync(!value);
    return !value;
  });
  // 至少留一类：最后一个勾不掉
  const toggleReadType = (type: PersonalRecordType) => setReadTypes((current) => {
    const next = PERSONAL_RECORD_TYPES.map((item) => item.id).filter((item) => (item === type) !== current.includes(item));
    if (!next.length) return current;
    saveReadTypes(next);
    return next;
  });
  const syncingRecords = isCollectorSyncing(collectorToken !== null, collectorStatus);
  const recordDownloading = batchDownloadActive || Object.values(downloadStates).some((state) => state === "queued" || state === "running");
  const loginBlocked = accountBlockedReason({ switchingAccount, syncing: syncingRecords, busy: collectorBusy, downloading: recordDownloading, sparkRenewing });
  const accountName = activeAccountName(collectorToken !== null, collectorStatus, collectorAccounts);

  // 侧栏切页：从「账号与采集」点过去就是进工作台
  const changeDashboardView = (view: LegacyWorkspaceViewKey) => {
    if (view === "sources") { openSettings(); return; }
    setDashboardView(view);
    setDashboardOpen(true);
    if (activeView === "sources") setActiveView("summary");
  };
  const space: WorkspacePlatform | null = activeView === "sources" ? null : isDouyinSpace(dashboardView) ? "douyin" :
    isBilibiliSpace(dashboardView) ? "bilibili" : isKuaishouSpace(dashboardView) ? "kuaishou" : null;
  // 网页版登录抖音：连本机浏览器或扫码，在「账号与采集」的浮窗里
  const browserConnection = collectorToken && !isDesktopApp() ? { baseUrl: collectorUrl, token: collectorToken, status: collectorStatus,
    onBusyChange: setSwitchingAccount, onChange: adoptBrowserLogin } : undefined;
  // B 站、快手、小黑盒各采各的；抖音的读取不再顺带它们
  const collect = useCallback(async (platform: CollectPlatform, full = false, jobId?: string) => {
    if (!workspaceConnection) return;
    const accountId = activeAccount(directory, platform)?.id ?? "default";
    const key = collectKey(platform, accountId);
    if (collectInFlightRef.current.has(key)) return;
    const trace = new FeedbackTrace("request").set({ listCount: collectPrefs[platform].lists.length });
    const control: CollectControl = { stopRequested: false, onStopFailed: message => {
      setCollecting(current => current[key]?.busy ? { ...current, [key]: { ...current[key], stopping: false } } : current);
      showAlert("没能停下采集", message, { operation: "sync", platform, trace, stage: "stop", cause: message });
    } };
    collectInFlightRef.current.set(key, control);
    collectTriedRef.current.set(key, Date.now());
    // 点过「停止读取」后进度还会再来一两次，别把「正在停」冲掉
    const progress = (note: string | null, running: boolean) => {
      if (note) trace.mark("lists");
      setCollecting((current) => ({ ...current, [key]: { busy: true, full: running, stopping: current[key]?.busy === true && current[key].stopping === true, note } }));
    };
    progress(null, full);
    try {
      const note = await collectPlatform(workspaceConnection, platform, accountId, { lists: collectPrefs[platform].lists, full, jobId, control }, progress);
      setCollecting((current) => ({ ...current, [key]: { busy: false, full, note } }));
    } catch (error) {
      if (error instanceof CollectCooldownError) {
        // 冷却期间只查了本机状态，不能把下次补读再推迟半小时。
        collectTriedRef.current.delete(key);
        setCollecting(current => ({ ...current, [key]: { busy: false, full, note: null, cooldown: error.cooldown } }));
        return;
      }
      const feedback = rememberFailure({ operation: "sync", platform, trace, mode: full ? "full" : "incremental", cause: error });
      setCollecting((current) => ({ ...current, [key]: { busy: false, full, failed: true, feedback, note: error instanceof Error ? error.message : "采集失败，请重试。" } }));
    } finally {
      collectInFlightRef.current.delete(key);
      refreshDirectory();
    }
  }, [collectPrefs, directory, workspaceConnection]);

  // 手动采集先问一声，和抖音一样
  const confirmCollect = (platform: CollectPlatform, full: boolean) => {
    if (syncConfirmationOpenRef.current) return;
    syncConfirmationOpenRef.current = true;
    const names = COLLECT_LISTS[platform].filter((list) => collectPrefs[platform].lists.includes(list.id)).map((list) => list.label).join("和");
    confirmAlert(
      full ? "开始读取全部可见记录" : "增量读取",
      full ? `${withPlatform("从头读取", platform, "的")}${names}，读到底为止，在平台上取消了的收藏和喜欢也会跟着消失。`
        : `${withPlatform("这次读", platform, "的")}${names}。没完整读过的分类会读取全部可见记录；读过的只读到本地已有的记录为止。`,
      full ? "开始" : "读取新记录",
      (confirmed) => {
        syncConfirmationOpenRef.current = false;
        if (confirmed) void collect(platform, full);
      },
    );
  };

  // 自动补读：和抖音同样的时机（连上采集器、回到前台、托盘定时），各平台看各自的开关
  autoCollectRef.current = (only) => {
    if (!workspaceConnection || !directory || switchingAccount || platformSwitching) return;
    for (const platform of COLLECT_PLATFORMS) {
      if (only && platform !== only) continue;
      if (!setupPlatforms.available.includes(platform)) continue;
      // 正在这个平台的页面上看东西就不自己开读取，同一个账号的操作要排队
      if (!pageHidden() && (space === platform || (space === null && dashboardView === "allFeed" && activeView !== "sources"))) continue;
      const account = activeAccount(directory, platform);
      const key = collectKey(platform, account?.id);
      if (shouldAutoCollect({ platform, auto: collectPrefs[platform].auto, loggedIn: Boolean(account?.loggedIn), busy: collectInFlightRef.current.has(key),
        cooldownUntil: collecting[key]?.cooldown?.until, lastSyncedAt: account?.lastSyncedAt ?? null, lastTriedAt: collectTriedRef.current.get(key) ?? null })) void collect(platform);
    }
  };
  const autoCollectKey = COLLECT_PLATFORMS.map((platform) => collectPrefs[platform].auto).join();
  useEffect(() => { autoCollectRef.current(); }, [autoCollectKey, directory, workspaceConnection]);
  const biliCooldownUntil = collecting[collectKey("bilibili", directory?.bilibili?.activeId)]?.cooldown?.until;
  useEffect(() => {
    if (!biliCooldownUntil || !collectPrefs.bilibili.auto) return;
    const timer = setTimeout(() => autoCollectRef.current("bilibili"), Math.max(0, biliCooldownUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [biliCooldownUntil, collectPrefs.bilibili.auto]);

  useEffect(refreshDirectory, [collectorAccounts, space, activeView === "sources"]);
  const chooseAccount = async (p: WorkspacePlatform, id: string) => {
    if (!workspaceConnection || platformSwitching || switchingAccount) throw new Error("正在切换账号，请稍后重试。");
    if (p === "douyin") {
      if (id !== collectorAccounts?.activeId) {
        await changeAccount({ id });
        const current = await getCollectorAccounts(workspaceConnection.baseUrl, workspaceConnection.token);
        if (current.activeId !== id) throw new Error("抖音账号仍在使用中，未能切换。");
      }
    } else if (id !== directory?.[p]?.activeId) {
      setPlatformSwitching(true);
      try {
        const group = await workspaceRequest<AccountGroup>(workspaceConnection, accountPath(p, id) + "/activate", { method: "POST" });
        if (group.activeId !== id) throw new Error(`${platformLabels[p]}账号切换未完成。`);
        setPlatformSelection({ platform: p, connection: workspaceConnection, previousId: loadedDirectory?.[p]?.activeId ?? null, group });
        forgetAllTotals();
      }
      finally { setPlatformSwitching(false); }
    }
    refreshDirectory();
  };
  const availablePlatforms = libraryPlatforms.filter((item) => item === "douyin" || (item === "bilibili" ? biliEnabled : item === "kuaishou" ? kuaishouEnabled : heyboxEnabled));
  const setupPlatforms: SetupPlatforms = {
    available: availablePlatforms,
    selected: availablePlatforms.includes(setupPlatform) ? setupPlatform : "douyin",
    onSelect: setSetupPlatform,
    connection: workspaceConnection,
    directory: directory ?? null,
    error: directoryResult?.error ?? null,
    onReload: () => {
      refreshDirectory();
      if (collectorToken) void refreshCollectorAccounts(collectorUrl, collectorToken);
    },
    disabled: switchingAccount || platformSwitching,
    onActivate: chooseAccount,
    onAddDouyin: () => changeAccount({ add: true }),
    onDouyinSessionChange: async () => {
      if (!workspaceConnection) return;
      const requestId = ++pollRequest.current;
      statusPollAbortRef.current?.abort();
      await recoverAfterAccountChange(workspaceConnection.baseUrl, workspaceConnection.token, requestId, collectorStatus?.account?.id ?? null);
    },
    loginTarget: loginTarget && availablePlatforms.includes(loginTarget) ? loginTarget : null,
    onLogin: (platform) => { if (platform) setSetupPlatform(platform); setLoginTarget(platform); },
    collecting,
    onCollect: confirmCollect,
    onStopCollect: (platform) => {
      if (!workspaceConnection) return;
      const accountId = activeAccount(directory, platform)?.id ?? "default";
      const key = collectKey(platform, accountId);
      const control = collectInFlightRef.current.get(key);
      if (!control) return;
      control.stopRequested = true;
      setCollecting(current => current[key]?.busy ? { ...current, [key]: { ...current[key], stopping: true } } : current);
    },
    onLoggedIn: (platform, jobId) => void collect(platform, false, jobId),
    prefs: collectPrefs,
    onChangePrefs: (platform, change) => setCollectPrefs((current) => {
      const next = { ...current, [platform]: { ...current[platform], ...change } };
      saveCollectPrefs(next);
      return next;
    }),
  };
  // web 上「账号与采集」是工作台外壳里的一页，侧栏一直在；native 还是整屏
  const setupPage = activeView === "sources" ? (
    <SetupWorkspace
      archive={archiveInfo}
      busy={collectorBusy}
      collectorUrl={collectorUrl}
      connected={collectorToken !== null}
      error={collectorError}
      onChangeCollectorUrl={(value) => {
        setCollectorUrl(value);
        setCollectorError(null);
      }}
      onChangePairingCode={(value) => {
        setPairingCode(value);
        setCollectorError(null);
      }}
      onClearCache={clearCurrentRecords}
      onExportData={exportCurrentData}
      onConnect={() => {
        userDisconnectedRef.current = false;
        return connectCollector({ automaticPairing: true });
      }}
      onDisconnect={disconnectCollector}
      onEnterWorkspace={enterWorkspace}
      onOpenDashboard={openDashboard}
      onPickArchive={pickArchive}
      onRemoveArchive={removeArchive}
      onMergeArchive={mergeArchive}
      onStartIncrementalSync={confirmIncrementalSync}
      onStartChatObservation={() => {
        chatStartupRef.current.cancel();
        chatAutomaticRequestRef.current.clear();
        return collectorToken ? beginChatObservation(collectorUrl, collectorToken) : Promise.resolve();
      }}
      onCollectChatHistory={() => collectorToken
        ? collectChatHistory(collectorUrl, collectorToken)
        : Promise.resolve()}
      onStartFullSync={confirmFullSync}
      onStopSync={() => collectorToken ? endSync(collectorUrl, collectorToken) : Promise.resolve()}
      onStopChatObservation={() => collectorToken ? endChatObservation(collectorUrl, collectorToken).then(() => undefined) : Promise.resolve()}
      accounts={collectorAccounts}
      autoSyncEnabled={autoSyncEnabled}
      onToggleAutoSync={toggleAutoSync}
      readTypes={readTypes}
      onToggleReadType={toggleReadType}
      appStyle={appStyle}
      onOpenPreferences={openPreferences}
      desktopLogin={isDesktopApp() ? { baseUrl: collectorUrl, token: collectorToken, blocked: Boolean(loginBlocked), loggingIn,
        onBusyChange: (busy) => { setSwitchingAccount(busy); setLoggingIn(busy); }, onChange: adoptBrowserLogin } : null}
      chatBusy={chatControlBusy}
      chatCollecting={isChatReceiving(collectorStatus)}
      pairingCode={pairingCode}
      pickingArchive={pickingArchive}
      records={workspaceRecords}
      chatCount={chatCount}
      snapshotSource={displaySnapshot?.source ?? null}
      snapshotUpdatedAt={displaySnapshot?.updatedAt ?? null}
      status={collectorStatus}
      stoppingSync={stoppingSync}
      switchingAccount={switchingAccount}
      appUpdate={appUpdate}
      onCheckAppUpdate={checkForAppUpdates}
      onDownloadAppUpdate={downloadAppUpdate}
      onInstallAppUpdate={installAppUpdate}
      embedded={storyMode}
      platforms={setupPlatforms}
      browserLogin={browserConnection ? { ...browserConnection, blocked: Boolean(loginBlocked) } : null}
    />
  ) : null;
  const catalogProps = { connection: workspaceConnection, accounts: directory, onConnect: openSettings, onOpen: openRecord, onLoadVideo: loadRecordVideo,
    onAiSettings: () => openPreferences("ai"), biliEnabled, kuaishouEnabled, heyboxEnabled, biliPack: biliPack.module, ksPack: ksPack.module, revision: directoryRevision, askRequest: libraryAskRequest };
  const scopedCatalog = (page: "catalog" | "topics" | "knowledge", platform?: "kuaishou") => privacy
    ? <View style={{ padding: 24 }}><Text>隐私模式已开启</Text></View>
    : <CatalogWorkspace key={platform || page} page={page} platform={platform} {...catalogProps} />;
  const waitingForDirectory = directoryResult?.error ? <ErrorLine text={directoryResult.error} onRetry={refreshDirectory} />
    : directory ? <Empty text="请在「账号与采集」里添加平台账号。" /> : <Loading label="正在读取平台账号" />;
  const biliAccountId = directory?.bilibili.activeId;
  const ksAccountId = directory?.kuaishou?.activeId;
  const ksAccount = directory?.kuaishou?.accounts.find(account => account.id === ksAccountId);
  const biliAccount = directory?.bilibili.accounts.find(account => account.id === biliAccountId);
  const biliViews = (() => {
    const unavailable = (view: React.ReactNode) => ({
      bilibili: view, bilibiliFeed: view, bilibiliExplore: view, bilibiliChat: view, bilibiliCreator: view,
    });
    if (!biliEnabled) return undefined;
    if (!biliPack.module) return unavailable(biliPack.error ? <ErrorLine text={biliPack.error} onRetry={refreshDirectory} /> : <Loading label="正在加载 B 站" />);
    const { BilibiliWorkspace, BilibiliExploreWorkspace, BilibiliChatWorkspace, BilibiliCreatorWorkspace, createBilibiliFeed } = biliPack.module;
    if (privacy) return unavailable(<Empty text="隐私模式已开启。" />);
    if (platformSwitching) return unavailable(<Loading label="正在切换 B 站账号" />);
    if (!workspaceConnection || !biliAccountId) return unavailable(waitingForDirectory);
    const session = { connection: workspaceConnection, accountId: biliAccountId };
    const manageBiliAccounts = () => openAccounts("bilibili");
    const join = <LoginGate platform="bilibili" onLogin={() => openAccounts("bilibili", true)} />;
    const onOpenAuthor = (mid: string) => { setBiliAuthorTarget(mid); changeDashboardView("bilibiliExplore"); };
    return {
      bilibili: <BilibiliWorkspace key={biliAccountId} enabled {...session} onOpenSettings={openSettings} onAccountChanged={refreshDirectory} onAccounts={(login) => openAccounts("bilibili", login)} onOpenAuthor={onOpenAuthor} />,
      bilibiliFeed: storySrc ? null : <PlatformFeedWorkspace key={biliAccountId} {...session} createSource={createBilibiliFeed}
        title="B 站推荐" onLogin={() => openAccounts("bilibili", true)} onOpenRecord={openRecord} saveFile={triggerBrowserDownload} />,
      bilibiliExplore: biliAccount?.loggedIn ? <BilibiliExploreWorkspace key={biliAccountId} {...session} initialAuthor={biliAuthorTarget}
        onUseInitialAuthor={() => setBiliAuthorTarget(null)} /> : join,
      bilibiliChat: biliAccount?.loggedIn ? <BilibiliChatWorkspace key={biliAccountId} {...session} onOpenSettings={openSettings} onManageAccount={manageBiliAccounts} /> : join,
      bilibiliCreator: biliAccount?.loggedIn ? <BilibiliCreatorWorkspace key={biliAccountId} {...session} onOpenSettings={openSettings} onManageAccount={manageBiliAccounts} /> : join,
    };
  })();
  const ksViews = (() => {
    const unavailable = (view: React.ReactNode) => ({
      kuaishou: view, kuaishouFeed: view, kuaishouExplore: view, kuaishouCreator: view,
    });
    if (!kuaishouEnabled) return undefined;
    if (!ksPack.module) return unavailable(ksPack.error ? <ErrorLine text={ksPack.error} onRetry={refreshDirectory} /> : <Loading label="正在加载快手" />);
    const { KuaishouLibrary, KuaishouWorkspace, KuaishouExploreWorkspace, KuaishouCreatorWorkspace, createKuaishouFeed } = ksPack.module;
    if (privacy) return unavailable(<Empty text="隐私模式已开启。" />);
    if (platformSwitching) return unavailable(<Loading label="正在切换快手账号" />);
    if (!workspaceConnection || !ksAccountId) return unavailable(waitingForDirectory);
    const session = { connection: workspaceConnection, accountId: ksAccountId };
    const manageKsAccounts = () => openAccounts("kuaishou");
    const join = <LoginGate platform="kuaishou" onLogin={() => openAccounts("kuaishou", true)} />;
    const onOpenAuthor = (userId: string) => { setKsAuthorTarget(userId); changeDashboardView("kuaishouExplore"); };
    return {
      kuaishou: <KuaishouLibrary key={ksAccountId} synced={Boolean(ksAccount?.lastSyncedAt)} gallery={scopedCatalog("catalog", "kuaishou")}
        tools={<KuaishouWorkspace enabled {...session} onOpenSettings={openSettings} onAccountChanged={refreshDirectory} onAccounts={(login) => openAccounts("kuaishou", login)} onOpenAuthor={onOpenAuthor} />} />,
      kuaishouFeed: storySrc ? null : <PlatformFeedWorkspace key={ksAccountId} {...session} createSource={createKuaishouFeed}
        title="快手推荐" onLogin={() => openAccounts("kuaishou", true)} onOpenRecord={openRecord} saveFile={triggerBrowserDownload} />,
      kuaishouExplore: ksAccount?.loggedIn ? <KuaishouExploreWorkspace key={ksAccountId} {...session} initialAuthor={ksAuthorTarget}
        onUseInitialAuthor={() => setKsAuthorTarget(null)} /> : join,
      kuaishouCreator: ksAccount?.loggedIn ? <KuaishouCreatorWorkspace key={ksAccountId} {...session} onOpenSettings={openSettings} onManageAccount={manageKsAccounts} /> : join,
    };
  })();

  return (
    <SafeAreaView edges={["top", "bottom"]} style={styles.safeArea}>
      <StatusBar style="light" />
      {Platform.OS === "web" && <CollectorFailure status={collectorStatus} connection={collectorError ? connectionFailure : undefined}
        syncTrace={syncTrace.current} chatTrace={chatTrace.current} />}
      {/* 采集器页首屏自己就摆着扫码，不用再挂 */}
      {loginExpired && !loginNoticeHidden && space === "douyin"
        ? <CredentialBanner onLogin={openLogin} onDismiss={() => setLoginNoticeHidden(true)} /> : null}
      {siteNotice && activeView !== "sources"
        ? <SiteNoticeBanner text={siteNotice.text} url={siteNotice.url} onOpen={(url) => void Linking.openURL(url).catch(() => undefined)} onDismiss={() => dismissSiteNotice(siteNotice.id)} /> : null}
      {activeView === "sources" && !storyMode ? setupPage : dashboardOpen || storyMode ? (
        <LegacyContentWorkspace
          sources={setupPage}
          foldersRevision={assistantView?.foldersRevision}
          // 年志盖在工作台上面时别让刷视频在底下接着放
          feed={!feedShown ? undefined : storySrc ? null : <FeedWorkspace connection={collectorToken ? { baseUrl: collectorUrl, token: collectorToken } : null} accountId={collectorStatus?.account?.id ?? null} onOpenSettings={openSettings} onOpenRecord={openRecord}
            onDownloadRecord={(record) => downloadRecord(record, true)} downloadStates={downloadStates} />}
          explore={<ExploreWorkspace initialQuery={exploreQuery} connection={collectorToken ? { baseUrl: collectorUrl, token: collectorToken } : null} accountId={collectorStatus?.account?.id ?? null} onOpenSettings={openSettings} onOpenRecord={openRecord} onDownloadRecord={(record) => downloadRecord(record, true)} downloadStates={downloadStates} onBatchDownloadActiveChange={setBatchDownloadActive} />}
          creator={<CreatorWorkspace connection={collectorToken ? { baseUrl: collectorUrl, token: collectorToken } : null} onOpenSettings={openSettings} onOpenRecord={openRecord} />}
          catalog={scopedCatalog("catalog")} topics={scopedCatalog("topics")} knowledge={scopedCatalog("knowledge")}
          allFeed={!feedShown || !(biliEnabled || kuaishouEnabled) ? undefined : storySrc ? null : privacy ? <Empty text="隐私模式已开启。" />
            : platformSwitching || switchingAccount ? <Loading label="正在切换账号" /> : workspaceConnection && directory ? <PlatformFeedWorkspace
              connection={workspaceConnection} accountId={directory.douyin.activeId || "default"} createSource={createDouyinFeed}
              additional={[...(biliPack.module && biliAccountId ? [{ createSource: biliPack.module.createBilibiliFeed, accountId: biliAccountId }] : []),
                ...(ksPack.module && ksAccountId ? [{ createSource: ksPack.module.createKuaishouFeed, accountId: ksAccountId }] : [])]}
              title="全部推荐" onOpenRecord={openRecord} saveFile={triggerBrowserDownload} /> : waitingForDirectory}
          platformSwitcher={space && (directory?.[space]?.accounts.length ?? 0) > 1 && <PlatformSwitcher compact={appStyle === "minimal"} platform={space} accounts={directory} disabled={switchingAccount || platformSwitching}
            onSelect={id => void chooseAccount(space, id).catch(e => showAlert("无法切换账号", e.message))}
            onManage={() => openAccounts(space)} />}
          // 隐私模式下不开演绎台：画面上全是聊天正文和头像
          studio={Platform.OS === "web" ? (incoming) => privacy ? <Empty text="隐私模式已开启。" />
            : <ChatStudio connection={workspaceConnection} incoming={incoming} /> : undefined}
          douyinKnowledge={<KnowledgeWorkspace connection={workspaceConnection} accountId={collectorStatus?.account?.id ?? null}
            records={workspaceRecords} onOpenSettings={openSettings} onOpenAiSettings={() => openPreferences("ai")} />}
          heybox={heyboxEnabled ? privacy ? <Empty text="隐私模式已开启。" /> : HeyboxWorkspace
            ? <HeyboxWorkspace connection={workspaceConnection} onOpenSettings={openSettings} onOpen={openRecord} onAccounts={(login) => openAccounts("heybox", login)} />
            : heyboxPack.error ? <ErrorLine text={heyboxPack.error} onRetry={refreshDirectory} /> : <Loading label="正在加载小黑盒" /> : undefined}
          bilibiliViews={biliViews} bilibiliAccount={biliAccount}
          kuaishouViews={ksViews} kuaishouAccount={ksAccount}
          assistant={assistantInstalled ? <AssistantWorkspace connection={collectorToken ? { baseUrl: collectorUrl, token: collectorToken } : null} view={assistantView}
            videoLibrary={!privacy && !switchingAccount && collectorAccounts?.activeId ? { accountId: collectorAccounts.activeId, records: workspaceRecords } : undefined}
            onOpenSettings={() => openPreferences("ai")} onOpenLink={(url) => void openRecord(url)} onSaveDownload={saveAssistantDownload} /> : undefined}
          activeView={activeView === "sources" ? "sources" : dashboardView}
          appStyle={appStyle}
          storyStyle={storyStyle}
          onOpenPreferences={openPreferences}
          consumer={{
            // 首次直接导入后可以打开消息。用途只在这份档案打开期间临时沿用默认选择。
            identity: identity ?? (archiveMode ? ["viewer"] : null),
            searchConnection: !archiveMode && !switchingAccount && canReadCollector(collectorStatus, "videos") ? workspaceConnection : null,
            onChangeIdentity: (next) => { setIdentity(next); saveIdentity(next); },
            feedShown,
            autoSync: autoSyncEnabled,
            onToggleAutoSync: toggleAutoSync,
            onOpenAssistant: () => assistantInstalled ? changeDashboardView("assistant") : openPreferences("ai"),
            onImport: openSettings,
            onSearchDouyin: (text) => { setExploreQuery({ text, key: Date.now() }); changeDashboardView("explore"); },
            platforms: [
              { key: "douyin", label: "抖音", on: Boolean(collectorStatus?.account), note: collectorStatus?.account ? (displaySnapshot?.updatedAt ? `已登录 · ${new Date(displaySnapshot.updatedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 同步` : "已登录") : "还没登录", onPress: () => openAccounts("douyin", !collectorStatus?.account) },
              { key: "bilibili", label: "B 站", on: Boolean(biliAccount?.loggedIn), note: biliAccount?.loggedIn ? biliAccount.nickname ?? "已登录" : biliEnabled ? "还没登录" : "没装", onPress: () => biliEnabled ? openAccounts("bilibili", !biliAccount?.loggedIn) : openPreferences("platforms") },
              { key: "kuaishou", label: "快手", on: Boolean(ksAccount?.loggedIn), note: ksAccount?.loggedIn ? ksAccount.nickname ?? "已登录" : kuaishouEnabled ? "还没登录" : "没装", onPress: () => kuaishouEnabled ? openAccounts("kuaishou", !ksAccount?.loggedIn) : openPreferences("platforms") },
              { key: "heybox", label: "小黑盒", on: heyboxEnabled, note: heyboxEnabled ? "已添加" : "没装", onPress: () => heyboxEnabled ? openAccounts("heybox") : openPreferences("platforms") },
            ],
            version: `v${appUpdate?.currentVersion ?? RELEASE_NOTES[0]?.version ?? ""}`,
          }}
          busy={collectorBusy}
          chatConversations={displaySnapshot?.chatConversations ?? NO_CHAT_CONVERSATIONS}
          chatMessages={displaySnapshot?.chatMessages ?? NO_CHAT_MESSAGES}
          chatBusy={chatControlBusy}
          chatConnected={collectorToken !== null}
          onToggleChatReception={() => {
            if (!collectorToken) { openSettings(); return; }
            chatStartupRef.current.cancel();
            chatAutomaticRequestRef.current.clear();
            void (isChatReceiving(collectorStatus)
              ? endChatObservation(collectorUrl, collectorToken)
              : beginChatObservation(collectorUrl, collectorToken));
          }}
          onDeleteConversation={collectorToken && displaySnapshot?.source === "collector" ? deleteConversation : undefined}
          onCollectChatHistory={() => {
            if (!collectorToken) { openSettings(); return; }
            void collectChatHistory(collectorUrl, collectorToken);
          }}
          onChangeView={changeDashboardView}
          onDownloadRecord={downloadRecord}
          onBatchDownloadActiveChange={setBatchDownloadActive}
          onLoadVideo={loadRecordVideo}
          commentsConnection={workspaceConnection}
          onOpenRecord={openRecord}
          onOpenSettings={openSettings}
          onReplayStory={replayStory}
          onSync={() => {
            if (!collectorToken) { openSettings(); return; }
            // 「全部」页的刷新：抖音照常增量读取；确认开始读了，读完那次重算时别的平台的数据也重取，合一次、写一次
            const onAll = dashboardView === "reportAll";
            confirmIncrementalSync(onAll ? () => { allRefreshRef.current = true; } : undefined);
          }}
          allBoard={storySrc ? null : <AllBoardFrame empty={!allFresh?.all || allFresh.all.empty} pending={!allFresh} failed={Boolean(allFresh && !allFresh.all)} privacy={privacy}
            again={allBoardSeenRef.current} onOpenCanvas={() => void openAllCanvas()} />}
          multiPlatformConnected={multiPlatformConnected}
          onOpenAllCanvas={() => void openAllCanvas()}
          allCanvasReady={Boolean(allTotals?.all && !allTotals.all.empty)}
          onTogglePrivacy={() => setPrivacy((value) => !value)}
          privacy={privacy}
          records={workspaceRecords}
          liveRecords={recordsFrozen && displaySnapshot?.source === "collector" ? liveRecords : null}
          downloadStates={downloadStates}
          report={personalSummary}
          sourceLabel={sourceLabel}
          status={collectorStatus}
          updatedAt={displaySnapshot?.updatedAt ?? null}
        />
      ) : (
        <ContentWorkspace
          activeView={activeView === "chat" ? "chat" : activeView === "highlights" ? "highlights" : "summary"}
          busy={collectorBusy}
          onOpenDashboard={openDashboard}
          onChangeView={(view) => {
            if (view === "summary" || view === "highlights" || view === "chat") {
              setActiveView(view);
              return;
            }
            setActiveView("summary");
          }}
          onOpenRecord={openRecord}
          onOpenSettings={openSettings}
          onReplayStory={replayStory}
          onSync={() => collectorToken ? confirmIncrementalSync() : setActiveView("sources")}
          onTogglePrivacy={() => setPrivacy((value) => !value)}
          privacy={privacy}
          records={workspaceRecords}
          chatMessages={displaySnapshot?.chatMessages ?? NO_CHAT_MESSAGES}
          chatConversations={displaySnapshot?.chatConversations ?? NO_CHAT_CONVERSATIONS}
          report={personalSummary}
          sourceLabel={sourceLabel}
          status={collectorStatus}
          updatedAt={displaySnapshot?.updatedAt ?? null}
        />
      )}
      {storySrc && storyMode ? <StoryFrame src={storySrc} title={storyLook?.title} background={storyLook?.background} /> : null}
      <SettingsDialog
        visible={preferences !== null}
        section={preferences ?? undefined}
        onClose={() => setPreferences(null)}
        appStyle={appStyle}
        onChangeAppStyle={(style) => {
          setAppStyle(style);
          saveAppStyle(style);
        }}
        appPalette={appPalette}
        onChangeAppPalette={(palette) => {
          setAppPalette(palette);
          saveAppPalette(palette);
        }}
        storyStyle={storyStyle}
        onChangeStoryStyle={(style) => {
          setStoryStyle(style);
          saveStoryStyle(style);
        }}
        autoSyncEnabled={autoSyncEnabled}
        onToggleAutoSync={toggleAutoSync}
        privacy={privacy}
        onTogglePrivacy={() => setPrivacy((value) => !value)}
        collector={workspaceConnection}
        onPlatformsChanged={refreshDirectory}
        onConnectCollector={() => void connectCollector({ automaticPairing: true, revealSources: false })}
        connected={collectorToken !== null}
        switchingAccount={switchingAccount}
        onExportData={exportCurrentData}
        canClear={workspaceRecords.watch_history.length + workspaceRecords.liked_videos.length + workspaceRecords.favorite_videos.length > 0 && !collectorBusy}
        onClearCache={clearCurrentRecords}
        appUpdate={appUpdate}
        installBlocked={collectorBusy}
        onCheckAppUpdate={checkForAppUpdates}
        onDownloadAppUpdate={downloadAppUpdate}
        onInstallAppUpdate={installAppUpdate}
        collectorStatus={collectorStatus}
        collectorError={collectorError}
        feedbackUrl={siteNotices?.feedbackUrl ?? null}
        browserConnection={browserConnection}
        assistantInstalled={assistantInstalled}
        onToggleAssistant={toggleAssistant}
        assistantFabShown={assistantFab}
        onToggleAssistantFab={toggleAssistantFab}
        feedShown={feedShown}
        onToggleFeed={toggleFeed}
      />
      {/* 不在对话页时：右下角 AI 圆钮 + 浮动对话面板；外部 AI（MCP）等发起的待确认动作也浮在这里 */}
      {onAssistantPage ? null
        : <AssistantDock open={assistantPanel} button={assistantInstalled} fab={assistantFab} onToggle={toggleAssistantPanel}
          connection={collectorToken ? { baseUrl: collectorUrl, token: collectorToken } : null} view={assistantView}
          onOpenSettings={() => openPreferences("ai")} onOpenLink={(url) => void openRecord(url)} onSaveDownload={saveAssistantDownload} />}
      {exportSnapshot ? <DataExportDialog snapshot={exportSnapshot} onClose={closeDataExport} onExport={exportSelectedData} progress={exportProgress}
        readComments={!privacy && collectorToken ? () => collectorMyComments(collectorUrl, collectorToken, exportAccountRef.current) : undefined} /> : null}
      {exportToast ? <View pointerEvents="none" style={styles.toastLayer}>
        <Text accessibilityLiveRegion="polite" role="status" style={styles.toast}>{exportToast}</Text>
      </View> : null}
      {Platform.OS === "web" ? <DownloadTray
        items={Object.entries(downloadNotes).map(([id, note]) => ({
          id, title: privacy ? "内容标题已隐藏" : note.title, state: note.cancelled ? "cancelled" as const : downloadStates[id] ?? "queued",
          bytes: downloadJobs[id]?.bytes, totalBytes: downloadJobs[id]?.totalBytes, error: note.error, feedback: note.feedback,
        }))}
        onCancel={cancelDownload}
        onDismiss={(id) => setDownloadNotes(({ [id]: _closed, ...rest }) => rest)} /> : null}
      {downloadChoice ? <SingleDownloadDialog title={privacy ? undefined : downloadChoice.record.title} onClose={() => setDownloadChoice(null)}
        onDownload={options => {
          setDownloadChoice(null);
          void downloadRecord(downloadChoice.record, downloadChoice.keepExplore, options);
        }} /> : null}
    </SafeAreaView>
  );
}

export default function App() {
  const playback = useRef<AssistantVideo | null>(null);
  return (
    <SafeAreaProvider>
      <PlaybackContext.Provider value={playback}>
        <LocalChatReportProvider><AppContent /></LocalChatReportProvider>
        <FeedbackHost />
      </PlaybackContext.Provider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: workspaceColors.canvas },
  toastLayer: { position: "absolute", left: 16, right: 16, bottom: 32, alignItems: "center" },
  toast: { maxWidth: 420, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: "rgba(0,0,0,0.8)", color: "#fff", fontSize: 13, textAlign: "center" },
});
