import type { PersonalRecordType } from "../../domain/personalRecords";
import type { PlatformAccount, PlatformDirectory } from "../../services/contentWorkspace";

// 工作台的页面键和它们归到侧栏哪一项、算不算「抖音空间」：纯函数，单独放一处好测（LegacyContentWorkspace 和 App 都用）

export const BILIBILI_SIDES = { bilibili: "catalog", bilibiliFeed: "feed", bilibiliExplore: "explore", bilibiliChat: "chat", bilibiliCreator: "creator" } as const;
export type BilibiliView = keyof typeof BILIBILI_SIDES;
export const KUAISHOU_SIDES = { kuaishou: "catalog", kuaishouFeed: "feed", kuaishouExplore: "explore", kuaishouCreator: "creator" } as const;
export type KuaishouView = keyof typeof KUAISHOU_SIDES;
export type PlatformView = BilibiliView | KuaishouView;

/** reportAll = 报告 › 多平台总览看板（不进侧栏导航项，靠报告页页顶的 chips 进） */
export type WorkspaceViewKey =
  | PersonalRecordType
  | "live"
  | "feed_filtered"
  | "comments"
  | "summary"
  | "highlights"
  | "reportAll"
  | "chat"
  | "studio"
  | "feed"
  | "allFeed"
  | "explore"
  | "creator"
  | "assistant"
  | "knowledge"
  | "sources"
  | "catalog"
  | "topics"
  | "douyinKnowledge"
  | "heybox"
  | "home"
  | "me"
  | "search"
  | PlatformView;

export type SideKey = Exclude<WorkspaceViewKey, PlatformView | "heybox" | "allFeed" | "home" | "me" | "search"> | "library" | "report";

export const isBilibiliSpace = (view: WorkspaceViewKey): view is BilibiliView => Object.hasOwn(BILIBILI_SIDES, view);
export const isKuaishouSpace = (view: WorkspaceViewKey): view is KuaishouView => Object.hasOwn(KUAISHOU_SIDES, view);

// 一级入口在侧栏，二级用页内页签：观看历史、直播、喜欢、收藏、推荐流挡掉的、我的评论并成「内容库」，持续报告和变化线索并成「报告」
export const LIBRARY_VIEWS = ["watch_history", "live", "liked_videos", "favorite_videos", "feed_filtered", "comments"] as const;
export const isLibraryView = (view: WorkspaceViewKey) => LIBRARY_VIEWS.some((item) => item === view);

/** 抖音的两页报告（持续报告、变化线索）：带抖音凭据横幅、换号条、页签、「重读内容年志」 */
export function isReportView(view: WorkspaceViewKey): boolean {
  return view === "summary" || view === "highlights";
}

/** 侧栏落在「报告」上的页：抖音两页 + 全部。只管侧栏（归属、自动收起），不带出抖音那一套 */
export const isReportSide = (view: WorkspaceViewKey) => isReportView(view) || view === "reportAll";

// B 站、快手和视频解析笔记的页面挂在对应的功能项下面
export const sideOf = (view: WorkspaceViewKey): SideKey =>
  isBilibiliSpace(view) ? BILIBILI_SIDES[view]
    : isKuaishouSpace(view) ? KUAISHOU_SIDES[view]
      : view === "allFeed" ? "feed"
        : isLibraryView(view) || view === "heybox" ? "catalog"
          : isReportSide(view) ? "report"
            : view === "douyinKnowledge" ? "knowledge"
              : view === "studio" ? "chat"
                : view === "home" ? "report"
                  : view === "search" ? "explore"
                    : view === "me" ? "sources"
                      : view;

/** 这一页属于抖音：App 据此挂抖音凭据失效横幅和抖音换号条。「全部」是多平台合计，不算 */
export const isDouyinSpace = (view: WorkspaceViewKey) =>
  isLibraryView(view) || isReportView(view) || ["feed", "explore", "creator", "chat", "studio", "douyinKnowledge"].includes(view);

/**
 * 报告页页顶的视图切换：多平台总览看板（嵌的是网页，只有网页版有）→ reportAll；抖音单平台年度报告 → 上次看的那页抖音报告。
 * B站/快手那一格由调用方接在后面（还没有单平台报告，置灰）
 */
export function reportChipViews(activeView: WorkspaceViewKey, lastDouyinReport: WorkspaceViewKey, web: boolean): Array<{ key: "all" | "douyin"; label: string; view: WorkspaceViewKey; on: boolean }> {
  const douyin = { key: "douyin" as const, label: "抖音单平台年度报告", view: isReportView(lastDouyinReport) ? lastDouyinReport : "summary", on: isReportView(activeView) };
  return web ? [{ key: "all", label: "多平台总览看板", view: "reportAll", on: activeView === "reportAll" }, douyin] : [douyin];
}

/** 单个账号在目录里是否算「已接入」（登录中、绑定过 UID 或曾同步过快照） */
export function isPlatformAccountConnected(account: PlatformAccount | null | undefined): boolean {
  return Boolean(account && (account.uid || account.loggedIn || account.lastSyncedAt));
}

export interface MultiPlatformConnectionInput {
  /** 是否在查看导入的抖音官方档案文件（导入档案模式只含抖音，不混接其他平台） */
  archiveMode?: boolean;
  /** 抖音是否已接入（采集器已登录账号、目录激活账号用过、或本地已有抖音视频/私信快照） */
  douyinConnected: boolean;
  /** B 站按需平台包是否已安装并启用 */
  biliEnabled: boolean;
  /** 快手按需平台包是否已安装并启用 */
  kuaishouEnabled: boolean;
  /** 采集器返回的平台账号目录 */
  directory?: PlatformDirectory | null;
}

/**
 * 返回当前已接入并参与跨平台合计（allTotals）的平台列表。
 * 结合按需平台包机制：
 * - 抖音（随应用内置）：采集器已登录账号、目录激活账号已接入（uid / loggedIn / lastSyncedAt）、或本地已有抖音快照记录/聊天记录；
 * - B 站 / 快手（按需平台包）：非导入档案模式 + 对应平台包已启用（bilibiliEnabled / kuaishouEnabled）+ 目录激活账号已接入（uid / loggedIn / lastSyncedAt）。
 * 判断口径与 App.tsx 拉取 B 站 / 快手快照的 biliTotalsId / ksTotalsId 保持一致。
 */
export function connectedTotalsPlatforms(input: MultiPlatformConnectionInput): Array<"douyin" | "bilibili" | "kuaishou"> {
  const connected: Array<"douyin" | "bilibili" | "kuaishou"> = [];
  const activeOf = (group: { activeId: string | null; accounts: PlatformAccount[] } | undefined) =>
    group?.accounts.find((item) => item.id === group.activeId);

  if (input.douyinConnected || isPlatformAccountConnected(activeOf(input.directory?.douyin))) {
    connected.push("douyin");
  }
  if (!input.archiveMode) {
    if (input.biliEnabled && isPlatformAccountConnected(activeOf(input.directory?.bilibili))) {
      connected.push("bilibili");
    }
    if (input.kuaishouEnabled && isPlatformAccountConnected(activeOf(input.directory?.kuaishou))) {
      connected.push("kuaishou");
    }
  }
  return connected;
}

/** 首页年度卡「多平台总览」按钮的展示条件：已接入至少 2 个参与跨平台合计的平台 */
export function hasMultiPlatformConnected(input: MultiPlatformConnectionInput): boolean {
  return connectedTotalsPlatforms(input).length >= 2;
}
