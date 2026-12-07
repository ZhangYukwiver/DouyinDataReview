import { PERSONAL_RECORD_TYPES, type PersonalRecordType } from "../domain/personalRecords";
export type AppStyle = "minimal" | "trace" | "poster";
/** 有自己报告页（/story 下的故事页）的风格；极简只换采集器和工作台，报告借用其中一套。 */
export type StoryStyle = Exclude<AppStyle, "minimal">;

// 整体风格：采集器页、工作台、报告共用同一个选择。默认极简：白底细线、系统字体，没有自己的报告页。
// 采集器页在极简下是极简版式，其余两种风格下仍是那套手绘纸面（不跟风格换皮）。
export const DEFAULT_APP_STYLE: AppStyle = "minimal";
export const APP_STYLES: ReadonlyArray<{ key: AppStyle; label: string; detail: string }> = [
  { key: "minimal", label: "极简", detail: "灰绿纸面 · 森林绿" },
  { key: "trace", label: "内容年志", detail: "墨夜玻璃 · 穿卡入口" },
  { key: "poster", label: "海报", detail: "黑橙新闻纸 · 硬切长卷" },
];

// 极简下「打开报告」用哪套故事页，默认内容年志；另外两种风格各用自己的。
export const DEFAULT_STORY_STYLE: StoryStyle = "trace";
export const STORY_STYLES = APP_STYLES.filter((item): item is { key: StoryStyle; label: string; detail: string } => item.key !== "minimal");

// 键名沿用“报告风格”时期的，用户之前保存的选择继续有效。
const STORAGE_KEY = "content-insights.report-style";
// 各风格与自己的故事页同一组字体；选到哪套才去取哪套，取过一次不再重复。
const FONTS: Partial<Record<AppStyle, string>> = {
  // 年志的巨大数字用 Fraunces 200 斜体，所以正斜两套都取整段字重（可变字体，一个文件）
  trace: "https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,100..900;1,9..144,100..900&family=Inter:wght@300;400;500;600;700&display=swap",
  poster: "https://fonts.googleapis.com/css2?family=Anton&family=JetBrains+Mono:wght@400;500;700&family=Noto+Sans+SC:wght@400;500;700;900&display=swap",
};
const STORY_STORAGE_KEY = "content-insights.story-style";
const STORED: ReadonlySet<string> = new Set(APP_STYLES.map((item) => item.key));
const STORED_STORY: ReadonlySet<string> = new Set(STORY_STYLES.map((item) => item.key));

interface StyleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function load<T extends string>(key: string, allowed: ReadonlySet<string>, fallback: T, storage: StyleStorage | undefined): T {
  try {
    const stored = storage?.getItem(key) ?? "";
    return allowed.has(stored) ? stored as T : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: string, storage: StyleStorage | undefined): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Nothing to persist to; the in-memory choice still applies for this session.
  }
}

// Native has no localStorage and private browsing may throw; both fall back to the default style.
// 显式选过的风格照用（老用户选过年志/海报的不变），其余情况（没选过 / 存了已下线的档案馆或旧值）都退回默认的极简。
export function loadAppStyle(storage: StyleStorage | undefined = globalThis.localStorage): AppStyle {
  return load(STORAGE_KEY, STORED, DEFAULT_APP_STYLE, storage);
}

export function saveAppStyle(style: AppStyle, storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(STORAGE_KEY, style, storage);
}

export function loadStoryStyle(storage: StyleStorage | undefined = globalThis.localStorage): StoryStyle {
  return load(STORY_STORAGE_KEY, STORED_STORY, DEFAULT_STORY_STYLE, storage);
}

export function saveStoryStyle(style: StoryStyle, storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(STORY_STORAGE_KEY, style, storage);
}

// 「自动补读新记录」开关（设置面板 / 采集器页）：以前不存，每次启动都回到开启；现在记住用户的选择
const AUTO_SYNC_KEY = "content-insights.auto-sync";
const ON_OFF: ReadonlySet<string> = new Set(["on", "off"]);

export function loadAutoSync(storage: StyleStorage | undefined = globalThis.localStorage): boolean {
  return load(AUTO_SYNC_KEY, ON_OFF, "on", storage) === "on";
}

export function saveAutoSync(enabled: boolean, storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(AUTO_SYNC_KEY, enabled ? "on" : "off", storage);
}

// 读取哪几类（只读观看历史、只读喜欢…）：手动和自动读取都照这个读，记住用户的选择；一类都没存上就三类都读
const READ_TYPES_KEY = "content-insights.read-types";

export function loadReadTypes(storage: StyleStorage | undefined = globalThis.localStorage): PersonalRecordType[] {
  const all = PERSONAL_RECORD_TYPES.map((type) => type.id);
  let saved: string[] = [];
  try {
    saved = storage?.getItem(READ_TYPES_KEY)?.split(",") ?? [];
  } catch {
    // 读不了存储就三类都读
  }
  const picked = all.filter((type) => saved.includes(type));
  return picked.length ? picked : all;
}

export function saveReadTypes(types: readonly PersonalRecordType[], storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(READ_TYPES_KEY, types.join(","), storage);
}

// 「AI 助手」是可选功能：默认不装，设置里装上才在侧栏出现
const ASSISTANT_KEY = "content-insights.assistant";

export function loadAssistantInstalled(storage: StyleStorage | undefined = globalThis.localStorage): boolean {
  return load<string>(ASSISTANT_KEY, ON_OFF, "off", storage) === "on";
}

export function saveAssistantInstalled(installed: boolean, storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(ASSISTANT_KEY, installed ? "on" : "off", storage);
}

// AI 助手右下角的悬浮圆钮：默认显示，设置里能关；关了 ⌘J 照样打开浮动面板
const ASSISTANT_FAB_KEY = "content-insights.assistant-fab";

export function loadAssistantFabShown(storage: StyleStorage | undefined = globalThis.localStorage): boolean {
  return load<string>(ASSISTANT_FAB_KEY, ON_OFF, "on", storage) === "on";
}

export function saveAssistantFabShown(shown: boolean, storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(ASSISTANT_FAB_KEY, shown ? "on" : "off", storage);
}

// 「刷视频」也能在设置里隐藏：默认显示，隐藏后侧栏不放它、进工作台直接到持续报告
const FEED_KEY = "content-insights.feed";

export function loadFeedShown(storage: StyleStorage | undefined = globalThis.localStorage): boolean {
  return load<string>(FEED_KEY, ON_OFF, "on", storage) === "on";
}

export function saveFeedShown(shown: boolean, storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(FEED_KEY, shown ? "on" : "off", storage);
}

// 刷视频里想看的词条，一行一个：搜出来的视频混进推荐，每三条插一条
const FEED_WORDS_KEY = "content-insights.feed-words";

export function loadFeedWords(storage: StyleStorage | undefined = globalThis.localStorage): string {
  try {
    return storage?.getItem(FEED_WORDS_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveFeedWords(text: string, storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(FEED_WORDS_KEY, text, storage);
}

// 极简风格下的配色：默认抖音黑红；森林绿就是原来的极简
export type AppPalette = "douyin" | "forest" | "mist" | "peach" | "night";
export const DEFAULT_APP_PALETTE: AppPalette = "douyin";
export const APP_PALETTES: ReadonlyArray<{ key: AppPalette; label: string; swatch: [string, string] }> = [
  { key: "douyin", label: "抖音黑红", swatch: ["#161823", "#FE2C55"] },
  { key: "forest", label: "森林绿", swatch: ["#F2F4F2", "#255A41"] },
  { key: "mist", label: "雾蓝", swatch: ["#14213D", "#2F6BFF"] },
  { key: "peach", label: "蜜桃奶油", swatch: ["#FFF7F2", "#FF6B4A"] },
  { key: "night", label: "深色", swatch: ["#11141B", "#7B6CF6"] },
];
const PALETTE_KEY = "content-insights.palette";

export function loadAppPalette(storage: StyleStorage | undefined = globalThis.localStorage): AppPalette {
  return load(PALETTE_KEY, new Set(APP_PALETTES.map((item) => item.key)), DEFAULT_APP_PALETTE, storage);
}

export function saveAppPalette(palette: AppPalette, storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(PALETTE_KEY, palette, storage);
}

// 用户身份（第一次打开时选，可多选）：决定顶栏有没有「创作」、首页摆什么。没选过是 null，首页先问一次
export type UserIdentity = "viewer" | "creator" | "multi";
const IDENTITY_KEY = "content-insights.identity";
const IDENTITIES: ReadonlySet<string> = new Set(["viewer", "creator", "multi"]);

export function loadIdentity(storage: StyleStorage | undefined = globalThis.localStorage): UserIdentity[] | null {
  try {
    const saved = storage?.getItem(IDENTITY_KEY);
    if (saved == null) return null;
    return saved.split(",").filter((item): item is UserIdentity => IDENTITIES.has(item));
  } catch {
    return null;
  }
}

export function saveIdentity(identity: readonly UserIdentity[], storage: StyleStorage | undefined = globalThis.localStorage): void {
  save(IDENTITY_KEY, identity.join(","), storage);
}

/** 报告（故事页、分享图、纪念卡）实际用哪套：极简借用单独选的那套，其余风格就是自己。 */
export function resolveStoryStyle(appStyle: AppStyle, storyStyle: StoryStyle): StoryStyle {
  return appStyle === "minimal" ? storyStyle : appStyle;
}

interface StyleDocument {
  documentElement: { dataset: Record<string, string | undefined> };
  head: { appendChild(node: unknown): unknown };
  getElementById(id: string): unknown;
  createElement(tag: "link"): { id: string; rel: string; href: string };
}

// Web only: the style rides on <html data-style>, and the CSS-variable theme in workspaceTheme follows it.
export function applyAppStyle(style: AppStyle, doc: StyleDocument | undefined = globalThis.document as StyleDocument | undefined): void {
  if (!doc) return;
  doc.documentElement.dataset.style = style;
  loadAppStyleFonts(style, doc);
}

export function applyAppPalette(palette: AppPalette, doc: StyleDocument | undefined = globalThis.document as StyleDocument | undefined): void {
  if (doc) doc.documentElement.dataset.palette = palette;
}

// 挑风格的面板一打开就先把各套字体表挂上：等点了再挂，字体表会在转场动画中途到，整页再重算一遍样式
export function loadAppStyleFonts(style: AppStyle, doc: StyleDocument | undefined = globalThis.document as StyleDocument | undefined): void {
  if (!doc) return;
  const href = FONTS[style];
  const id = `content-insights-${style}-fonts`;
  if (!href || doc.getElementById(id)) return;
  const link = doc.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = href;
  doc.head.appendChild(link);
}

export interface StoryEntryCounts {
  watch: number;
  liked: number;
  favorite: number;
  chat: number | null;
}

export interface StoryEntryOptions {
  /** The in-app reading surface is an explicitly interactive experience. */
  motion?: "full";
}

// The entry card reads these query params; the story page behind it reads the aggregated snapshot from localStorage.
export function buildStoryEntryUrl(
  counts: StoryEntryCounts,
  year = new Date().getFullYear(),
  options: StoryEntryOptions = {},
): string {
  const params = new URLSearchParams({ watch: String(counts.watch), liked: String(counts.liked), favorite: String(counts.favorite), year: String(year) });
  if (counts.chat !== null) params.set("chat", String(counts.chat));
  if (options.motion === "full") params.set("motion", "full");
  return `${process.env.EXPO_BASE_URL ?? ""}/story/story-entry.html?${params.toString()}`;
}

// 海报风格没有入口卡：故事页自己就是封面，数字全从 localStorage 的快照里读。
export function buildPosterStoryUrl(options: StoryEntryOptions = {}): string {
  return `${process.env.EXPO_BASE_URL ?? ""}/story/story-poster.html${options.motion === "full" ? "?motion=full" : ""}`;
}

export interface AllPageOptions {
  /** 打开时工作台的隐私开关；之后的变化走 postMessage（all:privacy），不改地址 */
  privacy?: boolean;
  /** 回来时跳过开场 */
  again?: boolean;
  /** 页面自己也认 prefers-reduced-motion；这里只给强制关动效用 */
  motion?: "reduce";
}

function allPageUrl(page: string, params: URLSearchParams, options: AllPageOptions): string {
  if (options.privacy) params.set("privacy", "1");
  if (options.again) params.set("again", "1");
  if (options.motion === "reduce") params.set("motion", "reduce");
  const query = params.toString();
  return `${process.env.EXPO_BASE_URL ?? ""}/story/${page}${query ? `?${query}` : ""}`;
}

// 报告 › 多平台总览看板：多平台合计的一屏看板，嵌在报告页内容区（同源 iframe），数据从 localStorage 的 content-insights.all 读
export function buildAllBoardUrl(options: AllPageOptions = {}): string {
  return allPageUrl("story-all-board.html", new URLSearchParams({ embed: "1" }), options);
}

// 多平台画布视图：和内容年志一样全屏盖在工作台上
export function buildAllCanvasUrl(options: AllPageOptions = {}): string {
  return allPageUrl("story-all-canvas.html", new URLSearchParams(), options);
}
