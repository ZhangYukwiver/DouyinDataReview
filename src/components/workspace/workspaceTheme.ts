import { Platform } from "react-native";

import type { AppPalette, AppStyle } from "../../services/appStyle";
import { minimalCss } from "./minimalCss";
import { motionCss } from "./motion";
import { posterCss } from "./posterCss";
import { traceCss } from "./traceCss";

/**
 * 三套整体风格共用一份 token 名：
 * - 极简（默认）：白底、发丝灰线、系统字体，墨黑做选中、森林绿做数据和可点的东西，见 minimal
 * - 内容年志：入口卡的墨夜 / 玻璃 / 奶油字 / 信号蓝 / 琥珀光（prototype/story-entry.html）
 * - 海报：墨黑 / 新闻纸 / 信号橙
 * web 上每个 token 是 CSS 变量，<html data-style> 一换整套界面跟着换（见 ensureThemeStyles / applyAppStyle）；
 * native 没有 CSS 变量，保留原本的深色实色回退。
 */
const nativeDark = {
  canvas: "#0A0B0B",
  sidebar: "#0E1010",
  surface: "#131717",
  surfaceRaised: "#181B1A",
  surfaceMuted: "#242726",
  border: "#3A3228",
  borderSoft: "#2A2620",
  frame: "#6E5D49",
  text: "#EFDFCC",
  textSecondary: "#CFC1B0",
  textMuted: "#7C7266",
  accent: "#C59861",
  accentPressed: "#A87F4C",
  accentAction: "#B07E40",
  accentSoft: "#2A2114",
  figure: "#E3C8A6",
  cyan: "#6E8C8F",
  cyanSoft: "#182223",
  green: "#A9D0D3",
  greenSoft: "#16211F",
  amber: "#B68B57",
  amberSoft: "#241C12",
  danger: "#B4664F",
  dangerSoft: "#241817",
  white: "#EFE6D8",
  black: "#0A0B0B",
  scrim: "rgba(10,11,11,0.72)",
  // 实心主按钮
  button: "#EFE6D8",
  buttonText: "#0A0B0B",
  // “已连接 / 读取中”这类活的信号色
  signal: "#70C3BF",
  // 图表里固定的几个配角色
  funnel0: "#3F5C5E",
  funnel1: "#4E787C",
  vennWatch: "#7FB0B4",
  vennFavorite: "#A8804F",
  shadow: "none",
  heat: ["#10171A", "#1A3133", "#27494B", "#406C72", "#8A6238", "#B07E40"],
  slices: ["#6E8C8F", "#C59861", "#4E787C", "#A8804F", "#8FA9AB", "#8A6238"],
  avatars: ["#4E7578", "#6E5D49", "#805B38", "#3E5254", "#5A4833", "#2B6C72"],
  // 私信消息区照抖音网页私信的深色（.imDark）：底、对方气泡、正文、浅字、语音条底、分隔线
  imCanvas: "#161823",
  imBubble: "#373738",
  imText: "rgba(255,255,255,0.9)",
  imMuted: "rgba(255,255,255,0.5)",
  imVoice: "rgba(255,255,255,0.15)",
  imLine: "rgba(255,255,255,0.08)",
  tints: ["#1B2422", "#232019", "#1E1A16", "#182120", "#241E17", "#1C1F1E"],
};

export type WorkspacePalette = typeof nativeDark;

// 内容年志：入口卡（public/story/story-entry.html）的墨夜——油画作固定底，面板是半透明的夜色玻璃，
// 正文奶油色，可交互的是信号蓝，光和选中是琥珀。canvas 透明，让 traceCss 铺在 body 下的那张画透上来。
const trace: WorkspacePalette = {
  canvas: "transparent",
  sidebar: "rgba(8,11,20,0.52)",
  surface: "rgba(12,17,30,0.58)",
  surfaceRaised: "rgba(246,241,228,0.07)",
  surfaceMuted: "rgba(246,241,228,0.11)",
  border: "rgba(254,255,252,0.22)",
  borderSoft: "rgba(254,255,252,0.12)",
  frame: "rgba(254,255,252,0.42)",
  text: "#F6F1E4",
  textSecondary: "#DEE2DE",
  textMuted: "rgba(222,226,222,0.62)",
  accent: "#EEA44E",
  accentPressed: "#D98C35",
  accentAction: "#41A1CF",
  accentSoft: "rgba(238,164,78,0.14)",
  figure: "#F6F1E4",
  cyan: "#41A1CF",
  cyanSoft: "rgba(65,161,207,0.14)",
  green: "#86C6E6",
  greenSoft: "rgba(65,161,207,0.12)",
  amber: "#EEA44E",
  amberSoft: "rgba(238,164,78,0.12)",
  danger: "#E8826F",
  dangerSoft: "rgba(232,130,111,0.14)",
  white: "#FEFFFC",
  black: "#070A12",
  scrim: "rgba(7,10,18,0.74)",
  // 实心主按钮在年志里也是蓝描边胶囊：底只透一点蓝，字和图标是蓝
  button: "rgba(65,161,207,0.10)",
  buttonText: "#41A1CF",
  signal: "#EEA44E",
  funnel0: "rgba(65,161,207,0.34)",
  funnel1: "rgba(65,161,207,0.62)",
  vennWatch: "#41A1CF",
  vennFavorite: "#EEA44E",
  // 入口卡的内发光
  shadow: "inset 0 0 40px rgba(254,255,252,0.08)",
  heat: ["rgba(246,241,228,0.06)", "#1D3552", "#2C5F88", "#41A1CF", "#B98545", "#EEA44E"],
  slices: ["#41A1CF", "#EEA44E", "#F6F1E4", "#2C5F88", "#B8703A", "#8E9CB2"],
  avatars: ["#41A1CF", "#EEA44E", "#8E9CB2", "#5E9AC4", "#D98C35", "#B7C4D6"],
  // 封面缺图时的底：几种深浅不同的夜色
  // 私信消息区照抖音网页私信的深色（.imDark）：底、对方气泡、正文、浅字、语音条底、分隔线
  imCanvas: "#161823",
  imBubble: "#373738",
  imText: "rgba(255,255,255,0.9)",
  imMuted: "rgba(255,255,255,0.5)",
  imVoice: "rgba(255,255,255,0.15)",
  imLine: "rgba(255,255,255,0.08)",
  tints: ["#101A2C", "#191A26", "#132131", "#1F1A1C", "#111C2B", "#1A1D2C"],
};

// 海报：与 public/story/story-poster.html 同一套——墨黑、新闻纸、信号橙，线一律实心黑
const poster: WorkspacePalette = {
  canvas: "#F1EEE6",
  sidebar: "#F1EEE6",
  surface: "#FFFFFF",
  surfaceRaised: "#F7F5EF",
  surfaceMuted: "#E4E0D4",
  border: "#0A0A0A",
  borderSoft: "#0A0A0A",
  frame: "#0A0A0A",
  text: "#0A0A0A",
  textSecondary: "#2A2A2A",
  textMuted: "#5E5A52",
  accent: "#FF4A1C",
  accentPressed: "#E03A10",
  accentAction: "#FF4A1C",
  accentSoft: "#FFE2D8",
  figure: "#0A0A0A",
  cyan: "#0A0A0A",
  cyanSoft: "#E4E0D4",
  green: "#0A0A0A",
  greenSoft: "#E4E0D4",
  amber: "#FF4A1C",
  amberSoft: "#FFE2D8",
  danger: "#B3001B",
  dangerSoft: "#F7D9D9",
  white: "#FFFFFF",
  black: "#0A0A0A",
  scrim: "rgba(10,10,10,0.82)",
  button: "#0A0A0A",
  buttonText: "#F1EEE6",
  signal: "#FF4A1C",
  funnel0: "#E4E0D4",
  funnel1: "#BDB8AB",
  vennWatch: "#0A0A0A",
  vennFavorite: "#FF4A1C",
  shadow: "none",
  heat: ["#E9E5DA", "#D6D1C4", "#A9A396", "#5E5A52", "#0A0A0A", "#FF4A1C"],
  // 第五片原来是浅橙，饼图里看着发粉；海报只用墨黑 / 信号橙 / 灰纸
  slices: ["#0A0A0A", "#FF4A1C", "#5E5A52", "#BDB8AB", "#E4E0D4", "#2A2A2A"],
  avatars: ["#0A0A0A", "#FF4A1C", "#2A2A2A", "#5E5A52", "#FF6A42", "#3A3A3A"],
  // 封面缺图时的底：只用新闻纸 / 纯白 / 灰纸 / 信号橙，出血编号一律墨黑印在上面
  // 私信消息区照抖音网页私信的浅色（.imLight）：底、对方气泡、正文、浅字、语音条底、分隔线
  imCanvas: "#FFFFFF",
  imBubble: "#F3F3F4",
  imText: "#161823",
  imMuted: "rgba(22,24,35,0.6)",
  imVoice: "rgba(22,24,35,0.05)",
  imLine: "rgba(22,24,35,0.12)",
  tints: ["#F1EEE6", "#FFFFFF", "#E4E0D4", "#FF4A1C", "#F1EEE6", "#FFFFFF"],
};

// 极简：灰绿纸面 #F2F4F2 上浮一块白色圆角面板，#E6E6E6 发丝线、系统字体、标题只用 500；
// 森林绿 #255A41 是主按钮、数据和可点的字，墨黑只做正文和选中，琥珀 / 红只在状态上出现。
// 不铺纹理、不发光，和另外两套（暗色玻璃 / 新闻纸）都不一样。
const minimal: WorkspacePalette = {
  canvas: "#F2F4F2",
  sidebar: "#F2F4F2",
  surface: "#FFFFFF",
  surfaceRaised: "#F9F9F9",
  surfaceMuted: "#EFF1EF",
  border: "#E6E6E6",
  borderSoft: "#EFEFEF",
  frame: "#D9D9D7",
  text: "#141414",
  textSecondary: "#3D3C3A",
  // 暖灰 #6B6A67：白底 5.4:1、纸面 4.9:1，小字也够读
  textMuted: "#6B6A67",
  accent: "#141414",
  accentPressed: "#1C4632",
  accentAction: "#255A41",
  accentSoft: "#EEF0EE",
  figure: "#141414",
  cyan: "#255A41",
  cyanSoft: "#E6EFE7",
  green: "#2F7A4A",
  greenSoft: "#E6EFE7",
  amber: "#A6620A",
  amberSoft: "#FBF1E2",
  danger: "#C9372C",
  dangerSoft: "#FCEDEB",
  white: "#FFFFFF",
  black: "#141414",
  scrim: "rgba(20,20,20,0.28)",
  button: "#255A41",
  buttonText: "#FFFFFF",
  signal: "#3E9B57",
  // 漏斗四档：浅绿 → 嫩绿 → 中绿（minimalCss 在漏斗格里把 cyan 换成 #4C8F5C）→ 森林绿（accent 换成 #255A41），单调加深
  funnel0: "#DDEBD8",
  funnel1: "#A9D39C",
  vennWatch: "#255A41",
  vennFavorite: "#A9D39C",
  shadow: "none",
  // 第 5 档上压的字由 minimalCss 改成白色
  heat: ["#EFF1EF", "#DDEBD8", "#B9DCAE", "#80C776", "#3F8A55", "#255A41"],
  // 绿的深浅档交替，最后两档是暖灰；墨黑只留给正文和选中。创作者中心的图表也取这一组（minimalCss 的 --ws-chart-N）
  slices: ["#255A41", "#80C776", "#3F8A55", "#B9DCAE", "#A3A29F", "#D6D5D2"],
  // 头像缩写既当前景又在自己 19% 的底上，所以都取深色
  avatars: ["#255A41", "#141414", "#3D3C3A", "#1C4632", "#5C5B58", "#2A2927"],
  // 封面缺图时的底：一律同一块浅灰，不分色
  // 私信消息区照抖音网页私信的浅色（.imLight）：底、对方气泡、正文、浅字、语音条底、分隔线
  imCanvas: "#FFFFFF",
  imBubble: "#F3F3F4",
  imText: "#161823",
  imMuted: "rgba(22,24,35,0.6)",
  imVoice: "rgba(22,24,35,0.05)",
  imLine: "rgba(22,24,35,0.12)",
  tints: ["#EFF1EF", "#EFF1EF", "#EFF1EF", "#EFF1EF", "#EFF1EF", "#EFF1EF"],
};

interface WorkspaceFonts {
  serif: string;
  didot: string;
  body: string;
  sans: string;
  mono: string;
}

const traceFonts: WorkspaceFonts = {
  serif: "Fraunces, 'Songti SC', 'STSong', 'Noto Serif SC', Georgia, serif",
  didot: "Fraunces, 'Songti SC', 'STSong', 'Noto Serif SC', Georgia, serif",
  body: "Inter, 'PingFang SC', 'Helvetica Neue', sans-serif",
  sans: "Inter, 'PingFang SC', 'Helvetica Neue', sans-serif",
  mono: "'SFMono-Regular', ui-monospace, 'Roboto Mono', monospace",
};

const posterFonts: WorkspaceFonts = {
  serif: "Anton, 'Noto Sans SC', 'PingFang SC', sans-serif",
  didot: "Anton, 'Noto Sans SC', 'PingFang SC', sans-serif",
  body: "'Noto Sans SC', 'PingFang SC', 'Helvetica Neue', sans-serif",
  sans: "'Noto Sans SC', 'PingFang SC', 'Helvetica Neue', sans-serif",
  mono: "'JetBrains Mono', ui-monospace, 'Roboto Mono', monospace",
};

// 极简：整页一种系统无衬线，数字用等宽数位（见 minimalCss）；不取任何网络字体
const minimalSans = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', 'Segoe UI', 'Microsoft YaHei', sans-serif";
const minimalFonts: WorkspaceFonts = { serif: minimalSans, didot: minimalSans, body: minimalSans, sans: minimalSans, mono: minimalSans };

// 海报是直角的；年志跟入口卡：卡片 24、按钮是胶囊
const zeroRadii = { small: 0, medium: 0, large: 0, pill: 0 };
const traceRadii: typeof zeroRadii = { small: 10, medium: 16, large: 24, pill: 50 };
const minimalRadii: typeof zeroRadii = { small: 6, medium: 10, large: 16, pill: 999 };

export const palettes: Record<AppStyle, { colors: WorkspacePalette; fonts: WorkspaceFonts; radii: typeof zeroRadii }> = {
  minimal: { colors: minimal, fonts: minimalFonts, radii: minimalRadii },
  trace: { colors: trace, fonts: traceFonts, radii: traceRadii },
  poster: { colors: poster, fonts: posterFonts, radii: zeroRadii },
};

const web = Platform.OS === "web";
const cssName = (key: string, index?: number) => `--ws-${key.replace(/[A-Z]/gu, (char) => `-${char.toLowerCase()}`)}${index === undefined ? "" : `-${index}`}`;

function colorTokens(palette: WorkspacePalette): WorkspacePalette {
  if (!web) return palette;
  return Object.fromEntries(Object.entries(palette).map(([key, value]) => [
    key,
    Array.isArray(value) ? value.map((_, index) => `var(${cssName(key, index)})`) : `var(${cssName(key)})`,
  ])) as WorkspacePalette;
}

export const workspaceColors = colorTokens(nativeDark);

export const workspaceFonts: Record<keyof WorkspaceFonts, string | undefined> = web
  ? { serif: "var(--ws-font-serif)", didot: "var(--ws-font-didot)", body: "var(--ws-font-body)", sans: "var(--ws-font-sans)", mono: "var(--ws-font-mono)" }
  : { serif: undefined, didot: undefined, body: undefined, sans: undefined, mono: undefined };

export const workspaceRadii: Record<keyof typeof zeroRadii, number | string> = web
  ? { small: "var(--ws-radius-small)", medium: "var(--ws-radius-medium)", large: "var(--ws-radius-large)", pill: "var(--ws-radius-pill)" }
  : zeroRadii;

// 带透明度的 token。RN-web 只放行以 `var(` 开头的颜色字符串，所以借一个从不定义的变量的回退值把 color-mix 送进 CSS。
export function alpha(token: string, ratio: number): string {
  if (!web) return `${token}${Math.round(ratio * 255).toString(16).padStart(2, "0")}`;
  return `var(--ws-unset, color-mix(in srgb, ${token} ${Math.round(ratio * 100)}%, transparent))`;
}

/** 浮在页面上的卡：年志的 surface 是半透明玻璃，底下垫一层不透明的墨色（别的风格看不出差别） */
export const solidSurface: object = web
  ? { backgroundColor: workspaceColors.black, backgroundImage: `linear-gradient(${workspaceColors.surface}, ${workspaceColors.surface})` }
  : { backgroundColor: workspaceColors.surface };

function declarations(style: AppStyle): string {
  const { colors, fonts, radii } = palettes[style];
  const lines: string[] = [];
  for (const [key, value] of Object.entries(colors)) {
    if (Array.isArray(value)) value.forEach((item, index) => lines.push(`${cssName(key, index)}:${item}`));
    else lines.push(`${cssName(key)}:${value}`);
  }
  for (const [key, value] of Object.entries(fonts)) lines.push(`${cssName(`font-${key}`)}:${value}`);
  for (const [key, value] of Object.entries(radii)) lines.push(`--ws-radius-${key}:${value}px`);
  return lines.join(";");
}

/**
 * 极简风格下的五套配色（<html data-palette>）：森林绿就是上面的 minimal 原样，其余四套覆盖同一批 --ws-* 令牌，
 * 再给 minimalCss 发一组 --mp-*（它原来写死的墨黑、发丝线、主色……）。
 */
interface Tone {
  canvas: string; surface: string; side: string; rail: string; line: string; soft: string; frame: string;
  picked: string; sideHover: string; ink: string; text2: string; mute: string; faint: string;
  primary: string; primaryHover: string; primarySoft: string; select: string; green: string;
  heat: string[]; slices: string[]; avatars: string[]; dark?: boolean;
}
export const tones: Record<AppPalette, Tone> = {
  douyin: {
    canvas: "#F5F5F7", surface: "#FFFFFF", side: "#FAFAFB", rail: "#F0F0F3", line: "#E8E8ED", soft: "#EFEFF2", frame: "#DCDCE2",
    picked: "#E6E6EB", sideHover: "#EDEDF1", ink: "#161823", text2: "#4B4C55", mute: "#73747C", faint: "#9A9BA3",
    primary: "#FE2C55", primaryHover: "#E0244A", primarySoft: "#FFEEF1", select: "#FFD6DE", green: "#1FA463",
    heat: ["#F0F0F3", "#FFD6DE", "#FF9DB0", "#FE5F7E", "#FE2C55", "#161823"],
    slices: ["#FE2C55", "#161823", "#FF8FA3", "#4B4C55", "#9A9BA3", "#D6D6DC"],
    avatars: ["#FE2C55", "#161823", "#4A4D5E", "#B8203F", "#1F7F86", "#6E2A3C"],
  },
  forest: {
    canvas: "#F2F4F2", surface: "#FFFFFF", side: "#F9F9F9", rail: "#EFF1EF", line: "#E6E6E6", soft: "#EFEFEF", frame: "#DDDDDD",
    picked: "#E2E5E2", sideHover: "#E9ECE9", ink: "#141414", text2: "#3D3C3A", mute: "#6B6A67", faint: "#A3A29F",
    primary: "#255A41", primaryHover: "#1C4632", primarySoft: "#E6EFE7", select: "#DDEBD8", green: "#2F7A4A",
    heat: minimal.heat, slices: minimal.slices, avatars: minimal.avatars,
  },
  mist: {
    canvas: "#F2F5FA", surface: "#FFFFFF", side: "#F8FAFD", rail: "#EAF0F8", line: "#E3E9F2", soft: "#ECF0F6", frame: "#D3DCEA",
    picked: "#E1E8F3", sideHover: "#E8EEF7", ink: "#14213D", text2: "#475569", mute: "#64748B", faint: "#94A3B8",
    primary: "#2F6BFF", primaryHover: "#2459E0", primarySoft: "#EAF1FF", select: "#D6E4FF", green: "#16A34A",
    heat: ["#ECF0F6", "#D6E4FF", "#A9C6FF", "#6F9BFF", "#2F6BFF", "#14213D"],
    slices: ["#2F6BFF", "#14213D", "#8DB8FF", "#475569", "#94A3B8", "#D3DCEA"],
    avatars: ["#2F6BFF", "#14213D", "#5B6B8C", "#4A86C9", "#2D4A7A", "#6E7FB8"],
  },
  peach: {
    canvas: "#FFF7F2", surface: "#FFFFFF", side: "#FFFBF8", rail: "#FBEDE4", line: "#F2E4DA", soft: "#F6ECE6", frame: "#EBD8CD",
    picked: "#F6E3D8", sideHover: "#F9EAE0", ink: "#2E1D17", text2: "#5C4A42", mute: "#85716A", faint: "#AD9A92",
    primary: "#FF6B4A", primaryHover: "#E85A3A", primarySoft: "#FFEDE6", select: "#FFD9CC", green: "#2F9E5B",
    heat: ["#F6ECE6", "#FFD9CC", "#FFB38A", "#FF8A65", "#FF6B4A", "#2E1D17"],
    slices: ["#FF6B4A", "#2E1D17", "#FFB38A", "#85716A", "#C97B63", "#EBD8CD"],
    avatars: ["#FF6B4A", "#8C5A4A", "#C97B63", "#E07A5F", "#2E1D17", "#B98B73"],
  },
  night: {
    canvas: "#11141B", surface: "#181C25", side: "#1C202A", rail: "#222734", line: "#262B37", soft: "#232834", frame: "#2E3442",
    picked: "#2A3040", sideHover: "#232834", ink: "#E8EAEE", text2: "#C9CDD6", mute: "#9AA0AD", faint: "#6F7685",
    primary: "#7B6CF6", primaryHover: "#6A5ADF", primarySoft: "#26233F", select: "#3F3A63", green: "#3FBF7F",
    heat: ["#1C202A", "#2A2950", "#3F3A80", "#5A4BD8", "#7B6CF6", "#A99CFF"],
    slices: ["#7B6CF6", "#A99CFF", "#5A4BD8", "#C9CDD6", "#6F7685", "#2E3442"],
    avatars: ["#7B6CF6", "#3F3A63", "#2E4057", "#5A4BD8", "#4C4A70", "#26314A"],
    dark: true,
  },
};

function toneColors(t: Tone): WorkspacePalette {
  return {
    ...minimal,
    canvas: t.canvas, sidebar: t.canvas, surface: t.surface, surfaceRaised: t.side, surfaceMuted: t.rail,
    border: t.line, borderSoft: t.soft, frame: t.frame, text: t.ink, textSecondary: t.text2, textMuted: t.mute,
    accent: t.ink, accentPressed: t.primaryHover, accentAction: t.primary, accentSoft: t.rail, figure: t.ink,
    cyan: t.primary, cyanSoft: t.primarySoft, green: t.green, button: t.primary, signal: t.green,
    funnel0: t.heat[1]!, funnel1: t.heat[2]!, vennWatch: t.primary, vennFavorite: t.heat[2]!,
    heat: t.heat, slices: t.slices, avatars: t.avatars, tints: t.heat.map(() => t.rail),
    black: t.dark ? "#0B0D12" : t.ink,
    ...(t.dark ? {
      greenSoft: "#1B2A24", amber: "#E0A040", amberSoft: "#2E2618", danger: "#F06A5E", dangerSoft: "#2E1A1C", scrim: "rgba(0,0,0,0.5)",
      imCanvas: t.surface, imBubble: t.rail, imText: "rgba(255,255,255,0.9)", imMuted: "rgba(255,255,255,0.5)", imVoice: "rgba(255,255,255,0.12)", imLine: "rgba(255,255,255,0.08)",
    } : {}),
  };
}

// minimalCss 用的那批：名字照它原来的常量
const toneVars = (t: Tone) => Object.entries({
  ink: t.ink, text2: t.text2, mute: t.mute, faint: t.faint, line: t.line, soft: t.soft, rail: t.rail, side: t.side,
  white: t.surface, primary: t.primary, "primary-hover": t.primaryHover, canvas: t.canvas, picked: t.picked,
  "side-hover": t.sideHover, select: t.select, frame: t.frame,
}).map(([key, value]) => `--mp-${key}:${value}`).join(";");

function paletteCss(): string {
  const blocks = [`:root{${toneVars(tones.forest)}}`, `:root[data-style="minimal"]{--mp-im-own:${tones.forest.primary}}`];
  for (const [key, tone] of Object.entries(tones) as [AppPalette, Tone][]) {
    if (key === "forest") continue;
    const { colors } = palettes.minimal;
    const next = toneColors(tone);
    const lines = (Object.keys(colors) as (keyof WorkspacePalette)[]).flatMap((name) => {
      const value = next[name];
      return Array.isArray(value) ? value.map((item, index) => `${cssName(name, index)}:${item}`) : [`${cssName(name)}:${value}`];
    });
    blocks.push(`:root[data-style="minimal"][data-palette="${key}"]{${lines.join(";")};${toneVars(tone)};--mp-im-own:${tone.primary}${tone.dark ? ";color-scheme:dark" : ""}}`);
  }
  return blocks.join("\n");
}

export function themeCss(): string {
  // 默认极简：:root 直接发极简令牌，另外两套靠 data-style 覆盖；极简再按 data-palette 换配色。
  return `:root{${declarations("minimal")}}\n:root[data-style="trace"]{${declarations("trace")}}\n:root[data-style="poster"]{${declarations("poster")}}\n${paletteCss()}\nhtml,body{background:var(--ws-canvas)}\n${motionCss}\n${posterCss}\n${minimalCss}\n${traceCss}`;
}

const STYLE_ID = "content-insights-theme";

export function ensureThemeStyles(doc: Document | undefined = globalThis.document): void {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = themeCss();
  doc.head.appendChild(style);
}
