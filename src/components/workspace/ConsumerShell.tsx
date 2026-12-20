import React, { useRef } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { BookOpen, ChevronDown, ChevronLeft, EyeOff, Search, Sparkles, UserRound, X } from "lucide-react-native";

import type { WorkspaceViewKey } from "./LegacyContentWorkspace";
import { useContextMenu } from "./ContextMenu";
import { fx, ws } from "./motion";
import { formatCompactNumber } from "./LibraryMediaTile";
import { alpha, workspaceColors as color, workspaceFonts as font } from "./workspaceTheme";

/**
 * 极简风格的外壳：不要侧栏，顶栏中间 首页 / 刷视频 / 内容 / 消息（创作者多一个「创作」），
 * 右边一个搜索框、AI、头像（进「我」）。各页自己的二级页签在顶栏下面一行。
 * 视图 key 和旧侧栏同一套，AI 的 open_view、?workspace= 照常能用。
 */
const LOGO = require("../../../build/icon-128.png");
const web = Platform.OS === "web";
const pointer = web ? ({ cursor: "pointer" } as object) : null;

export type Section = "home" | "feed" | "library" | "chat" | "creator" | "search" | "me" | "other";
const FEED_VIEWS: readonly WorkspaceViewKey[] = ["feed", "allFeed", "bilibiliFeed", "kuaishouFeed"];
const LIBRARY_TABS: ReadonlyArray<[WorkspaceViewKey, string]> = [["watch_history", "看过"], ["liked_videos", "喜欢"], ["favorite_videos", "收藏"], ["topics", "收藏夹"]];
const LIBRARY_MORE: ReadonlyArray<[WorkspaceViewKey, string]> = [["live", "直播"], ["comments", "我的评论"], ["feed_filtered", "推荐流挡掉的"], ["douyinKnowledge", "视频解析笔记"], ["knowledge", "问我的内容库"]];
const DOUYIN_LIBRARY: readonly WorkspaceViewKey[] = [...LIBRARY_TABS, ...LIBRARY_MORE].map(([key]) => key);

export function sectionOf(view: WorkspaceViewKey): Section {
  if (view === "home" || view === "summary" || view === "highlights" || view === "reportAll") return "home";
  if (FEED_VIEWS.includes(view)) return "feed";
  if (view === "chat" || view === "studio" || view === "bilibiliChat") return "chat";
  if (view === "creator" || view === "bilibiliCreator" || view === "kuaishouCreator") return "creator";
  if (view === "search" || view === "explore" || view === "bilibiliExplore" || view === "kuaishouExplore") return "search";
  if (view === "me") return "me";
  if (view === "assistant" || view === "sources") return "other";
  return "library";
}

/** 首页、我、搜索自己铺在纸面上；其余旧页面放进一块白面板；刷视频整页压暗 */
export const bareSection = (view: WorkspaceViewKey) => view === "home" || view === "me" || view === "search";

type Tab = { key: string; label: string; on: boolean; go: () => void; count?: number; menu?: boolean };

export interface ConsumerShellProps {
  view: WorkspaceViewKey;
  onChangeView: (view: WorkspaceViewKey) => void;
  children: React.ReactNode;
  /** 刷视频在设置里能隐藏 */
  feedShown: boolean;
  creatorTab: boolean;
  studio: boolean;
  platforms: { bilibili: boolean; kuaishou: boolean; heybox: boolean; allFeed: boolean };
  counts: Partial<Record<WorkspaceViewKey, number>>;
  avatar: string | null;
  accountTitle: string;
  accountDot: string;
  unreadChat: boolean;
  privacy: boolean;
  onTogglePrivacy: () => void;
  onOpenAssistant: () => void;
  onReplayStory: () => void;
  replayLabel: string;
  reportReady: boolean;
  /** Web 端支持「报告 › 多平台总览看板」 */
  allBoardEnabled?: boolean;
  onOpenAllCanvas?: () => void;
  allCanvasReady?: boolean;
  query: string;
  onQuery: (query: string) => void;
  /** 多账号切换：收进二级页签最右，不另占一行 */
  accountControl?: React.ReactNode;
  /** 报告更新提示这些挂在二级页签下面 */
  extras?: React.ReactNode;
}

export const hasSearchInput = (width: number) => width >= 1100;

export function ConsumerShell(props: ConsumerShellProps) {
  const { view, onChangeView: go, privacy } = props;
  const { width } = useWindowDimensions();
  const wide = hasSearchInput(width);
  const section = sectionOf(view);
  // 点顶栏某项回到它下面上次看的那一页
  const last = useRef<Partial<Record<Section, WorkspaceViewKey>>>({});
  last.current[section] = view;
  const lastDouyinLibrary = useRef<WorkspaceViewKey>("watch_history");
  if (DOUYIN_LIBRARY.includes(view)) lastDouyinLibrary.current = view;
  const lastDouyinReport = useRef<WorkspaceViewKey>("summary");
  if (view === "summary" || view === "highlights") lastDouyinReport.current = view;
  const open = (target: Section, fallback: WorkspaceViewKey) => go(target === section ? fallback : last.current[target] ?? fallback);
  const more = useContextMenu();

  const tops: Array<{ key: Section; label: string; go: () => void; dot?: boolean }> = [
    { key: "home", label: "首页", go: () => go("home") },
    ...(props.feedShown ? [{ key: "feed" as const, label: "刷视频", go: () => open("feed", props.platforms.allFeed ? "allFeed" : "feed") }] : []),
    { key: "library", label: "内容", go: () => open("library", "watch_history") },
    { key: "chat", label: "消息", go: () => open("chat", "chat"), dot: props.unreadChat },
    ...(props.creatorTab || section === "creator" ? [{ key: "creator" as const, label: "创作", go: () => open("creator", "creator") }] : []),
  ];

  // ---------- 二级页签 ----------
  const tab = (key: WorkspaceViewKey, label: string, count?: number): Tab => ({ key, label, on: view === key, go: () => go(key), count });
  let back: { label: string; view: WorkspaceViewKey } | null = null;
  let left: Tab[] = [];
  let chips: Tab[] = [];
  let action: React.ReactNode = null;
  const { bilibili, kuaishou, heybox } = props.platforms;
  if (section === "home" && view !== "home") {
    back = { label: "首页", view: "home" };
    const isAll = view === "reportAll";
    if (!isAll) left = [tab("summary", "这一年"), tab("highlights", "最近有什么变化")];
    if (props.allBoardEnabled) {
      chips = [tab("reportAll", "多平台总览看板"), { key: "douyin", label: "抖音单平台年度报告", on: !isAll, go: () => go(lastDouyinReport.current) }];
    }
    action = isAll ? (
      props.onOpenAllCanvas ? (
        <Pressable accessibilityLabel="打开多平台年度报告" accessibilityRole="button" disabled={!props.allCanvasReady} {...fx({ hover: "tint" })} onPress={props.onOpenAllCanvas}
          style={[s.ink, !props.allCanvasReady && s.disabled, pointer]} testID="workspace-open-year">
          <Sparkles color={color.white} size={15} strokeWidth={2} />
          <Text style={s.inkText}>打开多平台年度报告</Text>
        </Pressable>
      ) : null
    ) : (
      <Pressable accessibilityRole="button" disabled={!props.reportReady} {...fx({ hover: "tint" })} onPress={props.onReplayStory}
        style={[s.ink, !props.reportReady && s.disabled, pointer]} testID="workspace-replay">
        <BookOpen color={color.white} size={15} strokeWidth={2} />
        <Text style={s.inkText}>{props.replayLabel}</Text>
      </Pressable>
    );
  } else if (section === "library") {
    const douyin = DOUYIN_LIBRARY.includes(view);
    if (douyin) {
      const moreOn = LIBRARY_MORE.find(([key]) => key === view);
      left = [...LIBRARY_TABS.map(([key, label]) => tab(key, label, props.counts[key])),
        { key: "more", label: moreOn ? moreOn[1] : "更多", on: Boolean(moreOn), menu: true, go: () => undefined }];
    }
    if (bilibili || kuaishou || heybox) {
      chips = [tab("catalog", "全部"), { key: "douyin", label: "抖音", on: douyin, go: () => go(lastDouyinLibrary.current) },
        ...(bilibili ? [tab("bilibili", "B站")] : []), ...(kuaishou ? [tab("kuaishou", "快手")] : []), ...(heybox ? [tab("heybox", "小黑盒")] : [])];
    }
  } else if (section === "chat") {
    if (view !== "bilibiliChat" && props.studio) left = [tab("chat", "聊天", props.counts.chat), tab("studio", "演绎台")];
    if (bilibili) chips = [{ key: "douyin", label: "抖音", on: view !== "bilibiliChat", go: () => go("chat") }, tab("bilibiliChat", "B站")];
  } else if (section === "feed") {
    if (bilibili || kuaishou) chips = [...(props.platforms.allFeed ? [tab("allFeed", "全部")] : []), tab("feed", "抖音"),
      ...(bilibili ? [tab("bilibiliFeed", "B站")] : []), ...(kuaishou ? [tab("kuaishouFeed", "快手")] : [])];
  } else if (section === "creator") {
    if (bilibili || kuaishou) chips = [tab("creator", "抖音"), ...(bilibili ? [tab("bilibiliCreator", "B站")] : []), ...(kuaishou ? [tab("kuaishouCreator", "快手")] : [])];
  } else if (section === "search" && view !== "search") {
    back = { label: "搜索", view: "search" };
    if (bilibili || kuaishou) chips = [tab("explore", "抖音"), ...(bilibili ? [tab("bilibiliExplore", "B站")] : []), ...(kuaishou ? [tab("kuaishouExplore", "快手")] : [])];
  }

  const openMore = (event: { nativeEvent: { pageX?: number; pageY?: number } }, anchor: View | null) => {
    const rect = (anchor as unknown as HTMLElement | null)?.getBoundingClientRect?.();
    const at = rect ? { x: rect.left, y: rect.bottom + 6 } : { x: event.nativeEvent.pageX ?? 0, y: event.nativeEvent.pageY ?? 0 };
    more.open(at, LIBRARY_MORE.map(([key, label]) => ({ id: key, label: props.counts[key] ? `${label}  ${formatCompactNumber(props.counts[key]!)}` : label, onSelect: () => go(key) })));
  };
  const moreRef = useRef<View>(null);
  const subBar = back || left.length || chips.length || props.accountControl || action ? (
    <View style={s.sub} testID="workspace-subbar">
      {back ? (
        <Pressable accessibilityLabel={`回到${back.label}`} accessibilityRole="button" {...fx({ hover: "tint" })} onPress={() => go(back!.view)} style={[s.back, pointer]}>
          <ChevronLeft color={color.text} size={16} strokeWidth={2} />
          <Text style={s.backText}>{back.label}</Text>
        </Pressable>
      ) : null}
      <View accessibilityRole="tablist" style={s.subTabs}>
        {left.map((item) => (
          <Pressable
            key={item.key}
            ref={item.menu ? moreRef : undefined}
            accessibilityRole="tab"
            accessibilityState={{ selected: item.on }}
            aria-selected={item.on}
            onPress={item.menu ? (event) => openMore(event as never, moreRef.current) : item.go}
            style={[s.subTab, pointer]}
            testID={`sub-tab-${item.key}`}
          >
            <Text style={[s.subTabText, item.on && s.subTabTextOn]}>{item.label}</Text>
            {item.count ? <Text style={s.subTabCount}>{formatCompactNumber(item.count)}</Text> : null}
            {item.menu ? <ChevronDown color={color.textMuted} size={13} strokeWidth={2} /> : null}
            {item.on ? <View style={s.subTabLine} /> : null}
          </Pressable>
        ))}
      </View>
      <View style={s.grow} />
      {chips.length ? (
        <View accessibilityRole="tablist" style={s.chips} testID="platform-chips">
          {chips.map((item) => (
            <Pressable key={item.key} accessibilityRole="tab" accessibilityState={{ selected: item.on }} aria-selected={item.on}
              {...fx({ hover: item.on ? undefined : "tint" })} onPress={item.go} style={[s.chip, item.on && s.chipOn, pointer]} testID={`platform-${item.key}`}>
              <Text style={[s.chipText, item.on && s.chipTextOn]}>{item.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {props.accountControl}
      {action}
      {more.element}
    </View>
  ) : null;

  const panel = !bareSection(view);
  return (
    <View {...ws(section === "feed" && "s-dark")} testID="content-workspace" style={s.root}>
      <View style={s.top} testID="workspace-topbar">
        <Pressable accessibilityLabel="回到首页" accessibilityRole="button" onPress={() => go("home")} style={[s.logo, pointer]}>
          <Image source={LOGO} style={s.logoImage} />
        </Pressable>
        <View pointerEvents="box-none" style={s.topCenter}>
          <View accessibilityRole="tablist" style={s.tops}>
            {tops.map((item) => {
              const on = item.key === section;
              return (
                <Pressable key={item.key} accessibilityRole="tab" accessibilityState={{ selected: on }} aria-selected={on}
                  onPress={item.go} style={[s.topTab, on && s.topTabOn, pointer]} testID={`workspace-nav-${item.key}`}>
                  <Text style={[s.topTabText, on && s.topTabTextOn]}>{item.label}</Text>
                  {item.dot ? <View style={s.dot} /> : null}
                </Pressable>
              );
            })}
          </View>
        </View>
        <View style={s.right}>
          {privacy ? (
            <Pressable accessibilityLabel="关闭隐私模式" accessibilityRole="button" onPress={props.onTogglePrivacy} style={[s.privacy, pointer]}>
              <EyeOff color={color.accentAction} size={14} strokeWidth={2} />
              <Text style={s.privacyText}>隐私中</Text>
            </Pressable>
          ) : null}
          {wide ? (
            <View style={[s.search, section === "search" && s.searchOn]}>
              <Search color={color.textMuted} size={15} strokeWidth={2} />
              <TextInput
                accessibilityLabel="搜索"
                onChangeText={(text) => { props.onQuery(text); if (text && view !== "search") go("search"); }}
                onFocus={() => { if (view !== "search" && props.query) go("search"); }}
                onSubmitEditing={() => go("search")}
                editable={!privacy}
                placeholder={privacy ? "隐私模式中" : "搜抖音记录、好友、链接或编号"}
                placeholderTextColor={color.textMuted}
                style={s.searchInput}
                testID="workspace-search"
                value={props.query}
              />
              {props.query ? (
                <Pressable accessibilityLabel="清空搜索" onPress={() => props.onQuery("")} style={pointer}>
                  <X color={color.textMuted} size={14} strokeWidth={2} />
                </Pressable>
              ) : null}
            </View>
          ) : (
            <Pressable accessibilityLabel="搜索" accessibilityRole="button" {...fx({ hover: "tint" })} onPress={() => go("search")} style={[s.round, section === "search" && s.roundOn, pointer]} testID="workspace-search-button">
              <Search color={color.text} size={16} strokeWidth={2} />
            </Pressable>
          )}
          <Pressable accessibilityLabel="AI 助手" accessibilityRole="button" {...fx({ hover: "tint" })} onPress={props.onOpenAssistant} style={[s.round, view === "assistant" && s.roundOn, pointer]} testID="workspace-ai">
            <Sparkles color={color.text} size={16} strokeWidth={2} />
          </Pressable>
          <Pressable accessibilityLabel={`${props.accountTitle}，打开我的页面`} accessibilityRole="button" onPress={() => go("me")} style={[s.me, view === "me" && s.meOn, pointer]} testID="workspace-account">
            {props.avatar && !privacy ? <Image source={{ uri: props.avatar }} style={s.meImage} />
              : <UserRound color={color.textSecondary} size={16} strokeWidth={2} />}
            <View style={[s.meDot, { backgroundColor: props.accountDot }]} />
          </Pressable>
        </View>
      </View>
      {subBar}
      {props.extras}
      <View {...ws(panel && "s-panel")} style={[s.body, panel && s.panel]}>{props.children}</View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, minHeight: 0, backgroundColor: color.canvas },
  top: { height: 50, flexDirection: "row", alignItems: "center", paddingHorizontal: 20, zIndex: 5 },
  logo: { width: 28, height: 28, borderRadius: 8, overflow: "hidden" },
  logoImage: { width: 28, height: 28 },
  topCenter: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  tops: { flexDirection: "row", gap: 3, padding: 3, borderRadius: 18, backgroundColor: color.surfaceMuted },
  topTab: { height: 30, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 16, borderRadius: 15 },
  topTabOn: { backgroundColor: color.surface, boxShadow: "0 1px 3px rgba(0,0,0,.08)" } as object,
  topTabText: { color: color.textSecondary, fontSize: 13.5, fontWeight: "500", fontFamily: font.body },
  topTabTextOn: { color: color.accentAction },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.accentAction },
  right: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 8 },
  privacy: { height: 26, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, borderRadius: 13, backgroundColor: color.cyanSoft },
  privacyText: { color: color.accentAction, fontSize: 12, fontWeight: "500" },
  search: { width: 260, height: 32, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, borderRadius: 16, backgroundColor: color.surfaceMuted },
  searchOn: { backgroundColor: color.surface, boxShadow: `0 0 0 2px ${color.text}` } as object,
  searchInput: { flex: 1, minWidth: 0, height: 30, color: color.text, fontSize: 12.5, fontFamily: font.body, outlineStyle: "none" } as object,
  round: { width: 32, height: 32, alignItems: "center", justifyContent: "center", borderRadius: 16, backgroundColor: color.surfaceMuted },
  roundOn: { backgroundColor: color.surface, boxShadow: `0 0 0 2px ${color.text}` } as object,
  me: { width: 32, height: 32, alignItems: "center", justifyContent: "center", borderRadius: 16, backgroundColor: color.surfaceMuted },
  meOn: { boxShadow: `0 0 0 2px ${color.accentAction}` } as object,
  meImage: { width: 32, height: 32, borderRadius: 16 },
  meDot: { position: "absolute", right: -1, bottom: -1, width: 9, height: 9, borderRadius: 4.5, borderWidth: 1.5, borderColor: color.canvas },
  sub: { minHeight: 36, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 22, marginBottom: 4 },
  back: { height: 28, flexDirection: "row", alignItems: "center", gap: 2, paddingLeft: 5, paddingRight: 10, borderRadius: 14, backgroundColor: color.surfaceMuted },
  backText: { color: color.text, fontSize: 12.5, fontWeight: "500" },
  subTabs: { flexDirection: "row", alignItems: "center", gap: 20, marginLeft: 2 },
  subTab: { height: 32, flexDirection: "row", alignItems: "center", gap: 5 },
  subTabText: { color: color.textMuted, fontSize: 14, fontWeight: "500", fontFamily: font.body },
  subTabTextOn: { color: color.text, fontWeight: "600" },
  subTabCount: { color: color.textMuted, fontSize: 12, fontVariant: ["tabular-nums"] },
  subTabLine: { position: "absolute", left: 0, right: 0, bottom: 0, height: 2, borderRadius: 1, backgroundColor: color.text },
  grow: { flex: 1 },
  chips: { flexDirection: "row", gap: 5 },
  chip: { height: 26, justifyContent: "center", paddingHorizontal: 11, borderRadius: 13, backgroundColor: color.surfaceMuted },
  chipOn: { backgroundColor: color.accentAction },
  chipText: { color: color.textSecondary, fontSize: 12 },
  chipTextOn: { color: "#FFFFFF", fontWeight: "500" },
  ink: { height: 28, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 12, borderRadius: 14, backgroundColor: color.accentAction },
  inkText: { color: "#FFFFFF", fontSize: 12, fontWeight: "500" },
  disabled: { opacity: 0.4 },
  body: { flex: 1, minHeight: 0 },
  panel: { marginHorizontal: 14, marginBottom: 14, borderWidth: 1, borderColor: color.border, borderRadius: 14, overflow: "hidden", backgroundColor: color.surface },
});

export const alphaInk = (ratio: number) => alpha(color.text, ratio);
