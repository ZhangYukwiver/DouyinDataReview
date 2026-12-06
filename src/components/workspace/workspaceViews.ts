import type { PersonalRecordType } from "../../domain/personalRecords";

// 工作台的页面键和它们归到侧栏哪一项、算不算「抖音空间」：纯函数，单独放一处好测（LegacyContentWorkspace 和 App 都用）

export const BILIBILI_SIDES = { bilibili: "catalog", bilibiliFeed: "feed", bilibiliExplore: "explore", bilibiliChat: "chat", bilibiliCreator: "creator" } as const;
export type BilibiliView = keyof typeof BILIBILI_SIDES;
export const KUAISHOU_SIDES = { kuaishou: "catalog", kuaishouFeed: "feed", kuaishouExplore: "explore", kuaishouCreator: "creator" } as const;
export type KuaishouView = keyof typeof KUAISHOU_SIDES;
export type PlatformView = BilibiliView | KuaishouView;

/** reportAll = 报告 › 全部：多平台合计的仪表台（不进侧栏导航项，靠报告页页顶的 chips 进） */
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
 * 报告页页顶的平台切换：全部（多平台合计，嵌的是网页，只有网页版有）→ reportAll；抖音 → 上次看的那页抖音报告。
 * B站/快手那一格由调用方接在后面（还没有单平台报告，置灰）
 */
export function reportChipViews(activeView: WorkspaceViewKey, lastDouyinReport: WorkspaceViewKey, web: boolean): Array<{ key: "all" | "douyin"; label: string; view: WorkspaceViewKey; on: boolean }> {
  const douyin = { key: "douyin" as const, label: "抖音", view: isReportView(lastDouyinReport) ? lastDouyinReport : "summary", on: isReportView(activeView) };
  return web ? [{ key: "all", label: "全部", view: "reportAll", on: activeView === "reportAll" }, douyin] : [douyin];
}
