import React, { useEffect, useRef, useState } from "react";
import { FeedbackLink, openFeedbackHistory } from "./Feedback";
import { ActivityIndicator, Image, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { Check, Copy, Download, FolderOpen, Puzzle, RefreshCw, Trash2, X, type LucideIcon } from "lucide-react-native";

import { canDragDesktopExtension, getDesktopOpenAtLogin, getDesktopQuitOnClose, getDesktopVideoDownloadDirectory, openDesktopVideoDownloadDirectory, setDesktopOpenAtLogin, setDesktopQuitOnClose, startDesktopExtensionDrag, type DesktopUpdateState } from "../../desktopRuntime";
import { APP_PALETTES, APP_STYLES, loadAppStyleFonts, loadFeedWords, saveFeedWords, STORY_STYLES, type AppPalette, type AppStyle, type StoryStyle } from "../../services/appStyle";
import { readFeedPreferences } from "../../services/feedPreferences";
import { usageAutoSettings, type UsageAutoSettings } from "../../services/usageSessions";
import { UsageSessionsPanel } from "./UsageSessionsPanel";
import { LocalChatReport } from "./LocalChatReport";
import { DEFAULT_ASSISTANT_CONFIG, getMcpClient, isLocalAiRuntime, loadAssistantConfig, loadVideoModelConfig, mcpCommands, saveAssistantConfig, saveVideoModelConfig, type AssistantConfig, type McpClient, type VideoModelConfig } from "../../services/assistant";
import { AiRuntimeField } from "./AiRuntimeField";
import {
  collectorFeedFilter, collectorFeedFilterEvents, collectorOpenBrowserExtensions, collectorRemoveFeedExtension, collectorWrites,
  getBrowserLoginSources,
  type BrowserLoginSource, type CollectorStatus, type FeedExtensionStatus, type FeedFilterEvent, type FeedFilterMode, type FeedFilterSettings,
} from "../../services/localCollector";
import { ease, revealFrom, ws } from "./motion";
import { RELEASE_NOTES } from "./releaseNotes";
import { platformLabels, workspaceRequest, type LoginPlatform } from "../../services/contentWorkspace";
import { useWorkspaceRead } from "./ContentWorkspaceControls";
import { appUpdateAction, diagnosticText } from "./setupModel";
import { alpha, palettes, workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";
import type { BrowserConnectionPanelProps } from "./BrowserConnectionPanel";

export type SettingsSection = "appearance" | "reading" | "privacy" | "account" | "data" | "feed" | "platforms" | "usage" | "ai" | "about";

export interface SettingsDialogProps {
  visible: boolean;
  onClose: () => void;
  /** 打开时先到哪一页（例如采集器页的账号按钮打开时直接到账号） */
  section?: SettingsSection;
  appStyle: AppStyle;
  onChangeAppStyle: (style: AppStyle) => void;
  /** 极简风格下的配色，默认抖音黑红 */
  appPalette?: AppPalette;
  onChangeAppPalette?: (palette: AppPalette) => void;
  /** 极简风格打开报告时借用的那套故事页 */
  storyStyle: StoryStyle;
  onChangeStoryStyle: (style: StoryStyle) => void;
  autoSyncEnabled: boolean;
  onToggleAutoSync: () => void;
  privacy: boolean;
  onTogglePrivacy: () => void;
  /** 连上的采集器：「允许在抖音上操作」存在采集器那边 */
  collector?: { baseUrl: string; token: string } | null;
  connected: boolean;
  onConnectCollector: () => void;
  onPlatformsChanged: () => void;
  /** 正在换号：点遮罩不关面板 */
  switchingAccount?: boolean;
  onExportData: () => void;
  /** 有本地记录且采集器不忙时才能清除 */
  canClear: boolean;
  onClearCache: () => void;
  appUpdate: DesktopUpdateState | null;
  /** 采集器正在读取：下好的更新先不装，按钮写「采集完成后安装」（和采集器页的更新面板一样） */
  installBlocked?: boolean;
  onCheckAppUpdate: () => Promise<void>;
  onDownloadAppUpdate: () => Promise<void>;
  onInstallAppUpdate: () => Promise<void>;
  /** 「复制诊断信息」要带上的采集器状态和页面上正显示的报错 */
  collectorStatus?: CollectorStatus | null;
  collectorError?: string | null;
  /** 下载站 notice.json 里的问卷地址；没填或读不到就只写 QQ 群 */
  feedbackUrl?: string | null;
  browserConnection?: Omit<BrowserConnectionPanelProps, "visible" | "blocked">;
  /** AI 助手是可选功能：装上才在侧栏出现 */
  assistantInstalled: boolean;
  onToggleAssistant: () => void;
  /** 各页面右下角的 AI 圆钮，可以关 */
  assistantFabShown: boolean;
  onToggleAssistantFab: () => void;
  /** 刷视频默认显示，可以隐藏 */
  feedShown: boolean;
  onToggleFeed: () => void;
}

const web = Platform.OS === "web";
const pointer = web ? ({ cursor: "pointer" } as object) : null;
const SECTIONS: ReadonlyArray<{ key: SettingsSection; title: string }> = [
  { key: "appearance", title: "外观" },
  { key: "reading", title: "读取" },
  { key: "platforms", title: "平台" },
  { key: "privacy", title: "隐私" },
  { key: "data", title: "数据" },
  { key: "feed", title: "推荐流" },
  { key: "usage", title: "使用记录" },
  { key: "ai", title: "AI" },
  { key: "about", title: "关于" },
];

/** 设置面板：App 级模态，采集器页与工作台共用，颜色字体圆角全跟整体风格的 token 走。 */
export function SettingsDialog(props: SettingsDialogProps) {
  const { visible, onClose, section } = props;
  const { width, height } = useWindowDimensions();
  const dialogWidth = Math.min(640, Math.round(width * 0.92));
  // 左右内边距 24×2，再减去左右框线（海报 3，其余 1）；只是第一帧的估算，风格卡那一行会按量到的宽度重排
  const contentWidth = dialogWidth - 48 - (props.appStyle === "poster" ? 6 : 2);
  const closeRef = useRef<View>(null);
  const [tab, setTab] = useState<SettingsSection>(section ?? "appearance");
  // 「开机后在后台运行」：null = 不是桌面版、旧版外壳或系统不支持，这一行不显示。挂载时就先问一次，打开「读取」页时这一行已经在了
  const [openAtLogin, setOpenAtLogin] = useState<boolean | null>(null);
  // 「关闭窗口时退出应用」：同上，null 就不显示
  const [quitOnClose, setQuitOnClose] = useState<boolean | null>(null);

  // 每次打开都回到指定的那一页（没指定就是外观），不接着上次关掉时那页
  useEffect(() => {
    if (visible) setTab(section ?? "appearance");
  }, [section, visible]);

  useEffect(() => {
    let live = true;
    void getDesktopOpenAtLogin().then((value) => { if (live) setOpenAtLogin(value); });
    void getDesktopQuitOnClose().then((value) => { if (live) setQuitOnClose(value); });
    return () => { live = false; };
  }, [visible]);

  // 打开时把焦点放到关闭钮上，别留在被遮住的按钮上；Esc 由 Modal 的 onRequestClose 接
  useEffect(() => {
    if (!visible || !web) return undefined;
    const frame = requestAnimationFrame(() => (closeRef.current as unknown as HTMLElement | null)?.focus?.());
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  const toggleOpenAtLogin = () => {
    if (openAtLogin === null) return;
    const next = !openAtLogin;
    setOpenAtLogin(next);
    void setDesktopOpenAtLogin(next).then((actual) => setOpenAtLogin(actual ?? !next));
  };
  const toggleQuitOnClose = () => {
    if (quitOnClose === null) return;
    const next = !quitOnClose;
    setQuitOnClose(next);
    void setDesktopQuitOnClose(next).then((actual) => setQuitOnClose(actual ?? !next));
  };

  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible={visible}>
      <View style={styles.backdrop}>
        {/* 遮罩用响应者而不是 Pressable：RN-web 的 Pressable 总带 tabIndex=0，会变成一个看不见、按回车就关面板的 Tab 停留点 */}
        {/* 等登录、导入凭据或换号时（switchingAccount）点遮罩不关：关掉面板会取消正在窗口里做的登录；要关就点 × 或按 Esc */}
        <View onResponderRelease={props.switchingAccount ? undefined : onClose} onStartShouldSetResponder={() => true} style={[StyleSheet.absoluteFill, pointer]} testID="settings-backdrop" />
        <View
          {...role(props.appStyle, "w-dialog")}
          accessibilityLabel="设置"
          accessibilityViewIsModal
          // 高度固定，切页时面板不跟着内容忽高忽低
          style={[styles.dialog, props.appStyle === "poster" && styles.dialogPoster, { width: dialogWidth, height: Math.min(540, Math.round(height * 0.86)) }]}
          testID="settings-dialog"
        >
          <View style={styles.head}>
            <Text accessibilityRole="header" style={styles.title}>设置</Text>
            <Pressable
              accessibilityLabel="关闭设置"
              accessibilityRole="button"
              onPress={onClose}
              ref={closeRef}
              style={(state) => [styles.close, hovered(state) && styles.closeHover, pointer, ease("background-color", 140)]}
              testID="settings-close"
            >
              <View style={styles.icon18}><X color={color.textSecondary} size={18} strokeWidth={1.9} /></View>
            </Pressable>
          </View>
          <View accessibilityRole="tablist" style={[styles.tabs, dialogWidth < 480 && styles.tabsCompact]}>
            {SECTIONS.map(({ key, title }) => {
              const on = key === tab;
              return (
                <Pressable
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  aria-selected={on}
                  key={key}
                  onPress={() => setTab(key)}
                  {...spaceKey(() => setTab(key))}
                  style={[styles.tab, on && styles.tabOn, pointer, ease("border-color", 140)]}
                  testID={`settings-tab-${key}`}
                >
                  {(state) => <Text numberOfLines={1} style={[styles.tabText, on ? styles.tabTextOn : hovered(state) && styles.tabTextHover]}>{title}</Text>}
                </Pressable>
              );
            })}
          </View>
          {/* key 跟着页走：换页时滚动位置回到顶 */}
          <ScrollView contentContainerStyle={styles.body} key={tab} style={styles.scroll} testID={`settings-section-${tab}`}>
            {tab === "appearance" ? <Appearance {...props} contentWidth={contentWidth} />
              : tab === "reading" ? <Reading {...props} openAtLogin={openAtLogin} onToggleOpenAtLogin={toggleOpenAtLogin} quitOnClose={quitOnClose} onToggleQuitOnClose={toggleQuitOnClose} />
                : tab === "platforms" ? <Platforms {...props} />
                : tab === "privacy" ? <Privacy {...props} />
                    : tab === "data" ? <Data {...props} />
                      : tab === "feed" ? <><FeedPage {...props} /><FeedFilter {...props} /></>
                        : tab === "usage" ? <Usage {...props} />
                        : tab === "ai" ? <Assistant {...props} />
                      : <About {...props} />}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ---------- 各节 ----------

type PackId = Exclude<LoginPlatform, "douyin">;
type Pack = { id: PackId; status: "available" | "installing" | "installed" | "update" | "removing"; downloadable: boolean };
const packDetails: Record<PackId, string> = {
  bilibili: "观看历史、收藏夹和推荐视频", kuaishou: "观看历史、喜欢、收藏和推荐视频",
  heybox: "浏览历史和收藏",
};
const packsPath = "/v1/platform-packs";

function Platforms({ collector, collectorError, installBlocked, appStyle, onPlatformsChanged, onConnectCollector }: SettingsDialogProps) {
  const [source, setSource] = useState<"github" | "mirror">(() => {
    try { return localStorage.getItem("platform-pack-source") === "mirror" ? "mirror" : "github"; } catch { return "github"; }
  });
  const [revision, refresh] = useState(0);
  const result = useWorkspaceRead<{ packs: Pack[] }>(collector ?? null, packsPath, revision);
  const [pending, setPending] = useState<PackId | null>(null);
  const [error, setError] = useState("");
  const busyElsewhere = result?.value?.packs.some(p => p.status === "installing");
  useEffect(() => {
    if (!busyElsewhere) return;
    const timer = setInterval(() => refresh(n => n + 1), 1200);
    return () => clearInterval(timer);
  }, [busyElsewhere]);
  const change = async (pack: Pack) => {
    if (!collector || pending) return;
    setPending(pack.id); setError("");
    try {
      await workspaceRequest(collector, packsPath + "/" + pack.id, pack.status === "installed"
        ? { method: "DELETE" } : { body: { source } });
      onPlatformsChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "操作失败，请重试。"); }
    finally { setPending(null); refresh(n => n + 1); }
  };
  return <>
    <View style={styles.row}><RowCopy title="抖音" detail="随应用安装" /><Check size={17} color={color.accent} /></View>
    {!collector ? <View style={styles.row}><RowCopy title="添加平台" detail={collectorError || "连接本机采集器后即可下载。"} />
      <Button appStyle={appStyle} label={installBlocked ? "正在连接" : "连接本机采集器"} busy={installBlocked} disabled={installBlocked} onPress={onConnectCollector} /></View> : <>
      <View style={styles.row}><RowCopy title="下载源" />
        <View accessibilityRole="radiogroup" accessibilityLabel="下载源" style={styles.segment}>
          {(["github", "mirror"] as const).map(value => <Pressable key={value} accessibilityRole="radio" aria-checked={value === source}
            accessibilityState={{ checked: value === source }} onPress={() => {
              setSource(value);
              try { localStorage.setItem("platform-pack-source", value); } catch { /* 本次会话仍可使用 */ }
            }} style={[styles.segmentItem, source === value && styles.segmentItemOn, pointer]}>
            <Text style={[styles.segmentText, source === value && styles.segmentTextOn]}>{value === "github" ? "GitHub" : "镜像站"}</Text>
          </Pressable>)}
        </View>
      </View>
      {!result ? <ActivityIndicator color={color.accent} /> : result.error ? <View style={styles.row}>
        <RowCopy title="无法读取平台列表" detail={result.error} /><Button appStyle={appStyle} label="重试" onPress={() => refresh(n => n + 1)} />
      </View> : result.value?.packs.map(pack => {
        const working = pending === pack.id || pack.status === "installing";
        const installed = pack.status === "installed";
        const label = working ? installed ? "正在移除" : "正在下载安装" : installed ? "移除" : pack.status === "update" ? "下载更新" : "下载并添加";
        const detail = pack.status === "removing" ? "重启应用后移除，已存资料保留"
          : pack.status === "update" ? "需重新下载与当前应用匹配的平台包"
          : !pack.downloadable ? "当前采集器缺少此版本的平台包清单" : (installed ? "已安装 · " : "") + packDetails[pack.id];
        return <View style={styles.row} key={pack.id}><RowCopy title={platformLabels[pack.id]} detail={detail} />
          {pack.status !== "removing" && <Button appStyle={appStyle} label={label} accessibilityLabel={label + " " + platformLabels[pack.id]}
            busy={working} disabled={!!pending || working || !pack.downloadable} icon={installed ? Trash2 : Download} onPress={() => void change(pack)} />}
        </View>;
      })}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {error && <FeedbackLink operation="pack" cause={error} />}
    </>}
  </>;
}

function Appearance({ appStyle, appPalette, contentWidth, onChangeAppPalette, onChangeAppStyle, onChangeStoryStyle, storyStyle }: SettingsDialogProps & { contentWidth: number }) {
  // 三项一行；面板窄到放不下时排成单列。宽度按量到的为准（海报的框线粗，估算会多出几像素把第三张挤下去）
  const [gridWidth, setGridWidth] = useState<number | null>(null);
  const width = gridWidth ?? contentWidth;
  const columns = width >= 360 ? 3 : 1;
  const cardWidth = Math.floor((width - GRID_GAP * (columns - 1)) / columns);
  useEffect(() => { if (web) APP_STYLES.forEach((item) => loadAppStyleFonts(item.key)); }, []);
  return (
    <>
      <View style={[styles.row, styles.rowStacked]}>
        <RowCopy detail="工作台和打开的报告都会换成这一套。" title="界面风格" />
        <View accessibilityLabel="界面风格" accessibilityRole="radiogroup" onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)} style={styles.styleGrid} testID="app-style">
          {APP_STYLES.map((item) => {
            const on = item.key === appStyle;
            return (
              <Pressable
                accessibilityLabel={`${item.label}：${item.detail}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                aria-checked={on}
                key={item.key}
                onPress={(event) => { if (!on) revealFrom(event, () => onChangeAppStyle(item.key)); }}
                {...spaceKey((event) => { if (!on) revealFrom(event, () => onChangeAppStyle(item.key)); })}
                style={(state) => [styles.styleCard, { width: cardWidth }, on ? styles.styleCardOn : hovered(state) && styles.styleCardHover, pointer, ease("border-color", 140)]}
                testID={`app-style-${item.key}`}
              >
                <StyleSwatch kind={item.key} />
                <View style={styles.styleNameRow}>
                  <Text numberOfLines={1} style={[styles.styleName, on && styles.styleNameOn]}>{item.label}</Text>
                  {on ? <View style={styles.icon14}><Check color={color.accent} size={14} strokeWidth={2.2} /></View> : null}
                </View>
                {/* 说明是「材质 · 特点」两段，一段一行，别在卡片里折出一个孤字 */}
                <View>
                  {item.detail.split(" · ").map((part) => <Text key={part} numberOfLines={1} style={styles.styleDetail}>{part}</Text>)}
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>
      {appStyle === "minimal" && onChangeAppPalette ? (
        <View style={[styles.row, styles.rowStacked]}>
          <RowCopy detail="顶栏、按钮、选中和图表都跟着换。" title="配色" />
          <View accessibilityLabel="配色" accessibilityRole="radiogroup" style={styles.paletteRow} testID="app-palette">
            {APP_PALETTES.map((item) => {
              const on = item.key === appPalette;
              return (
                <Pressable
                  accessibilityLabel={item.label}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  aria-checked={on}
                  key={item.key}
                  onPress={(event) => { if (!on) revealFrom(event, () => onChangeAppPalette(item.key)); }}
                  {...spaceKey((event) => { if (!on) revealFrom(event, () => onChangeAppPalette(item.key)); })}
                  style={(state) => [styles.paletteCard, on ? styles.styleCardOn : hovered(state) && styles.styleCardHover, pointer, ease("border-color", 140)]}
                  testID={`app-palette-${item.key}`}
                >
                  <View style={[styles.paletteSwatch, { backgroundColor: item.swatch[0] }]}>
                    <View style={[styles.paletteDot, { backgroundColor: item.swatch[1] }]} />
                  </View>
                  <Text numberOfLines={1} style={[styles.styleName, on && styles.styleNameOn]}>{item.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
      {appStyle === "minimal" ? (
        <View style={styles.row}>
          <RowCopy detail="极简模式下打开抖音单平台报告时使用的样式。" title="抖音单平台年度报告" />
          <View accessibilityLabel="抖音单平台年度报告样式" accessibilityRole="radiogroup" style={styles.segment} testID="story-style">
            {STORY_STYLES.map((item) => {
              const on = item.key === storyStyle;
              return (
                <Pressable
                  accessibilityLabel={`${item.label}：${item.detail}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  aria-checked={on}
                  key={item.key}
                  onPress={() => { if (!on) onChangeStoryStyle(item.key); }}
                  {...spaceKey(() => { if (!on) onChangeStoryStyle(item.key); })}
                  style={(state) => [styles.segmentItem, on ? styles.segmentItemOn : hovered(state) && styles.segmentItemHover, pointer, ease("background-color", 140)]}
                  testID={`story-style-${item.key}`}
                >
                  <Text numberOfLines={1} style={[styles.segmentText, on && styles.segmentTextOn]}>{item.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
    </>
  );
}

function Reading({ autoSyncEnabled, onToggleAutoSync, onToggleOpenAtLogin, openAtLogin, onToggleQuitOnClose, quitOnClose, browserConnection }: SettingsDialogProps & { openAtLogin: boolean | null; onToggleOpenAtLogin: () => void; quitOnClose: boolean | null; onToggleQuitOnClose: () => void }) {
  const videosAllowed = browserConnection?.status?.readPermissions?.videos !== false;
  return (
    <>
      <View style={styles.row}>
        <RowCopy
          detail={videosAllowed ? "开着时，回到窗口或刚连上采集器，会补读新的观看、喜欢和收藏记录。导入凭据时勾选读取视频，会自动完整读取一次。" : "当前账号未开启视频读取，自动补读不执行。在「账号与采集」里重新导入凭据并勾选读取视频可开启。"}
          title="自动补读新记录"
        />
        <Toggle disabled={!videosAllowed} label="自动补读新记录" onPress={onToggleAutoSync} testID="settings-auto-sync" value={autoSyncEnabled && videosAllowed} />
      </View>
      {openAtLogin !== null ? (
        <View style={styles.row}>
          <RowCopy
            detail="开机时悄悄启动，不弹窗口；开着自动补读的话，会隔几个小时补读一次。要看窗口，点菜单栏或托盘里的图标。"
            title="开机后在后台运行"
          />
          <Toggle label="开机后在后台运行" onPress={onToggleOpenAtLogin} testID="settings-open-at-login" value={openAtLogin} />
        </View>
      ) : null}
      {quitOnClose !== null ? (
        <View style={styles.row}>
          <RowCopy
            detail="关着时，点关闭只是把窗口收进菜单栏或托盘，应用留在后台。开着时点关闭就完全退出，后台补读和聊天接收也跟着停。"
            title="关闭窗口时退出应用"
          />
          <Toggle label="关闭窗口时退出应用" onPress={onToggleQuitOnClose} testID="settings-quit-on-close" value={quitOnClose} />
        </View>
      ) : null}
    </>
  );
}

function Usage({ collector, appStyle, privacy }: SettingsDialogProps) {
  if (!collector) return <View style={styles.row}><RowCopy title="使用记录" detail="先连接本机采集器，才能看和记录使用时段。" /></View>;
  return <>
    <UsageSessionsPanel connection={collector} privacy={privacy} />
    <AutoUsageSettings collector={collector} appStyle={appStyle} />
  </>;
}

function AutoUsageSettings({ collector, appStyle }: Pick<SettingsDialogProps, "collector" | "appStyle">) {
  const [settings, setSettings] = useState<UsageAutoSettings | null>(null);
  const [sources, setSources] = useState<BrowserLoginSource[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const baseUrl = collector?.baseUrl, token = collector?.token;
  useEffect(() => {
    setSettings(null); setError(null);
    if (!baseUrl || !token) return;
    let live = true;
    void Promise.all([usageAutoSettings({ baseUrl, token }), getBrowserLoginSources(baseUrl, token)]).then(([value, items]) => {
      if (!live) return;
      setSettings(value); setSources(items.filter(source => ["chrome", "edge", "comet"].includes(source.id)));
    }, reason => { if (live) setError(reason instanceof Error ? reason.message : "无法读取自动连接设置。"); });
    return () => { live = false; };
  }, [baseUrl, token]);
  const save = async (next: UsageAutoSettings) => {
    if (!baseUrl || !token || saving.current) return;
    saving.current = true; setBusy(true); setError(null);
    try { setSettings(await usageAutoSettings({ baseUrl, token }, next)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "设置没有保存，请重试。"); }
    finally { saving.current = false; setBusy(false); }
  };
  return <>
    <View style={styles.row}>
      <RowCopy title="自动连接网页使用记录" detail={!collector ? "先连接本机采集器，再开启自动连接。"
        : "软件运行时，所选浏览器启动后自动请求连接；在浏览器点击允许后，打开抖音网页就会记录。设置会保留到下次启动。"} />
      <Toggle label="自动连接网页使用记录" testID="settings-usage-auto-connect" value={settings?.enabled === true}
        disabled={!settings || busy} onPress={() => { if (settings) void save({ ...settings, enabled: !settings.enabled }); }} />
    </View>
    {settings ? <View style={styles.rowStacked}>
      <Text style={styles.detail}>选择自动请求的浏览器</Text>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {sources.map(source => <Button key={source.id} appStyle={appStyle} label={source.label}
          kind={settings.browser === source.id ? "primary" : "secondary"} disabled={!source.available || busy}
          testID={`settings-usage-browser-${source.id}`}
          onPress={() => { void save({ ...settings, browser: source.id as UsageAutoSettings["browser"] }); }} />)}
      </View>
      <Text style={styles.detail}>需先在浏览器开启远程调试。连接前无法判断打开了哪个网页，因此浏览器启动时就可能请求。拒绝或手动停止后，本次浏览器运行期间不再自动请求；也可以在上面手动开始记录。</Text>
    </View> : null}
    {error ? <Text accessibilityRole="alert" style={styles.detail}>{error}</Text> : null}
  </>;
}

function Privacy({ collector, onTogglePrivacy, privacy }: SettingsDialogProps) {
  // null：还没读到（没连采集器，或者老版本采集器没有这个开关）
  const [writes, setWrites] = useState<boolean | null>(null);
  const [writesError, setWritesError] = useState<string | null>(null);
  const baseUrl = collector?.baseUrl, token = collector?.token;
  useEffect(() => {
    setWrites(null);
    if (!baseUrl || !token) return;
    let live = true;
    collectorWrites(baseUrl, token).then((value) => { if (live) setWrites(value); }, () => undefined);
    return () => { live = false; };
  }, [baseUrl, token]);
  const toggleWrites = () => {
    if (!baseUrl || !token || writes === null) return;
    const next = !writes;
    setWrites(next);
    setWritesError(null);
    collectorWrites(baseUrl, token, next).then(setWrites, (error: unknown) => {
      setWrites(!next);
      setWritesError(error instanceof Error ? error.message : "设置没存上，请稍后再试。");
    });
  };
  return (
    <>
      <View style={styles.row}>
        <RowCopy detail="隐藏封面、标题和聊天内容，视频和直播也先不放，适合截图或给别人看。" title="隐私模式" />
        <Toggle label="隐私模式" onPress={onTogglePrivacy} testID="settings-privacy" value={privacy} />
      </View>
      <View style={styles.row}>
        <RowCopy
          detail={writesError ?? (writes === null ? "先在「账号与采集」连上采集器，才能改这一项。"
            : "打开后可以在工作台里点赞、收藏、关注和评论。这些别人都看得到，用的是你自己的抖音号，做得太多太快可能被抖音限制甚至封号，所以默认关着。")}
          title="允许在抖音上操作"
        />
        <Toggle disabled={writes === null} label="允许在抖音上操作" onPress={toggleWrites} testID="settings-writes" value={writes === true} />
      </View>
    </>
  );
}

function Data({ appStyle, canClear, connected, onClearCache, onExportData }: SettingsDialogProps) {
  // 视频下载位置：只有桌面版有，浏览器里存到哪由浏览器自己定
  const [downloadDirectory, setDownloadDirectory] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void getDesktopVideoDownloadDirectory().then((value) => { if (live) setDownloadDirectory(value); });
    return () => { live = false; };
  }, []);
  return (
    <>
      {downloadDirectory !== null ? (
        <View style={styles.row}>
          <RowCopy detail={`视频和图文存到 ${downloadDirectory}，原片备份在「原片备份」里按账号分开。更改位置后，从下一条开始存到新目录，旧备份留在原处，照样能播。`} title="视频下载位置" />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button appStyle={appStyle} icon={FolderOpen} label="打开" onPress={openDesktopVideoDownloadDirectory} testID="settings-download-open" />
            <Button appStyle={appStyle} label="更改…" onPress={() => void getDesktopVideoDownloadDirectory(true).then((value) => { if (value) setDownloadDirectory(value); })} testID="settings-download-change" />
          </View>
        </View>
      ) : null}
      {web ? (
        <View style={styles.row}>
          <RowCopy
            detail={connected
              ? "分别选择观看历史、喜欢、收藏和聊天数据，只把勾选的内容存成 JSON 文件，换电脑或重装以后可以在「账号与采集」导入回来。"
              : "连上采集器以后，可以把读到的记录存成一个文件，换电脑或重装以后再导入回来。"}
            title="导出数据"
          />
          <Button appStyle={appStyle} disabled={!connected} icon={Download} label="导出数据" onPress={onExportData} testID="settings-export" />
        </View>
      ) : null}
      {web && <View style={styles.row}>
        <RowCopy title="微信 / QQ 聊天报告" detail="选择本地单聊文件，生成《限定闪卡》或《23:00》。无需登录，不并入本机记录。" />
        <LocalChatReport>{open => <Button appStyle={appStyle} icon={FolderOpen} label="导入单聊" onPress={open} />}</LocalChatReport>
      </View>}
      <View style={styles.row}>
        <RowCopy detail="只清掉这台电脑上存的观看、喜欢和收藏记录，抖音账号和登录都不受影响，下次读取会重新拿回来。" title="清除本地记录" />
        <Button appStyle={appStyle} disabled={!canClear} icon={Trash2} kind="danger" label="清除本地记录" onPress={onClearCache} testID="settings-clear" />
      </View>
    </>
  );
}

const FEED_MODES: ReadonlyArray<{ key: FeedFilterMode; label: string; detail: string }> = [
  { key: "off", label: "关", detail: "网页不处理屏蔽词和广告标识；软件内刷视频仍排除广告。「网页插入视频」开关单独控制。" },
  { key: "observe", label: "只记录", detail: "网页上的广告和命中词条的视频照样刷得到，只记在下面。先用它看看词条会不会误杀。软件内刷视频仍排除广告。" },
  { key: "hide", label: "隐藏", detail: "带广告标识或命中词条的视频，在后续推荐数据进页面之前被拿掉。词条留空也过滤广告。" },
  { key: "dislike", label: "隐藏并反馈", detail: "命中词条的普通视频隐藏后再替你点「不感兴趣」，每分钟最多 6 条，多出来的只隐藏。广告只隐藏，不发送反馈。只有网页上会点，软件里刷视频时只隐藏。" },
];
const FEED_ACTIONS: Record<FeedFilterEvent["action"], string> = {
  inserted: "已插入",
  observed: "只记录", hidden: "已隐藏", disliked: "已反馈", dislike_failed: "已隐藏，反馈没成功", unreadable: "这一页推荐数据读不了，原样放过了",
};

function extensionText(extension: FeedExtensionStatus, canDrag: boolean): string {
  if (extension.removing) return "等扩展自己移除：浏览器开着的话一分钟内完成，没开的话下次打开时完成。";
  if (extension.lastSeenAt !== null) {
    const minutes = Math.floor((Date.now() - extension.lastSeenAt) / 60_000);
    const since = minutes < 1 ? "刚刚" : minutes < 60 ? `${minutes} 分钟前` : minutes < 1440 ? `${Math.floor(minutes / 60)} 小时前` : `${Math.floor(minutes / 1440)} 天前`;
    return `扩展已装好，${since}和应用对过一次（浏览器开着时每分钟一次）。应用带了新版扩展时，它会自己升级。${canDrag ? "要装到另一个浏览器，打开它的扩展页，把下面的图标拖进去。" : ""}`;
  }
  return canDrag
    ? "装一次就一直有效：先点右边打开浏览器的扩展页，第一次要打开扩展页右上角的「开发者模式」，再把下面的图标拖进扩展页。"
    : "扩展在项目的 extension 文件夹里：在浏览器扩展页打开「开发者模式」，点「加载已解压的扩展程序」，选中它。";
}

function eventTime(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const PICK_EVERY_CHOICES = [1, 2, 3, 5, 10, 0];

/** 推荐流过滤：浏览器扩展装一次，按这里定的词条和过滤方式改抖音网页的推荐数据；处置记录也存在采集器里 */
function FeedPage({ appStyle, feedShown, onToggleFeed, collector }: SettingsDialogProps) {
  const [words, setWords] = useState(loadFeedWords);
  const [webPicks, setWebPicks] = useState(false);
  const [pickEvery, setPickEvery] = useState(3);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const baseUrl = collector?.baseUrl, token = collector?.token;
  useEffect(() => {
    let live = true;
    setMessage(null); setWebPicks(false);
    if (!baseUrl || !token) { setBusy(false); return; }
    setBusy(true);
    readFeedPreferences(baseUrl, token).then((value) => {
      if (live) { setWords(value.words); setWebPicks(value.webPicks); setPickEvery(value.pickEvery); }
    }, () => { if (live) setMessage("共用词条没读取成功，稍后可重新保存。"); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [baseUrl, token]);
  const save = async (enabled = webPicks, every = pickEvery) => {
    if (!baseUrl || !token) return;
    setBusy(true); setMessage(null);
    try {
      const value = await collectorFeedFilter(baseUrl, token, { words, webPicks: enabled, pickEvery: every });
      saveFeedWords(words);
      if (value.words === null) throw new Error("词条已保存在本机；请更新采集器后再使用网页插入视频。");
      setWebPicks(value.webPicks); setPickEvery(value.pickEvery);
      setMessage("已保存；软件下一批生效，网页约一分钟内同步。");
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "没保存成功，请重试。"); }
    finally { setBusy(false); }
  };
  return (
    <>
      <View style={styles.row}>
        <RowCopy detail="在应用里刷抖音首页推荐，进工作台默认先到这里。用不上就隐藏：侧栏不再有它，进工作台直接到持续报告，想用了再回来打开。" title="刷视频" />
        <Button appStyle={appStyle} kind={feedShown ? "secondary" : "primary"} label={feedShown ? "隐藏" : "显示"} onPress={onToggleFeed} testID="settings-feed-page" />
      </View>
        <View style={[styles.row, styles.rowStacked]}>
          <RowCopy detail="软件和网页共用。一行一个词，最多 20 个、每个 30 字。按下面选的频率插入相关视频，几个词轮着来，命中屏蔽词的不插入；保存空白就只刷原推荐。" title="想看的词条" />
          <TextInput accessibilityLabel="想看的词条" multiline editable={!busy && Boolean(baseUrl && token)} maxLength={2000} onChangeText={(text) => { setWords(text); setMessage(null); }} placeholder={"露营\n手冲咖啡"}
            placeholderTextColor={color.textMuted} spellCheck={false} style={styles.rulesInput} testID="settings-feed-words" value={words} />
          <Button appStyle={appStyle} kind="secondary" label={busy ? "请稍候…" : "保存词条"} disabled={busy || !baseUrl || !token} onPress={() => void save()} testID="settings-save-feed-words" />
          {!baseUrl || !token ? <Text style={styles.detail}>连接采集器后可保存共用词条、开启网页插入。</Text> : null}
          {message ? <Text accessibilityLiveRegion="polite" style={styles.detail}>{message}</Text> : null}
        </View>
      <View style={[styles.row, styles.rowStacked]}>
        <RowCopy detail={pickEvery === 0 ? "只刷词条搜来的视频；一时搜不到（要验证或搜完了）就先照常给推荐。"
          : pickEvery === 1 ? "每刷一条推荐就插一条相关视频，差不多一半是想看的。" : `每刷 ${pickEvery} 条推荐插一条相关视频。软件下一批生效。`} title="插入频率" />
        <View style={styles.choices}>
          {PICK_EVERY_CHOICES.map((every) => (
            <Button key={every} appStyle={appStyle} disabled={busy || !baseUrl || !token} kind={every === pickEvery ? "primary" : "secondary"}
              label={every ? `每 ${every} 条` : "只看词条"} onPress={() => { if (every !== pickEvery) void save(webPicks, every); }} testID={`settings-feed-pick-every-${every}`} />
          ))}
        </View>
      </View>
      <View style={styles.row}>
        <RowCopy detail="浏览器扩展可以在抖音首页和精选推荐中插入相关视频。添加 B 站平台后也支持 B 站首页。扩展会用浏览器登录的账号搜索并排除命中屏蔽词的视频，升级后请刷新网页。" title="网页插入视频" />
        <Button appStyle={appStyle} kind={webPicks ? "secondary" : "primary"} label={webPicks ? "关闭" : "开启"}
          disabled={busy || !baseUrl || !token} onPress={() => void save(!webPicks)} testID="settings-web-feed-picks" />
      </View>
    </>
  );
}

function FeedFilter({ appStyle, collector }: SettingsDialogProps) {
  const baseUrl = collector?.baseUrl, token = collector?.token;
  const [settings, setSettings] = useState<FeedFilterSettings | null>(null);
  const [draft, setDraft] = useState("");
  const [events, setEvents] = useState<FeedFilterEvent[]>([]);
  const [browsers, setBrowsers] = useState<BrowserLoginSource[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const canDrag = web && canDragDesktopExtension();
  const fail = (value: unknown) => setError(value instanceof Error ? value.message : "没存上，请稍后再试。");
  useEffect(() => {
    setSettings(null);
    if (!baseUrl || !token) return;
    let live = true;
    Promise.all([collectorFeedFilter(baseUrl, token), collectorFeedFilterEvents(baseUrl, token), getBrowserLoginSources(baseUrl, token).catch(() => [])])
      .then(([value, history, sources]) => {
        if (!live) return;
        setSettings(value);
        setDraft(value.rules);
        setEvents(history);
        // 应用内登录窗口和抖音电脑客户端都不是浏览器，没有扩展页
        setBrowsers(sources.filter((source) => source.id !== "app" && source.id !== "desktop" && source.available));
      }, (value: unknown) => { if (live) fail(value); });
    // 开着这一页时隔几秒刷一下扩展状态和新记录：刚拖进去装好、点了移除，这里很快就跟上
    const timer = setInterval(() => {
      Promise.all([collectorFeedFilter(baseUrl, token), collectorFeedFilterEvents(baseUrl, token)]).then(([value, history]) => {
        if (!live) return;
        setSettings((current) => (current ? { ...current, extension: value.extension } : value));
        setEvents(history);
      }, () => undefined);
    }, 3000);
    return () => { live = false; clearInterval(timer); };
  }, [baseUrl, token]);
  if (!baseUrl || !token) {
    return <View style={styles.row}><RowCopy detail="先在「账号与采集」连上采集器，才能改这一页。" title="推荐流过滤" /></View>;
  }
  const save = (change: Partial<Pick<FeedFilterSettings, "rules" | "mode">>) => {
    setSaving(true);
    setError(null);
    collectorFeedFilter(baseUrl, token, change).then((value) => {
      setSettings(value);
      setDraft(value.rules);
    }, fail).finally(() => setSaving(false));
  };
  const openExtensions = (browser: string) => {
    setOpening(browser);
    setError(null);
    collectorOpenBrowserExtensions(baseUrl, token, browser).catch(fail).finally(() => setOpening(null));
  };
  const remove = (value: boolean) => {
    setError(null);
    collectorRemoveFeedExtension(baseUrl, token, value).then((extension) => setSettings((current) => (current ? { ...current, extension } : current)), fail);
  };
  const mode = FEED_MODES.find((item) => item.key === settings?.mode);
  const extension = settings?.extension;
  const installed = extension ? extension.lastSeenAt !== null : false;
  return (
    <>
      <View style={[styles.row, styles.rowIntro]}>
        <Text style={styles.detail}>软件里的「刷视频」会排除广告，并按这里的词条和过滤方式处理。安装扩展后，Chrome、Edge 里的抖音网页也会按相同规则过滤。选择「隐藏」可以过滤带广告标识或命中词条的视频。应用关闭时扩展沿用上次设置，下次连接时补传记录。抖音网页首屏和作品详情只记录命中，后续加载的推荐列表才会过滤。添加 B 站平台后，扩展也会隐藏 B 站首页命中的卡片。升级扩展后请刷新网页。</Text>
        {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
      </View>
      <View style={[styles.row, styles.rowStacked]}>
        <View style={styles.rowHead}>
          <View style={styles.copy}>
            <Text style={styles.rowTitle}>浏览器扩展</Text>
            <Text style={styles.detail} testID="settings-feed-extension">{extension ? extensionText(extension, canDrag) : "正在读取…"}</Text>
          </View>
          <View style={styles.actions}>
            {extension?.removing
              ? <Button appStyle={appStyle} label="取消移除" onPress={() => remove(false)} testID="settings-feed-remove-cancel" />
              : installed ? <Button appStyle={appStyle} icon={Trash2} kind="danger" label="移除扩展" onPress={() => remove(true)} testID="settings-feed-remove" /> : null}
          </View>
        </View>
        {browsers.length ? (
          <View style={styles.choices}>
            {browsers.map((source) => (
              <Button key={source.id} appStyle={appStyle} busy={opening === source.id} disabled={opening !== null} label={`打开 ${source.label} 扩展页`}
                onPress={() => openExtensions(source.id)} testID={`settings-feed-open-${source.id}`} />
            ))}
          </View>
        ) : null}
        {/* 装过一个浏览器后照样能拖：「已装好」只说明有浏览器对过，换个浏览器还要再装 */}
        {canDrag ? (
          // 拖动交给桌面外壳：它把扩展文件夹交给系统拖放，放进开了开发者模式的扩展页就装上了
          <div draggable onDragStart={(event) => { event.preventDefault(); startDesktopExtensionDrag(); }} data-testid="settings-feed-drag"
            style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", cursor: "grab", userSelect: "none",
              border: `1px dashed ${color.border}`, borderRadius: radius.small as string, background: color.surfaceMuted }}>
            <Puzzle color={color.accent} size={22} strokeWidth={1.8} />
            <Text style={styles.rowTitle}>推荐流过滤扩展</Text>
            <Text style={styles.detail}>{installed ? "按住拖进另一个浏览器的扩展页" : "按住拖进浏览器的扩展页"}</Text>
          </div>
        ) : null}
      </View>
      <View style={[styles.row, styles.rowStacked]}>
        <RowCopy detail={mode?.detail ?? "正在读取…"} title="过滤方式" />
        <View style={styles.choices}>
          {FEED_MODES.map((item) => (
            <Button key={item.key} appStyle={appStyle} disabled={!settings || saving} kind={item.key === settings?.mode ? "primary" : "secondary"}
              label={item.label} onPress={() => { if (item.key !== settings?.mode) save({ mode: item.key }); }} testID={`settings-feed-mode-${item.key}`} />
          ))}
        </View>
      </View>
      <View style={[styles.row, styles.rowStacked]}>
        <RowCopy detail="一行一条，# 开头的是注释。只写词就在文案、作者、话题和配乐里都找；也可以写 author:昵称或抖音号、tag:话题、desc:文案里的词、/正则/i；末尾加 @0.5 这种权重，几条加起来到 1 才算命中。" title="词条" />
        <TextInput accessibilityLabel="词条" editable={Boolean(settings) && !saving} multiline onChangeText={setDraft} spellCheck={false}
          style={styles.rulesInput} testID="settings-feed-rules" value={draft} />
        <View style={styles.actions}>
          <Button appStyle={appStyle} busy={saving} disabled={!settings || saving || draft === settings.rules} kind="primary" label="保存词条"
            onPress={() => save({ rules: draft })} testID="settings-feed-save" />
        </View>
      </View>
      <View style={[styles.row, styles.rowStacked]}>
        <View style={styles.rowHead}>
          <RowCopy detail={events.length ? `最近 ${events.length} 条，新的在上面。` : "还没有记录。命中屏蔽规则或在网页插入词条视频后会显示在这里。"} title="处置记录" />
          <Button appStyle={appStyle} disabled={!events.length} icon={Trash2} kind="danger" label="清空"
            onPress={() => void collectorFeedFilterEvents(baseUrl, token, true).then(setEvents, fail)} testID="settings-feed-clear" />
        </View>
        {events.slice(-100).reverse().map((event, index) => (
          <View key={`${event.t}-${event.id}-${index}`} style={styles.feedEvent}>
            <Text numberOfLines={1} style={styles.detail}>
              <Text style={styles.value}>{eventTime(event.t)}</Text>{`  ${event.site === "bilibili" ? "B 站 · " : ""}${FEED_ACTIONS[event.action]}  `}
              <Text style={styles.rowTitle}>{event.desc || (event.id ? "（没有文案）" : "")}</Text>{event.author ? `  @${event.author}` : ""}
            </Text>
            {event.matched.length ? <Text numberOfLines={1} style={styles.detail}>{event.action === "inserted" ? "搜索词" : "命中"}：{event.matched.join("、")}</Text> : null}
          </View>
        ))}
      </View>
    </>
  );
}

function Assistant({ appStyle, assistantInstalled, assistantFabShown, collector, onToggleAssistant, onToggleAssistantFab }: SettingsDialogProps) {
  const [config, setConfig] = useState<AssistantConfig>(() => loadAssistantConfig());
  const connection = collector ? { baseUrl: collector.baseUrl, token: collector.token } : null;
  // 改一项存一项：以前「改了没点保存就关窗」会把选择丢掉
  const change = (patch: Partial<AssistantConfig>) => setConfig((current) => {
    const next = { ...current, ...patch };
    saveAssistantConfig(next);
    return next;
  });
  const [video, setVideo] = useState<VideoModelConfig>(() => loadVideoModelConfig());
  const changeVideo = (patch: Partial<VideoModelConfig>) => setVideo((current) => {
    const next = { ...current, ...patch };
    saveVideoModelConfig(next);
    return next;
  });
  const shared = isLocalAiRuntime(config.runtime) ? "" : "，留空用上面的";
  return (
    <>
      <View style={styles.row}>
        <RowCopy
          detail="在侧栏加一个能对话的 AI：它能查你的观看记录、私信和创作者数据，也能替你搜抖音、下载作品、整理文件夹、开始读取。点赞、评论这类别人看得到的事，每次都会先弹卡片问你。"
          title="AI 助手"
        />
        <Button appStyle={appStyle} kind={assistantInstalled ? "danger" : "primary"} label={assistantInstalled ? "移除" : "安装"} onPress={onToggleAssistant} testID="settings-assistant" />
      </View>
      {assistantInstalled ? <View style={styles.row}>
        <RowCopy detail="各页面右下角的 AI 圆钮。关掉后从侧栏「AI 助手」进对话，或按 ⌘J（Windows 上是 Ctrl+J）打开浮动面板；要你确认的动作照样会弹出来。" title="悬浮按钮" />
        <Toggle label="悬浮按钮" onPress={onToggleAssistantFab} testID="settings-assistant-fab" value={assistantFabShown} />
      </View> : null}
      {/* 模型不跟着「安装」藏起来：视频解析的学习笔记、分镜脚本没装 AI 助手也在用它 */}
      <>
        <View style={[styles.row, styles.rowStacked]}>
          <RowCopy detail="AI 助手和视频解析（学习笔记、分镜脚本）都用这个模型。" title="模型" />
          {/* 方舟的默认模型名本机 CLI 不认：切到本机就清空（用 CLI 自己的默认），切回接口再填回默认 */}
          <AiRuntimeField connection={connection} value={config.runtime ?? "api"} onChange={(runtime) => change(isLocalAiRuntime(runtime)
            ? { runtime, model: config.model === DEFAULT_ASSISTANT_CONFIG.model ? "" : config.model }
            : { runtime, model: config.model || DEFAULT_ASSISTANT_CONFIG.model })} />
          {isLocalAiRuntime(config.runtime) ? (
            <TextInput accessibilityLabel="模型" autoCapitalize="none" onChangeText={(model) => change({ model })} placeholder="模型（留空用默认的）" placeholderTextColor={color.textMuted}
              style={styles.field} testID="settings-assistant-model" value={config.model} />
          ) : <>
            <TextInput accessibilityLabel="接口地址" autoCapitalize="none" onChangeText={(baseUrl) => change({ baseUrl })} placeholder="接口地址（OpenAI 兼容，比如 https://ark.cn-beijing.volces.com/api/v3）"
              placeholderTextColor={color.textMuted} style={styles.field} testID="settings-assistant-url" value={config.baseUrl} />
            <TextInput accessibilityLabel="接口 Key" autoCapitalize="none" onChangeText={(apiKey) => change({ apiKey })} placeholder="接口 Key" placeholderTextColor={color.textMuted}
              secureTextEntry style={styles.field} testID="settings-assistant-key" value={config.apiKey} />
            <TextInput accessibilityLabel="模型" autoCapitalize="none" onChangeText={(model) => change({ model })} placeholder="模型名（要支持工具调用）" placeholderTextColor={color.textMuted}
              style={styles.field} testID="settings-assistant-model" value={config.model} />
            <Text style={styles.detail}>Key 只存在这台电脑上，每次对话随请求带给接口，不会写进应用的数据目录。</Text>
          </>}
        </View>
        <View style={[styles.row, styles.rowStacked]} testID="settings-video-model">
          <RowCopy
            detail="可选。上面的模型收不了视频时，在这里另填一个能看视频的接口模型，分镜脚本会优先把整段视频交给它；不填，或者它也收不了，就由上面的模型逐张识别关键帧。"
            title="分镜脚本的视频模型"
          />
          <TextInput accessibilityLabel="视频模型" autoCapitalize="none" onChangeText={(model) => changeVideo({ model })} placeholder="能看视频的模型名（留空就是不另配）" placeholderTextColor={color.textMuted}
            style={styles.field} testID="settings-video-model-name" value={video.model} />
          <TextInput accessibilityLabel="视频模型的接口地址" autoCapitalize="none" onChangeText={(baseUrl) => changeVideo({ baseUrl })} placeholder={`接口地址（OpenAI 兼容${shared}）`}
            placeholderTextColor={color.textMuted} style={styles.field} testID="settings-video-model-url" value={video.baseUrl} />
          <TextInput accessibilityLabel="视频模型的接口 Key" autoCapitalize="none" onChangeText={(apiKey) => changeVideo({ apiKey })} placeholder={`接口 Key${shared ? "（留空用上面的）" : ""}`} placeholderTextColor={color.textMuted}
            secureTextEntry style={styles.field} testID="settings-video-model-key" value={video.apiKey} />
        </View>
      </>
      {connection ? <McpAccess appStyle={appStyle} connection={connection} /> : null}
    </>
  );
}

/** 复制到剪贴板；内嵌浏览器可能不给剪贴板权限，退回到选中文字再复制 */
function copyText(text: string): Promise<boolean> {
  const fallback = () => {
    const area = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(area); area.select();
    const done = document.execCommand("copy"); area.remove();
    return done;
  };
  return navigator.clipboard.writeText(text).then(() => true, fallback);
}

/** 用户自己的 AI 客户端接 MCP：命令由采集器按本机实际路径给，用应用自带的运行环境跑转发程序，不用装 AI 助手也不用装 Node。 */
function McpAccess({ appStyle, connection }: { appStyle: AppStyle; connection: { baseUrl: string; token: string } }) {
  const [client, setClient] = useState<McpClient | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    getMcpClient(connection).then((value) => { if (live) setClient(value); }, () => undefined);
    return () => { live = false; };
  }, [connection.baseUrl, connection.token]);
  if (!client) return null;
  const commands = mcpCommands(client);
  const items = [["claude", "Claude Code", commands.claude], ["codex", "Codex", commands.codex], ["json", "其他客户端（填进 MCP 配置）", commands.json]] as const;
  const copy = (key: string, text: string) => void copyText(text).then((done) => setCopied(done ? key : null));
  return (
    <View style={[styles.row, styles.rowStacked]} testID="settings-mcp">
      <RowCopy
        detail="把命令贴进终端，Claude Code、Codex 这类工具就能用上和 AI 助手一样的功能，不用装 AI 助手。用的时候应用要开着；点赞、评论这类别人看得到的事，同样先在应用里弹卡片问你。"
        title="接入你自己的 AI 客户端（MCP）"
      />
      {items.map(([key, label, text]) => (
        <View key={key} style={styles.mcpItem}>
          <View style={styles.mcpHead}>
            <Text style={styles.rowTitle}>{label}</Text>
            <Button appStyle={appStyle} icon={copied === key ? Check : Copy} label={copied === key ? "已复制" : "复制"} onPress={() => copy(key, text)} testID={`settings-mcp-${key}`} />
          </View>
          <Text selectable style={styles.mcpCode}>{text}</Text>
        </View>
      ))}
    </View>
  );
}

function About({ appStyle, appUpdate, collectorError = null, collectorStatus = null, connected, feedbackUrl = null, installBlocked = false, onCheckAppUpdate, onDownloadAppUpdate, onInstallAppUpdate }: SettingsDialogProps) {
  const [copied, setCopied] = useState(false);
  const copyDiagnostics = () => void copyText(diagnosticText({
    version: appUpdate?.currentVersion ?? RELEASE_NOTES[0]?.version ?? null, userAgent: navigator.userAgent, appStyle,
    connected, status: collectorStatus, error: collectorError, update: appUpdate,
  })).then(setCopied);
  const feedback = (
    <>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={styles.rowTitle}>反馈渠道</Text>
          <Text selectable style={styles.detail} testID="settings-feedback">遇到问题或想交流，可以加 QQ 群「DDDouyin」，群号 1124211302；也可以直接加 QQ 940537208。{feedbackUrl ? "不方便进群的话，也可以填反馈问卷。" : ""}</Text>
        </View>
        {feedbackUrl ? <Button appStyle={appStyle} label="填写问卷" onPress={() => void Linking.openURL(feedbackUrl).catch(() => undefined)} testID="settings-feedback-survey" /> : null}
      </View>
      <View style={styles.row}>
        <RowCopy title="最近的问题" detail="查看本机保存的脱敏摘要、补交报告或复制反馈编号。"/>
        <Button appStyle={appStyle} label="查看记录" onPress={openFeedbackHistory} testID="settings-feedback-history" />
      </View>
      <View style={styles.row}>
        <RowCopy detail="复制当前版本、系统、采集器状态和错误码。不会自动发送。" title="诊断信息" />
        <Button appStyle={appStyle} icon={copied ? Check : Copy} label={copied ? "已复制" : "复制"} onPress={copyDiagnostics} testID="settings-diagnostics" />
      </View>
    </>
  );
  const releaseNotes = RELEASE_NOTES.length > 0 && (
    <View style={styles.row}>
      <View style={styles.copy} testID="settings-release-notes">
        <Text style={styles.rowTitle}>更新记录</Text>
        {RELEASE_NOTES.map((release) => (
          <View key={release.version} style={styles.release}>
            <Text style={styles.updateTarget}>v{release.version} · {release.title}</Text>
            {release.notes.map((note) => (
              <View key={note} style={styles.note}>
                <Text style={styles.detail}>·</Text>
                <Text selectable style={[styles.detail, styles.noteText]}>{note}</Text>
              </View>
            ))}
          </View>
        ))}
      </View>
    </View>
  );
  if (!appUpdate) {
    return (
      <>
        <View style={styles.row}>
          <RowCopy detail="浏览器里打开时没有自动更新。" title="应用更新" />
        </View>
        {feedback}
        {releaseNotes}
      </>
    );
  }
  const action = appUpdateAction(appUpdate, installBlocked);
  const working = appUpdate.phase === "checking" || appUpdate.phase === "downloading";
  const fresh = Boolean(appUpdate.version) && appUpdate.phase !== "up-to-date";
  // 状态文字里已经带了版本号就不再重复；Release 名字就是版本号（v1.6.0）时也不加括号
  const target = appUpdate.version ? `v${appUpdate.version}` : "";
  const releaseLabel = appUpdate.releaseName && appUpdate.releaseName.replace(/^v/iu, "") !== appUpdate.version ? `（${appUpdate.releaseName}）` : "";
  const percent = appUpdate.progress === null ? null : Math.round(Math.max(0, Math.min(100, appUpdate.progress)));
  const run = action?.kind === "download" ? onDownloadAppUpdate : action?.kind === "install" ? onInstallAppUpdate : onCheckAppUpdate;
  return (
    <>
      {appUpdate.currentVersion ? (
        <View style={styles.row}>
          <RowCopy title="当前版本" />
          <Text style={styles.value} testID="settings-version">v{appUpdate.currentVersion}</Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={styles.rowTitle}>应用更新</Text>
          <Text accessibilityLiveRegion="polite" style={styles.detail}>{appUpdate.message}</Text>
          {fresh && !appUpdate.message.includes(target) ? <Text style={styles.updateTarget}>可以更新到 {target}{releaseLabel}</Text> : null}
          {appUpdate.error ? <Text accessibilityRole="alert" style={styles.error}>{appUpdate.error}</Text> : null}
          {appUpdate.phase === "error" && <FeedbackLink operation="update" cause={appUpdate.error} />}
          {percent !== null && (appUpdate.phase === "downloading" || appUpdate.phase === "downloaded") ? (
            <View accessibilityLabel={`更新下载进度 ${percent}%`} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: percent }} style={styles.progressRow}>
              <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${percent}%` }]} /></View>
              <Text style={styles.progressText}>{percent}%</Text>
            </View>
          ) : null}
        </View>
        {appUpdate.phase === "error" && appUpdate.manualDownload ? (
          <Button appStyle={appStyle} label="手动下载" icon={Download} onPress={() => void onDownloadAppUpdate()} testID="settings-update-manual" />
        ) : null}
        {action ? (
          <Button
            appStyle={appStyle}
            busy={working}
            disabled={action.disabled}
            icon={action.kind === "download" ? Download : RefreshCw}
            kind={action.kind === "check" ? "secondary" : "primary"}
            label={action.label}
            onPress={() => void run()}
            testID="settings-update"
          />
        ) : null}
      </View>
      {feedback}
      {/* 更新记录有好几版、很长，放最后，别把更新按钮挤下去 */}
      {releaseNotes}
    </>
  );
}

// ---------- 小零件 ----------

function RowCopy({ detail, title }: { detail?: string; title: string }) {
  return (
    <View style={styles.copy}>
      <Text style={styles.rowTitle}>{title}</Text>
      {detail ? <Text style={styles.detail}>{detail}</Text> : null}
    </View>
  );
}

function Toggle({ label, onPress, testID, value, disabled = false }: { label: string; onPress: () => void; testID: string; value: boolean; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      aria-checked={value}
      onPress={onPress}
      {...spaceKey(() => { if (!disabled) onPress(); })}
      style={[styles.switch, value && styles.switchOn, disabled && { opacity: 0.4 }, pointer, ease("background-color,border-color", 140)]}
      testID={testID}
    >
      <View style={[styles.knob, value && styles.knobOn, ease("transform", 140)]} />
    </Pressable>
  );
}

function Button({ accessibilityLabel, appStyle, busy = false, disabled = false, icon: Icon, kind = "secondary", label, onPress, testID }: {
  accessibilityLabel?: string;
  appStyle: AppStyle;
  busy?: boolean;
  disabled?: boolean;
  icon?: LucideIcon;
  kind?: "primary" | "secondary" | "danger";
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  const tone = kind === "primary" ? color.buttonText : kind === "danger" ? color.danger : color.text;
  return (
    <Pressable
      {...role(appStyle, kind === "primary" ? "btn-solid" : "btn small")}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [
        styles.button,
        kind === "primary" ? styles.buttonPrimary : kind === "danger" ? styles.buttonDanger : null,
        !disabled && hovered(state) && (kind === "primary" ? styles.buttonPrimaryHover : kind === "danger" ? styles.buttonDangerHover : styles.buttonHover),
        disabled && styles.disabled,
        !disabled && pointer,
        ease("background-color,border-color", 140),
      ]}
      testID={testID}
    >
      {busy ? <ActivityIndicator color={tone} size="small" style={styles.icon16} />
        : Icon ? <View style={styles.icon16}><Icon color={tone} size={15} strokeWidth={1.9} /></View> : null}
      <Text numberOfLines={1} style={[styles.buttonText, { color: tone }]}>{label}</Text>
    </Pressable>
  );
}

/** 三种风格各一张小样，只用色块和细线拼：颜色取各自色板的原值，不跟着当前风格的变量走。圆点和圆圈用 svg 画（海报会把所有圆角压成直角）。 */
function StyleSwatch({ kind }: { kind: AppStyle }) {
  const p = palettes[kind].colors;
  if (kind === "minimal") {
    return (
      <View style={[styles.swatch, { backgroundColor: p.canvas, borderColor: p.border }]}>
        <View style={[styles.swSide, { borderRightWidth: 0 }]} />
        <View style={[styles.swMain, styles.swPanel, { backgroundColor: p.surface, borderColor: p.border }]}>
          <View style={[styles.swBar, { width: 26, height: 4, backgroundColor: p.text }]} />
          <View style={[styles.swBar, { width: "80%", backgroundColor: p.border }]} />
          <View style={[styles.swBar, { width: 22, height: 6, borderRadius: 3, backgroundColor: p.button }]} />
        </View>
      </View>
    );
  }
  if (kind === "trace") {
    const night = p.tints[0]!;
    return (
      <View style={[styles.swatch, { backgroundColor: night, borderColor: p.borderSoft }]}>
        <Svg height={12} style={styles.swDot} width={12}><Circle cx={6} cy={6} fill={p.amber} r={4} /></Svg>
        <View style={[styles.swMain, styles.swMainWide]}>
          <View style={[styles.swLine, { width: "74%", backgroundColor: alpha(p.text, 0.85) }]} />
          <View style={[styles.swLine, { width: "52%", backgroundColor: alpha(p.text, 0.5) }]} />
          <View style={[styles.swLine, { width: "64%", backgroundColor: alpha(p.text, 0.3) }]} />
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.swatch, { backgroundColor: p.canvas, borderColor: p.black }]}>
      <View style={[styles.swBlock, { backgroundColor: p.black }]} />
      <View style={[styles.swOrange, { backgroundColor: p.accent }]} />
      <View style={[styles.swRule, { backgroundColor: p.black }]} />
    </View>
  );
}

function role(appStyle: AppStyle, ...names: Array<string | false | null | undefined>): ReturnType<typeof ws> {
  return appStyle === "minimal" ? {} : ws(...names);
}

/** RN-web 只在 role=button 上把空格当点击；单选和开关按读屏和键盘的习惯也要能用空格切换 */
type SpaceEvent = { key?: string; preventDefault?: () => void; currentTarget?: unknown };
function spaceKey(action: (event: SpaceEvent) => void): { onKeyDown?: (event: SpaceEvent) => void } {
  if (!web) return {};
  return {
    onKeyDown: (event) => {
      if (event.key !== " " && event.key !== "Spacebar") return;
      event.preventDefault?.();
      action(event);
    },
  };
}

type PressState = { pressed: boolean; hovered?: boolean };
function hovered(state: unknown): boolean {
  return Boolean((state as PressState).hovered);
}

const GRID_GAP = 10;

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16, backgroundColor: color.scrim },
  dialog: { overflow: "hidden", backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: radius.large },
  // 海报的框一律是粗墨线
  dialogPoster: { borderWidth: 3 },
  head: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 24, paddingRight: 14, paddingTop: 12, paddingBottom: 4 },
  title: { flex: 1, fontFamily: font.body, color: color.text, fontSize: 17, lineHeight: 24, fontWeight: "600" },
  close: { width: 32, height: 32, alignItems: "center", justifyContent: "center", borderRadius: radius.small },
  closeHover: { backgroundColor: color.surfaceMuted },
  // 页签：一排文字，选中的那页下面一道选中色的线，压在标签栏的底线上
  tabs: { flexDirection: "row", gap: 20, paddingHorizontal: 24, borderBottomWidth: 1, borderBottomColor: color.borderSoft },
  tabsCompact: { gap: 4, paddingHorizontal: 12, justifyContent: "space-between" },
  tab: { paddingTop: 8, paddingBottom: 9, marginBottom: -1, borderBottomWidth: 2, borderBottomColor: "transparent" },
  tabOn: { borderBottomColor: color.accent },
  tabText: { fontFamily: font.body, color: color.textMuted, fontSize: 13.5, lineHeight: 20, fontWeight: "500" },
  tabTextHover: { color: color.textSecondary },
  tabTextOn: { color: color.text },
  scroll: { flex: 1 },
  // 每页第一行的上边线往上藏 1 像素，免得和标签栏底线叠成两道
  body: { marginTop: -1, paddingHorizontal: 24, paddingBottom: 24 },
  // 每行：左边标题和一句说明，右边控件；行与行之间一道发丝线
  row: { flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 14, borderTopWidth: 1, borderTopColor: color.borderSoft },
  rowStacked: { flexDirection: "column", alignItems: "stretch", gap: 12 },
  mcpItem: { gap: 6 },
  mcpHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  mcpCode: { fontFamily: font.mono, color: color.textSecondary, fontSize: 12, lineHeight: 18, padding: 10, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  rowIntro: { flexDirection: "column", alignItems: "flex-start", gap: 6, paddingVertical: 12 },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { fontFamily: font.body, color: color.text, fontSize: 14, lineHeight: 20, fontWeight: "500" },
  detail: { fontFamily: font.body, color: color.textMuted, fontSize: 12.5, lineHeight: 19 },
  warning: { fontFamily: font.body, color: color.amber, fontSize: 12.5, lineHeight: 19 },
  error: { fontFamily: font.body, color: color.danger, fontSize: 12.5, lineHeight: 19 },
  value: { fontFamily: font.sans, color: color.textSecondary, fontSize: 13, fontVariant: ["tabular-nums"] },
  updateTarget: { fontFamily: font.body, color: color.text, fontSize: 12.5, lineHeight: 19, fontWeight: "500" },
  // 更新记录：版与版之间空一点；每条改动圆点挂在左边，折行的字对齐第一行
  release: { gap: 3, marginTop: 8 },
  note: { flexDirection: "row", gap: 6 },
  noteText: { flex: 1 },
  progressRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 6 },
  progressTrack: { flex: 1, height: 4, overflow: "hidden", borderRadius: radius.pill, backgroundColor: color.surfaceMuted },
  progressFill: { height: 4, backgroundColor: color.cyan },
  progressText: { fontFamily: font.sans, color: color.textMuted, fontSize: 12, fontVariant: ["tabular-nums"] },
  // 风格卡：选中的那张描边加粗一档（内边距少一档抵掉，卡片不跳）
  styleGrid: { flexDirection: "row", flexWrap: "wrap", gap: GRID_GAP },
  paletteRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  paletteCard: { width: 104, alignItems: "center", gap: 6, padding: 8, paddingBottom: 10, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  paletteSwatch: { width: "100%", height: 40, borderRadius: 8, alignItems: "flex-end", justifyContent: "flex-end", padding: 6, borderWidth: 1, borderColor: "rgba(0,0,0,0.06)" },
  paletteDot: { width: 16, height: 16, borderRadius: 8 },
  styleCard: { gap: 6, padding: 8, paddingBottom: 10, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  styleCardHover: { borderColor: color.frame },
  styleCardOn: { padding: 7, paddingBottom: 9, borderWidth: 2, borderColor: color.accent },
  styleNameRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  styleName: { flexShrink: 1, fontFamily: font.body, color: color.textSecondary, fontSize: 13, lineHeight: 18, fontWeight: "500" },
  styleNameOn: { color: color.text, fontWeight: "600" },
  styleDetail: { fontFamily: font.body, color: color.textMuted, fontSize: 12, lineHeight: 17 },
  swatch: { height: 54, overflow: "hidden", flexDirection: "row", borderWidth: 1, borderRadius: radius.small },
  swSide: { width: 20, borderRightWidth: 1 },
  swMain: { flex: 1, justifyContent: "center", gap: 6, paddingHorizontal: 9 },
  // 极简：纸面上浮一块白面板
  swPanel: { marginVertical: 5, marginRight: 5, borderWidth: 1, borderRadius: 4 },
  swMainWide: { paddingLeft: 4 },
  swBar: { height: 3, borderRadius: 2 },
  swLine: { height: 1 },
  swDot: { marginLeft: 9, marginTop: 9 },
  swBlock: { width: "38%", height: "100%" },
  swOrange: { position: "absolute", right: 10, top: 9, width: 16, height: 16 },
  swRule: { position: "absolute", left: "38%", right: 0, bottom: 11, height: 3 },
  // 打开报告用：分段按钮，选中的那段墨黑实底
  segment: { flexDirection: "row", flexShrink: 0, padding: 2, gap: 2, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  segmentItem: { minHeight: 28, justifyContent: "center", paddingHorizontal: 12, borderRadius: radius.small },
  segmentItemHover: { backgroundColor: alpha(color.text, 0.06) },
  segmentItemOn: { backgroundColor: color.button },
  segmentText: { fontFamily: font.sans, color: color.textSecondary, fontSize: 13, fontWeight: "500" },
  segmentTextOn: { color: color.buttonText },
  // 开关：关是浅灰轨道，开是选中色；滑块位置靠 transform 移，过渡 140ms
  switch: { width: 36, height: 20, flexShrink: 0, borderWidth: 1, borderColor: color.frame, borderRadius: radius.pill, backgroundColor: color.frame },
  switchOn: { borderColor: color.accent, backgroundColor: color.accent },
  knob: { position: "absolute", left: 2, top: 2, width: 14, height: 14, borderRadius: radius.pill, backgroundColor: color.white },
  knobOn: { transform: [{ translateX: 16 }] },
  // 账号行
  // 头像和聊天页一样是圆的（不跟海报的直角圆角 token）
  avatar: { width: 30, height: 30, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 15 },
  avatarImage: { width: 30, height: 30, borderRadius: 15 },
  avatarText: { fontFamily: font.sans, fontSize: 13, fontWeight: "600" },
  currentTag: { flexShrink: 0, paddingHorizontal: 9, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: color.surfaceMuted },
  currentText: { fontFamily: font.sans, color: color.textSecondary, fontSize: 12, fontWeight: "500" },
  actions: { flexDirection: "row", flexShrink: 0, gap: 8 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  rowHead: { flexDirection: "row", alignItems: "center", gap: 16 },
  rulesInput: { minHeight: 132, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: color.border, borderRadius: radius.small,
    backgroundColor: color.surface, color: color.text, fontFamily: font.mono, fontSize: 12.5, lineHeight: 19, textAlignVertical: "top" },
  feedEvent: { gap: 1 },
  field: { height: 36, paddingHorizontal: 10, borderWidth: 1, borderColor: color.border, borderRadius: radius.small,
    backgroundColor: color.surface, color: color.text, fontFamily: font.body, fontSize: 13 },
  // 按钮：次按钮白底细描边，主按钮实底，危险操作红字红描边；禁用 40%
  button: { minHeight: 32, flexShrink: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 12, borderWidth: 1, borderColor: color.border, borderRadius: radius.small, backgroundColor: color.surface },
  buttonHover: { backgroundColor: color.surfaceMuted },
  buttonPrimary: { borderColor: color.button, backgroundColor: color.button },
  buttonPrimaryHover: { opacity: 0.88 },
  buttonDanger: { borderColor: alpha(color.danger, 0.45) },
  buttonDangerHover: { backgroundColor: color.dangerSoft },
  buttonText: { fontFamily: font.sans, fontSize: 13, lineHeight: 18, fontWeight: "500" },
  disabled: { opacity: 0.4 },
  icon14: { width: 14, height: 14, flexShrink: 0 },
  icon16: { width: 16, height: 16, flexShrink: 0, alignItems: "center", justifyContent: "center" },
  icon18: { width: 18, height: 18, flexShrink: 0 },
});
