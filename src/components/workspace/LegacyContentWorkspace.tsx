import React, { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  ImageBackground,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text as RNText,
  TextInput,
  type CellRendererProps,
  type TextProps,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import {
  ArrowUpRight,
  Bookmark,
  ChartColumn,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderInput,
  FolderMinus,
  FolderPlus,
  Funnel,
  Heart,
  History,
  LibraryBig,
  LayoutDashboard,
  MessageCircle,
  Clapperboard,
  MessageSquareText,
  Music2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  Radio,
  RefreshCw,
  Search,
  Plug,
  Settings,
  Settings2,
  Shuffle,
  Sparkles,
  Bot,
  BookOpenText,
  Star,
  Trash2,
  Unlink,
  TvMinimalPlay,
  ChevronsUpDown,
  ChevronDown,
  UserRound,
  UsersRound,
  HardDriveDownload,
} from "lucide-react-native";

import type {
  AnnualContentRef,
  AnnualHighlightsData,
  AnnualReport,
} from "../../domain/annualReport";
import type { LivingChapter, LivingReport } from "../../domain/livingReport";
import { countChatMessages, type ChatConversationSummary, type ChatMessage } from "../../domain/chatRecords";
import type {
  PersonalRecordCollection,
  PersonalRecordType,
  PersonalVideoRecord,
} from "../../domain/personalRecords";
import { collectorFeedFilteredVideos, collectorMyComments, type CollectorStatus, type MyComment } from "../../services/localCollector";
import type { ExploreConnection } from "../../services/explorer";
import { DEFAULT_APP_STYLE, DEFAULT_STORY_STYLE, resolveStoryStyle, type AppStyle, type StoryStyle, type UserIdentity } from "../../services/appStyle";
import Svg, { Circle } from "react-native-svg";
import { ChatWorkspace } from "./ChatWorkspace";
import type { StudioHandoff } from "../../services/chatStudioBridge";

export type StudioIncoming = StudioHandoff & { key: number };
import { CommentChatContext, type CommentRecipient } from "./CommentChatAvatar";
import { chatUid } from "../../../collector/chatRecipient.mjs";
import { MyCommentsView } from "./MyCommentsView";
import { RecordVideoPlayer, type RecordVideoLoader } from "./RecordVideoPlayer";
import { VideoAnalysisBatchDialog, VideoAnalysisDialog } from "./VideoAnalysisPanel";
import { videoAnalysisBatch } from "../../services/videoAnalysis";
import { MediaBundleDialog } from "./MediaBundleDialog";
import { MAX_BUNDLE_ITEMS, mediaBundleSelectionKey } from "../../services/clientBundle";
import { LiveRoomPlayer, type LiveTarget } from "./LiveRoomPlayer";
import { liveRoomIdFrom, readFollowingLive, type LiveFollowing } from "../../services/liveRoom";
import { RecordChecksDialog, REMOVED, REMOVED_LABEL, useRecordChecks, type CheckedType } from "./RecordChecks";
import { BACKED_UP, OriginalBackupDialog, useOriginalBackup } from "./OriginalBackup";
import { REPEATED, repeatedWorks, workKey } from "../../services/recordDuplicates";
import { analysisVideoIdOf, shuffleVideoFeed, waitForCollector } from "../../services/videoFeed";
import { useRecordCover } from "../../services/recordCovers";
import { BatchVideoDownloadDialog } from "./BatchVideoDownloadDialog";
import { uniqueDownloadVideos, videoDownloadKey } from "../../services/batchVideoDownload";
import { BatchDownloadRangePicker } from "./BatchDownloadRangePicker";
import { earliestRecordDate, searchRecords } from "../../services/recordSearch";
import {
  ALL_FOLDERS,
  DOUYIN_FOLDER_NAME_MAX,
  FOLDERS_MAX,
  UNFILED,
  addFolder,
  countByFolder,
  filterByFolder,
  folderKey,
  folderNameProblem,
  moveToFolder,
  newFolderId,
  readRecordFolders,
  removeFolder,
  renameFolder,
  saveRecordFolders,
  type RecordFolder,
  type RecordFolderList,
  type RecordFolders,
} from "../../services/recordFolders";
import { useContextMenu, type MenuEntry } from "./ContextMenu";
import type { SettingsSection } from "./SettingsDialog";
import { credentialsExpired, desktopLoginNeeded } from "./setupModel";
import { canExportDesktopMediaBundle, isDesktopApp } from "../../desktopRuntime";
import { BadgeWall } from "./AchievementShelf";
import { noteAchievementWorks, countAchievement, unlockAchievement } from "./achievements";
import { ReportDashboard } from "./ReportDashboard";
import { buildReportModel } from "./ReportWorkspace";
import { alpha, workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";
import { ease, fx, useCountUp, useDraw, useInView, ws } from "./motion";
import { GallerySearch } from "./ContentWorkspaceControls";
import { ConsumerShell, hasSearchInput } from "./ConsumerShell";
import { HomePage, IdentityPicker, MePage, SearchPage, type MePageProps } from "./ConsumerPages";
import { contextMenuProps, type MenuPoint } from "./recordMenu";
import { FlipRail, FlipTile, FLIP_GAP, FLIP_RAIL_WIDTH, type FlipRailHandle } from "./CoverFlip";
import { flipColumns, flipSections, flipTopIndex } from "../../services/coverFlip";
import { MediaTileContent, LibraryLayoutSwitch, libraryColumns, formatCompactNumber, formatDuration, formatShortDate, fallbackColor } from "./LibraryMediaTile";

import {
  BILIBILI_SIDES, KUAISHOU_SIDES, LIBRARY_VIEWS, isBilibiliSpace, isKuaishouSpace, isLibraryView, isReportSide, isReportView, reportChipViews, sideOf,
  type BilibiliView, type KuaishouView, type SideKey, type WorkspaceViewKey,
} from "./workspaceViews";

export { isBilibiliSpace, isDouyinSpace, isKuaishouSpace, type WorkspaceViewKey } from "./workspaceViews";

export interface ContentWorkspaceProps {
  /** 账号与采集：嵌在外壳里的一页，自带顶栏；入口在侧栏底部的账号菜单 */
  sources?: React.ReactNode;
  /** 刷视频：进工作台默认就是这一页 */
  feed?: React.ReactNode;
  explore?: React.ReactNode;
  creator?: React.ReactNode;
  /** AI 助手是可选功能：没装就不传，侧栏也不出这一项 */
  assistant?: React.ReactNode;
  /** 信息演绎台（聊天下面的页签）：仿抖音私信画面的编辑器；参数是聊天页带过来的会话 */
  studio?: (incoming: StudioIncoming | null) => React.ReactNode;
  /** 知识库：视频解析的结果都收在这里 */
  knowledge?: React.ReactNode;
  bilibiliViews?: Record<BilibiliView, React.ReactNode>;
  bilibiliAccount?: { nickname?: string | null; loggedIn: boolean };
  /** 小黑盒：采集器支持才传，没传就不出这个页签 */
  heybox?: React.ReactNode;
  kuaishouViews?: Record<KuaishouView, React.ReactNode>;
  kuaishouAccount?: { nickname?: string | null; loggedIn: boolean };
  catalog?: React.ReactNode;
  /** 各平台推荐混在一起刷；没传就不出「全部」 */
  allFeed?: React.ReactNode;
  topics?: React.ReactNode;
  platformSwitcher?: React.ReactNode;
  douyinKnowledge?: React.ReactNode;
  foldersRevision?: string | null;
  activeView: WorkspaceViewKey;
  records: PersonalRecordCollection;
  /** 读取中这一轮新读到、还不在 records 里的记录：只进列表和侧栏计数，报告等读完拿到整份再算 */
  liveRecords?: PersonalRecordCollection | null;
  chatMessages?: ChatMessage[];
  chatConversations?: ChatConversationSummary[];
  chatConnected?: boolean;
  onToggleChatReception?: () => void;
  onCollectChatHistory?: () => void;
  onDeleteConversation?: (id: string, name: string) => void;
  report: AnnualReport | LivingReport | null;
  sourceLabel: string;
  updatedAt: string | null;
  busy: boolean;
  chatBusy: boolean;
  status: CollectorStatus | null;
  onChangeView: (view: WorkspaceViewKey) => void;
  onOpenRecord: (url: string) => Promise<void>;
  /** keepExplore：从播放器里下载时别关探索会话，评论面板还在用 */
  onDownloadRecord?: (record: PersonalVideoRecord, keepExplore?: boolean) => Promise<void>;
  onBatchDownloadActiveChange?: (active: boolean) => void;
  onLoadVideo?: RecordVideoLoader;
  commentsConnection?: ExploreConnection | null;
  downloadStates?: Record<string, RecordDownloadState>;
  onOpenSettings: () => void;
  onReplayStory: () => void;
  onSync: () => void;
  onTogglePrivacy: () => void;
  privacy: boolean;
  /** 整体风格：文案跟着走，配色本身由 workspaceTheme 的 CSS 变量切换 */
  appStyle?: AppStyle;
  /** 极简风格打开报告时借用的那套故事页（决定「重看」按钮叫什么） */
  storyStyle?: StoryStyle;
  /** 打开设置面板（可指定页签）；不传账号菜单里就没有「设置」「切换账号」 */
  onOpenPreferences?: (section?: SettingsSection) => void;
  /** 报告 › 多平台总览看板（App 传节点，多平台年度报告盖着时传 null） */
  allBoard?: React.ReactNode;
  /** 首页年度卡是否展示「多平台总览」按钮：仅已接入多个平台的用户展示 */
  multiPlatformConnected?: boolean;
  /** 报告 › 多平台总览看板顶栏的「打开多平台年度报告」；allCanvasReady 为假（还没有可合计的记录）时置灰 */
  onOpenAllCanvas?: () => void;
  allCanvasReady?: boolean;
  /** 极简风格的新外壳（顶栏 + 首页 / 我 / 搜索）要的东西；不传就还是侧栏 */
  consumer?: ConsumerOptions;
}

export interface ConsumerOptions {
  identity: UserIdentity[] | null;
  searchConnection: ExploreConnection | null;
  onChangeIdentity: (identity: UserIdentity[]) => void;
  feedShown: boolean;
  autoSync: boolean;
  onToggleAutoSync: () => void;
  onOpenAssistant: () => void;
  onImport: () => void;
  /** 去抖音搜：切到探索页并带上词 */
  onSearchDouyin: (query: string) => void;
  platforms: MePageProps["platforms"];
  version: string;
}

export type RecordDownloadState = "idle" | "queued" | "running" | "complete" | "failed";

type IconComponent = React.ComponentType<{
  color?: string;
  size?: number;
  strokeWidth?: number;
  fill?: string;
}>;

type NavItem<Id extends string = SideKey> = { id: Id; label: string; icon: IconComponent; accent: string };

const navItems: NavItem<Exclude<SideKey, "library" | "report" | "reportAll">>[] = [
  { id: "catalog", label: "内容库", icon: LibraryBig, accent: color.cyan },
  { id: "topics", label: "专题", icon: Folder, accent: color.amber },
  { id: "douyinKnowledge", label: "视频解析库", icon: BookOpenText, accent: color.amber },
  { id: "feed", label: "刷视频", icon: TvMinimalPlay, accent: color.accent },
  { id: "explore", label: "探索", icon: Search, accent: color.cyan },
  { id: "creator", label: "创作者中心", icon: ChartColumn, accent: color.accent },
  { id: "assistant", label: "AI 助手", icon: Bot, accent: color.accent },
  { id: "knowledge", label: "知识库", icon: BookOpenText, accent: color.amber },
  { id: "watch_history", label: "观看历史", icon: History, accent: color.cyan },
  { id: "live", label: "直播", icon: Radio, accent: color.cyan },
  { id: "liked_videos", label: "喜欢", icon: Heart, accent: color.accent },
  { id: "favorite_videos", label: "收藏", icon: Bookmark, accent: color.amber },
  { id: "feed_filtered", label: "推荐流挡掉的", icon: Funnel, accent: color.green },
  { id: "comments", label: "我的评论", icon: MessageSquareText, accent: color.amber },
  { id: "chat", label: "聊天", icon: MessageCircle, accent: color.cyan },
  { id: "studio", label: "演绎台", icon: Clapperboard, accent: color.cyan },
  { id: "summary", label: "持续报告", icon: LayoutDashboard, accent: color.green },
  { id: "highlights", label: "变化线索", icon: Star, accent: color.cyan },
];


const libraryItems = navItems.filter((item) => isLibraryView(item.id));
const reportItems = navItems.filter((item) => isReportView(item.id));
// 演绎台是聊天的附属功能：侧栏只有「聊天」，进去后页顶两个页签
const chatItems = navItems.filter((item) => item.id === "chat" || item.id === "studio");
// 刷视频、探索、创作者中心和 AI 助手是工具页：不显示条数、隐私和重新读取
const toolView = (view: WorkspaceViewKey | SideKey) => ["catalog", "topics", "douyinKnowledge", "feed", "explore", "creator", "assistant", "knowledge", "studio"].includes(view);
// 「报告」这一项也不挂条数：条数在它的页签上
const showsCount = (view: SideKey) => !toolView(view) && view !== "report" && view !== "sources";
const sideItem = (id: SideKey) => navItems.find((item) => item.id === id)!;
// 侧栏只按「来这儿做什么」分三组：发现（看新的）/ 我的（自己留下的）/ 洞察（从记录里看出什么）。
// 侧栏按功能分组，抖音、B 站和快手在页顶切换。
// 侧栏的「报告」：不在 navItems 里（它下面是持续报告、变化线索两个页签，和多平台的「全部」）
const REPORT_SIDE: NavItem<SideKey> = { id: "report", label: "报告", icon: LayoutDashboard, accent: color.green };
const sideGroups: ReadonlyArray<{ label: string; items: NavItem<SideKey>[] }> = [
  { label: "发现", items: [sideItem("feed"), sideItem("explore")] },
  { label: "我的", items: [sideItem("catalog"), sideItem("topics"), sideItem("chat"), sideItem("knowledge")] },
  { label: "洞察", items: [REPORT_SIDE, sideItem("creator"), sideItem("assistant")] },
];

const webPointer = Platform.OS === "web" ? ({ cursor: "pointer" } as object) : null;

const NO_RECORDS: PersonalVideoRecord[] = [];
// 直播记录存在观看历史里（mediaType live），侧栏单独一栏，观看历史只列视频，免得一条出现两次
const splitLive = (list: PersonalVideoRecord[]) => [
  list.filter((record) => record.mediaType !== "live"),
  list.filter((record) => record.mediaType === "live"),
] as const;

// 侧栏收放是同一套版式在变窄：宽度做过渡，展开态的文字原地淡出并被侧栏裁掉，不换一套窄版面。
const COLLAPSE_MS = 380;
const collapseWidth = ease("width", COLLAPSE_MS);
const collapseCopy = ease("opacity", 220);

// ponytail: 包一层给全页默认正文字体，比给上百条 style 逐个加 fontFamily 省
const bodyType = { fontFamily: font.body } as const;
function Text({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={[bodyType, style]} />;
}

export function ContentWorkspace({
  sources,
  feed,
  explore,
  creator,
  assistant,
  knowledge,
  bilibiliViews, bilibiliAccount, kuaishouViews, kuaishouAccount, heybox, allFeed, catalog, topics, platformSwitcher, douyinKnowledge, studio,
  activeView,
  records,
  liveRecords = null,
  chatMessages = [],
  chatConversations = [],
  chatConnected = false,
  onToggleChatReception,
  onCollectChatHistory,
  onDeleteConversation,
  report,
  sourceLabel,
  updatedAt,
  busy,
  chatBusy,
  status,
  onChangeView,
  onOpenRecord,
  onDownloadRecord,
  onBatchDownloadActiveChange,
  onLoadVideo,
  commentsConnection,
  foldersRevision,
  downloadStates = {},
  onOpenSettings,
  onReplayStory,
  onSync,
  onTogglePrivacy,
  privacy,
  appStyle = DEFAULT_APP_STYLE,
  storyStyle = DEFAULT_STORY_STYLE,
  onOpenPreferences,
  allBoard,
  multiPlatformConnected = false,
  onOpenAllCanvas,
  allCanvasReady = false,
  consumer,
}: ContentWorkspaceProps) {
  const { width, height } = useWindowDimensions();
  const mobile = width < 720;
  const story = resolveStoryStyle(appStyle, storyStyle);
  const replayLabel = story === "poster" ? "重看抖音年度海报" : "重读抖音内容年志";
  // reportView 只认抖音的两页报告（页签、重读年志、更新提示跟它走）；reportSide 还算上多平台的「全部」，只管侧栏
  const reportView = isReportView(activeView);
  const reportSide = isReportSide(activeView);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // 报告首次打开时自动收起；用户仍可用左上角按钮临时展开。
  const [reportAutoCollapsed, setReportAutoCollapsed] = useState(reportSide);
  const previousReportViewRef = useRef(reportSide);
  const responsiveSidebar = width >= 720 && width < 1080;
  const compactSidebar = width >= 720 && (responsiveSidebar || (reportSide ? reportAutoCollapsed : sidebarCollapsed));
  const sidebarWidth = mobile ? 0 : compactSidebar ? 82 : 224;
  // root 的桌面内边距与 stage 边框会占掉 36px，使用同一个主区宽度供各内容页计算。
  const mainWidth = Math.max(0, width - (mobile ? 0 : 36) - sidebarWidth);
  const sideKey = sideOf(activeView);
  const biliActive = isBilibiliSpace(activeView);
  const ksActive = isKuaishouSpace(activeView);
  const platformActive = biliActive || ksActive;
  const extraPage = activeView === "heybox" || activeView === "allFeed";
  const currentNav: NavItem<SideKey> = activeView === "reportAll" ? REPORT_SIDE : navItems.find((item) => item.id === (platformActive || extraPage ? sideKey : activeView)) ?? navItems[0]!;
  const activeTool = platformActive || extraPage || toolView(activeView);
  // 页面标题跟侧栏项走，内容库和报告的页签用页签名。
  const titleNav = isLibraryView(activeView) || reportView ? currentNav : navItems.find((item) => item.id === sideKey) ?? currentNav;
  // 刷视频和 AI 助手都能在设置里隐藏，没传就不进侧栏（feed 传 null 是年志盖着时先不挂播放器，侧栏照常有它）
  const groups = sideGroups.map((group) => ({ ...group, items: group.items.filter((item) => (item.id !== "assistant" || assistant) && (item.id !== "feed" || feed !== undefined)) }));
  const sides = groups.flatMap((group) => group.items);
  // 点侧栏某项回到它下面上次看的那一页（内容库切到的平台、报告的页签……）；内容库的「抖音」回到上次的记录页签
  const lastViewBySide = useRef<Partial<Record<SideKey, WorkspaceViewKey>>>({});
  if (activeView !== "search") lastViewBySide.current[sideKey] = activeView;
  const lastLibraryView = useRef<WorkspaceViewKey>(isLibraryView(activeView) ? activeView : "watch_history");
  if (isLibraryView(activeView)) lastLibraryView.current = activeView;
  // 报告页的「抖音」回到上次看的那页抖音报告
  const lastReportView = useRef<WorkspaceViewKey>(reportView ? activeView : "summary");
  if (reportView) lastReportView.current = activeView;
  const [reportUpdateNotice, setReportUpdateNotice] = useState(false);
  // 侧栏当前项的指示条：一根，随选中项滑动（各按钮 onLayout 报自己的 y）
  const [navTops, setNavTops] = useState<Record<string, number>>({});
  // 侧栏导航段：放得下时不设 overflow（年志选中项的外发光照旧溢出、像素同以前），放不下才变成滚动容器
  const sidebarBodyRef = useRef<View>(null);
  const [sidebarOverflow, setSidebarOverflow] = useState(false);
  const measureSidebar = () => {
    const body = sidebarBodyRef.current as unknown as HTMLElement | null;
    if (body && typeof body.scrollHeight === "number") setSidebarOverflow(body.scrollHeight > body.clientHeight + 1);
  };
  // 滚动时当前项被裁掉就把它滚进来（往下多滚半格，让下一项露个头）
  useEffect(() => {
    if (Platform.OS !== "web" || !sidebarOverflow) return;
    const body = sidebarBodyRef.current as unknown as HTMLElement | null;
    const item = body?.querySelector<HTMLElement>(`[data-testid="workspace-nav-${sideKey}"]`);
    if (!body || !item) return;
    const frame = body.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    if (rect.top < frame.top) body.scrollTop += rect.top - frame.top;
    else if (rect.bottom > frame.bottom) body.scrollTop += rect.bottom - frame.bottom + 24;
  }, [sideKey, sidebarOverflow, height]);
  const reportNavTop = (id: string, y: number) => setNavTops((current) => (current[id] === y ? current : { ...current, [id]: y }));
  const seenUpdatedAtRef = useRef<string | null>(updatedAt);
  const totalRecords = records.watch_history.length + records.liked_videos.length + records.favorite_videos.length;
  const livingReport = report && isLivingReport(report) ? report : null;
  // 读聊天历史时每存一批就换一份聊天，报告模型一次要算两百毫秒，滚动跟着一顿一顿：读完再一次算齐，聊天页照常实时显示。
  // 记录换了（移除导入文件、切换账号）就是换了数据来源，聊天得跟着换，不能拿上一份的聊天配新的记录
  const reportChatsRef = useRef({ records, chatMessages, chatConversations });
  if (!status?.chat.progress || reportChatsRef.current.records !== records) reportChatsRef.current = { records, chatMessages, chatConversations };
  const reportChats = reportChatsRef.current;
  const model = useMemo(
    () => buildReportModel(records, reportChats.chatMessages, report, reportChats.chatConversations),
    [reportChats.chatConversations, reportChats.chatMessages, records, report],
  );
  const [watchedVideos, watchedLives] = useMemo(() => splitLive(records.watch_history), [records.watch_history]);
  const [incomingVideos, incomingLives] = useMemo(() => splitLive(liveRecords?.watch_history ?? NO_RECORDS), [liveRecords?.watch_history]);
  const folders = useRecordFolders(commentsConnection, status?.account?.id, foldersRevision);
  const feedVideos = useFeedFilteredVideos(commentsConnection, activeView === "feed_filtered");
  const myComments = useMyComments(commentsConnection, status?.account?.id, status?.state, activeView === "comments");
  const counts: Record<SideKey, number> = {
    catalog: 0, topics: 0, douyinKnowledge: 0, studio: 0,
    sources: 0,
    feed: 0,
    explore: 0,
    creator: 0,
    assistant: 0,
    knowledge: 0,
    watch_history: watchedVideos.length + incomingVideos.length,
    live: watchedLives.length + incomingLives.length,
    liked_videos: records.liked_videos.length + (liveRecords?.liked_videos.length ?? 0),
    favorite_videos: records.favorite_videos.length + (liveRecords?.favorite_videos.length ?? 0),
    feed_filtered: feedVideos.length,
    comments: myComments.length,
    library: 0,
    report: 0,
    reportAll: 0,
    chat: countChatMessages(chatMessages, chatConversations),
    summary: model.unique || totalRecords,
    highlights: livingReport
      ? livingReport.chapters.filter((chapter) => chapter.status === "ok").length
      : report && !isLivingReport(report)
        ? Object.values(report.highlights.data as AnnualHighlightsData).filter(Boolean).length
        : 0,
  };
  counts.library = LIBRARY_VIEWS.reduce((sum, view) => sum + counts[view], 0);
  useEffect(() => {
    if (updatedAt && seenUpdatedAtRef.current && updatedAt !== seenUpdatedAtRef.current) setReportUpdateNotice(true);
    seenUpdatedAtRef.current = updatedAt;
  }, [updatedAt]);

  // 外部切换（例如从故事页进入大屏）也要在首帧前进入自动收起状态，避免先闪出展开侧栏。
  useLayoutEffect(() => {
    if (reportSide && !previousReportViewRef.current) setReportAutoCollapsed(true);
    previousReportViewRef.current = reportSide;
  }, [reportSide]);

  const shownCount = useCountUp(platformActive || extraPage || !(activeView in counts) ? 0 : counts[activeView as SideKey]);
  const [ringRef, ringDrawn] = useDraw<View>();

  const changeView = (nextView: WorkspaceViewKey) => {
    if (isReportSide(nextView) && !reportSide) setReportAutoCollapsed(true);
    onChangeView(nextView);
  };
  const openSide = (side: SideKey) => {
    const previous = lastViewBySide.current[side];
    if (previous && (!isBilibiliSpace(previous) || bilibiliViews) && (!isKuaishouSpace(previous) || kuaishouViews) && (previous !== "allFeed" || allFeed !== undefined) && (previous !== "heybox" || heybox)) changeView(previous);
    else changeView(side === "feed" && allFeed !== undefined ? "allFeed" : side === "report" ? "summary" : side === "library" ? "watch_history" : side);
  };

  // 平台在页面顶上切换。尚未实现的入口置灰。
  type Chip = { key: string; label: string; on: boolean; go?: () => void };
  const chip = (key: string, label: string, view: WorkspaceViewKey | null, on = view === activeView): Chip =>
    ({ key, label, on, go: view ? () => changeView(view) : undefined });
  const biliSection = (Object.keys(BILIBILI_SIDES) as BilibiliView[]).find(view => BILIBILI_SIDES[view] === sideKey);
  const biliChip = chip("bilibili", "B站", bilibiliViews ? biliSection ?? null : null);
  const ksSection = (Object.keys(KUAISHOU_SIDES) as KuaishouView[]).find(view => KUAISHOU_SIDES[view] === sideKey);
  const ksChip = chip("kuaishou", "快手", kuaishouViews ? ksSection ?? null : null);
  const optionalChips = [...(bilibiliViews ? [biliChip] : []), ...(kuaishouViews ? [ksChip] : [])];
  const chips: Chip[] | null =
    sideKey === "catalog" ? [chip("all", "全部", "catalog"), chip("douyin", "抖音", lastLibraryView.current, isLibraryView(activeView)), ...optionalChips, ...(heybox ? [chip("heybox", "小黑盒", "heybox")] : [])]
      : sideKey === "feed" || sideKey === "explore" || sideKey === "chat" || sideKey === "creator"
        ? [...(sideKey === "feed" && allFeed !== undefined ? [chip("all", "全部", "allFeed")] : []),
          chip("douyin", "抖音", sideKey === "feed" && feed === undefined ? null : sideKey, sideKey === "chat" ? activeView === "chat" || activeView === "studio" : undefined), ...optionalChips]
        : sideKey === "report" ? [...reportChipViews(activeView, lastReportView.current, Platform.OS === "web").map((item) => chip(item.key, item.label, item.view, item.on)), ...optionalChips]
          : sideKey === "knowledge" ? [chip("all", "内容库问答", "knowledge"), chip("notes", "视频解析笔记", douyinKnowledge ? "douyinKnowledge" : null)] : null;
  const chipsRow = chips && activeView !== "search" ? (
    <View {...ws("w-libtabs")} accessibilityRole="tablist" style={[styles.libraryTabs, mobile && styles.libraryTabsMobile]} testID="platform-chips">
      {chips.map((item) => (
        <Pressable
          key={item.key}
          accessibilityLabel={!item.go ? `${item.label}：当前不可用` : item.label}
          accessibilityRole="tab"
          accessibilityState={{ selected: item.on, disabled: !item.go }}
          aria-selected={item.on}
          disabled={!item.go}
          {...fx({ hover: "tint", ws: item.on ? "c-filter on" : "c-filter" })}
          onPress={item.go}
          style={({ pressed }) => [styles.libraryTab, item.on && { backgroundColor: alpha(color.cyan, 0.13) }, !item.go && styles.buttonDisabled, pressed && styles.buttonPressed, item.go ? webPointer : null]}
          testID={`platform-${sideKey}-${item.key}`}
        >
          <Text numberOfLines={1} style={[styles.libraryTabText, item.on && styles.libraryTabTextOn]}>{item.label}</Text>
        </Pressable>
      ))}
    </View>
  ) : null;

  // 侧栏最下面一行：当前账号 + 连接状态，点开是全局菜单（读取、账号与采集、设置）
  const account = status?.account ?? null;
  const selfUid = chatUid(account?.uid);
  const [commentChat, setCommentChat] = useState<(CommentRecipient & { id: string; selfUid: string }) | null>(null);
  useEffect(() => {
    if (activeView !== "chat" || commentChat?.selfUid !== selfUid) setCommentChat(null);
  }, [activeView, selfUid, commentChat]);
  // 聊天页「演绎台」：把会话交给演绎台再切过去（key 每次不同，同一会话再点也会重新带入）
  const [studioIncoming, setStudioIncoming] = useState<StudioIncoming | null>(null);
  const openStudio = (handoff: StudioHandoff) => {
    setStudioIncoming({ ...handoff, key: Date.now() });
    changeView("studio");
  };
  const openCommentChat = (recipient: CommentRecipient) => {
    if (!selfUid) return;
    const direct = `0:1:${selfUid}:${recipient.uid}`;
    const reverse = `0:1:${recipient.uid}:${selfUid}`;
    const existing = chatConversations.find(row => row.kind !== "group" && (row.id === direct || row.id === reverse));
    const id = existing?.id ?? (BigInt(selfUid) <= BigInt(recipient.uid) ? direct : reverse);
    setCommentChat({ ...recipient, id, selfUid });
    onChangeView("chat");
  };
  const syncFailed = !platformActive && chatConnected && status?.state === "error";
  const nickname = biliActive ? bilibiliAccount?.nickname : ksActive ? kuaishouAccount?.nickname : account?.nickname;
  const accountTitle = (!privacy && nickname?.trim()) || (chatConnected ? biliActive ? "B 站账号" : ksActive ? "快手账号" : "抖音账号" : "未连接");
  // 桌面版采集器是自己连上的，「已连接」不等于登录了抖音：没登录或登录失效要在这一行说出来，和连接页的账号卡一致
  const loginExpired = credentialsExpired(chatConnected, status);
  const loginMissing = loginExpired || desktopLoginNeeded(isDesktopApp(), chatConnected, status);
  const accountNote = !chatConnected ? "点这里连接采集器"
    : biliActive ? (bilibiliAccount?.loggedIn ? "已登录 B 站" : "还没登录 B 站")
      : ksActive ? (kuaishouAccount?.loggedIn ? "已登录快手" : "还没登录快手")
        : loginMissing ? (loginExpired ? "登录失效了" : "还没登录抖音") : busy ? "正在读取…" : syncFailed ? "读取出错了" : updatedAt ? `${formatShortDate(updatedAt)} 更新` : "已连接";
  const accountPending = biliActive ? !bilibiliAccount?.loggedIn : ksActive ? !kuaishouAccount?.loggedIn : loginMissing || busy;
  const accountDot = !chatConnected ? color.textMuted : syncFailed ? color.danger : accountPending ? color.amber : color.green;
  const accountMenu = useContextMenu();
  const accountRef = useRef<View>(null);
  // 菜单开着时再点这一行：菜单在按下时已经自己关了，松手这一下不能又把它打开
  const accountMenuClosedAt = useRef(0);
  useEffect(() => {
    if (!accountMenu.isOpen) accountMenuClosedAt.current = Date.now();
  }, [accountMenu.isOpen]);
  const openAccountMenu = () => {
    const row = accountRef.current as unknown as HTMLElement | null;
    if (!row?.getBoundingClientRect) { onOpenSettings(); return; }
    if (Date.now() - accountMenuClosedAt.current < 400) return;
    const rect = row.getBoundingClientRect();
    const icon = (Icon: IconComponent) => <Icon color={color.textSecondary} size={14} strokeWidth={2} />;
    // 贴着这一行的上沿往上长（下面放不下，菜单自己会翻上去）
    accountMenu.open({ x: rect.left, y: rect.top - 6 }, [
      biliActive ? { id: "bili-library", label: "B 站同步与记录", icon: icon(RefreshCw), onSelect: () => changeView("bilibili") }
        : ksActive ? { id: "ks-library", label: "快手同步与记录", icon: icon(RefreshCw), onSelect: () => changeView("kuaishou") }
          : { id: "sync", label: busy ? "正在读取记录…" : "增量读取记录", icon: icon(RefreshCw), disabled: busy && "正在读取，读完再点", onSelect: onSync },
      { id: "sources", label: "账号与采集", icon: icon(UsersRound), onSelect: onOpenSettings },
      ...(onOpenPreferences ? [
        { id: "account-sep", separator: true as const },
        { id: "preferences", label: "设置", icon: icon(Settings), onSelect: () => onOpenPreferences() },
      ] : []),
    ]);
  };

  const toggleSidebar = () => {
    if (reportSide) {
      setReportAutoCollapsed((collapsed) => !collapsed);
      return;
    }
    setSidebarCollapsed((collapsed) => !collapsed);
  };

  // 极简：内容库和报告的页签直接放进顶栏，替掉和选中页签重复的标题，少一行横条
  const tabsInTop = appStyle === "minimal" && !mobile;
  const chatHub = studio && !platformActive && sideKey === "chat";
  const hubItems = isLibraryView(activeView) ? libraryItems : reportView ? reportItems : chatHub ? chatItems : null;
  const libraryTabs = hubItems ? (
    <View {...ws("w-libtabs")} accessibilityRole="tablist" style={[styles.libraryTabs, mobile && styles.libraryTabsMobile]}>
      {hubItems.map((item) => {
        const on = item.id === activeView;
        const Icon = item.icon;
        return (
          <Pressable
            key={item.id}
            accessibilityLabel={`${item.label}，${counts[item.id]} 条`}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            aria-selected={on}
            {...fx({ hover: "tint", ws: on ? "c-filter on" : "c-filter" })}
            onPress={() => changeView(item.id)}
            style={({ pressed }) => [styles.libraryTab, on && { backgroundColor: alpha(item.accent, 0.13) }, pressed && styles.buttonPressed, webPointer]}
            testID={`${reportView ? "report" : chatHub ? "chat" : "library"}-tab-${item.id}`}
          >
            <Icon color={on ? item.accent : color.textMuted} size={15} strokeWidth={on ? 2.4 : 2} />
            <Text numberOfLines={1} style={[styles.libraryTabText, on && styles.libraryTabTextOn]}>{item.label}</Text>
            {item.id === "studio" ? null : <Text {...ws("mono")} style={[styles.libraryTabCount, on && { color: item.accent }]}>{formatCompactNumber(counts[item.id])}</Text>}
          </Pressable>
        );
      })}
    </View>
  ) : null;

  // ---------- 极简的新外壳：首页 / 我 / 搜索 ----------
  const shellConsumer = appStyle === "minimal" && !mobile && Boolean(consumer);
  const [searchText, setSearchText] = useState("");
  const [quickPlay, setQuickPlay] = useState<{ record: PersonalVideoRecord; list: PersonalVideoRecord[]; startMs?: number } | null>(null);
  const owner = status?.account?.id ?? null;
  const searchConnection = consumer?.searchConnection ?? null;
  useEffect(() => { setQuickPlay(null); setSearchText(""); }, [owner, privacy, searchConnection]);
  const playRecord = (record: PersonalVideoRecord, list: PersonalVideoRecord[], startMs?: number) => {
    if (privacy) return;
    if (Platform.OS === "web" && onLoadVideo) setQuickPlay({ record, list, startMs });
    else if (record.url) void onOpenRecord(record.url);
  };
  const player = Platform.OS === "web" && quickPlay && !privacy && onLoadVideo ? (
    <RecordVideoPlayer record={quickPlay.record} records={quickPlay.list} initialTimeMs={quickPlay.startMs} onLoadVideo={onLoadVideo} commentsConnection={commentsConnection} accountId={owner}
      onOpenRecord={onOpenRecord} onClose={() => setQuickPlay(null)} onDownload={onDownloadRecord ? (record) => void onDownloadRecord(record, true) : undefined} downloadStates={downloadStates} />
  ) : null;
  const syncNote = loginMissing ? (loginExpired ? "登录失效了" : "还没登录抖音") : busy ? "正在同步…" : syncFailed ? "同步出错了"
    : updatedAt ? `${relativeTime(updatedAt)}同步过` : chatConnected ? "已连接" : "还没连接";
  const homePage = consumer && activeView === "home" ? (
    <HomePage allBoardEnabled={allBoard !== undefined && Platform.OS === "web" && multiPlatformConnected} busy={busy} chatConversations={reportChats.chatConversations} chatMessages={reportChats.chatMessages} connection={commentsConnection ?? null}
      identity={consumer.identity ?? []} model={model} name={accountTitle} onGo={changeView} onPlay={playRecord} onReplayStory={onReplayStory}
      onSync={onSync} owner={owner} privacy={privacy} records={records} replayLabel={replayLabel} selfId={status?.account?.uid?.trim() || null}
      syncNote={syncNote} updatedAt={updatedAt} />
  ) : null;
  const mePage = consumer && activeView === "me" ? (
    <MePage autoSync={consumer.autoSync} avatar={account?.avatar ?? null} dot={accountDot} identity={consumer.identity ?? ["viewer"]} name={accountTitle}
      note={accountNote} onChangeIdentity={consumer.onChangeIdentity} onOpenPreferences={(section) => onOpenPreferences?.(section)} onOpenSources={onOpenSettings}
      onToggleAutoSync={consumer.onToggleAutoSync} onTogglePrivacy={onTogglePrivacy} platforms={consumer.platforms} privacy={privacy} version={consumer.version} />
  ) : null;
  const searchPage = consumer && activeView === "search" ? (
    <SearchPage key={`${owner}:${Boolean(searchConnection)}`} searchConnection={searchConnection} pageWidth={shellConsumer ? width : mainWidth} showInput={!shellConsumer || !hasSearchInput(width)}
      chatConversations={chatConversations} chatMessages={chatMessages} connection={commentsConnection ?? null} onAskAi={consumer.onOpenAssistant}
      onOpenChat={() => changeView("chat")} onPlay={playRecord} onQuery={setSearchText} onSearchDouyin={consumer.onSearchDouyin} owner={owner}
      privacy={privacy} query={searchText} records={records} />
  ) : null;

  const pageContent = (
    <CommentChatContext.Provider value={null}>
    {activeView === "home" && consumer ? homePage : activeView === "me" && consumer ? mePage : activeView === "search" && consumer ? searchPage : activeView === "allFeed" ? allFeed : biliActive ? bilibiliViews?.[activeView] : ksActive ? kuaishouViews?.[activeView] : activeView === "heybox" ? heybox : activeView === "catalog" ? catalog : activeView === "topics" ? topics : activeView === "douyinKnowledge" ? douyinKnowledge : activeView === "sources" ? sources : activeView === "feed" ? feed : activeView === "explore" ? explore : activeView === "creator" ? creator : activeView === "assistant" ? assistant : activeView === "knowledge" ? knowledge : activeView === "reportAll" ? allBoard : activeView === "studio" ? studio?.(studioIncoming) : activeView === "chat" ? (
      <ChatWorkspace
        key={selfUid}
        onOpenStudio={studio ? openStudio : undefined}
        recipient={null}
        busy={chatBusy}
        connected={chatConnected}
        status={status}
        onToggleReception={onToggleChatReception ?? onOpenSettings}
        onCollectHistory={onCollectChatHistory}
        onDeleteConversation={onDeleteConversation}
        sendConnection={commentsConnection}
        accountId={status?.account?.id ?? null}
        videoRecords={records}
        conversations={chatConversations}
        messages={chatMessages}
        mobile={mobile}
        onOpenRecord={onOpenRecord}
        onOpenSettings={onOpenSettings}
        privacy={privacy}
      />
    ) : activeView === "summary" ? (
      model.status === "empty"
        ? <SummaryEmpty />
        : <ReportDashboard chatConversations={reportChats.chatConversations} chatMessages={reportChats.chatMessages} mobile={mobile} model={model} onOpenRecord={onOpenRecord} privacy={privacy} records={records} width={mainWidth} />
    ) : activeView === "highlights" ? (
      livingReport
        ? <LivingHighlightsView mobile={mobile} onOpenRecord={onOpenRecord} privacy={privacy} report={livingReport} />
        : report && isLivingReport(report)
          ? <LivingHighlightsView mobile={mobile} onOpenRecord={onOpenRecord} privacy={privacy} report={report} />
          : <HighlightsView mobile={mobile} onOpenRecord={onOpenRecord} privacy={privacy} report={report} />
    ) : activeView === "comments" ? (
      <MyCommentsView key={status?.account?.id} comments={myComments} mobile={mobile} onOpenRecord={onOpenRecord} privacy={privacy} records={records} />
    ) : activeView === "home" || activeView === "me" || activeView === "search" ? (
      // 新外壳的三页在别的风格里没有：退回报告
      <ReportDashboard chatConversations={reportChats.chatConversations} chatMessages={reportChats.chatMessages} mobile={mobile} model={model} onOpenRecord={onOpenRecord} privacy={privacy} records={records} width={mainWidth} />
    ) : (
      <RecordsGallery
        activeType={activeView === "live" || activeView === "feed_filtered" ? "watch_history" : activeView}
        onSearchAll={consumer && activeView !== "live" && activeView !== "feed_filtered" ? query => { setSearchText(query); changeView("search"); } : undefined}
        compactHeader={appStyle === "minimal"}
        live={activeView === "live"}
        feedFiltered={activeView === "feed_filtered"}
        onOpenPreferences={onOpenPreferences}
        folders={activeView === "live" || activeView === "feed_filtered" || Platform.OS !== "web" ? null : folders.lists?.[activeView] ?? null}
        folderError={activeView === "feed_filtered" ? null : folders.error}
        onChangeFolders={activeView === "live" || activeView === "feed_filtered" ? undefined : (update) => folders.change(activeView, update)}
        onRetryFolders={folders.retry}
        label={currentNav.label}
        downloadStates={downloadStates}
        mobile={mobile}
        onDownloadRecord={onDownloadRecord}
        onBatchDownloadActiveChange={onBatchDownloadActiveChange}
        onLoadVideo={onLoadVideo}
        commentsConnection={commentsConnection}
        accountId={status?.account?.id ?? null}
        onOpenRecord={onOpenRecord}
        onOpenSettings={onOpenSettings}
        privacy={privacy}
        records={activeView === "live" ? watchedLives : activeView === "feed_filtered" ? feedVideos : activeView === "watch_history" ? watchedVideos : records[activeView]}
        counterpart={activeView === "liked_videos" ? records.favorite_videos : activeView === "favorite_videos" ? records.liked_videos : undefined}
        incoming={activeView === "live" ? incomingLives : activeView === "feed_filtered" ? undefined : activeView === "watch_history" ? incomingVideos : liveRecords?.[activeView]}
        sourceLabel={sourceLabel}
        status={status}
        width={mainWidth}
      />
    )}
    </CommentChatContext.Provider>
  );

  if (shellConsumer && consumer) {
    // 从首次使用页点「直接导入」时，即使还没选用途，也要能看到本地文件入口。
    if (!consumer.identity && activeView !== "sources") {
      return (
        <View testID="content-workspace" style={styles.consumerRoot}>
          <IdentityPicker connected={chatConnected && !loginMissing} initial={null} onImport={onOpenSettings}
            onDone={(identity) => { consumer.onChangeIdentity(identity); if (!chatConnected || loginMissing) onOpenSettings(); else changeView("home"); }} />
        </View>
      );
    }
    const allFeedOn = allFeed !== undefined;
    return (
      <ConsumerShell
        accountControl={platformSwitcher}
        accountDot={accountDot}
        accountTitle={accountTitle}
        avatar={account?.avatar ?? null}
        counts={counts}
        creatorTab={consumer.identity?.includes("creator") ?? false}
        extras={reportView && reportUpdateNotice ? (
          <Pressable accessibilityRole="button" accessibilityLabel="报告有更新，关闭提示" onPress={() => setReportUpdateNotice(false)} style={[styles.reportUpdateNotice, webPointer]}>
            <RefreshCw color={color.green} size={15} />
            <Text style={styles.reportUpdateNoticeText}>报告有更新 · 已保留当前阅读位置</Text>
          </Pressable>
        ) : null}
        feedShown={consumer.feedShown && feed !== undefined}
        onChangeView={changeView}
        onOpenAssistant={consumer.onOpenAssistant}
        onQuery={setSearchText}
        onReplayStory={onReplayStory}
        onTogglePrivacy={onTogglePrivacy}
        allBoardEnabled={allBoard !== undefined && Platform.OS === "web"}
        onOpenAllCanvas={onOpenAllCanvas}
        allCanvasReady={allCanvasReady}
        platforms={{ bilibili: Boolean(bilibiliViews), kuaishou: Boolean(kuaishouViews), heybox: Boolean(heybox), allFeed: allFeedOn }}
        privacy={privacy}
        query={searchText}
        replayLabel={replayLabel}
        reportReady={Boolean(report && report.status !== "empty")}
        studio={Boolean(studio)}
        unreadChat={false}
        view={activeView}
      >
        {pageContent}
        {player}
      </ConsumerShell>
    );
  }

  return (
    <View {...fx({ motion: "fade" })} testID="content-workspace" style={[styles.root, mobile && styles.rootMobile]}>
      <View {...ws("w-stage")} style={[styles.stage, mobile && styles.stageMobile]}>
      {!mobile ? <SidebarToggle collapsed={compactSidebar} onPress={toggleSidebar} /> : null}
      {!mobile ? (
        <View {...ws("w-side g-ink")} testID="workspace-sidebar" style={[styles.sidebar, collapseWidth, compactSidebar && styles.sidebarCompact]}>
          <View {...SIDENAV} onLayout={measureSidebar} ref={sidebarBodyRef} style={[styles.sidebarBody, sidebarOverflow && sidebarScroll]}>
          <View accessibilityRole="tablist" onLayout={measureSidebar} style={styles.sidebarNav}>
            {Platform.OS === "web" && navTops[sideKey] !== undefined ? (
              <View {...ws("w-glider")} pointerEvents="none" style={[styles.navGlider, ease("top,background-color", 380), { top: navTops[sideKey]! + 14, backgroundColor: currentNav.accent }]} />
            ) : null}
            {/* 组名和导航项是扁平的兄弟节点：包一层分组 View 的话，各项 onLayout 报的 y 就变成相对分组的，指示条会错位 */}
            {groups.map((group, index) => group.items.length ? (
              <React.Fragment key={group.label}>
                {/* 展开时是组名，收起时组名淡出、换成一道细线（第一组上面不用线）；高度不变，收放时导航项不跳 */}
                <View {...ws("w-navgroup")} style={styles.navGroup}>
                  <Text numberOfLines={1} style={[styles.navGroupLabel, collapseCopy, compactSidebar && styles.sidebarCopyHidden]}>{group.label}</Text>
                  {index ? <View style={[styles.navGroupRule, collapseCopy, !compactSidebar && styles.sidebarCopyHidden]} /> : null}
                </View>
                {group.items.map((item) => (
                  <NavButton
                    key={item.id}
                    compact={compactSidebar}
                    count={platformActive && item.id === "chat" ? null : counts[item.id]}
                    item={item}
                    onLayoutTop={(y) => reportNavTop(item.id, y)}
                    onPress={() => openSide(item.id)}
                    selected={item.id === sideKey}
                  />
                ))}
              </React.Fragment>
            ) : null)}
          </View>
          <BadgeWall compact={compactSidebar} />
          <ActiveDays compact={compactSidebar} days={model.activeDays} drawn={ringDrawn} viewRef={ringRef} year={model.year} />
          </View>
          <View style={styles.sidebarFooter}>
            <Pressable
              accessibilityLabel={`${accountTitle}，${accountNote}，打开菜单`}
              accessibilityRole="button"
              accessibilityState={{ expanded: accountMenu.isOpen }}
              aria-haspopup="menu"
              // 账号与采集归在账号行下面：在那一页时这一行是选中的
              {...fx({ hover: "tint", ws: activeView === "sources" ? "w-nav w-replay w-account on" : "w-nav w-replay w-account" })}
              onPress={openAccountMenu}
              ref={accountRef}
              style={({ pressed }) => [styles.navButton, activeView === "sources" && styles.navButtonSelected, pressed && styles.buttonPressed, webPointer]}
              testID="workspace-account"
            >
              <View style={styles.navIconWrap}>
                {account?.avatar && !privacy
                  ? <Image source={{ uri: account.avatar }} style={styles.accountAvatar} />
                  : <View style={[styles.accountAvatar, styles.accountAvatarEmpty]}><UserRound color={color.textSecondary} size={16} strokeWidth={2} /></View>}
                <View style={[styles.accountDot, { backgroundColor: accountDot }]} />
              </View>
              <View style={[styles.navMeta, collapseCopy, compactSidebar && styles.sidebarCopyHidden]}>
                <View style={styles.accountCopy}>
                  <Text numberOfLines={1} style={[styles.navLabel, styles.accountName]}>{accountTitle}</Text>
                  <Text {...ws("w-accountnote")} numberOfLines={1} style={styles.accountNote}>{accountNote}</Text>
                </View>
                <ChevronsUpDown color={color.textMuted} size={14} strokeWidth={2} />
              </View>
            </Pressable>
            {accountMenu.element}
          </View>
        </View>
      ) : null}

      <View style={[styles.main, mobile && styles.mainMobile]}>
        {/* 账号与采集自带顶栏（状态、账号、打开报告），外壳这条让位 */}
        {activeView === "sources" ? null : <View {...ws("w-top")} testID="workspace-topbar" style={[styles.topbar, mobile && styles.topbarMobile]}>
          <View style={styles.topbarHeading}>
            {/* 极简：平台切换（没有就是内容库、报告的页签）放进顶栏替掉标题；页签让到下面一行 */}
            {tabsInTop && (chipsRow ?? libraryTabs) ? chipsRow ?? libraryTabs : <>
            {/* 极简不要装饰性的英文眉题 */}
            {appStyle !== "minimal" ? <Text {...ws("stamp-sig")} style={styles.topbarEyebrow}>{reportView ? "LIVING REPORT" : activeView === "reportAll" ? "ALL TOTALS" : "CONTENT STREAMS"}</Text> : null}
            <View style={styles.topbarTitleRow}>
              <Text {...ws("w-title")} numberOfLines={1} style={[styles.topbarTitle, mobile && styles.topbarTitleMobile]}>{activeView === "search" ? "搜索抖音记录" : titleNav.label}</Text>
              {!activeTool && activeView !== "reportAll" && activeView !== "search" ? <Text {...ws("w-count")} style={styles.topbarCount}>{shownCount.toLocaleString("zh-CN")}</Text> : null}
            </View>
            </>}
          </View>
          <View style={styles.topbarActions}>
            {mobile ? (
              <Pressable
                {...ws("w-mbtn")}
                accessibilityLabel={replayLabel}
                accessibilityRole="button"
                onPress={onReplayStory}
                style={({ pressed }) => [styles.toolbarButton, pressed && styles.buttonPressed, webPointer]}
              >
                <Sparkles color={color.accent} size={19} />
              </Pressable>
            ) : reportView ? (
              // 年度那份报告的入口跟着「报告」走，不再占侧栏底部一行
              <Pressable
                accessibilityLabel={replayLabel}
                accessibilityRole="button"
                disabled={!report || report.status === "empty"}
                {...fx({ hover: "raise", ws: "btn w-replaybtn" })}
                onPress={onReplayStory}
                style={({ pressed }) => [styles.replayButton, (!report || report.status === "empty") && styles.buttonDisabled, pressed && styles.buttonPressed, webPointer]}
                testID="workspace-replay"
              >
                <Sparkles color={color.accent} size={16} strokeWidth={2} />
                <Text numberOfLines={1} style={styles.replayButtonText}>{replayLabel}</Text>
              </Pressable>
            ) : activeView === "reportAll" && onOpenAllCanvas ? (
              <Pressable
                accessibilityLabel="打开多平台年度报告"
                accessibilityRole="button"
                disabled={!allCanvasReady}
                {...fx({ hover: "raise", ws: "btn w-replaybtn" })}
                onPress={onOpenAllCanvas}
                style={({ pressed }) => [styles.replayButton, !allCanvasReady && styles.buttonDisabled, pressed && styles.buttonPressed, webPointer]}
                testID="workspace-open-year"
              >
                <Sparkles color={color.accent} size={16} strokeWidth={2} />
                <Text numberOfLines={1} style={styles.replayButtonText}>打开多平台年度报告</Text>
              </Pressable>
            ) : null}
            {(!activeTool || platformActive || ["catalog", "heybox", "topics", "knowledge", "studio"].includes(activeView)) ? <Pressable
              accessibilityLabel={privacy ? "关闭隐私模式" : "开启隐私模式"}
              accessibilityRole="switch"
              accessibilityState={{ checked: privacy }}
              {...fx({ hover: "raise", ws: privacy ? "btn square on" : "btn square" })}
              onPress={onTogglePrivacy}
              style={({ pressed }) => [styles.toolbarButton, privacy && styles.toolbarButtonActive, pressed && styles.buttonPressed, webPointer]}
            >
              {privacy ? <EyeOff color={color.cyan} size={19} /> : <Eye color={color.textSecondary} size={19} />}
            </Pressable> : null}
            {!activeTool ? <Pressable
              accessibilityLabel="重新增量读取记录"
              accessibilityRole="button"
              disabled={busy}
              {...fx({ hover: "raise", ws: "btn square" })}
              onPress={onSync}
              style={({ pressed }) => [styles.toolbarButton, busy && styles.buttonDisabled, pressed && styles.buttonPressed, webPointer]}
            >
              {busy ? <ActivityIndicator color={color.cyan} size="small" /> : <RefreshCw color={color.textSecondary} size={19} />}
            </Pressable> : null}
            {mobile ? (
              <Pressable
                {...ws("w-mbtn")}
                accessibilityLabel="打开账号与采集设置"
                accessibilityRole="button"
                onPress={onOpenSettings}
                style={({ pressed }) => [styles.toolbarButton, pressed && styles.buttonPressed, webPointer]}
              >
                <Settings2 color={color.textSecondary} size={19} />
              </Pressable>
            ) : null}
          </View>
        </View>}

        {activeView === "sources" || tabsInTop ? null : chipsRow}
        {platformSwitcher}
        {tabsInTop && !chipsRow ? null : libraryTabs}

        {reportView && reportUpdateNotice ? (
          <Pressable
            accessibilityRole="button"
            {...fx({ motion: "rise", ws: "stamp-bar" })}
            accessibilityLabel="报告有更新，关闭提示"
            onPress={() => setReportUpdateNotice(false)}
            style={({ pressed }) => [styles.reportUpdateNotice, pressed && styles.buttonPressed, webPointer]}
          >
            <RefreshCw color={color.green} size={15} />
            <Text style={styles.reportUpdateNoticeText}>报告有更新 · 已保留当前阅读位置</Text>
          </Pressable>
        ) : null}

        {pageContent}
        {player}
      </View>

      {mobile ? (
        <View {...ws("w-bottom g-ink")} accessibilityRole="tablist" style={styles.bottomNav}>
          {Platform.OS === "web" && sides.some((item) => item.id === sideKey) ? (
            <View pointerEvents="none" style={[styles.bottomNavGlider, ease("left,background-color", 350), { left: `${(sides.findIndex((item) => item.id === sideKey) + 0.5) / sides.length * 100}%`, backgroundColor: currentNav.accent }]} />
          ) : null}
          {sides.map((item) => {
            const selected = item.id === sideKey;
            const Icon = item.icon;
            return (
              <Pressable
                key={item.id}
                accessibilityLabel={showsCount(item.id) && !(platformActive && item.id === "chat") ? `${item.label}，${counts[item.id]} 条` : item.label}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => openSide(item.id)}
                style={({ pressed }) => [styles.bottomNavItem, pressed && styles.buttonPressed, webPointer]}
              >
                <Icon color={selected ? item.accent : color.textMuted} size={20} strokeWidth={selected ? 2.5 : 2} />
                <Text style={[styles.bottomNavLabel, selected && { color: item.accent }]}>{item.label === "创作者中心" ? "创作者" : item.label}</Text>
                {selected && Platform.OS !== "web" ? <View style={[styles.bottomNavIndicator, { backgroundColor: item.accent }]} /> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
      </View>
    </View>
  );
}

function relativeTime(value: string): string {
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return `${formatShortDate(value)} `;
}

function ActiveDays({ compact, days, drawn, viewRef, year }: { compact: boolean; days: number; drawn: number; viewRef: React.RefObject<View | null>; year: number }) {
  const radius = 14;
  const circumference = 2 * Math.PI * radius;
  const filled = circumference * Math.min(1, days / 365) * drawn;
  return (
    <View {...ws("w-days")} ref={viewRef} style={styles.activeDays}>
      <View style={styles.navIconWrap}>
        <Svg height={34} viewBox="0 0 34 34" width={34}>
          <Circle cx={17} cy={17} fill="none" r={radius} stroke={color.border} strokeWidth={3} />
          <Circle cx={17} cy={17} fill="none" r={radius} stroke={color.cyan} strokeDasharray={`${filled} ${circumference}`} strokeWidth={3} transform="rotate(-90 17 17)" />
        </Svg>
      </View>
      <View style={[styles.navMeta, collapseCopy, compact && styles.sidebarCopyHidden]}>
        <Text numberOfLines={1} style={styles.activeDaysText}>
          {days ? `${year} 年有 ${days} 天留下记录` : `${year} 年还没有留下记录`}
        </Text>
      </View>
    </View>
  );
}

function SidebarToggle({ collapsed, onPress }: { collapsed: boolean; onPress: () => void }) {
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <Pressable
      {...ws("btn square w-toggle g-ink")}
      testID="sidebar-collapse-toggle"
      accessibilityLabel={collapsed ? "展开侧栏" : "收起侧栏"}
      accessibilityRole="button"
      accessibilityState={{ expanded: !collapsed }}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.sidebarToggle, pressed && styles.buttonPressed, webPointer]}
    >
      <ToggleIcon color={color.textSecondary} size={17} strokeWidth={1.9} />
    </Pressable>
  );
}

function NavButton({
  compact,
  count,
  item,
  onLayoutTop,
  onPress,
  selected,
}: {
  compact: boolean;
  count: number | null;
  item: NavItem<SideKey>;
  onLayoutTop?: (y: number) => void;
  onPress: () => void;
  selected: boolean;
}) {
  const Icon = item.icon;
  return (
    <Pressable
      {...fx({ hover: "tint", ws: selected ? "w-nav on" : "w-nav" })}
      testID={`workspace-nav-${item.id}`}
      accessibilityLabel={count !== null && showsCount(item.id) ? `${item.label}，${count} 条` : item.label}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      onLayout={onLayoutTop ? (event) => onLayoutTop(event.nativeEvent.layout.y) : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        styles.navButton,
        selected && styles.navButtonSelected,
        pressed && styles.buttonPressed,
        webPointer,
      ]}
    >
      <View {...ws("w-navicon")} style={[styles.navIconWrap, selected && { backgroundColor: alpha(item.accent, 0.13) }]}>
        <Icon color={selected ? item.accent : color.textMuted} size={20} strokeWidth={selected ? 2.5 : 2} />
      </View>
      <View style={[styles.navMeta, collapseCopy, compact && styles.sidebarCopyHidden]}>
        <Text {...ws("w-navlabel")} numberOfLines={1} style={[styles.navLabel, selected && styles.navLabelSelected]}>{item.label}</Text>
        {count !== null && showsCount(item.id) ? <Text {...ws("mono w-navcount")} style={[styles.navCount, selected && { color: item.accent }]}>{formatCompactNumber(count)}</Text> : null}
      </View>
      {selected && Platform.OS !== "web" ? <View style={[styles.navIndicator, { backgroundColor: item.accent }]} /> : null}
    </Pressable>
  );
}

/**
 * 文件夹跟着采集器的当前账号走：改动先在界面上生效，再按先后顺序整份存回采集器。
 * 存不上就退回上一次存好的样子并说明，排在后面的改动也一起作废，免得界面上看着放好了、其实没存。
 */
// 内容库「推荐流挡掉的」：软件里刷视频和浏览器扩展碰到的命中视频，新的在前。开着这一栏时隔半分钟刷一次，
// 别的时候只在连上采集器时读一次（侧栏要显示条数）
function useFeedFilteredVideos(connection: ExploreConnection | null | undefined, active: boolean) {
  const [videos, setVideos] = useState<PersonalVideoRecord[]>([]);
  const baseUrl = connection?.baseUrl, token = connection?.token;
  useEffect(() => {
    if (!baseUrl || !token) { setVideos([]); return undefined; }
    let alive = true;
    const load = () => collectorFeedFilteredVideos(baseUrl, token).then((list) => { if (alive) setVideos(list.reverse()); }, () => undefined);
    void load();
    const timer = active ? setInterval(load, 30_000) : null;
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [active, baseUrl, token]);
  return videos;
}

// 内容库「我的评论」：采集器读取记录时顺带并进来，所以换账号、读取状态变了（读完一轮）再取一次；
// 打开这一栏也取一次，在播放器里刚发的评论能马上看到
function useMyComments(connection: ExploreConnection | null | undefined, accountId: string | undefined, syncState: string | undefined, active: boolean) {
  const [state, setState] = useState<{ owner: string; comments: MyComment[] } | null>(null);
  const baseUrl = connection?.baseUrl, token = connection?.token;
  const owner = JSON.stringify([baseUrl, token, accountId]);
  useEffect(() => {
    if (!baseUrl || !token) { setState(null); return undefined; }
    let alive = true;
    collectorMyComments(baseUrl, token, accountId).then((comments) => { if (alive) setState({ owner, comments }); }, () => { if (alive) setState(null); });
    return () => { alive = false; };
  }, [accountId, active, baseUrl, token, syncState, owner]);
  return state?.owner === owner ? state.comments : [];
}

const FEED_ACTION_LABEL: Record<NonNullable<PersonalVideoRecord["feedFilter"]>["action"], string> = {
  observed: "只记录", hidden: "已隐藏", disliked: "已反馈", dislike_failed: "反馈没成功",
};

// 成就「文件夹整理」：放进文件夹的作品，按不同作品记（三类里同一条只算一次）
const noteFiledWorks = (lists: RecordFolders) => noteAchievementWorks("organize", Object.values(lists).flatMap((list) => Object.keys(list.items)));

function useRecordFolders(connection: ExploreConnection | null | undefined, accountId: string | undefined, foldersRevision?: string | null) {
  const owner = connection ? `${connection.baseUrl}|${accountId ?? ""}` : null;
  const [state, setState] = useState<{ owner: string; lists: RecordFolders } | null>(null);
  // 读不到和存不上分开记：重读失败不能把「刚才没存上」盖掉
  const [error, setError] = useState<{ kind: "read" | "save"; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const lists = state && state.owner === owner ? state.lists : null;
  const latest = useRef({ connection, accountId, owner, lists });
  latest.current = { connection, accountId, owner, lists };
  // 采集器那边确认过的最后一份：读到的、存成功的
  const confirmed = useRef<{ owner: string; lists: RecordFolders; revision?: string } | null>(null);
  const saving = useRef(Promise.resolve());
  // 每改一次加一：排队的保存发现后面还有更新的就不发，整份文档里已经带着它了
  const sequence = useRef(0);
  // 存失败一次加一：失败之前排上的保存都作废
  const generation = useRef(0);
  useEffect(() => { setError(null); }, [owner]);
  useEffect(() => {
    const current = latest.current.connection;
    if (!owner || !current) return;
    let alive = true;
    const seq = sequence.current;
    // 其他窗口或 AI 保存后重读。等本地保存完成，读的途中若又有手动整理就保留新状态。
    saving.current
      .then(async () => {
        if (!alive || sequence.current !== seq) return;
        const value = await readRecordFolders(current, accountId);
        if (!alive || sequence.current !== seq) return;
        confirmed.current = value ? { owner, ...value } : null;
        if (value) noteFiledWorks(value.lists);
        latest.current.lists = value?.lists ?? null;
        setState(confirmed.current);
        setError((shown) => (shown?.kind === "read" ? null : shown));
      })
      .catch((cause) => {
        if (alive) setError((shown) => (shown?.kind === "save" ? shown : { kind: "read", message: cause instanceof Error ? cause.message : "文件夹没读到，请稍后再试。" }));
      });
    return () => { alive = false; };
  }, [owner, accountId, attempt, foldersRevision]);
  const change = useCallback((type: PersonalRecordType, update: (list: RecordFolderList) => RecordFolderList) => {
    const { connection: target, accountId: account, owner: who, lists: current } = latest.current;
    if (!target || !who || !current) return;
    const next = { ...current, [type]: update(current[type]) };
    // 连着点两下时第二下要在第一下的结果上改，不等重渲染
    latest.current.lists = next;
    setState({ owner: who, lists: next });
    setError(null);
    const seq = ++sequence.current;
    const gen = generation.current;
    saving.current = saving.current.then(async () => {
      if (gen !== generation.current || seq !== sequence.current) return;
      try {
        const revision = await saveRecordFolders(target, account, next, confirmed.current?.revision);
        if (latest.current.owner === who) confirmed.current = { owner: who, lists: next, revision };
        noteFiledWorks(next);
      } catch (cause) {
        if (latest.current.owner !== who) return;
        generation.current += 1;
        const reason = cause instanceof Error ? cause.message : "文件夹没存上。";
        setError({ kind: "save", message: `${reason}刚才的改动已经撤回。` });
        const back = confirmed.current?.owner === who ? confirmed.current : null;
        latest.current.lists = back?.lists ?? null;
        setState(back);
        setAttempt((value) => value + 1);
      }
    });
  }, []);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { lists, error: error?.message ?? null, change, retry };
}

type FolderDialogState =
  | { mode: "create"; move?: PersonalVideoRecord[] }
  | { mode: "rename"; folder: RecordFolder }
  | { mode: "delete"; folder: RecordFolder; count: number };

// 按钮点开的菜单从按钮下沿长出来；拿不到按钮位置（键盘回车）就用鼠标位置
function pointBelow(event: unknown): MenuPoint {
  const target = (event as { currentTarget?: { getBoundingClientRect?: () => { left: number; bottom: number } } } | null)?.currentTarget;
  const rect = target?.getBoundingClientRect?.();
  if (rect) return { x: rect.left, y: rect.bottom + 6 };
  const native = (event as { nativeEvent?: { clientX?: number; clientY?: number } } | null)?.nativeEvent;
  return { x: native?.clientX ?? 0, y: native?.clientY ?? 0 };
}

function FolderChip({ label, count, on, onPress, onMenu }: { label: string; count: number; on: boolean; onPress: () => void; onMenu?: (at: MenuPoint) => void }) {
  return (
    <Pressable
      accessibilityLabel={`${label}，${count} 条`}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      aria-selected={on}
      {...fx({ hover: "tint", ws: on ? "c-filter on" : "c-filter" })}
      {...contextMenuProps(onMenu)}
      onPress={onPress}
      style={({ pressed }) => [styles.folderChip, on && styles.folderChipOn, pressed && styles.buttonPressed, webPointer]}
    >
      <Text numberOfLines={1} style={[styles.folderChipText, on && styles.folderChipTextOn]}>{label}</Text>
      <Text {...ws("mono")} style={[styles.folderChipCount, on && styles.folderChipTextOn]}>{count.toLocaleString("zh-CN")}</Text>
    </Pressable>
  );
}

function FolderBar({
  list,
  counts,
  total,
  extras,
  active,
  lead,
  privacy,
  error,
  nameOf,
  onSelect,
  onMore,
  onCreate,
  onRename,
  onDelete,
  onChipMenu,
}: {
  list: RecordFolderList;
  counts: Map<string, number>;
  total: number;
  /** 不是文件夹的筛选：重复的、已失效的、已备份的；数量是 0 的不显示 */
  extras: { id: string; label: string; count: number }[];
  active: string;
  /** 从「所有文件夹」里挑的那个排到最前面，免得落在藏起来的第二行 */
  lead: string | null;
  privacy: boolean;
  error: string | null | undefined;
  nameOf: (folder: RecordFolder) => string;
  onSelect: (filter: string) => void;
  onMore: (at: MenuPoint) => void;
  onCreate: () => void;
  onRename: (folder: RecordFolder) => void;
  onDelete: (folder: RecordFolder) => void;
  onChipMenu: (folder: RecordFolder, at: MenuPoint) => void;
}) {
  const current = list.folders.find((folder) => folder.id === active) ?? null;
  const first = list.folders.find((folder) => folder.id === lead);
  const ordered = first ? [first, ...list.folders.filter((folder) => folder !== first)] : list.folders;
  // 芯片只占一行，排不下的折到第二行、被裁掉，从「所有文件夹」里挑。里层不限高，量它高过一行就是有折下去的
  const [overflow, setOverflow] = useState(false);
  // 文件夹多了「新建」收进「所有文件夹」菜单里，给芯片腾地方。按个数定、不按量出来的折没折行：
  // 按折行定的话收起「新建」腾出地方→不折行了→「新建」又出来→又折行，来回闪
  const many = list.folders.length >= 10;
  // 选中时排到「全部」后面，不然文件夹多的时候会折到看不见的第二行
  const extraChips = (on: boolean) => extras.filter((item) => item.count && (item.id === active) === on)
    .map((item) => <FolderChip key={item.id} count={item.count} label={item.label} on={on} onPress={() => onSelect(item.id)} />);
  return (
    <View style={styles.folderBar} testID="record-folders">
      <View {...ws("c-filters")} style={styles.folderRow}>
        {/* 只有芯片算页签，「新建」「重命名」「删除」是按钮，放在页签组外面 */}
        <View style={styles.folderTabsClip}>
        <View accessibilityRole="tablist" onLayout={(event) => setOverflow(event.nativeEvent.layout.height > 40)} style={styles.folderTabs}>
          <FolderChip count={total} label="全部" on={active === ALL_FOLDERS} onPress={() => onSelect(ALL_FOLDERS)} />
          {extraChips(true)}
          {list.folders.length ? <FolderChip count={counts.get(UNFILED) ?? 0} label="未分区" on={active === UNFILED} onPress={() => onSelect(UNFILED)} /> : null}
          {extraChips(false)}
          {ordered.map((folder) => (
            <FolderChip
              count={counts.get(folder.id) ?? 0}
              key={folder.id}
              label={nameOf(folder)}
              on={active === folder.id}
              onMenu={privacy ? undefined : (at) => onChipMenu(folder, at)}
              onPress={() => onSelect(folder.id)}
            />
          ))}
        </View>
        </View>
        {overflow || many ? (
          <Pressable
            {...ws("btn small")}
            accessibilityLabel={`所有文件夹，共 ${list.folders.length} 个`}
            accessibilityRole="button"
            onPress={(event) => onMore(pointBelow(event))}
            style={({ pressed }) => [styles.folderAction, pressed && styles.buttonPressed, webPointer]}
          >
            <Text style={styles.folderActionText}>所有文件夹</Text>
            <Text {...ws("mono")} style={styles.folderChipCount}>{list.folders.length}</Text>
            <ChevronDown color={color.textSecondary} size={13} />
          </Pressable>
        ) : null}
        {!privacy && !many ? (
          <Pressable
            {...ws("btn small")}
            accessibilityLabel="新建文件夹"
            accessibilityRole="button"
            disabled={list.folders.length >= FOLDERS_MAX}
            onPress={onCreate}
            style={({ pressed }) => [styles.folderAction, list.folders.length >= FOLDERS_MAX && styles.buttonDisabled, pressed && styles.buttonPressed, webPointer]}
          >
            <FolderPlus color={color.textSecondary} size={14} />
            <Text style={styles.folderActionText}>新建文件夹</Text>
          </Pressable>
        ) : null}
        {current && !privacy ? (
          <View style={styles.folderManage}>
            <Pressable {...ws("btn small")} accessibilityLabel={`重命名「${current.name}」`} accessibilityRole="button" onPress={() => onRename(current)}
              style={({ pressed }) => [styles.folderAction, pressed && styles.buttonPressed, webPointer]}>
              <Pencil color={color.textSecondary} size={13} />
              <Text style={styles.folderActionText}>重命名</Text>
            </Pressable>
            <Pressable {...ws("btn small")} accessibilityLabel={`删除「${current.name}」`} accessibilityRole="button" onPress={() => onDelete(current)}
              style={({ pressed }) => [styles.folderAction, pressed && styles.buttonPressed, webPointer]}>
              <Trash2 color={color.textSecondary} size={13} />
              <Text style={styles.folderActionText}>删除</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.folderError}>{error}</Text> : null}
    </View>
  );
}

function FolderDialog({
  state,
  list,
  douyin,
  onCancel,
  onCreate,
  onRename,
  onDelete,
}: {
  state: FolderDialogState;
  list: RecordFolderList;
  /** 收藏栏：文件夹同步成抖音收藏夹 */
  douyin: boolean;
  onCancel: () => void;
  onCreate: (name: string, move?: PersonalVideoRecord[]) => void;
  onRename: (folder: RecordFolder, name: string) => void;
  onDelete: (folder: RecordFolder) => void;
}) {
  const [name, setName] = useState(state.mode === "rename" ? state.folder.name : "");
  const [tried, setTried] = useState(false);
  const problem = state.mode === "delete" ? null
    : folderNameProblem(list, name, state.mode === "rename" ? state.folder.id : undefined, douyin ? DOUYIN_FOLDER_NAME_MAX : undefined);
  // 空着的时候先不催，点了「新建」或者打了字再说哪里不行
  const shownProblem = problem && (tried || name.trim()) ? problem : null;
  const submit = () => {
    if (state.mode === "delete") { onDelete(state.folder); return; }
    setTried(true);
    if (problem) return;
    if (state.mode === "rename") onRename(state.folder, name);
    else onCreate(name, state.move);
  };
  const title = state.mode === "delete"
    ? `删除「${state.folder.name}」`
    : state.mode === "rename"
      ? "重命名文件夹"
      : state.move?.length === 1 ? "新建文件夹，把这条放进去"
      : state.move ? `新建文件夹，放进选中的 ${state.move.length} 条` : "新建文件夹";
  return (
    <Modal animationType="fade" onRequestClose={onCancel} transparent visible>
      <View style={styles.dialogBackdrop}>
        <View {...ws("w-dialog")} accessibilityViewIsModal style={styles.dialog} testID="folder-dialog">
          <Text accessibilityRole="header" style={styles.dialogTitle}>{title}</Text>
          {state.mode === "delete" ? (
            <Text style={styles.dialogText}>
              {state.folder.douyinId ? "抖音上的这个收藏夹也会一起删掉。" : ""}
              {state.count ? `里面的 ${state.count} 条会回到未分区，${state.folder.douyinId ? "仍在收藏里。" : "视频记录本身不会删掉。"}` : "这个文件夹还是空的，删掉不影响任何记录。"}
            </Text>
          ) : (
            <TextInput
              {...ws("c-input")}
              accessibilityLabel="文件夹名字"
              autoFocus
              maxLength={40}
              onChangeText={setName}
              onSubmitEditing={submit}
              placeholder="比如：学做菜、健身、以后再看"
              placeholderTextColor={color.textMuted}
              style={styles.dialogInput}
              value={name}
            />
          )}
          {douyin && state.mode === "create" ? <Text style={styles.dialogText}>打开了「允许在抖音上操作」时，会在抖音上建一个同名的私密收藏夹，之后在这里放进、移出也会同步过去。</Text> : null}
          {shownProblem ? <Text accessibilityRole="alert" style={styles.dialogError}>{shownProblem}</Text> : null}
          <View style={styles.dialogActions}>
            <Pressable {...ws("btn")} accessibilityRole="button" onPress={onCancel} style={({ pressed }) => [styles.batchButton, pressed && styles.buttonPressed, webPointer]}>
              <Text style={styles.batchButtonText}>取消</Text>
            </Pressable>
            <Pressable {...ws("btn-solid")} accessibilityRole="button" onPress={submit} style={({ pressed }) => [styles.batchButton, styles.batchPrimary, pressed && styles.buttonPressed, webPointer]}>
              <Text style={styles.batchPrimaryText}>{state.mode === "delete" ? "删除文件夹" : state.mode === "rename" ? "保存" : "新建"}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function RecordsGallery({
  activeType,
  onSearchAll,
  compactHeader = false,
  live = false,
  feedFiltered = false,
  onOpenPreferences,
  folders,
  folderError,
  onChangeFolders,
  onRetryFolders,
  label,
  downloadStates,
  mobile,
  onDownloadRecord,
  onBatchDownloadActiveChange,
  onLoadVideo,
  commentsConnection,
  accountId,
  onOpenRecord,
  onOpenSettings,
  privacy,
  records: savedRecords,
  counterpart,
  incoming,
  sourceLabel,
  status,
  width,
}: {
  activeType: PersonalRecordType;
  onSearchAll?: (query: string) => void;
  /** 极简：文件夹芯片和搜索、整理、下载并成一行；来源这句状态不再单占一行，只在搜索 / 文件夹里有话可说时出现 */
  compactHeader?: boolean;
  /** 直播一栏：卡片进直播间，页头能粘贴直播间链接 */
  live?: boolean;
  /** 「推荐流挡掉的」一栏：记录来自刷视频和浏览器扩展，没有文件夹，空的时候指去设置 →「推荐流」 */
  feedFiltered?: boolean;
  onOpenPreferences?: () => void;
  /** 这一栏的文件夹；没连采集器（或采集器太旧）时为 null，不显示文件夹 */
  folders?: RecordFolderList | null;
  folderError?: string | null;
  onChangeFolders?: (update: (list: RecordFolderList) => RecordFolderList) => void;
  onRetryFolders?: () => void;
  label: string;
  downloadStates: Record<string, RecordDownloadState>;
  mobile: boolean;
  /** keepExplore：从播放器里下载时别关探索会话，评论面板还在用 */
  onDownloadRecord?: (record: PersonalVideoRecord, keepExplore?: boolean) => Promise<void>;
  onBatchDownloadActiveChange?: (active: boolean) => void;
  onLoadVideo?: RecordVideoLoader;
  commentsConnection?: ExploreConnection | null;
  accountId?: string | null;
  onOpenRecord: (url: string) => Promise<void>;
  onOpenSettings: () => void;
  privacy: boolean;
  records: PersonalVideoRecord[];
  /** 喜欢对收藏、收藏对喜欢：找两边都有的作品 */
  counterpart?: PersonalVideoRecord[];
  /** 读取中这一轮新读到的，按读到的顺序排在 records 前面 */
  incoming?: PersonalVideoRecord[];
  sourceLabel: string;
  status: CollectorStatus | null;
  width: number;
}) {
  const [layout, setLayout] = useState<"grid" | "list" | "flip">("grid");
  const flip = layout === "flip";
  // 重新导入凭据后也重新尝试失败的封面，不必切走内容库。
  const coverOwner = JSON.stringify([status?.account?.id, status?.browserSource?.credentials]);
  // 传进来的 width 可能扣过侧栏，快翻要排满，按列表实际宽度算；56 是列表左右留白
  const [listWidth, setListWidth] = useState(0);
  const columns = flip ? flipColumns((listWidth || width) - 56 - FLIP_RAIL_WIDTH) : libraryColumns(width, mobile);
  const gap = flip ? FLIP_GAP : 12;
  // 网格每行的 key 是这一行几条记录的 id 拼起来的：插进不满一行的新记录，下面每一行都要整个重挂、封面重新加载。
  // 新读到的凑满整行才放上去，零头等下一页，读完整份刷新时一起出来
  const step = layout === "list" ? 1 : columns;
  const ready = incoming ? incoming.length - incoming.length % step : 0;
  const records = useMemo(() => (ready ? [...incoming!.slice(0, ready), ...savedRecords] : savedRecords), [incoming, ready, savedRecords]);
  // 刚放上来的那一批按读到的顺序错开升起；换栏目、换网格列表时已经在的不重放
  const batch = useRef({ activeType, step, from: 0, ready: 0 });
  if (batch.current.ready !== ready || batch.current.activeType !== activeType || batch.current.step !== step) {
    const grew = batch.current.activeType === activeType && batch.current.step === step && batch.current.ready < ready;
    batch.current = { activeType, step, from: grew ? batch.current.ready : ready, ready };
  }
  const enterFrom = batch.current.from;
  const enterOrder = useMemo(() => new Map((incoming ?? NO_RECORDS).slice(enterFrom, ready).map((record, index) => [record.id, index + 1])), [incoming, enterFrom, ready]);
  const [playingRecord, setPlayingRecord] = useState<{ record: PersonalVideoRecord; startMs?: number; shuffled?: PersonalVideoRecord[] } | null>(null);
  const [analysisRecord, setAnalysisRecord] = useState<PersonalVideoRecord | null>(null);
  const analysisId = analysisRecord && analysisVideoIdOf(analysisRecord);
  const [liveTarget, setLiveTarget] = useState<LiveTarget | null>(null);
  const openLive = Platform.OS === "web" && !privacy
    ? (record: PersonalVideoRecord) => record.url && setLiveTarget({ room: record.url, title: record.title, anchor: record.author, cover: record.coverUrl })
    : undefined;
  // 下载按作品去重，整理进文件夹按记录选
  const [selectMode, setSelectMode] = useState<"download" | "folder" | "bundle" | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchRecords, setBatchRecords] = useState<PersonalVideoRecord[] | null>(null);
  const [bundleRecords, setBundleRecords] = useState<PersonalVideoRecord[] | null>(null);
  const canExportBundle = !privacy && !live && Platform.OS === "web" && canExportDesktopMediaBundle();
  const openBundle = (records: PersonalVideoRecord[]) => {
    if (!commentsConnection) { onOpenSettings(); return; }
    setPlayingRecord(null);
    setBundleRecords(records);
  };
  const [query, setQuery] = useState("");
  const [activeFolder, setActiveFolder] = useState(ALL_FOLDERS);
  const [leadFolder, setLeadFolder] = useState<string | null>(null);
  // 在文件夹（或未分区）里移走的视频，换筛选之前先留在原处
  const [keptKeys, setKeptKeys] = useState<ReadonlySet<string>>(new Set());
  const [folderDialog, setFolderDialog] = useState<FolderDialogState | null>(null);
  const menu = useContextMenu();
  useEffect(() => {
    onBatchDownloadActiveChange?.(batchRecords !== null);
    return () => onBatchDownloadActiveChange?.(false);
  }, [batchRecords, onBatchDownloadActiveChange]);
  // 批量解析：勾选的视频交给采集器排队。弹窗只是看进度的，关掉也接着跑，所以进这页时问一次有没有在跑的，好给出「解析进度」
  const [analysisBatch, setAnalysisBatch] = useState<{ videoId: string; title: string }[] | null>(null);
  const [analysisBatchRunning, setAnalysisBatchRunning] = useState(false);
  const batchBaseUrl = commentsConnection?.baseUrl;
  const batchToken = commentsConnection?.token;
  useEffect(() => {
    setAnalysisBatch(null); setAnalysisBatchRunning(false);
    if (Platform.OS !== "web" || !batchBaseUrl || !batchToken) return;
    const controller = new AbortController();
    videoAnalysisBatch({ baseUrl: batchBaseUrl, token: batchToken }, null, controller.signal, accountId)
      .then((batch) => { if (!controller.signal.aborted) setAnalysisBatchRunning(Boolean(batch && batch.status !== "done")); }, () => undefined);
    return () => controller.abort();
  }, [batchBaseUrl, batchToken, accountId]);
  useEffect(() => { setSelectMode(null); setSelected(new Set()); setFolderDialog(null); }, [label, privacy]);
  useEffect(() => { setActiveFolder(ALL_FOLDERS); }, [label]);
  // 换了搜索词、换了文件夹就重新选，免得之前选的、现在看不见的那些悄悄留在下载列表里
  useEffect(() => { setSelected(new Set()); }, [query, activeFolder]);
  useEffect(() => { setKeptKeys(new Set()); }, [label, activeFolder]);
  useEffect(() => { setPlayingRecord(null); setAnalysisRecord(null); setBundleRecords(null); setLiveTarget(null); setQuery(""); }, [label, privacy, accountId]);
  const list = Platform.OS === "web" && folders && onChangeFolders ? folders : null;
  // 文件夹读不到了（换账号、采集器出错），整理模式就没法用了，退出来，免得剩个没有出口的工具条
  useEffect(() => { if (!list && selectMode === "folder") setSelectMode(null); }, [list, selectMode]);
  const folderById = useMemo(() => new Map((list?.folders ?? []).map((folder) => [folder.id, folder])), [list]);
  // 当前文件夹删掉了、换账号读到的是另一份，就回到「全部」
  const repeated = useMemo(() => list ? repeatedWorks(records, counterpart) : { records: NO_RECORDS, times: new Map<string, number>() }, [Boolean(list), records, counterpart]);
  const repeatedLabel = activeType === "liked_videos" ? "也在收藏" : activeType === "favorite_videos" ? "也在喜欢" : "看过多次";
  // 失效检查只查喜欢和收藏；查出来的在观看历史里碰到也标上
  const checks = useRecordChecks(commentsConnection, accountId);
  const checkedType: CheckedType | null = list && activeType !== "watch_history" ? activeType : null;
  const [checksOpen, setChecksOpen] = useState(false);
  useEffect(() => { setChecksOpen(false); }, [label, privacy, accountId]);
  const removedOf = (record: PersonalVideoRecord) => checks.removed[workKey(record)];
  const removedRecords = useMemo(() => checkedType ? records.filter((record) => checks.removed[workKey(record)]) : NO_RECORDS, [checkedType, records, checks.removed]);
  const backup = useOriginalBackup(commentsConnection, accountId);
  const [backupTarget, setBackupTarget] = useState<{ ids: string[]; scope: string } | null>(null);
  useEffect(() => { setBackupTarget(null); }, [label, privacy, accountId]);
  const backedUp = (record: PersonalVideoRecord) => workKey(record) in backup.files;
  const backedRecords = useMemo(() => list ? records.filter((record) => workKey(record) in backup.files) : NO_RECORDS, [Boolean(list), records, backup.files]);
  const extras = [{ id: REPEATED, label: repeatedLabel, count: repeated.records.length }, { id: REMOVED, label: "已失效", count: removedRecords.length }, { id: BACKED_UP, label: "已备份", count: backedRecords.length }];
  const folderFilter = !list
    ? ALL_FOLDERS
    : activeFolder === REPEATED ? (repeated.records.length ? REPEATED : ALL_FOLDERS)
    : activeFolder === REMOVED ? (removedRecords.length ? REMOVED : ALL_FOLDERS)
    : activeFolder === BACKED_UP ? (backedRecords.length ? BACKED_UP : ALL_FOLDERS)
    : activeFolder === UNFILED ? (list.folders.length ? UNFILED : ALL_FOLDERS)
      : folderById.has(activeFolder) ? activeFolder : ALL_FOLDERS;
  // 回到「全部」要记下来，不然之后再建文件夹，视图会自己跳回原来那个筛选；文件夹还没读到时不动
  useEffect(() => { if (list && folderFilter !== activeFolder) setActiveFolder(folderFilter); }, [list, folderFilter, activeFolder]);
  const currentFolder = folderById.get(folderFilter) ?? null;
  // 隐私模式下文件夹名也是内容，按顺序叫「文件夹 1、2…」
  const nameOf = (folder: RecordFolder) => privacy ? `文件夹 ${list!.folders.indexOf(folder) + 1}` : folder.name;
  const folderRecords = useMemo(() => (folderFilter === REPEATED ? repeated.records : folderFilter === REMOVED ? removedRecords : folderFilter === BACKED_UP ? backedRecords : list ? filterByFolder(records, list, folderFilter, keptKeys) : records), [records, list, folderFilter, keptKeys, repeated, removedRecords, backedRecords]);
  const folderCounts = useMemo(() => (list ? countByFolder(records, list) : null), [records, list]);
  const changeFolders = (update: (current: RecordFolderList) => RecordFolderList) => onChangeFolders?.(update);
  const keepInView = (targets: PersonalVideoRecord[]) => {
    if (folderFilter !== ALL_FOLDERS) setKeptKeys((current) => new Set([...current, ...targets.map(folderKey)]));
  };
  const moveRecords = (targets: PersonalVideoRecord[], folderId: string | null) => {
    keepInView(targets);
    changeFolders((current) => moveToFolder(current, targets, folderId));
  };
  const openFolderMenu = (targets: PersonalVideoRecord[], at: MenuPoint, done?: () => void) => {
    if (!list || targets.length === 0) return;
    const filedIn = (record: PersonalVideoRecord) => {
      const id = list.items[folderKey(record)];
      return id && folderById.has(id) ? id : null;
    };
    const allIn = (id: string | null) => targets.every((record) => filedIn(record) === id);
    const entries: MenuEntry[] = list.folders.map((folder) => ({
      id: folder.id,
      label: folder.name,
      icon: <Folder color={color.textSecondary} size={14} />,
      disabled: allIn(folder.id) ? "已经在这个文件夹里" : null,
      onSelect: () => { moveRecords(targets, folder.id); done?.(); },
    }));
    if (list.folders.length) {
      entries.push(
        { id: "remove", label: "移出文件夹", icon: <FolderMinus color={color.textSecondary} size={14} />, disabled: allIn(null) ? "还没放进文件夹" : null, onSelect: () => { moveRecords(targets, null); done?.(); } },
        { id: "separator", separator: true },
      );
    }
    entries.push({
      id: "create",
      label: "新建文件夹并放进去…",
      icon: <FolderPlus color={color.textSecondary} size={14} />,
      disabled: list.folders.length >= FOLDERS_MAX ? `最多建 ${FOLDERS_MAX} 个文件夹` : null,
      onSelect: () => setFolderDialog({ mode: "create", move: targets }),
    });
    const backupId = targets.length === 1 && !done && backup.value ? analysisVideoIdOf(targets[0]!) : null;
    if (backupId) entries.push({ id: "backup-separator", separator: true }, backedUp(targets[0]!)
      ? { id: "backup", label: "删除原片备份…", icon: <Trash2 color={color.textSecondary} size={14} />, onSelect: () => setBackupTarget({ ids: [backupId], scope: "这个作品" }) }
      : { id: "backup", label: "备份原片", icon: <HardDriveDownload color={color.textSecondary} size={14} />, onSelect: () => { setBackupTarget({ ids: [backupId], scope: "这个作品" }); void backup.act("add", [backupId]); } });
    menu.open(at, entries, list.folders.length > 12 ? { search: "搜文件夹" } : undefined);
  };
  const openAllFolders = (at: MenuPoint) => {
    if (!list) return;
    const extraEntries: MenuEntry[] = extras.filter((item) => item.count).map((item) => ({
      id: item.id, label: item.label, hint: item.count.toLocaleString("zh-CN"),
      icon: folderFilter === item.id ? <Check color={color.cyan} size={14} /> : item.id === REMOVED ? <Unlink color={color.textSecondary} size={14} /> : item.id === BACKED_UP ? <HardDriveDownload color={color.textSecondary} size={14} /> : <Copy color={color.textSecondary} size={14} />,
      onSelect: () => setActiveFolder(item.id),
    }));
    if (extraEntries.length) extraEntries.push({ id: "extra-separator", separator: true });
    menu.open(at, extraEntries.concat(list.folders.map((folder) => ({
      id: folder.id,
      label: nameOf(folder),
      hint: (folderCounts?.get(folder.id) ?? 0).toLocaleString("zh-CN"),
      icon: folder.id === folderFilter ? <Check color={color.cyan} size={14} /> : <Folder color={color.textSecondary} size={14} />,
      onSelect: () => { setLeadFolder(folder.id); setActiveFolder(folder.id); },
    } as MenuEntry))).concat(privacy ? [] : [
      { id: "separator", separator: true },
      {
        id: "create",
        label: "新建文件夹…",
        icon: <FolderPlus color={color.textSecondary} size={14} />,
        disabled: list.folders.length >= FOLDERS_MAX ? `最多建 ${FOLDERS_MAX} 个文件夹` : null,
        onSelect: () => setFolderDialog({ mode: "create" }),
      },
    ]), { search: "搜文件夹" });
  };
  const openChipMenu = (folder: RecordFolder, at: MenuPoint) => menu.open(at, [
    { id: "rename", label: "重命名", icon: <Pencil color={color.textSecondary} size={14} />, onSelect: () => setFolderDialog({ mode: "rename", folder }) },
    { id: "delete", label: "删除文件夹", danger: true, icon: <Trash2 color={color.danger} size={14} />, onSelect: () => setFolderDialog({ mode: "delete", folder, count: folderCounts?.get(folder.id) ?? 0 }) },
  ]);
  const createFolder = (name: string, move?: PersonalVideoRecord[]) => {
    const id = newFolderId();
    if (move) keepInView(move);
    changeFolders((current) => {
      const added = addFolder(current, name, id);
      return move ? moveToFolder(added, move, id) : added;
    });
    if (move && selectMode === "folder") setSelected(new Set());
    setFolderDialog(null);
  };
  // 最后一行不满时 flex:1 会把卡片拉宽，限成一列宽
  const cellStyle = useMemo(() => Platform.OS === "web" ? ({ maxWidth: `calc((100% - ${(columns - 1) * gap}px) / ${columns})` } as object) : null, [columns, gap]);
  // 滚动条要按全部记录的总高度算才拖得动：没有 getItemLayout 时列表只把量过的行算进滚动范围，拖到底会一截截往外长。
  // 每行差不多一样高（封面宽高比固定、标题限两行），量第一行就能推出所有行的位置。只认第一行：海报、内容年志的列表行
  // 会差一两像素，谁挂上来都改一次的话，行高在几个值之间来回翻，滚动时渲染窗口算偏、整屏空白
  const [rowFrame, setRowFrame] = useState<{ start: number; length: number } | null>(null);
  // 列表在视口上下各渲染十屏，四五千个节点；一张封面加载完、一行新挂上，浏览器就要把这些行全部重排一遍，滚动掉到三十帧。
  // 量到行高以后挂上的行交给 content-visibility：不在屏幕附近就跳过排版和绘制，占位高度就是量到的行高，滚到时不会跳。
  // 它自带绘制隔离，悬停上浮的卡片和阴影会被行边裁掉，overflowClipMargin 留出余量
  const rowFrameRef = useRef(rowFrame);
  rowFrameRef.current = rowFrame;
  const RowCell = useMemo(() => function RowCell({ index, onLayout, children, style }: CellRendererProps<PersonalVideoRecord>) {
    const frame = rowFrameRef.current;
    const skip = Platform.OS === "web" && frame ? { contentVisibility: "auto", containIntrinsicSize: `auto ${frame.length}px`, overflowClipMargin: 24 } as object : null;
    return <View style={[style, skip]} onLayout={(event) => {
      onLayout?.(event);
      const { y, height } = event.nativeEvent.layout;
      const start = y - index * height;
      // 换风格后行高跟着变，这次重渲染整页卡片；放进 transition 分片做，不卡住正在播的转场动画
      if (index === 0 && height > 0) startTransition(() => setRowFrame((current) => current && Math.abs(current.start - start) < 1 && Math.abs(current.length - height) < 0.5 ? current : { start, length: height }));
    }}>{children}</View>;
  }, []);
  const getItemLayout = useMemo(() => rowFrame
    ? (_: unknown, index: number) => ({ index, length: rowFrame.length, offset: rowFrame.start + rowFrame.length * index })
    : undefined, [rowFrame]);
  // 卡片是 memo 的：读取、接收聊天时状态每变一次整页都要重渲染，几百张卡片跟着重画一遍要一两百毫秒。
  // 外面传进来的回调每次都是新函数，这里换成引用不变、调用时取最新那份的版本
  const latest = useRef({ onDownloadRecord, onOpenRecord, openLive, openFolderMenu, openBundle, commentsConnection, onOpenSettings });
  latest.current = { onDownloadRecord, onOpenRecord, openLive, openFolderMenu, openBundle, commentsConnection, onOpenSettings };
  const handlers = useMemo(() => ({
    download: (record: PersonalVideoRecord) => latest.current.onDownloadRecord!(record),
    analyze: (record: PersonalVideoRecord) => {
      if (latest.current.commentsConnection) setAnalysisRecord(record);
      else latest.current.onOpenSettings();
    },
    open: (url: string) => latest.current.onOpenRecord(url),
    live: (record: PersonalVideoRecord) => { latest.current.openLive?.(record); },
    openRecord: (record: PersonalVideoRecord) => { if (record.url) void latest.current.onOpenRecord(record.url); },
    folder: (record: PersonalVideoRecord, at: MenuPoint) => latest.current.openFolderMenu([record], at),
    bundle: (record: PersonalVideoRecord) => latest.current.openBundle([record]),
  }), []);
  // 播放器的上一条/下一条和批量下载都跟着当前文件夹和搜索结果走
  const shownRecords = useMemo(() => searchRecords(folderRecords, query), [folderRecords, query]);
  const searching = query.trim().length > 0;
  const listRef = useRef<FlatList<PersonalVideoRecord>>(null);
  const flipRail = useRef<FlipRailHandle>(null);
  // 快翻一跳就是几百屏，换栏目、文件夹或搜索词还停在原来的高度会直接落到新列表的底部
  useEffect(() => { if (flip) listRef.current?.scrollToOffset({ offset: 0, animated: false }); }, [flip, label, folderFilter, query]);
  // 看过多次按次数排，不按时间
  const flipDated = activeType === "watch_history" && folderFilter !== REPEATED;
  const sections = useMemo(() => flip ? flipSections(shownRecords, flipDated) : [], [flip, shownRecords, flipDated]);
  const jumpTo = (index: number) => {
    if (rowFrame) listRef.current?.scrollToOffset({ offset: rowFrame.start + rowFrame.length * Math.floor(index / columns), animated: false });
  };
  // 成就「内容搜索」：搜索词停下一秒、有结果才算一次有效搜索，同一个词不重复算；「找回那一条」是在搜索结果里点开播放
  const countedSearch = useRef("");
  const searchHit = searching && shownRecords.length > 0;
  useEffect(() => {
    const words = query.trim();
    if (!searchHit || words === countedSearch.current) return;
    const timer = setTimeout(() => { countedSearch.current = words; countAchievement("search"); }, 1000);
    return () => clearTimeout(timer);
  }, [query, searchHit]);
  const playRecord = useCallback((record: PersonalVideoRecord) => {
    if (searching) unlockAchievement("found-it");
    setPlayingRecord({ record });
  }, [searching]);
  // 范围就是眼前这份列表（栏目、文件夹、搜索词）；播放器里的「下一条」顺着打乱的顺序走，看完一轮前不重复
  const playRandom = () => {
    const shuffled = shuffleVideoFeed(shownRecords.filter((record) => !removedOf(record) || backedUp(record)));
    if (shuffled[0]) setPlayingRecord({ record: shuffled[0], shuffled });
  };
  // 喜欢和收藏的时间是上次播放的时间，不是点赞收藏的时间，拿来说「最早一条」会误导
  const earliest = useMemo(() => activeType === "watch_history" ? earliestRecordDate(records) : null, [activeType, records]);
  const candidates = useMemo(() => uniqueDownloadVideos(shownRecords), [shownRecords]);
  // 按钮按全部记录决定显不显示：跟着搜索结果来回出现会让搜索框左右跳，多选时还会找不到「退出多选」
  const hasDownloadable = useMemo(() => uniqueDownloadVideos(records).length > 0, [records]);
  // 一万多条逐条解析网址要好几毫秒，没勾的时候（绝大多数时候）别算；换风格、收消息时这页会整页重渲染
  const chosen = useMemo(() => selected.size ? candidates.filter((record) => selected.has(videoDownloadKey(record)!)) : [], [candidates, selected]);
  const chosenRecords = selectMode === "folder" ? shownRecords.filter((record) => selected.has(record.id)) : [];
  const bundleChosen = useMemo(() => {
    if (selectMode !== "bundle" || !selected.size) return [];
    const remaining = new Set(selected);
    return shownRecords.filter(record => remaining.delete(mediaBundleSelectionKey(record)));
  }, [selectMode, selected, shownRecords]);
  const analyzable = chosen.flatMap((record) => {
    const videoId = analysisVideoIdOf(record);
    return videoId ? [{ videoId, title: record.title ?? "" }] : [];
  });
  const openBackup = (targets: PersonalVideoRecord[], scope: string) => setBackupTarget({ scope, ids: [...new Set(targets.flatMap((record) => analysisVideoIdOf(record) ?? []))] });
  // 整理不限条数，常开着连勾几十条：同一条、勾选状态没变就给同一个对象，卡片的 memo 才拦得住，勾一下只重画那一张
  const folderSelections = useRef(new Map<string, RecordSelection>());
  useEffect(() => { folderSelections.current.clear(); }, [selectMode]);
  const selectionFor = (record: PersonalVideoRecord): RecordSelection | undefined => {
    if (!selectMode) return undefined;
    if (selectMode === "folder") {
      const checked = selected.has(record.id);
      const cacheKey = `${checked ? "1" : "0"}${record.id}`;
      let selection = folderSelections.current.get(cacheKey);
      if (!selection) {
        selection = {
          checked,
          disabled: false,
          toggle: () => setSelected((current) => {
            const next = new Set(current);
            if (!next.delete(record.id)) next.add(record.id);
            return next;
          }),
        };
        folderSelections.current.set(cacheKey, selection);
      }
      return selection;
    }
    const key = selectMode === "bundle" ? mediaBundleSelectionKey(record) : videoDownloadKey(record);
    return {
      checked: Boolean(key && selected.has(key)),
      disabled: !key,
      toggle: () => {
        if (!key) return;
        setSelected((current) => {
          const next = new Set(current);
          if (!next.delete(key)) next.add(key);
          return next;
        });
      },
    };
  };

  const galleryMeta = searching
    ? `在 ${folderRecords.length} 条记录里找到 ${shownRecords.length} 条${earliest ? `，本机最早一条是 ${formatLongDate(earliest)}` : ""}`
    : currentFolder ? `「${nameOf(currentFolder)}」里有 ${folderCounts?.get(currentFolder.id) ?? 0} 个作品，全部共有 ${records.length} 条记录`
    : folderFilter === REPEATED ? (counterpart ? `${repeated.records.length} 个作品同时在喜欢和收藏里` : `${repeated.records.length} 个作品分开看过不止一次，次数多的在前`)
    : folderFilter === REMOVED ? `${removedRecords.length} 个作品已经删除或不可见${backup.value ? `，其中 ${removedRecords.filter(backedUp).length} 个本机有原片备份` : ""}`
    : folderFilter === BACKED_UP ? `${backedRecords.length} 条记录的原片在本机，断网也能播`
    : folderFilter === UNFILED ? `还有 ${folderCounts?.get(UNFILED) ?? 0} 条没放进文件夹`
    : feedFiltered ? `刷视频时碰到的 ${records.length} 条，新的在前`
    : `${sourceLabel} · ${status?.message ?? `${records.length} 条本地记录`}`;
  const folderBar = list && folderCounts && records.length > 0 ? (
    <FolderBar
      active={folderFilter}
      lead={leadFolder}
      onMore={openAllFolders}
      counts={folderCounts}
      error={folderError}
      list={list}
      nameOf={nameOf}
      onChipMenu={openChipMenu}
      onCreate={() => setFolderDialog({ mode: "create" })}
      onDelete={(folder) => setFolderDialog({ mode: "delete", folder, count: folderCounts.get(folder.id) ?? 0 })}
      onRename={(folder) => setFolderDialog({ mode: "rename", folder })}
      onSelect={setActiveFolder}
      privacy={privacy}
      total={records.length}
      extras={extras}
    />
  ) : null;
  const inlineFolders = compactHeader && folderBar !== null;

  return (
    <>
    {selectMode === "folder" ? <View {...ws("w-batch")} style={styles.batchToolbar}>
      <Text style={styles.batchMeta}>已选 {chosenRecords.length} 条</Text>
      <View style={styles.batchActions}>
        <Pressable {...ws("btn")} accessibilityRole="button" onPress={() => setSelected(new Set(shownRecords.map((record) => record.id)))} style={styles.batchButton}>
          <Text style={styles.batchButtonText}>全选这 {shownRecords.length} 条</Text>
        </Pressable>
        <Pressable {...ws("btn")} accessibilityRole="button" onPress={() => setSelected(new Set())} style={styles.batchButton}><Text style={styles.batchButtonText}>清空选择</Text></Pressable>
        <Pressable {...ws("btn-solid")} accessibilityRole="button" accessibilityState={{ disabled: chosenRecords.length === 0 }} disabled={chosenRecords.length === 0}
          onPress={(event) => openFolderMenu(chosenRecords, pointBelow(event), () => setSelected(new Set()))}
          style={[styles.batchButton, styles.batchPrimary, chosenRecords.length === 0 && styles.buttonDisabled]}>
          <FolderInput size={14} color={color.buttonText} /><Text style={styles.batchPrimaryText}>移到文件夹（{chosenRecords.length}）</Text>
        </Pressable>
      </View>
      <Text style={styles.batchHint}>勾选要整理的视频，再点「移到文件夹」{activeType === "watch_history" ? "；看过多次的视频在文件夹里只显示一次" : ""}。</Text>
    </View> : null}
    {selectMode === "download" ? <View {...ws("w-batch")} style={styles.batchToolbar}>
      <Text style={styles.batchMeta}>已选 {chosen.length} / {candidates.length} 个可下载视频</Text>
      <BatchDownloadRangePicker key={`${folderFilter}:${query}`} candidates={candidates} onSelect={setSelected} />
      <View style={styles.batchActions}>
        <Pressable {...ws("btn")} accessibilityRole="button" onPress={() => setSelected(new Set())} style={styles.batchButton}><Text style={styles.batchButtonText}>清空选择</Text></Pressable>
        <Pressable {...ws("btn")} accessibilityRole="button" accessibilityState={{ disabled: analyzable.length === 0 }} disabled={analyzable.length === 0}
          onPress={() => { if (!commentsConnection) { onOpenSettings(); return; } setPlayingRecord(null); setAnalysisBatch(analyzable); }}
          style={[styles.batchButton, analyzable.length === 0 && styles.buttonDisabled]}>
          <Sparkles size={14} color={color.textSecondary} /><Text style={styles.batchButtonText}>解析所选（{analyzable.length}）</Text>
        </Pressable>
        {backup.value ? <Pressable {...ws("btn")} accessibilityRole="button" accessibilityState={{ disabled: analyzable.length === 0 }} disabled={analyzable.length === 0}
          onPress={() => openBackup(chosen, "选中的")} style={[styles.batchButton, analyzable.length === 0 && styles.buttonDisabled]}>
          <HardDriveDownload size={14} color={color.textSecondary} /><Text style={styles.batchButtonText}>原片备份（{analyzable.length}）</Text>
        </Pressable> : null}
        <Pressable {...ws("btn-solid")} accessibilityRole="button" accessibilityState={{ disabled: chosen.length === 0 }} disabled={chosen.length === 0}
          onPress={() => { if (!commentsConnection) { onOpenSettings(); return; } setPlayingRecord(null); setBatchRecords(chosen); }}
          style={[styles.batchButton, styles.batchPrimary, chosen.length === 0 && styles.buttonDisabled]}>
          <Download size={14} color={color.buttonText} /><Text style={styles.batchPrimaryText}>下载所选（{chosen.length}）</Text>
        </Pressable>
      </View>
      <Text style={styles.batchHint}>重复作品只选一次，图文、直播和无有效链接的记录会跳过。每个 ZIP 最多 50 个视频、合计 500 MB；解析一次最多 100 条，排队一条一条做{backup.value ? "；原片备份会自动分批，存好后断网也能播" : ""}。</Text>
    </View> : null}
    {selectMode === "bundle" && <View {...ws("w-batch")} style={styles.batchToolbar}>
      <Text accessibilityLiveRegion="polite" style={styles.batchMeta}>已选 {bundleChosen.length} 条{bundleChosen.length > MAX_BUNDLE_ITEMS ? "，请减少到 40 条以内" : ""}</Text>
      <View style={styles.batchActions}>
        <Pressable {...ws("btn")} accessibilityRole="button" style={styles.batchButton} onPress={() => setSelected(new Set())}>
          <Text style={styles.batchButtonText}>清空选择</Text>
        </Pressable>
        <Pressable {...ws("btn-solid")} accessibilityRole="button" disabled={!bundleChosen.length || bundleChosen.length > MAX_BUNDLE_ITEMS}
          onPress={() => openBundle(bundleChosen)} style={[styles.batchButton, styles.batchPrimary,
            (!bundleChosen.length || bundleChosen.length > MAX_BUNDLE_ITEMS) && styles.buttonDisabled]}>
          <Download size={14} color={color.buttonText} /><Text style={styles.batchPrimaryText}>导出所选素材</Text>
        </Pressable>
      </View>
      <Text style={styles.batchHint}>每包 1 至 40 条、最多 64 MiB。图文和无音轨作品会跳过。</Text>
    </View>}
    <FlatList
      testID="record-grid"
      key={`${layout}:${columns}`}
      ref={listRef}
      onLayout={(event) => setListWidth(Math.round(event.nativeEvent.layout.width))}
      columnWrapperStyle={layout === "list" ? undefined : flip ? { gap } : styles.gridRow}
      // 快翻一屏六七十张，默认上下各留十屏就是上千张封面
      windowSize={flip ? 7 : undefined}
      onScroll={flip && rowFrame ? (event) => flipRail.current?.show(flipTopIndex(event.nativeEvent.contentOffset.y, rowFrame, columns)) : undefined}
      contentContainerStyle={[styles.galleryContent, mobile && styles.galleryContentMobile, flip && sections.length > 1 && { paddingRight: 28 + FLIP_RAIL_WIDTH }, shownRecords.length === 0 && styles.galleryContentEmpty]}
      data={shownRecords}
      CellRendererComponent={RowCell}
      getItemLayout={getItemLayout}
      keyExtractor={(item) => item.id}
      ListHeaderComponent={(
        <>
        <View {...fx({ motion: "rise", ws: "w-ghead" })} style={styles.galleryHeader}>
          {inlineFolders ? <View style={styles.galleryHeaderCopy}>{folderBar}</View> : (
            <View style={styles.galleryHeaderCopy}>
              <Text {...ws("w-gtitle")} style={styles.galleryTitle}>{label}</Text>
              <Text {...ws("mono")} style={styles.galleryMeta}>{galleryMeta}</Text>
            </View>
          )}
          {records.length > 0 && !privacy ? (
            <GallerySearch label="搜索记录" placeholder="搜标题、作者、话题或音乐" value={query} onChange={setQuery} />
          ) : null}
          {onSearchAll && !privacy && !selectMode ? <Pressable {...ws("btn")} accessibilityRole="button" onPress={() => onSearchAll(query)} style={styles.batchButton}>
            <Search size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>搜全部抖音记录</Text>
          </Pressable> : null}
          {live && Platform.OS === "web" && !privacy ? <LiveRoomEntry onEnter={setLiveTarget} /> : null}
          {selectMode === "folder" || (list && !privacy && records.length > 0) ? <Pressable {...ws("btn")} accessibilityRole="button"
            onPress={() => { setSelectMode(selectMode === "folder" ? null : "folder"); setSelected(new Set()); }} style={styles.batchButton}>
            <FolderInput size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>{selectMode === "folder" ? "退出整理" : "整理"}</Text>
          </Pressable> : null}
          {Platform.OS === "web" && !privacy && (selectMode === "download" || hasDownloadable) ? <Pressable {...ws("btn")} accessibilityRole="button"
            onPress={() => { setSelectMode(selectMode === "download" ? null : "download"); setSelected(new Set()); }} style={styles.batchButton}>
            <Download size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>{selectMode === "download" ? "退出多选" : "批量下载"}</Text>
          </Pressable> : null}
          {canExportBundle && (selectMode === "bundle" || records.length > 0) && <Pressable {...ws("btn")} accessibilityRole="button"
            onPress={() => { setSelectMode(selectMode === "bundle" ? null : "bundle"); setSelected(new Set()); }} style={styles.batchButton}>
            <Download size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>{selectMode === "bundle" ? "退出素材选择" : "批量导出素材"}</Text>
          </Pressable>}
          {/* 和批量下载用同一套勾选；有一批在跑时这个钮改成看进度 */}
          {Platform.OS === "web" && !privacy && !selectMode && (analysisBatchRunning || hasDownloadable) ? <Pressable {...ws("btn")} accessibilityRole="button"
            onPress={() => { if (analysisBatchRunning) setAnalysisBatch([]); else { setSelectMode("download"); setSelected(new Set()); } }} style={styles.batchButton}>
            <Sparkles size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>{analysisBatchRunning ? "解析进度" : "批量解析"}</Text>
          </Pressable> : null}
          {Platform.OS === "web" && onLoadVideo && !live && !privacy && !selectMode && folderFilter !== REMOVED && records.length > 0 ? <Pressable {...ws("btn")} accessibilityRole="button"
            accessibilityState={{ disabled: shownRecords.length === 0 }} disabled={shownRecords.length === 0}
            onPress={playRandom} style={[styles.batchButton, shownRecords.length === 0 && styles.buttonDisabled]}>
            <Shuffle size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>随机回看</Text>
          </Pressable> : null}
          {checkedType && checks.value && !privacy && !selectMode && records.length > 0 ? <Pressable {...ws("btn")} accessibilityRole="button" onPress={() => setChecksOpen(true)} style={styles.batchButton}>
            <Unlink size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>{checks.value.running && checks.value.type === checkedType
              ? `检查中 ${Math.floor(checks.value.lists[checkedType].done / Math.max(1, checks.value.lists[checkedType].total) * 100)}%` : "检查失效"}</Text>
          </Pressable> : null}
          {backup.value && list && !privacy && !selectMode && hasDownloadable ? <Pressable {...ws("btn")} accessibilityRole="button" style={styles.batchButton}
            onPress={() => openBackup(shownRecords, searching ? "搜到的" : currentFolder ? `「${nameOf(currentFolder)}」` : extras.find((item) => item.id === folderFilter)?.label ?? (folderFilter === UNFILED ? "未分区" : label))}>
            <HardDriveDownload size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>{backup.value.running ? `备份中，剩 ${backup.value.queue.length} 个` : backup.value.queue.length ? "备份已停下" : "原片备份"}</Text>
          </Pressable> : null}
          <LibraryLayoutSwitch layout={layout} options={Platform.OS === "web" ? ["grid", "flip", "list"] : ["grid", "list"]} onChange={setLayout} />
        </View>
        {inlineFolders && (searching || folderFilter !== ALL_FOLDERS) ? <Text {...ws("mono w-gmeta")} style={[styles.galleryMeta, styles.galleryMetaBelow]}>{galleryMeta}</Text> : null}
        {live && Platform.OS === "web" && !privacy && commentsConnection ? <FollowingLiveRow connection={commentsConnection} onEnter={setLiveTarget} /> : null}
        {folderBar ? (inlineFolders ? null : folderBar) : !list && folderError && onChangeFolders && Platform.OS === "web" && records.length > 0 ? (
          // 文件夹第一次就没读到：说一声，给个重读，不然文件夹整个不见了也不知道为什么
          <View style={[styles.folderBar, styles.folderRetry]}>
            <Text accessibilityRole="alert" style={styles.folderRetryText}>{folderError}</Text>
            {onRetryFolders ? (
              <Pressable {...ws("btn small")} accessibilityRole="button" onPress={onRetryFolders} style={({ pressed }) => [styles.folderAction, pressed && styles.buttonPressed, webPointer]}>
                <RefreshCw color={color.textSecondary} size={13} />
                <Text style={styles.folderActionText}>重新读取文件夹</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        </>
      )}
      ListEmptyComponent={searching ? (
        <View {...fx({ motion: "rise" })} style={styles.emptyState}>
          <View {...ws("w-emptyicon")} style={styles.emptyIcon}><Search color={color.cyan} size={24} /></View>
          <Text {...ws("w-emptytitle")} style={styles.emptyTitle}>没找到「{query.trim()}」</Text>
          <Text style={styles.emptyDetail}>
            {currentFolder ? `现在只在「${nameOf(currentFolder)}」里找。` : folderFilter === UNFILED ? "现在只在没放进文件夹的记录里找。" : extras.some((item) => item.id === folderFilter) ? `现在只在「${extras.find((item) => item.id === folderFilter)!.label}」里找。` : ""}
            换个词或少输几个词试试。只能搜到读进本机的记录{earliest ? `，最早一条是 ${formatLongDate(earliest)}` : ""}。
          </Text>
          <Pressable
            {...ws("btn-solid")}
            accessibilityRole="button"
            onPress={() => setQuery("")}
            style={({ pressed }) => [styles.emptyButton, pressed && styles.buttonPressed, webPointer]}
          >
            <Text style={styles.emptyButtonText}>清空搜索</Text>
          </Pressable>
        </View>
      ) : folderFilter !== ALL_FOLDERS && records.length > 0 ? (
        <View {...fx({ motion: "rise" })} style={styles.emptyState} testID="record-folder-empty">
          <View {...ws("w-emptyicon")} style={styles.emptyIcon}><Folder color={color.cyan} size={24} /></View>
          <Text {...ws("w-emptytitle")} style={styles.emptyTitle}>{currentFolder ? `「${nameOf(currentFolder)}」还是空的` : "都放进文件夹了"}</Text>
          <Text style={styles.emptyDetail}>
            {!currentFolder
              ? "每条记录都有自己的文件夹了。"
              : privacy ? "关掉隐私模式以后，才能往文件夹里放视频。"
              : layout === "grid" ? "回到「全部」，把鼠标移到视频上点右上角的文件夹按钮，或者右键视频，就能放进来；点「整理」可以一次勾好几条。"
              : "回到「全部」，右键视频就能放进来；点「整理」可以一次勾好几条。"}
          </Text>
          <Pressable
            {...ws("btn-solid")}
            accessibilityRole="button"
            onPress={() => setActiveFolder(ALL_FOLDERS)}
            style={({ pressed }) => [styles.emptyButton, pressed && styles.buttonPressed, webPointer]}
          >
            <Text style={styles.emptyButtonText}>看全部</Text>
          </Pressable>
        </View>
      ) : feedFiltered ? (
        <View {...fx({ motion: "rise" })} style={styles.emptyState} testID="feed-filtered-empty">
          <View {...ws("w-emptyicon")} style={styles.emptyIcon}><Funnel color={color.cyan} size={24} /></View>
          <Text {...ws("w-emptytitle")} style={styles.emptyTitle}>还没有挡掉的视频</Text>
          <Text style={styles.emptyDetail}>到设置里的「推荐流」写好词条、选好过滤方式，以后在软件里刷视频命中的会出现在这里；装上浏览器扩展后，抖音网页里命中的也会进来。和观看记录一样能播放、能下载。</Text>
          {onOpenPreferences ? (
            <Pressable
              {...ws("btn-solid")}
              accessibilityRole="button"
              onPress={onOpenPreferences}
              style={({ pressed }) => [styles.emptyButton, pressed && styles.buttonPressed, webPointer]}
            >
              <Settings color={color.black} size={18} />
              <Text style={styles.emptyButtonText}>打开设置</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View {...fx({ motion: "rise" })} style={styles.emptyState}>
          <View {...ws("w-emptyicon")} style={styles.emptyIcon}><Play color={color.cyan} fill={color.cyan} size={24} /></View>
          <Text {...ws("w-emptytitle")} style={styles.emptyTitle}>{label}还没有内容</Text>
          <Text style={styles.emptyDetail}>返回账号与采集页面读取本地记录。</Text>
          <Pressable
            {...ws("btn-solid")}
            accessibilityRole="button"
            onPress={onOpenSettings}
            style={({ pressed }) => [styles.emptyButton, pressed && styles.buttonPressed, webPointer]}
          >
            <Plug color={color.black} size={18} />
            <Text style={styles.emptyButtonText}>账号与采集</Text>
          </Pressable>
        </View>
      )}
      numColumns={layout === "list" ? 1 : columns}
      renderItem={({ item }) => {
        const filedIn = list && !privacy ? folderById.get(list.items[folderKey(item)] ?? "")?.name : undefined;
        // 「全部」里标出放在哪个文件夹；文件夹（或未分区）里只给刚移走、还留在原处的那几条标出新去处
        const folderName = folderFilter === ALL_FOLDERS || extras.some((extra) => extra.id === folderFilter) || !list || privacy ? filedIn
          : keptKeys.has(folderKey(item)) && (list.items[folderKey(item)] ?? UNFILED) !== folderFilter ? filedIn ?? "未分区"
          : undefined;
        const onFolderMenu = list && !privacy ? handlers.folder : undefined;
        const gone = removedOf(item);
        const note = folderFilter === REPEATED && !counterpart ? `看过 ${repeated.times.get(workKey(item))} 次` : gone ? `${REMOVED_LABEL[gone]}${backedUp(item) ? " · 有备份" : ""}` : backedUp(item) && !item.feedFilter ? "已备份" : undefined;
        const onAnalyze = Platform.OS === "web" && !privacy && analysisVideoIdOf(item) ? handlers.analyze : undefined;
        const onBundle = canExportBundle && item.mediaType !== "live" ? handlers.bundle : undefined;
        if (flip) {
          const selection = selectionFor(item);
          return <FlipTile note={note} record={item} cellStyle={cellStyle} privacy={privacy} coverConnection={commentsConnection} coverOwner={coverOwner}
            selection={selection} selectionMark={selection ? <SelectionMark selection={selection} /> : undefined} onFolderMenu={onFolderMenu}
            onPress={privacy ? undefined : item.mediaType === "live" ? openLive && handlers.live : onLoadVideo ? playRecord : item.url ? handlers.openRecord : undefined} />;
        }
        return layout === "grid"
          ? <RecordTile
              note={note}
              cellStyle={cellStyle}
              selection={selectionFor(item)}
              downloadState={downloadStates[item.id] ?? "idle"}
              filedIn={filedIn}
              folderName={folderName}
              onDownloadRecord={item.mediaType === "live" || !onDownloadRecord ? undefined : handlers.download}
              onAnalyze={onAnalyze}
              onBundle={onBundle}
              onFolderMenu={onFolderMenu}
              onPlayRecord={item.mediaType === "live" ? openLive && handlers.live : onLoadVideo ? playRecord : undefined}
              onOpenRecord={handlers.open}
              privacy={privacy}
              record={item}
              coverConnection={commentsConnection}
              coverOwner={coverOwner}
              type={activeType}
              enter={enterOrder.get(item.id)}
            />
          : <RecordRow note={note} enter={enterOrder.get(item.id)} folderName={folderName} onFolderMenu={onFolderMenu} onAnalyze={onAnalyze} onBundle={onBundle} selection={selectionFor(item)} onOpenRecord={handlers.open} privacy={privacy} record={item} type={activeType} coverConnection={commentsConnection} coverOwner={coverOwner} />;
      }}
      // 上万条记录靠滚轮翻太慢，留一条常驻、能拖的滚动条（样式见 motionCss 的 data-scrollbar）
      {...{ dataSet: { scrollbar: "" } }}
    />
    {flip ? <FlipRail ref={flipRail} columns={columns} sections={sections} records={shownRecords} dated={flipDated} onJump={jumpTo} /> : null}
    {analysisId && analysisRecord && commentsConnection && !playingRecord && !privacy ? (
      <VideoAnalysisDialog key={`${accountId}-${analysisId}`} accountId={accountId} connection={commentsConnection} videoId={analysisId}
        title={analysisRecord.title} onClose={() => setAnalysisRecord(null)}
        onSeek={onLoadVideo ? startMs => setPlayingRecord({ record: analysisRecord, startMs }) : undefined} />
    ) : null}
    {Platform.OS === "web" && playingRecord && !privacy && onLoadVideo ? (
      <RecordVideoPlayer record={playingRecord.record} initialTimeMs={playingRecord.startMs} records={playingRecord.shuffled ?? shownRecords}
        title={playingRecord.shuffled ? `随机回看 · ${currentFolder ? nameOf(currentFolder) : label}` : undefined} onLoadVideo={onLoadVideo} commentsConnection={commentsConnection} accountId={accountId} onOpenRecord={onOpenRecord} onClose={() => setPlayingRecord(null)}
        onDownload={onDownloadRecord ? (record) => void onDownloadRecord(record, true) : undefined} downloadStates={downloadStates} />
    ) : null}
    {liveTarget && Platform.OS === "web" && !privacy ? (
      <LiveRoomPlayer target={liveTarget} connection={commentsConnection ?? null} onClose={() => setLiveTarget(null)} onOpenRecord={onOpenRecord} onOpenSettings={onOpenSettings} />
    ) : null}
    {analysisBatch && commentsConnection && !privacy ? <VideoAnalysisBatchDialog accountId={accountId} connection={commentsConnection} items={analysisBatch}
      onClose={() => setAnalysisBatch(null)} onRunning={setAnalysisBatchRunning}
      // 排上队了就退出多选：勾选已经用完，「解析进度」的入口也要等退出多选才露出来
      onStarted={() => { setSelectMode(null); setSelected(new Set()); }} /> : null}
    {bundleRecords && commentsConnection && canExportBundle && <MediaBundleDialog records={bundleRecords} connection={commentsConnection}
      accountId={accountId} onClose={() => setBundleRecords(null)} />}
    {batchRecords && commentsConnection ? <BatchVideoDownloadDialog records={batchRecords} connection={commentsConnection} privacy={privacy} onClose={(saved) => {
      setBatchRecords(null);
      if (saved.length) setSelected((current) => {
        const next = new Set(current);
        for (const record of saved) next.delete(videoDownloadKey(record)!);
        return next;
      });
    }} /> : null}
    {folderDialog && list ? (
      <FolderDialog
        douyin={activeType === "favorite_videos" && !live}
        list={list}
        onCancel={() => setFolderDialog(null)}
        onCreate={createFolder}
        onDelete={(folder) => { changeFolders((current) => removeFolder(current, folder.id)); setFolderDialog(null); }}
        onRename={(folder, name) => { changeFolders((current) => renameFolder(current, folder.id, name)); setFolderDialog(null); }}
        state={folderDialog}
      />
    ) : null}
    {checksOpen && checkedType ? <RecordChecksDialog checks={checks} type={checkedType} label={label} removedCount={removedRecords.length}
      onShow={() => { setActiveFolder(REMOVED); setChecksOpen(false); }} onClose={() => setChecksOpen(false)} /> : null}
    {backupTarget && !privacy ? <OriginalBackupDialog backup={backup} targets={backupTarget.ids} scope={backupTarget.scope}
      onStarted={() => { setSelectMode(null); setSelected(new Set()); }} onClose={() => setBackupTarget(null)} /> : null}
    {menu.element}
    </>
  );
}

type RecordSelection = { checked: boolean; disabled: boolean; toggle: () => void };

function LiveRoomEntry({ onEnter }: { onEnter: (target: LiveTarget) => void }) {
  const [text, setText] = useState("");
  const room = liveRoomIdFrom(text);
  const enter = () => {
    if (!room) return;
    onEnter({ room });
    setText("");
  };
  return (
    <View style={styles.liveEntry}>
      <TextInput accessibilityLabel="直播间链接或房间号" onChangeText={setText} onSubmitEditing={enter} placeholder="粘贴直播间链接或房间号"
        placeholderTextColor={color.textMuted} {...ws("c-input")} style={styles.liveEntryInput} value={text} />
      <Pressable {...ws("btn")} accessibilityLabel="进入直播间" accessibilityRole="button" accessibilityState={{ disabled: !room }} disabled={!room} onPress={enter}
        style={({ pressed }) => [styles.batchButton, !room && styles.buttonDisabled, pressed && styles.buttonPressed, webPointer]}>
        <Radio size={15} color={color.textSecondary} /><Text style={styles.batchButtonText}>进入直播间</Text>
      </Pressable>
    </View>
  );
}

/** 关注的人谁在播：进直播页读一次（采集器缓存 30 秒），右边按钮强制刷新。 */
function FollowingLiveRow({ connection, onEnter }: { connection: ExploreConnection; onEnter: (target: LiveTarget) => void }) {
  const [rooms, setRooms] = useState<LiveFollowing[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void waitForCollector(() => readFollowingLive(connection, attempt > 0, controller.signal), controller.signal)
      .then(setRooms)
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "没读到关注的人的直播。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [connection.baseUrl, connection.token, attempt]);
  return (
    <View style={styles.followLive}>
      <View style={styles.followLiveHead}>
        <Text style={styles.followLiveTitle}>关注的人正在直播</Text>
        {rooms?.length ? <Text {...ws("mono")} style={styles.followLiveCount}>{rooms.length}</Text> : null}
        <Pressable accessibilityLabel="刷新关注的人的直播" accessibilityRole="button" disabled={loading} onPress={() => setAttempt((value) => value + 1)}
          style={({ pressed }) => [styles.followLiveRefresh, pressed && styles.buttonPressed, webPointer]}>
          {loading ? <ActivityIndicator color={color.cyan} size="small" /> : <RefreshCw color={color.textSecondary} size={14} />}
        </Pressable>
      </View>
      {error ? <Text style={styles.followLiveNote}>{error}</Text>
        : rooms === null ? <Text style={styles.followLiveNote}>正在看你关注的人谁在播…</Text>
        : rooms.length === 0 ? <Text style={styles.followLiveNote}>你关注的人现在都没在播。</Text>
        : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.followLiveList}>
            {rooms.map((room) => (
              <Pressable key={room.webRid} accessibilityLabel={`进入${room.anchor.name || "主播"}的直播间`} accessibilityRole="button"
                onPress={() => onEnter({ room: room.webRid, title: room.title, anchor: room.anchor.name, cover: room.cover })}
                {...fx({ hover: "card" })} style={({ pressed }) => [styles.followLiveCard, pressed && styles.buttonPressed, webPointer]}>
                <View style={styles.followLiveAvatar}>
                  {room.anchor.avatar ? <Image source={{ uri: room.anchor.avatar }} style={styles.followLiveAvatarImage} /> : <Radio color={color.accent} size={18} />}
                </View>
                <View style={styles.followLiveCopy}>
                  <Text numberOfLines={1} style={styles.followLiveName}>{room.anchor.name || "主播"}</Text>
                  <Text numberOfLines={1} style={styles.followLiveRoomTitle}>{room.title || "直播中"}</Text>
                  {room.online || room.tag ? <Text numberOfLines={1} style={styles.followLiveMeta}>{[room.online && `${room.online} 人在看`, room.tag].filter(Boolean).join(" · ")}</Text> : null}
                </View>
              </Pressable>
            ))}
          </ScrollView>
        )}
    </View>
  );
}

function SelectionMark({ selection }: { selection: RecordSelection }) {
  return <View {...ws("w-check", selection.checked && "on")} pointerEvents="none" style={[styles.selectionMark, selection.checked && styles.selectionChecked, selection.disabled && styles.buttonDisabled]}>
    {selection.checked ? <Check size={16} color={color.buttonText} /> : null}
  </View>;
}

const RecordTile = memo(function RecordTile({
  note,
  cellStyle,
  selection,
  downloadState,
  filedIn,
  folderName,
  onDownloadRecord,
  onAnalyze,
  onBundle,
  onFolderMenu,
  onPlayRecord,
  record,
  coverConnection,
  coverOwner,
  type,
  privacy,
  onOpenRecord,
  enter,
}: {
  /** 封面左上角的一句补充，如「看过 3 次」 */
  note?: string;
  cellStyle?: object | null;
  selection?: RecordSelection;
  downloadState: RecordDownloadState;
  /** 实际放在哪个文件夹，给文件夹按钮的读屏说明用 */
  filedIn?: string;
  /** 封面左上角标出的文件夹名 */
  folderName?: string;
  onDownloadRecord?: (record: PersonalVideoRecord) => Promise<void>;
  onAnalyze?: (record: PersonalVideoRecord) => void;
  onBundle?: (record: PersonalVideoRecord) => void;
  /** 打开「放进文件夹」菜单：悬停时右上角的按钮、右键都走这里 */
  onFolderMenu?: (record: PersonalVideoRecord, at: MenuPoint) => void;
  onPlayRecord?: (record: PersonalVideoRecord) => void;
  record: PersonalVideoRecord;
  coverConnection?: ExploreConnection | null;
  coverOwner?: string;
  type: PersonalRecordType;
  privacy: boolean;
  onOpenRecord: (url: string) => Promise<void>;
  /** 读取中刚放上来的第几条，进场按它错开 */
  enter?: number;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const tileRef = useRef<View | null>(null);
  const [, inView] = useInView(tileRef);
  const { coverUrl, onError: onCoverError } = useRecordCover(record, coverConnection, coverOwner, inView && !privacy);
  const focusCheckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accent = type === "liked_videos" ? color.accent : type === "favorite_videos" ? color.amber : color.cyan;
  const downloading = downloadState === "queued" || downloadState === "running";
  const showActions = !selection && Platform.OS === "web" && Boolean(record.url) && !privacy && (hovered || focused);
  const downloadLabel = downloading
    ? "下载中"
    : downloadState === "complete"
      ? "已下载"
      : downloadState === "failed" ? "重试" : "下载";
  // 卡片上三颗按钮挤一行，字写短（和「跳转」「下载」一样两个字）；读屏说明写全
  const markFocused = () => setFocused(true);
  const checkFocusBoundary = (event?: unknown) => {
    if (Platform.OS !== "web") {
      setFocused(false);
      return;
    }
    const eventLike = event as {
      nativeEvent?: { relatedTarget?: unknown };
      relatedTarget?: unknown;
    } | undefined;
    const relatedTarget = eventLike?.nativeEvent?.relatedTarget ?? eventLike?.relatedTarget;
    const relatedElement = relatedTarget as { closest?: (selector: string) => unknown } | null;
    // 焦点进了文件夹菜单也不收起操作层：菜单关上时焦点要回到这颗按钮
    if (relatedElement?.closest?.('[data-testid="record-tile-action"],[role="menu"]')) return;
    if (focusCheckTimer.current) clearTimeout(focusCheckTimer.current);
    focusCheckTimer.current = setTimeout(() => {
      focusCheckTimer.current = null;
      const node = tileRef.current as unknown as { contains?: (value: unknown) => boolean } | null;
      const activeElement = typeof document !== "undefined" ? document.activeElement : null;
      if (!node?.contains?.(activeElement)) setFocused(false);
    }, 0);
  };
  useEffect(() => () => {
    if (focusCheckTimer.current) clearTimeout(focusCheckTimer.current);
  }, []);
  return (
    <View
      {...fx({ reveal: inView, hover: "card", ws: "w-tile", i: enter })}
      ref={tileRef}
      testID={`record-tile-${record.id}`}
      onFocus={markFocused}
      onBlur={checkFocusBoundary}
      {...(Platform.OS === "web"
        ? ({
            onMouseEnter: () => setHovered(true),
            onMouseLeave: () => setHovered(false),
          } as Record<string, unknown>)
        : {})}
      {...contextMenuProps(onFolderMenu && !selection ? (at) => onFolderMenu(record, at) : undefined)}
      style={[styles.tile, cellStyle]}
    >
      <Pressable
        accessibilityLabel={selection ? `${selection.disabled && !selection.checked ? "不可选择" : "选择视频"}：${record.title}` : `${privacy ? "已隐藏内容" : record.title}${record.url ? "，打开抖音视频" : ""}`}
        accessibilityRole={selection ? "checkbox" : record.url ? "link" : undefined}
        accessibilityState={selection ? { checked: selection.checked, disabled: selection.disabled } : undefined}
        aria-checked={selection?.checked}
        disabled={selection ? selection.disabled : !record.url}
        onFocus={markFocused}
        onPress={() => selection ? selection.toggle() : record.url && void onOpenRecord(record.url)}
        style={({ pressed }) => [styles.tileMain, pressed && styles.tilePressed, record.url && webPointer]}
      >
        <MediaTileContent record={record} coverUrl={coverUrl} onCoverError={onCoverError} accent={accent} hovered={hovered} privacy={privacy}
          selectionMark={selection ? <View style={styles.tileSelection}><SelectionMark selection={selection} /></View> : null}
          folderName={folderName} filterLabel={note ?? (record.feedFilter && FEED_ACTION_LABEL[record.feedFilter.action])} />
        {record.feedFilter?.matched.length ? (
          <Text numberOfLines={1} style={styles.tileFeedRule}>命中：{privacy ? "词条已隐藏" : record.feedFilter.matched.join("、")}</Text>
        ) : null}
      </Pressable>
      {showActions ? (
        <View {...fx({ motion: "fade", ws: "w-overlay" })} pointerEvents="auto" style={styles.tileActionsOverlay}>
          {onPlayRecord ? (
            <Pressable
              testID="record-tile-action"
              accessibilityLabel={record.mediaType === "live" ? "进入直播间" : record.mediaType === "image" ? "播放图文" : "播放视频"}
              accessibilityRole="button"
              onFocus={markFocused}
              onBlur={checkFocusBoundary}
              onPress={() => onPlayRecord(record)}
              {...ws("w-play")}
              style={({ pressed }) => [styles.tilePlayButton, pressed && styles.tileActionPressed, webPointer]}
            >
              <Play color={color.white} fill={color.white} size={28} style={{ marginLeft: 3 }} />
            </Pressable>
          ) : null}
          {onFolderMenu ? (
            <Pressable
              testID="record-tile-action"
              accessibilityLabel={filedIn ? `换文件夹，现在在「${filedIn}」` : "放进文件夹"}
              accessibilityRole="button"
              onFocus={markFocused}
              onBlur={checkFocusBoundary}
              onPress={(event) => onFolderMenu(record, pointBelow(event))}
              {...ws("btn-sig w-tileaction")}
              style={({ pressed }) => [styles.tileAction, styles.tileFolderButton, pressed && styles.tileActionPressed, webPointer]}
            >
              <FolderInput color={color.white} size={15} strokeWidth={2.2} />
            </Pressable>
          ) : null}
          <View style={styles.tileActionsRow}>
            <Pressable
              testID="record-tile-action"
              accessibilityLabel="跳转到抖音视频"
              accessibilityRole="link"
              onFocus={markFocused}
              onBlur={checkFocusBoundary}
              onPress={() => record.url && void onOpenRecord(record.url)}
              {...ws("btn-sig w-tileaction")}
              style={({ pressed }) => [styles.tileAction, pressed && styles.tileActionPressed, webPointer]}
            >
              <ArrowUpRight color={color.white} size={14} strokeWidth={2.2} />
              <Text style={styles.tileActionText}>跳转</Text>
            </Pressable>
            <Pressable
              testID="record-tile-action"
              accessibilityLabel={downloading ? "视频正在下载" : `${downloadLabel}视频`}
              accessibilityRole="button"
              accessibilityState={{ disabled: downloading }}
              disabled={downloading || !onDownloadRecord}
              onFocus={markFocused}
              onBlur={checkFocusBoundary}
              onPress={() => onDownloadRecord && void onDownloadRecord(record)}
              {...ws("btn-sig w-tileaction")}
              style={({ pressed }) => [styles.tileAction, (downloading || !onDownloadRecord) && styles.tileActionDisabled, pressed && styles.tileActionPressed, webPointer]}
            >
              {downloading ? <ActivityIndicator color={color.white} size="small" /> : <Download color={color.white} size={14} strokeWidth={2.2} />}
              <Text style={styles.tileActionText}>{downloadLabel}</Text>
            </Pressable>
            {onAnalyze ? <Pressable
              testID="record-tile-action"
              accessibilityLabel="解析视频"
              accessibilityRole="button"
              onFocus={markFocused}
              onBlur={checkFocusBoundary}
              onPress={() => onAnalyze(record)}
              {...ws("btn-sig w-tileaction")}
              style={({ pressed }) => [styles.tileAction, pressed && styles.tileActionPressed, webPointer]}
            >
              <Sparkles color={color.white} size={14} strokeWidth={2.2} />
              <Text style={styles.tileActionText}>解析</Text>
            </Pressable> : null}
            {onBundle && <Pressable testID="record-tile-action" accessibilityRole="button" accessibilityLabel="导出素材包"
              onFocus={markFocused} onBlur={checkFocusBoundary} onPress={() => onBundle(record)} {...ws("btn-sig w-tileaction")}
              style={({ pressed }) => [styles.tileAction, pressed && styles.tileActionPressed, webPointer]}>
              <Download color={color.white} size={14} /><Text style={styles.tileActionText}>素材包</Text>
            </Pressable>}
          </View>
        </View>
      ) : null}
    </View>
  );
});

const RecordRow = memo(function RecordRow({ note, record, type, privacy, onOpenRecord, onAnalyze, onBundle, selection, folderName, onFolderMenu, enter, coverConnection, coverOwner }: {
  note?: string;
  enter?: number;
  record: PersonalVideoRecord;
  coverConnection?: ExploreConnection | null;
  coverOwner?: string;
  type: PersonalRecordType;
  privacy: boolean;
  onOpenRecord: (url: string) => Promise<void>;
  onAnalyze?: (record: PersonalVideoRecord) => void;
  onBundle?: (record: PersonalVideoRecord) => void;
  selection?: RecordSelection;
  folderName?: string;
  onFolderMenu?: (record: PersonalVideoRecord, at: MenuPoint) => void;
}) {
  const [rowRef, inView] = useInView();
  const { coverUrl, onError: onCoverError } = useRecordCover(record, coverConnection, coverOwner, inView && !privacy);
  const accent = type === "liked_videos" ? color.accent : type === "favorite_videos" ? color.amber : color.cyan;
  const imageAvailable = Boolean(coverUrl);
  return (
    <View ref={rowRef} style={styles.recordRowWrap}>
    <Pressable
      accessibilityLabel={selection ? `${selection.disabled && !selection.checked ? "不可选择" : "选择视频"}：${record.title}` : `${privacy ? "已隐藏内容" : record.title}${record.url ? "，打开抖音视频" : ""}`}
      accessibilityRole={selection ? "checkbox" : record.url ? "link" : undefined}
      accessibilityState={selection ? { checked: selection.checked, disabled: selection.disabled } : undefined}
      aria-checked={selection?.checked}
      disabled={selection ? selection.disabled : !record.url}
      onPress={() => selection ? selection.toggle() : record.url && void onOpenRecord(record.url)}
      {...fx({ hover: "tint", ws: "w-row", motion: enter ? "rise" : null, i: enter })}
      {...contextMenuProps(onFolderMenu && !selection ? (at) => onFolderMenu(record, at) : undefined)}
      style={({ pressed }) => [styles.recordRow, pressed && styles.recordRowPressed, record.url && webPointer]}
    >
      {selection ? <SelectionMark selection={selection} /> : null}
      <View {...ws("w-thumb")} style={[styles.rowThumb, { backgroundColor: fallbackColor(record.id) }]}>
        {imageAvailable ? (
          <ImageBackground onError={onCoverError} resizeMode="cover" source={{ uri: coverUrl! }} style={styles.rowThumbImage} />
        ) : <Music2 color={accent} size={22} />}
      </View>
      <View style={styles.rowCopy}>
        <Text {...ws("w-rowtitle")} numberOfLines={2} style={styles.rowTitle}>{privacy ? "内容标题已隐藏" : record.title}</Text>
        <Text numberOfLines={1} style={styles.rowAuthor}>{privacy ? "创作者已隐藏" : record.author ?? "未知创作者"}</Text>
        <View style={styles.rowMeta}>
          <Text {...ws("mono")} style={styles.rowMetaText}>{formatShortDate(record.occurredAt)}</Text>
          {note ? <Text {...ws("mono")} style={styles.rowMetaText}>{note}</Text> : null}
          {record.durationSeconds ? <Text {...ws("mono")} style={styles.rowMetaText}>{formatDuration(record.durationSeconds)}</Text> : null}
          {record.topics?.[0] ? <Text {...ws("stamp-sig")} style={[styles.rowTopic, { color: accent }]}>#{privacy ? "话题" : record.topics[0]}</Text> : null}
          {folderName ? <View style={styles.rowFolder}><Folder color={color.textMuted} size={11} /><Text numberOfLines={1} style={styles.rowMetaText}>{folderName}</Text></View> : null}
          {record.feedFilter ? (
            <Text numberOfLines={1} style={styles.rowMetaText}>
              {FEED_ACTION_LABEL[record.feedFilter.action]}{record.feedFilter.matched.length ? ` · 命中：${privacy ? "词条已隐藏" : record.feedFilter.matched.join("、")}` : ""}
            </Text>
          ) : null}
        </View>
      </View>
      {record.url && !selection ? <ArrowUpRight color={color.textMuted} size={19} /> : null}
    </Pressable>
    {!selection && onAnalyze ? <Pressable accessibilityRole="button" accessibilityLabel="解析视频" onPress={() => onAnalyze(record)}
      style={({ pressed }) => [styles.rowAnalyze, pressed && styles.recordRowPressed, webPointer]}>
      <Sparkles color={color.textSecondary} size={15} /><Text style={styles.rowAuthor}>解析</Text>
    </Pressable> : null}
    {!selection && onBundle && <Pressable accessibilityRole="button" accessibilityLabel="导出素材包" onPress={() => onBundle(record)}
      style={({ pressed }) => [styles.rowAnalyze, pressed && styles.recordRowPressed, webPointer]}>
      <Download color={color.textSecondary} size={15} /><Text style={styles.rowAuthor}>素材包</Text>
    </Pressable>}
    </View>
  );
});

function isLivingReport(report: AnnualReport | LivingReport): report is LivingReport {
  return "currentWindow" in report;
}

function LivingHighlightsView({
  report,
  privacy,
  mobile,
  onOpenRecord,
}: {
  report: LivingReport;
  privacy: boolean;
  mobile: boolean;
  onOpenRecord: (url: string) => Promise<void>;
}) {
  const chapters = report.chapters.filter((chapter) => ["current", "shift", "profile", "kept"].includes(chapter.id));
  return (
    <ScrollView
      testID="living-changes-view"
      contentContainerStyle={[styles.highlightsContent, mobile && styles.summaryContentMobile]}
      showsVerticalScrollIndicator={false}
    >
      <View {...fx({ motion: "rise", ws: "w-hhead" })} style={[styles.highlightsHeader, mobile && styles.highlightsHeaderMobile]}>
        <View style={styles.dashboardHeaderCopy}>
          <Text {...ws("stamp-sig")} style={styles.summaryEyebrow}>CHANGES · {formatLivingFreshness(report.freshness)}</Text>
          <Text {...ws("w-htitle")} style={[styles.summaryTitle, mobile && styles.summaryTitleMobile]}>变化线索</Text>
          <Text style={styles.summaryLead}>把最近发生的变化、稳定倾向和真实证据放在同一条线上。</Text>
        </View>
        <View {...ws("w-hcountblock")} style={[styles.highlightCountBlock, mobile && styles.dashboardPeriodMobile]}>
          <Text {...ws("w-hcount")} style={styles.highlightCountValue}>{chapters.filter((chapter) => chapter.status === "ok").length}</Text>
          <Text style={styles.dashboardPeriodMeta}>项当前线索</Text>
        </View>
      </View>
      <View style={styles.livingChangeList}>
        {chapters.map((chapter, index) => <LivingChangeCard chapter={chapter} index={index} key={chapter.id} onOpenRecord={onOpenRecord} privacy={privacy} />)}
      </View>
      <View {...ws("w-foot g-ink")} style={styles.highlightsFootnote}>
        <Sparkles color={color.cyan} size={16} />
        <Text style={styles.highlightsFootnoteText}>线索来自当前本地样本；不足以判断的部分会保留为“尚在形成”。</Text>
      </View>
    </ScrollView>
  );
}

function LivingChangeCard({
  chapter,
  index,
  onOpenRecord,
  privacy,
}: {
  chapter: LivingChapter;
  index: number;
  onOpenRecord: (url: string) => Promise<void>;
  privacy: boolean;
}) {
  const accent = chapter.id === "shift" ? color.accent : chapter.id === "profile" ? color.green : color.cyan;
  const [cardRef, inView] = useInView<View>();
  return (
    <View {...fx({ reveal: inView, i: index + 1, hover: "lift", ws: "w-card" })} ref={cardRef} style={[styles.livingChangeCard, { borderTopColor: accent }]}>
      <View style={styles.livingChangeHeader}>
        <Text {...ws("stamp")} style={styles.livingChangeEyebrow}>{chapter.eyebrow}</Text>
        <Text style={[styles.livingChangeStatus, chapter.status !== "ok" && styles.livingChangeStatusMuted]}>{chapter.status === "ok" ? "已形成" : "尚在形成"}</Text>
      </View>
      <Text {...ws("w-cardtitle")} style={styles.livingChangeTitle}>{chapter.title}</Text>
      <Text style={styles.livingChangeNarrative}>{privacy ? privateLivingNarrative(chapter) : chapter.narrative}</Text>
      {chapter.signals.slice(0, 3).map((signal) => (
        <View key={signal.id} style={styles.livingChangeSignal}>
          <Text numberOfLines={1} style={styles.livingChangeSignalLabel}>{privacy ? "内容线索" : signal.label}</Text>
          <Text style={styles.livingChangeSignalValue}>{signal.value}</Text>
          <Text style={styles.livingChangeSignalDelta}>{formatLivingDelta(signal.delta)}</Text>
        </View>
      ))}
      {chapter.evidence.slice(0, 2).map((item, index) => {
        const title = privacy ? `内容 ${index + 1}` : item.title;
        const canOpen = Boolean(item.url && !privacy);
        return (
          <Pressable
            accessibilityLabel={`${title}${canOpen ? "，打开记录" : ""}`}
            accessibilityRole={canOpen ? "link" : undefined}
            disabled={!canOpen}
            key={`${item.videoId ?? item.title}:${index}`}
            onPress={() => item.url && void onOpenRecord(item.url)}
            style={({ pressed }) => [styles.livingChangeEvidence, pressed && styles.buttonPressed]}
          >
            <Text numberOfLines={1} style={styles.livingChangeEvidenceTitle}>{title}</Text>
            <Text style={styles.livingChangeEvidenceMeta}>{privacy ? "详情已隐藏" : item.author ?? "未知创作者"}</Text>
            {canOpen ? <ArrowUpRight color={color.textMuted} size={14} /> : null}
          </Pressable>
        );
      })}
      {chapter.notice ? <Text {...ws("w-notice")} style={styles.panelNotice}>{chapter.notice}</Text> : null}
    </View>
  );
}

function privateLivingNarrative(chapter: LivingChapter): string {
  if (chapter.id === "current") return "最近一段时间里，内容线索已经出现轮廓。";
  if (chapter.id === "shift") return "近期内容线索的占比正在发生变化。";
  if (chapter.id === "profile") return "当前样本显示出一些行为倾向，但具体内容已隐藏。";
  if (chapter.id === "kept") return "列表之间存在可比较的交集，具体内容已隐藏。";
  return chapter.narrative;
}

function formatLivingFreshness(value: LivingReport["freshness"]): string {
  return value === "fresh" ? "刚更新" : value === "stale" ? "需要更新" : value === "partial" ? "部分采集" : "时间未知";
}

function formatLivingDelta(value: number | null): string {
  if (value === null) return "";
  const percent = Math.round(Math.abs(value) * 100);
  return value > 0.02 ? `+${percent}%` : value < -0.02 ? `-${percent}%` : "稳定";
}

const highlightDefinitions: Array<{
  key: keyof AnnualHighlightsData;
  label: string;
  rule: string;
  accent: string;
}> = [
  { key: "first", label: "首条记录", rule: "按可靠行为时间排序", accent: color.cyan },
  { key: "last", label: "末条记录", rule: "按可靠行为时间排序", accent: color.green },
  { key: "peakDay", label: "峰值日代表", rule: "活跃峰值日中的代表内容", accent: color.accent },
  { key: "longest", label: "最长内容", rule: "按可用时长字段排序", accent: color.amber },
  { key: "mostEngaged", label: "互动快照最高", rule: "按平台互动统计快照合计", accent: color.cyan },
];

function HighlightsView({
  report,
  privacy,
  mobile,
  onOpenRecord,
}: {
  report: AnnualReport | null;
  privacy: boolean;
  mobile: boolean;
  onOpenRecord: (url: string) => Promise<void>;
}) {
  if (!report || report.status === "empty") return <SummaryEmpty />;
  const highlights = report.highlights.data as AnnualHighlightsData;
  const availableCount = highlightDefinitions.filter(({ key }) => Boolean(highlights[key])).length;
  const highlightNotice = [
    report.highlights.status !== "ok" ? report.highlights.reason : null,
    ...report.highlights.notices,
  ].filter((notice, index, notices): notice is string => Boolean(notice) && notices.indexOf(notice) === index).join(" ");

  return (
    <ScrollView
      testID="highlights-view"
      contentContainerStyle={[styles.highlightsContent, mobile && styles.summaryContentMobile]}
      showsVerticalScrollIndicator={false}
    >
      <View {...fx({ motion: "rise", ws: "w-hhead" })} style={[styles.highlightsHeader, mobile && styles.highlightsHeaderMobile]}>
        <View style={styles.dashboardHeaderCopy}>
          <Text {...ws("stamp-sig")} style={styles.summaryEyebrow}>HIGHLIGHTS · {report.periodLabel.toUpperCase()}</Text>
          <Text {...ws("w-htitle")} style={[styles.summaryTitle, mobile && styles.summaryTitleMobile]}>变化线索</Text>
          <Text style={styles.summaryLead}>从最近新增、偏好变化、回访模式和稳定倾向里，保留可被证据支持的线索。</Text>
        </View>
        <View {...ws("w-hcountblock")} style={[styles.highlightCountBlock, mobile && styles.dashboardPeriodMobile]}>
          <Text {...ws("w-hcount")} style={styles.highlightCountValue}>{availableCount}</Text>
          <Text style={styles.dashboardPeriodMeta}>项当前线索</Text>
        </View>
      </View>
      {highlightNotice ? <PanelNotice text={highlightNotice} /> : null}

      <View style={[styles.highlightsGrid, mobile && styles.highlightsGridMobile]}>
        {highlightDefinitions.map((definition, index) => (
          <HighlightCard
            key={definition.key}
            accent={definition.accent}
            index={index}
            item={highlights[definition.key]}
            label={definition.label}
            mobile={mobile}
            onOpenRecord={onOpenRecord}
            privacy={privacy}
            rule={definition.rule}
          />
        ))}
      </View>
      <View {...ws("w-foot g-ink")} style={styles.highlightsFootnote}>
        <Star color={color.amber} size={16} />
        <Text style={styles.highlightsFootnoteText}>互动最高仅表示平台统计快照；首条、末条与峰值日仅使用可靠行为时间。</Text>
      </View>
    </ScrollView>
  );
}

function HighlightCard({
  accent,
  index,
  item,
  label,
  mobile,
  onOpenRecord,
  privacy,
  rule,
}: {
  accent: string;
  index: number;
  item: AnnualContentRef | null;
  label: string;
  mobile: boolean;
  onOpenRecord: (url: string) => Promise<void>;
  privacy: boolean;
  rule: string;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [item?.coverUrl]);
  const [cardRef, inView] = useInView<View>();
  const imageAvailable = Boolean(item?.coverUrl && !privacy && !imageFailed);
  const canOpen = Boolean(item?.url && !privacy);
  const title = item ? (privacy ? "内容标题已隐藏" : item.title) : "暂无可确定内容";
  const author = item ? (privacy ? "创作者已隐藏" : item.author ?? "未知创作者") : "当前样本缺少对应记录";
  const detail = item ? (privacy ? "详情已替换" : formatHighlightDetail(item)) : "等待更多可靠数据";

  return (
    <Pressable
      {...fx({ reveal: inView, i: index + 1, hover: "card", ws: item ? "w-card" : "w-card void" })}
      ref={cardRef}
      accessibilityLabel={`${label}：${title}${canOpen ? "，打开抖音视频" : ""}`}
      accessibilityRole={canOpen ? "link" : undefined}
      disabled={!canOpen}
      onPress={() => item?.url && void onOpenRecord(item.url)}
      style={({ pressed }) => [
        styles.highlightCard,
        mobile && styles.highlightCardMobile,
        { borderTopColor: accent },
        !item && styles.highlightCardEmpty,
        pressed && styles.tilePressed,
        canOpen && webPointer,
      ]}
    >
      <View {...ws("w-hvisual")} style={[styles.highlightVisual, { backgroundColor: fallbackColor(`${label}:${index}`) }]}>
        {imageAvailable ? (
          <ImageBackground
            accessibilityLabel={`${title}的视频封面`}
            onError={() => setImageFailed(true)}
            resizeMode="cover"
            source={{ uri: item!.coverUrl! }}
            style={styles.highlightImage}
          />
        ) : (
          <View style={styles.highlightFallback}>
            <Star color={accent} size={38} strokeWidth={1.7} />
            <Text {...ws("w-bignum")} style={styles.highlightIndex}>{String(index + 1).padStart(2, "0")}</Text>
          </View>
        )}
        <View {...ws("w-hlabel")} style={[styles.highlightLabel, { borderColor: accent }]}><Text {...ws("w-hlabeltext")} style={styles.highlightLabelText}>{label}</Text></View>
      </View>
      <View style={styles.highlightBody}>
        <Text {...ws("w-cardtitle")} numberOfLines={2} style={styles.highlightTitle}>{title}</Text>
        <Text numberOfLines={1} style={styles.highlightAuthor}>{author}</Text>
        <Text style={styles.highlightDetail}>{detail}</Text>
        <View {...ws("w-hrule")} style={styles.highlightRuleRow}>
          <Text style={styles.highlightRule}>{rule}</Text>
          {canOpen ? <ArrowUpRight color={color.textMuted} size={17} /> : null}
        </View>
      </View>
    </Pressable>
  );
}

function SummaryEmpty() {
  return (
    <View {...fx({ motion: "rise" })} style={styles.summaryEmpty}>
      <Sparkles color={color.green} size={30} />
      <Text {...ws("w-emptytitle")} style={styles.emptyTitle}>这一章还在形成</Text>
      <Text style={styles.emptyDetail}>完成一次读取并积累带可靠行为时间的记录后，持续报告会逐步生成当前主线、变化线索和行为画像。</Text>
    </View>
  );
}

function PanelNotice({ text }: { text: string }) {
  return <Text {...ws("w-notice")} style={styles.panelNotice}>{text}</Text>;
}

function formatLongDate(value: string): string {
  const date = new Date(value);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return `${sameYear ? "" : `${date.getFullYear()} 年 `}${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function formatHighlightDetail(item: AnnualContentRef): string {
  const parts: string[] = [];
  if (item.occurredAt) {
    const date = new Date(item.occurredAt);
    if (Number.isFinite(date.getTime())) {
      parts.push(date.toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }));
    }
  }
  if (item.durationSeconds !== null) parts.push(formatDuration(item.durationSeconds));
  if (item.interactionScore !== null) parts.push(`互动快照 ${formatCompactNumber(item.interactionScore)}`);
  return parts.join(" · ") || "时间与辅助字段不可确定";
}

// 矮窗口（如 900×612）里导航项 + 活跃环放不下：让这一段自己滚，别压到底部的设置 / 重看 / 账号与采集。
// 横向必须 hidden：收起态文字只是透明、仍占宽度，auto 会让整列图标能被横着滚走。没滚到底时底边渐隐（motionCss 的 data-sidenav）
const sidebarScroll = (Platform.OS === "web" ? { overflowY: "auto", overflowX: "hidden", scrollbarWidth: "none" } : {}) as ViewStyle;
const SIDENAV: object = Platform.OS === "web" ? { dataSet: { sidenav: "1" } } : {};

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: "100%", padding: 18, backgroundColor: color.canvas },
  consumerRoot: { flex: 1, minHeight: "100%", backgroundColor: color.canvas },
  rootMobile: { padding: 0 },
  stage: { position: "relative", flex: 1, minHeight: 0, flexDirection: "row", overflow: "hidden", borderWidth: 1, borderColor: color.frame, borderRadius: radius.large, backgroundColor: color.surface, boxShadow: color.shadow },
  stageMobile: { borderWidth: 0 },
  // 收起态只改宽度：内边距、图标位置、各行高度都不变，窄侧栏是宽侧栏被裁出来的。
  sidebar: { width: 224, flexShrink: 0, paddingHorizontal: 14, paddingBottom: 16, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: color.border, backgroundColor: color.sidebar, overflow: "hidden" },
  sidebarCompact: { width: 82 },
  sidebarCopyHidden: { opacity: 0 },
  sidebarToggle: { position: "absolute", left: 14, top: 2, width: 32, height: 32, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.medium, backgroundColor: color.surface, zIndex: 5 },
  // 左右各伸出 14 再垫回来：导航能滚时，贴在侧栏左边缘的选中条（left:-14）不会被裁掉
  // 顶上 46 用 margin 而不是 padding：滚动时导航从折叠按钮下面滑过，而不是从它背后露出来
  sidebarBody: { flex: 1, marginTop: 46, marginHorizontal: -14, paddingHorizontal: 14 },
  sidebarNav: { gap: 4 },
  navGroup: { height: 24, justifyContent: "flex-end", paddingHorizontal: 15, paddingBottom: 3 },
  navGroupLabel: { color: color.textMuted, fontSize: 10, fontWeight: "600", letterSpacing: 3 },
  navGroupRule: { position: "absolute", left: 8, right: 8, top: 12, height: StyleSheet.hairlineWidth, backgroundColor: color.border },
  activeDays: { flexDirection: "row", alignItems: "center", minHeight: 44, marginTop: 26, paddingHorizontal: 8 },
  activeDaysText: { flex: 1, color: color.textMuted, fontSize: 10, marginLeft: 7 },
  navButton: { position: "relative", minHeight: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: 8, borderRadius: radius.medium },
  // 展开态的文字块固定宽度：侧栏变窄时它被裁掉，而不是挤成省略号。
  navMeta: { width: 144, flexShrink: 0, flexDirection: "row", alignItems: "center" },
  navButtonSelected: { backgroundColor: color.surfaceRaised },
  navIconWrap: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: radius.medium },
  navLabel: { flex: 1, color: color.textSecondary, fontSize: 13, fontWeight: "600", letterSpacing: 2, marginLeft: 7 },
  navLabelSelected: { color: color.text, fontWeight: "700" },
  navCount: { color: color.textMuted, fontSize: 11, fontFamily: font.didot, letterSpacing: 0.5, marginRight: 6 },
  navIndicator: { position: "absolute", left: -14, top: 14, bottom: 14, width: 3, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
  navGlider: { position: "absolute", left: -14, width: 3, height: 24, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
  sidebarFooter: { gap: 8 },
  accountAvatar: { width: 28, height: 28, borderRadius: 14 },
  // 不垫底色：海报风格选中时整行的字和图标都染成墨色，垫了底色图标就糊成一块
  accountAvatarEmpty: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.border },
  accountDot: { position: "absolute", right: 2, bottom: 2, width: 9, height: 9, borderRadius: 5, borderWidth: 2, borderColor: color.sidebar },
  accountCopy: { flex: 1, minWidth: 0, marginLeft: 7, marginRight: 6 },
  accountName: { flex: 0, marginLeft: 0 },
  accountNote: { marginTop: 2, color: color.textMuted, fontSize: 10 },
  main: { flex: 1, minWidth: 0, minHeight: 0, backgroundColor: "transparent" },
  mainMobile: { paddingBottom: 68 },
  topbar: { height: 72, flexDirection: "row", alignItems: "center", paddingHorizontal: 28, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border, backgroundColor: "transparent" },
  topbarMobile: { height: 64, paddingHorizontal: 16 },
  topbarHeading: { flex: 1, minWidth: 0 },
  topbarEyebrow: { color: color.accent, fontSize: 9, fontWeight: "600", letterSpacing: 3.5, fontFamily: font.mono },
  topbarTitleRow: { flexDirection: "row", alignItems: "baseline", gap: 9, marginTop: 3 },
  topbarTitle: { maxWidth: "80%", color: color.text, fontSize: 20, fontWeight: "600", letterSpacing: 3, fontFamily: font.serif },
  topbarTitleMobile: { fontSize: 17 },
  topbarCount: { color: color.textMuted, fontSize: 13, fontFamily: font.didot, letterSpacing: 1, fontVariant: ["tabular-nums"] },
  topbarActions: { flexDirection: "row", alignItems: "center", gap: 6 },
  reportUpdateNotice: { minHeight: 36, flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 14, marginTop: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: color.green, borderRadius: radius.medium, backgroundColor: color.greenSoft },
  reportUpdateNoticeText: { color: color.green, fontSize: 10, fontWeight: "800" },
  toolbarButton: { width: 46, height: 46, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.medium, backgroundColor: color.surface },
  toolbarButtonActive: { borderColor: color.cyan, backgroundColor: color.cyanSoft },
  replayButton: { height: 46, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.medium, backgroundColor: color.surface },
  replayButtonText: { color: color.textSecondary, fontSize: 12, fontWeight: "600", letterSpacing: 2 },
  galleryContent: { paddingHorizontal: 28, paddingTop: 18, paddingBottom: 42 },
  galleryContentMobile: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 28 },
  galleryContentEmpty: { flexGrow: 1 },
  galleryHeader: { minHeight: 60, flexDirection: "row", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 14 },
  batchToolbar: { paddingHorizontal: 16, paddingVertical: 12, gap: 10, backgroundColor: color.surfaceRaised, borderBottomWidth: 1, borderBottomColor: color.border },
  batchMeta: { color: color.text, fontSize: 13 }, batchHint: { color: color.textMuted, fontSize: 11, lineHeight: 17 },
  batchActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  batchButton: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 9, borderWidth: 1, borderColor: color.border, borderRadius: radius.small, backgroundColor: color.surface },
  batchButtonText: { color: color.textSecondary, fontSize: 12 }, batchPrimary: { backgroundColor: color.button, borderColor: color.button }, batchPrimaryText: { color: color.buttonText, fontSize: 12 },
  tileSelection: { position: "absolute", left: 10, top: 10, zIndex: 3 },
  selectionMark: { width: 26, height: 26, borderWidth: 1, borderColor: color.textMuted, borderRadius: 6, backgroundColor: color.surface, alignItems: "center", justifyContent: "center" },
  selectionChecked: { backgroundColor: color.button, borderColor: color.button },
  galleryHeaderCopy: { flex: 1, minWidth: 180 },
  galleryMetaBelow: { marginTop: -6, marginBottom: 12 },
  liveEntry: { flexDirection: "row", alignItems: "center", gap: 8 },
  followLive: { gap: 10, marginBottom: 18 },
  followLiveHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  followLiveTitle: { color: color.text, fontSize: 13, fontWeight: "600" },
  followLiveCount: { color: color.accent, fontSize: 11 },
  followLiveRefresh: { width: 28, height: 28, alignItems: "center", justifyContent: "center", borderRadius: radius.small },
  followLiveNote: { color: color.textMuted, fontSize: 12 },
  followLiveList: { gap: 10, paddingBottom: 2 },
  followLiveCard: { width: 236, flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  followLiveAvatar: { width: 46, height: 46, alignItems: "center", justifyContent: "center", overflow: "hidden", borderWidth: 2, borderColor: color.accent, borderRadius: 23, backgroundColor: color.sidebar },
  followLiveAvatarImage: { width: "100%", height: "100%" },
  followLiveCopy: { flex: 1, minWidth: 0, gap: 2 },
  followLiveName: { color: color.text, fontSize: 13, fontWeight: "600" },
  followLiveRoomTitle: { color: color.textSecondary, fontSize: 11 },
  followLiveMeta: { color: color.textMuted, fontSize: 10 },
  liveEntryInput: { width: 230, height: 38, color: color.text, fontSize: 12, paddingHorizontal: 11, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  galleryTitle: { color: color.text, fontSize: 16, fontWeight: "600", letterSpacing: 2.5, fontFamily: font.serif },
  galleryMeta: { color: color.textMuted, fontSize: 10, marginTop: 5 },
  gridRow: { gap: 12 },
  tile: { position: "relative", flex: 1, minWidth: 0, marginBottom: 22 },
  tileMain: { width: "100%" },
  tilePressed: { opacity: 0.74 },
  tileFeedRule: { color: color.textMuted, fontSize: 10, marginTop: 1 },
  tileActionsOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    left: 0,
    aspectRatio: 0.76,
    overflow: "hidden",
    justifyContent: "flex-end",
    padding: 10,
    borderRadius: radius.small,
    backgroundColor: "rgba(12,15,15,0.62)",
    zIndex: 2,
  },
  tileActionsRow: { flexDirection: "row", gap: 8 },
  tilePlayButton: {
    position: "absolute", top: "50%", left: "50%", marginTop: -30, marginLeft: -30,
    width: 60, height: 60, borderRadius: 30, alignItems: "center", justifyContent: "center",
    borderWidth: 1.5, borderColor: "rgba(255,255,255,0.85)", backgroundColor: "rgba(20,24,23,0.55)",
  },
  tileAction: {
    minHeight: 34,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: "rgba(239,223,204,0.42)",
    borderRadius: radius.small,
    backgroundColor: "rgba(20,24,23,0.84)",
  },
  tileActionText: { color: color.white, fontSize: 11, fontWeight: "800", letterSpacing: 0.5 },
  tileActionPressed: { backgroundColor: "rgba(239,223,204,0.18)" },
  tileActionDisabled: { opacity: 0.72 },
  tileFolderButton: { position: "absolute", top: 10, right: 10, width: 34, height: 34, minHeight: 34, paddingHorizontal: 0 },
  rowFolder: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: 160 },
  // 文件夹芯片照聊天页的筛选芯片写（c-filters / c-filter），另外两种风格的样式都已经覆盖到
  folderBar: { marginBottom: 16 },
  // 内容库页签：顶栏下面一条，和文件夹小标签同一个路数，选中的用这一栏自己的颜色
  libraryTabs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingHorizontal: 24, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  libraryTabsMobile: { paddingHorizontal: 12 },
  libraryTab: { height: 32, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, borderRadius: radius.small },
  libraryTabText: { color: color.textMuted, fontSize: 13, fontWeight: "700" },
  libraryTabTextOn: { color: color.text },
  libraryTabCount: { color: color.textMuted, fontSize: 11, fontVariant: ["tabular-nums"] },
  folderRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  // 只露一行（芯片 30 高），排不下的折到第二行被裁掉；四周留 3px 给焦点框和悬停底色
  folderTabsClip: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 120, height: 36, margin: -3, padding: 3, overflow: "hidden" },
  folderTabs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  folderRetry: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  folderRetryText: { color: color.danger, fontSize: 12, lineHeight: 18 },
  folderChip: { height: 30, maxWidth: 220, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, borderRadius: radius.small },
  folderChipOn: { backgroundColor: color.cyanSoft },
  folderChipText: { flexShrink: 1, color: color.textMuted, fontSize: 12, fontWeight: "800" },
  folderChipTextOn: { color: color.cyan },
  folderChipCount: { color: color.textMuted, fontSize: 10, fontVariant: ["tabular-nums"] },
  folderAction: { height: 30, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, borderWidth: 1, borderColor: color.border, borderRadius: radius.small, backgroundColor: color.surface },
  folderActionText: { color: color.textSecondary, fontSize: 12 },
  folderManage: { flexDirection: "row", gap: 6, marginLeft: "auto" },
  folderError: { color: color.danger, fontSize: 12, lineHeight: 18, marginTop: 8 },
  dialogBackdrop: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16, backgroundColor: color.scrim },
  dialog: { width: "100%", maxWidth: 420, gap: 14, padding: 20, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  dialogTitle: { color: color.text, fontSize: 18, fontWeight: "600" },
  dialogText: { color: color.textSecondary, fontSize: 13, lineHeight: 21 },
  dialogInput: { height: 40, color: color.text, fontSize: 13, paddingHorizontal: 11, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surfaceMuted },
  dialogError: { color: color.danger, fontSize: 12, lineHeight: 18, marginTop: -6 },
  dialogActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  recordRowWrap: { flexDirection: "row", alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  recordRow: { flex: 1, minWidth: 0, minHeight: 112, flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 10 },
  rowAnalyze: { minWidth: 48, minHeight: 44, marginLeft: 8, alignItems: "center", justifyContent: "center" },
  recordRowPressed: { backgroundColor: color.surface },
  rowThumb: { width: 72, height: 92, flexShrink: 0, alignItems: "center", justifyContent: "center", overflow: "hidden", borderRadius: radius.small },
  rowThumbImage: { width: "100%", height: "100%" },
  rowCopy: { flex: 1, minWidth: 0 },
  rowTitle: { color: color.text, fontSize: 14, lineHeight: 20, fontWeight: "800" },
  rowAuthor: { color: color.textSecondary, fontSize: 11, marginTop: 6 },
  rowMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 8 },
  rowMetaText: { color: color.textMuted, fontSize: 10 },
  rowTopic: { fontSize: 10, fontWeight: "700" },
  emptyState: { flex: 1, minHeight: 360, alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  emptyIcon: { width: 58, height: 58, alignItems: "center", justifyContent: "center", borderRadius: 29, borderWidth: 1, borderColor: color.border },
  emptyTitle: { color: color.text, fontSize: 17, fontWeight: "600", letterSpacing: 3, marginTop: 16, fontFamily: font.serif },
  emptyDetail: { color: color.textMuted, fontSize: 12, lineHeight: 19, textAlign: "center", marginTop: 7 },
  emptyButton: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, marginTop: 20, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: color.cyan },
  emptyButtonText: { color: color.black, fontSize: 12, fontWeight: "900" },
  bottomNav: { position: "absolute", right: 0, bottom: 0, left: 0, height: 68, flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border, backgroundColor: color.sidebar, zIndex: 20 },
  bottomNavItem: { position: "relative", flex: 1, minWidth: 0, alignItems: "center", justifyContent: "center", gap: 4 },
  bottomNavLabel: { color: color.textMuted, fontSize: 10, letterSpacing: 1.5 },
  bottomNavIndicator: { position: "absolute", top: 0, width: 28, height: 2 },
  bottomNavGlider: { position: "absolute", top: 0, width: 28, height: 2, marginLeft: -14 },
  summaryContentMobile: { padding: 12, paddingBottom: 86 },
  dashboardHeaderCopy: { flex: 1, minWidth: 0 },
  dashboardPeriodMobile: { width: "100%", alignItems: "flex-start", paddingLeft: 0, paddingTop: 14, borderTopWidth: 1, borderTopColor: color.border, borderLeftWidth: 0 },
  dashboardPeriodMeta: { color: color.textMuted, fontSize: 10, lineHeight: 16, letterSpacing: 0.8, marginTop: 6 },
  summaryEyebrow: { color: color.accent, fontSize: 10, fontWeight: "600", letterSpacing: 3.5, fontFamily: font.mono },
  summaryTitle: { maxWidth: 720, color: color.text, fontSize: 30, lineHeight: 40, fontWeight: "600", letterSpacing: 3, marginTop: 10, fontFamily: font.serif },
  summaryTitleMobile: { fontSize: 24, lineHeight: 32 },
  summaryLead: { color: color.textSecondary, fontSize: 12.5, lineHeight: 21, letterSpacing: 0.8, marginTop: 12 },
  panelNotice: { color: color.amber, fontSize: 9, lineHeight: 15, marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: color.border },
  highlightsContent: { padding: 28, paddingBottom: 44 },
  highlightsHeader: { minHeight: 128, flexDirection: "row", alignItems: "center", gap: 28, paddingVertical: 18, borderBottomWidth: 1, borderBottomColor: color.border },
  highlightsHeaderMobile: { minHeight: 0, flexDirection: "column", alignItems: "stretch", gap: 16, paddingVertical: 16 },
  highlightCountBlock: { width: 180, alignItems: "flex-end", paddingLeft: 20, borderLeftWidth: 1, borderLeftColor: color.border },
  highlightCountValue: { color: color.text, fontSize: 40, lineHeight: 46, fontFamily: font.didot, fontVariant: ["tabular-nums"] },
  highlightsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 14, marginTop: 18 },
  highlightsGridMobile: { flexDirection: "column" },
  highlightCard: { width: "32%", minWidth: 260, minHeight: 338, overflow: "hidden", borderWidth: 1, borderTopWidth: 4, borderColor: color.border, borderRadius: radius.large, backgroundColor: color.surface, boxShadow: color.shadow },
  highlightCardMobile: { width: "100%", minWidth: 0 },
  highlightCardEmpty: { opacity: 0.72 },
  highlightVisual: { position: "relative", height: 190, overflow: "hidden" },
  highlightImage: { width: "100%", height: "100%" },
  highlightFallback: { flex: 1, alignItems: "center", justifyContent: "center" },
  highlightIndex: { position: "absolute", right: 14, bottom: 8, color: color.text, opacity: 0.2, fontSize: 34, fontWeight: "900" },
  highlightLabel: { position: "absolute", top: 12, left: 12, minHeight: 28, justifyContent: "center", paddingHorizontal: 9, borderWidth: 1, borderRadius: radius.small, backgroundColor: color.scrim },
  highlightLabelText: { color: color.white, fontSize: 9, fontWeight: "900" },
  highlightBody: { flex: 1, padding: 15 },
  highlightTitle: { minHeight: 42, color: color.text, fontSize: 14, lineHeight: 20, fontWeight: "900" },
  highlightAuthor: { color: color.textSecondary, fontSize: 10, marginTop: 7 },
  highlightDetail: { color: color.textMuted, fontSize: 9, marginTop: 5 },
  highlightRuleRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: "auto", paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border },
  highlightRule: { flex: 1, color: color.textMuted, fontSize: 9, lineHeight: 14 },
  highlightsFootnote: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 10, marginTop: 16, paddingHorizontal: 14, borderLeftWidth: 3, borderLeftColor: color.amber, backgroundColor: color.amberSoft },
  highlightsFootnoteText: { flex: 1, color: color.textSecondary, fontSize: 10, lineHeight: 16 },
  livingChangeList: { gap: 12, marginTop: 18 },
  livingChangeCard: { minHeight: 180, padding: 16, borderWidth: 1, borderTopWidth: 4, borderColor: color.border, borderRadius: radius.large, backgroundColor: color.surface, boxShadow: color.shadow },
  livingChangeHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  livingChangeEyebrow: { color: color.textMuted, fontSize: 9, fontWeight: "900", letterSpacing: 0.4 },
  livingChangeStatus: { color: color.green, fontSize: 9, fontWeight: "900" },
  livingChangeStatusMuted: { color: color.amber },
  livingChangeTitle: { color: color.text, fontSize: 18, lineHeight: 24, fontWeight: "900", marginTop: 7, fontFamily: font.serif },
  livingChangeNarrative: { color: color.textSecondary, fontSize: 12, lineHeight: 19, marginTop: 8 },
  livingChangeSignal: { minHeight: 27, flexDirection: "row", alignItems: "center", gap: 8, marginTop: 7, paddingHorizontal: 8, backgroundColor: color.surfaceRaised },
  livingChangeSignalLabel: { flex: 1, color: color.textSecondary, fontSize: 10, fontWeight: "800" },
  livingChangeSignalValue: { color: color.text, fontSize: 10, fontWeight: "900" },
  livingChangeSignalDelta: { width: 40, color: color.green, fontSize: 9, textAlign: "right" },
  livingChangeEvidence: { minHeight: 30, flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8, paddingHorizontal: 8, borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.small, backgroundColor: color.sidebar },
  livingChangeEvidenceTitle: { flex: 1, color: color.textSecondary, fontSize: 9, fontWeight: "700" },
  livingChangeEvidenceMeta: { maxWidth: 80, color: color.textMuted, fontSize: 8 },
  summaryEmpty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  buttonPressed: { opacity: 0.7 },
  buttonDisabled: { opacity: 0.38 },
});
