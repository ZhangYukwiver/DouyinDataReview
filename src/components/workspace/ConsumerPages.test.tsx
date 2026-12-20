import React from "react";
// @ts-expect-error 项目未安装 @types/react-dom，测试环境直接调用 react-dom/server
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // Node 下 vitest 加载 React Native 的 require("*.png") 静态资源时返回占位路径
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Module = require("node:module") as { _extensions: Record<string, (m: { exports: unknown }, f: string) => void> };
  Module._extensions[".png"] = (mod, filename) => { mod.exports = filename; };
});

vi.mock("react-native", () => {
  const tag = (name: string) => ({ children, testID, ...rest }: { children?: React.ReactNode; testID?: string; [key: string]: unknown }) =>
    React.createElement(name, { "data-testid": testID, "aria-label": rest.accessibilityLabel }, children);
  return {
    Image: tag("img"),
    Platform: { OS: "web" },
    Pressable: tag("button"),
    ScrollView: tag("div"),
    StyleSheet: { create: <T,>(value: T) => value, absoluteFill: {}, hairlineWidth: 1 },
    Text: tag("span"),
    TextInput: tag("input"),
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
    View: tag("div"),
  };
});

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return Object.fromEntries([
    "ArrowRight", "BookOpen", "ChartColumn", "Check", "ChevronDown", "ChevronLeft", "ChevronRight",
    "Database", "Eye", "EyeOff", "Flame", "Funnel", "Info", "LayoutGrid", "MessageCircle", "Palette",
    "Plus", "RefreshCw", "Search", "Settings", "Sparkles", "UserRound", "UsersRound", "X",
  ].map((name) => [name, Icon]));
});

vi.mock("../../services/recordCovers", () => ({
  useRecordCover: () => ({ coverUrl: null, onError: () => undefined }),
}));

vi.mock("./achievements", () => ({
  ACHIEVEMENTS: [],
  useAchievements: () => ({ got: {}, counts: {} }),
}));

vi.mock("./CreatorKit", () => ({
  useCreator: () => ({ data: null, loading: false, error: null }),
}));

vi.mock("./HotTopicsCard", () => ({
  HotTopicsCard: () => null,
}));

vi.mock("./AchievementShelf", () => ({
  BadgeGrid: () => null,
}));

vi.mock("./ContextMenu", () => ({
  useContextMenu: () => ({ open: () => undefined, close: () => undefined, isOpen: false, element: null }),
}));

import type { PersonalRecordCollection } from "../../domain/personalRecords";
import type { PlatformDirectory } from "../../services/contentWorkspace";
import type { ReportModel } from "./ReportWorkspace";
import { HomePage, SearchPage, type HomePageProps, type SearchPageProps } from "./ConsumerPages";
import { ConsumerShell, type ConsumerShellProps } from "./ConsumerShell";
import { hasMultiPlatformConnected } from "./workspaceViews";

const EMPTY_RECORDS: PersonalRecordCollection = {
  watch_history: [],
  liked_videos: [],
  favorite_videos: [],
};

const SAMPLE_MODEL = {
  year: 2026,
  activeDays: 128,
  watch: 512,
  liked: 64,
  chat: 88,
  creators: [],
  topics: [],
} as unknown as ReportModel;

function baseHomeProps(patch: Partial<HomePageProps> = {}): HomePageProps {
  return {
    model: SAMPLE_MODEL,
    records: EMPTY_RECORDS,
    chatMessages: [],
    chatConversations: [],
    selfId: "u1",
    identity: ["viewer"],
    name: "测试用户",
    updatedAt: "2026-06-01T10:00:00Z",
    busy: false,
    syncNote: "刚刚同步过",
    privacy: false,
    connection: null,
    owner: "default",
    onSync: () => undefined,
    onGo: () => undefined,
    onPlay: () => undefined,
    onReplayStory: () => undefined,
    replayLabel: "重读抖音内容年志",
    ...patch,
  };
}

function baseShellProps(patch: Partial<ConsumerShellProps> = {}): ConsumerShellProps {
  return {
    view: "summary",
    onChangeView: () => undefined,
    children: null,
    accountTitle: "测试用户",
    avatar: null,
    accountDot: "#22c55e",
    counts: {},
    platforms: { bilibili: true, kuaishou: false, heybox: false, allFeed: true },
    feedShown: true,
    creatorTab: false,
    studio: false,
    unreadChat: false,
    privacy: false,
    onTogglePrivacy: () => undefined,
    onOpenAssistant: () => undefined,
    onReplayStory: () => undefined,
    replayLabel: "重读抖音内容年志",
    reportReady: true,
    allBoardEnabled: true,
    onOpenAllCanvas: () => undefined,
    allCanvasReady: true,
    query: "",
    onQuery: () => undefined,
    ...patch,
  };
}

describe("SearchPage 抖音本机搜索", () => {
  const video = { id: "history", title: "运镜 [入门]", author: "小林", url: "https://www.douyin.com/video/12345678", occurredAt: null };
  const props: SearchPageProps = {
    ...baseHomeProps(), pageWidth: 390, showInput: true, searchConnection: null, query: "[入门]",
    records: { ...EMPTY_RECORDS, watch_history: [video], favorite_videos: [{ ...video, id: "saved" }] },
    onQuery: vi.fn(), onOpenChat: vi.fn(), onAskAi: vi.fn(), onSearchDouyin: vi.fn(),
  };

  it("未连接解析时，窄屏仍可输入并按原样高亮特殊字符，重复来源只出现一次", () => {
    const html = renderToStaticMarkup(React.createElement(SearchPage, props));
    expect(html).toContain('data-testid="video-search-input"');
    expect(html).toContain("运镜 <span>[入门]</span>");
    expect(html).toContain("看过 · 收藏");
    expect(html.match(/打开运镜/g)).toHaveLength(1);
    expect(html).toContain("未连接此账号的解析库");
    expect(html).toContain("全部 1");
    expect(html).toContain("收藏 1");
    expect(html).toContain('aria-label="观看月份"');
  });

  it("显示拆分依据和改搜入口，匹配当前好友名称但不混入群聊", () => {
    const row = { id: "friend", name: "小宋", kind: "friend" as const, ownMessageCount: 0, messageCount: 1 };
    const message = { id: "chat", type: "text" as const, conversationId: row.id, conversationName: null, text: "一起看教程", senderName: null,
      senderId: null, mediaUrl: null, sentAt: null, callDurationSeconds: null, share: null };
    const html = renderToStaticMarkup(React.createElement(SearchPage, { ...props, query: "运镜入门" }));
    expect(html).toContain("可能相关 · 按「运镜 + 入门」匹配");
    expect(html).toContain("用这些词搜");
    const chats = renderToStaticMarkup(React.createElement(SearchPage, { ...props, query: "小宋 教程",
      chatConversations: [row, { ...row, id: "group", kind: "group" }], chatMessages: [message, { ...message, id: "other", conversationId: "group", text: "群教程" }] }));
    expect(chats).toContain("聊天正文 1");
    expect(chats).toContain("一起看");
    expect(chats).not.toContain("群教程");
  });

  it("隐私模式不暴露关键词、作者、原文和操作入口", () => {
    const html = renderToStaticMarkup(React.createElement(SearchPage, { ...props, privacy: true, searchConnection: { baseUrl: "http://localhost", token: "test" } }));
    expect(html).toContain("隐私模式已开启");
    expect(html).not.toMatch(/入门|运镜|小林|search-douyin|打开 AI 助手|语义搜索/);
  });

  it("本机有权访问的账号才展示语义搜索，导入档案和作品编号不显示开启入口", () => {
    const connected = { ...props, searchConnection: { baseUrl: "http://localhost", token: "test" } };
    expect(renderToStaticMarkup(React.createElement(SearchPage, connected))).toContain("开启语义搜索");
    for (const data of [props, { ...connected, owner: null }, { ...connected, query: "7350000012345678910" }]) {
      expect(renderToStaticMarkup(React.createElement(SearchPage, data))).not.toContain("开启语义搜索");
    }
  });
});

describe("HomePage multi-platform entry visibility", () => {
  it("hides the 「多平台总览」 button on the home year card for single-platform users", () => {
    const singleDirectory: PlatformDirectory = {
      douyin: { activeId: "default", accounts: [{ id: "default", uid: "dy-1", nickname: "我", avatar: null, note: null, loggedIn: true, lastSyncedAt: "2026-06-01T00:00:00Z" }] },
      bilibili: { activeId: "default", accounts: [{ id: "default", uid: null, nickname: null, avatar: null, note: null, loggedIn: false, lastSyncedAt: null }] },
      kuaishou: { activeId: "default", accounts: [{ id: "default", uid: null, nickname: null, avatar: null, note: null, loggedIn: false, lastSyncedAt: null }] },
    };
    const enabled = hasMultiPlatformConnected({
      douyinConnected: true,
      biliEnabled: false,
      kuaishouEnabled: false,
      directory: singleDirectory,
    });
    expect(enabled).toBe(false);

    const html = renderToStaticMarkup(React.createElement(HomePage, baseHomeProps({ allBoardEnabled: enabled })));
    expect(html).toContain('data-testid="home-report"');
    expect(html).toContain('data-testid="home-story"');
    expect(html).not.toContain('data-testid="home-report-all"');
    expect(html).not.toContain("多平台总览");
  });

  it("shows the 「多平台总览」 button on the home year card for multi-platform users", () => {
    const multiDirectory: PlatformDirectory = {
      douyin: { activeId: "default", accounts: [{ id: "default", uid: "dy-1", nickname: "我", avatar: null, note: null, loggedIn: true, lastSyncedAt: "2026-06-01T00:00:00Z" }] },
      bilibili: { activeId: "default", accounts: [{ id: "default", uid: "b-1", nickname: "B站号", avatar: null, note: null, loggedIn: true, lastSyncedAt: "2026-06-01T00:00:00Z" }] },
      kuaishou: { activeId: "default", accounts: [{ id: "default", uid: null, nickname: null, avatar: null, note: null, loggedIn: false, lastSyncedAt: null }] },
    };
    const enabled = hasMultiPlatformConnected({
      douyinConnected: true,
      biliEnabled: true,
      kuaishouEnabled: false,
      directory: multiDirectory,
    });
    expect(enabled).toBe(true);

    const html = renderToStaticMarkup(React.createElement(HomePage, baseHomeProps({ allBoardEnabled: enabled })));
    expect(html).toContain('data-testid="home-report-all"');
    expect(html).toContain("多平台总览");
    expect(html).toContain("重读抖音内容年志");
  });
});

describe("ConsumerShell report naming distinction", () => {
  it("clearly distinguishes 多平台总览看板, 多平台年度报告, and 抖音单平台年度报告 in the report area", () => {
    const boardHtml = renderToStaticMarkup(React.createElement(ConsumerShell, baseShellProps({ view: "reportAll" }), null));
    expect(boardHtml).toContain("多平台总览看板");
    expect(boardHtml).toContain("抖音单平台年度报告");
    expect(boardHtml).toContain("打开多平台年度报告");
    expect(boardHtml).not.toContain("画布视图");
    expect(boardHtml).not.toContain("打开年度回顾");

    const douyinHtml = renderToStaticMarkup(React.createElement(ConsumerShell, baseShellProps({ view: "summary" }), null));
    expect(douyinHtml).toContain("多平台总览看板");
    expect(douyinHtml).toContain("抖音单平台年度报告");
    expect(douyinHtml).toContain("重读抖音内容年志");
  });
});
