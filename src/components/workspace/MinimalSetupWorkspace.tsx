import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FeedbackButton } from "./Feedback";
import {
  ActivityIndicator,
  Image,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  type StyleProp,
  StyleSheet,
  Text as RNText,
  TextInput,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import {
  ArrowRight,
  CircleCheck,
  Database,
  Eye,
  FileArchive,
  LayoutDashboard,
  Link2,
  LockKeyhole,
  MessageCircle,
  Pause,
  Play,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Send,
  MessageSquareText,
  Settings,
  UserRound,
  X,
} from "lucide-react-native";

import type { CollectorStatus } from "../../services/localCollector";
import { AUTO_COLLECT_GAP_MS, type PlatformRecords } from "../../services/platformCollect";
import { platformLabels } from "../../services/contentWorkspace";
import type { SetupWorkspaceProps } from "./SourceWorkspace";
import { LocalChatReport } from "./LocalChatReport";
import { DOUYIN_READ_TYPES, ReadTypePicker } from "./ReadTypePicker";
import { FirstScreenLogin, type LoginStartProps } from "./BrowserConnectionPanel";
import { activeAccount, PlatformAccountList, usePlatformCollect } from "./PlatformAccountList";
import { ease, fx, useCountUp } from "./motion";
import {
  activeAccountLabel,
  deriveSetup,
  formatDate,
  formatDay,
  formatLongDay,
  formatWhen,
  hasAppUpdate,
  hourName,
  readActions,
  recordSummary,
  runReadCommand,
  desktopLoginNeeded,
  tipNotes,
  type ReadAction,
  type ReadActionIcon,
  type ReadCommand,
  type SetupTip,
} from "./setupModel";
import { dayWindow, digestRecords, type RecordDigest, type SetupRecordKind } from "./setupSketch";
import { alpha, workspaceColors as color, workspaceFonts as font } from "./workspaceTheme";

// 极简风格的采集器页：灰绿纸面上的白色圆角面板、发丝线、一种系统字体；森林绿是主按钮、数据和可点的字，墨黑是选中，
// 绿只说「已连接」。和手绘版吃同一份 props、同一套规则（setupModel），一屏放下不滚动。
// 各平台的账号登录都在左上这张卡里，选中哪个平台，记录和采集控制就换成哪一家的；导出、清除、应用更新收在设置里。

const web = Platform.OS === "web";
const pointer = web ? ({ cursor: "pointer" } as object) : null;
const noOutline = web ? ({ outlineStyle: "none" } as object) : null;

type Size = { w: number; h: number };
type Icon = React.ComponentType<{ color?: string; size?: number; strokeWidth?: number }>;
type PressState = { pressed: boolean; hovered?: boolean };
const hovered = (state: unknown) => Boolean((state as PressState).hovered);

function Text({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={[styles.base, style]} />;
}

function useSize(): [Size | null, (event: LayoutChangeEvent) => void] {
  const [size, setSize] = useState<Size | null>(null);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((previous) => (previous && Math.abs(previous.w - width) < 0.5 && Math.abs(previous.h - height) < 0.5 ? previous : { w: width, h: height }));
  }, []);
  return [size, onLayout];
}

const PAGE_MAX = 1640;
const NO_RECORDS: PlatformRecords = { watch_history: [], liked_videos: [], favorite_videos: [] };
const READ_ICONS: Record<ReadActionIcon, Icon> = { play: Play, pause: Pause, refresh: RefreshCw, eye: Eye, message: MessageCircle };

export function MinimalSetupWorkspace({
  appUpdate,
  archive,
  accounts,
  autoSyncEnabled,
  busy,
  chatBusy,
  chatCollecting,
  chatCount,
  collectorUrl,
  connected,
  error,
  onChangeCollectorUrl,
  onChangePairingCode,
  onCollectChatHistory,
  onConnect,
  onDisconnect,
  onEnterWorkspace,
  onMergeArchive,
  onOpenDashboard,
  onOpenPreferences,
  onPickArchive,
  onRemoveArchive,
  onStartChatObservation,
  onStartFullSync,
  onStartIncrementalSync,
  onStopChatObservation,
  onStopSync,
  onToggleAutoSync,
  readTypes,
  onToggleReadType,
  pairingCode,
  pickingArchive,
  records,
  snapshotSource,
  snapshotUpdatedAt,
  status,
  stoppingSync,
  switchingAccount,
  desktopLogin,
  embedded,
  platforms,
}: SetupWorkspaceProps) {
  const windowSize = useWindowDimensions();
  // 嵌在工作台里时旁边还有侧栏：档位按这一页自己量到的大小算
  const [rootSize, onRootLayout] = useSize();
  const width = embedded && rootSize ? rootSize.w : windowSize.width;
  const height = embedded && rootSize ? rootSize.h : windowSize.height;
  // 档位：矮窗口收紧上下间距，窄窗口收窄左栏、按钮排两行，又高又宽时字和留白放大
  const short = height < 700;
  const stacked = web && width < 720;
  const narrow = width < 1100;
  const tight = narrow || height < 660;
  const roomy = height >= 880 && width >= 1300;
  const leftW = stacked ? "100%" : narrow ? 312 : width >= 1600 ? 380 : 344;
  const gutter = narrow ? 20 : roomy ? 40 : 32;
  const gap = narrow ? 16 : roomy ? 24 : 20;

  const counts = { watch: records.watch_history.length, liked: records.liked_videos.length, favorite: records.favorite_videos.length, chat: chatCount ?? 0 };
  const total = counts.watch + counts.liked + counts.favorite + counts.chat;
  const setup = deriveSetup({ connected, busy, chatCollecting, status, snapshotSource, total });
  const [stoppingChat, setStoppingChat] = useState(false);
  const actions = readActions({ connected, busy, chatCollecting, chatBusy, stoppingSync, switchingAccount, stoppingChat }, setup);
  const run = (command: ReadCommand) => runReadCommand(command, { onStartIncrementalSync, onStartFullSync, onStopSync, onStopChatObservation, onStartChatObservation, onCollectChatHistory, setStoppingChat });
  const collect = usePlatformCollect(platforms);
  const stored = collect?.stored?.records;
  const digest = useMemo(() => digestRecords(collect ? stored ?? NO_RECORDS : records, 24), [Boolean(collect), stored, records]);
  // 桌面版：没登录就整页换成登录页（像别的要登录的软件那样），登录好了工作台上只留一张账号卡
  const loginNeeded = desktopLoginNeeded(desktopLogin, connected, status);
  const credentials = status?.browserSource?.credentials;
  const loggedIn = connected && (credentials === "ready" || credentials === "exporting");
  const [skipLogin, setSkipLogin] = useState(false);
  const loggedInPlatforms = platforms.available.filter((item) => (item === "douyin" ? loggedIn : activeAccount(platforms.directory, item)?.loggedIn));
  const loginOpen = platforms.loginTarget === "douyin";
  // 一个平台都没登录时才自动弹抖音的扫码；别的平台已经登录着就等用户自己点
  const showLogin = Boolean(desktopLogin) && !setup.fromArchive && (loginOpen || (loginNeeded && !skipLogin && platforms.selected === "douyin" && platforms.directory !== null && !loggedInPlatforms.length));
  const accountName = loggedIn ? activeAccountLabel(connected, status, accounts) : "未登录";
  // 登录（或换号）导入完就回到工作台
  const login = desktopLogin ? { ...desktopLogin, onChange: async (change: Parameters<typeof desktopLogin.onChange>[0]) => { await desktopLogin.onChange(change); platforms.onLogin(null); } } : null;
  // 用着导入文件时，下面档案卡的说明已经讲清楚怎么换回采集器，状态提示就不再重复这句；
  // 桌面版没登录时账号卡自己写着「还没登录」，「扫码以后」这句也不要
  const tips = tipNotes({ fromArchive: setup.fromArchive, connected, loginNeeded: setup.loginNeeded || loginNeeded, syncing: setup.syncing, ready: setup.ready, autoSyncEnabled: autoSyncEnabled && setup.videosAllowed, desktop: Boolean(desktopLogin) }, "minimal")
    .filter((tip) => !(tip.key === "tip" && (collect || (archive && setup.fromArchive) || (desktopLogin && (loginNeeded || setup.loginNeeded)))));
  const statusMessage = collect ? null : switchingAccount ? (desktopLogin?.loggingIn ? null : "正在切换抖音账号，等旧账号的浏览器关好就换过去。") : status?.message?.trim() || null;
  const recordsUpdatedAt = collect ? collect.stored?.updatedAt ?? null : snapshotUpdatedAt;
  const [rightSize, onRightLayout] = useSize();
  // 五个按钮一排要 5 × 120；放不下就排两行：读取三个一行、聊天两个一行
  const oneRow = (rightSize?.w ?? 0) >= 5 * 120 + 4 * 8 + (roomy ? 48 : tight ? 32 : 40);
  const pad = roomy ? styles.panelRoomy : tight ? styles.panelTight : null;
  const numberSize = roomy ? 34 : tight ? 26 : 30;

  return (
    <View onLayout={embedded ? onRootLayout : undefined} testID="setup-workspace" style={styles.root}>
      <View style={styles.topbar}>
        {/* 顶栏内容和下面的页面同宽同边距，超宽窗口里左右对齐 */}
        <View style={[styles.topInner, { maxWidth: PAGE_MAX + gutter * 2, paddingHorizontal: gutter }, narrow && styles.topInnerNarrow]}>
          <Text numberOfLines={1} style={[styles.brand, embedded && styles.pageName]}>{embedded ? "账号与采集" : "DouyinDataReview"}</Text>
          <View style={styles.topDivider} />
          <View style={styles.topStatus}>
            <View style={[styles.dot, connected && styles.dotOn]} />
            <Text numberOfLines={1} style={styles.statusText}>{setup.statusLine}</Text>
            {connected && platforms.directory ? <Text numberOfLines={1} style={styles.statusText} testID="login-summary">已登录 {loggedInPlatforms.length}/{platforms.available.length} 个平台</Text> : null}
            {hasAppUpdate(appUpdate) ? (
              <Pressable accessibilityLabel={`有新版本${appUpdate?.version ? ` v${appUpdate.version}` : ""}，在设置里更新`} accessibilityRole="button" onPress={() => onOpenPreferences("about")} style={(state) => [styles.pill, hovered(state) && styles.pillHover, pointer, ease("background-color", 140)]} testID="update-pill">
                <View style={styles.pillDot} />
                <Text numberOfLines={1} style={styles.pillText}>有新版本</Text>
              </Pressable>
            ) : null}
          </View>
          <View style={styles.topActions}>
            {/* 嵌在工作台里时，这两项由侧栏管 */}
            {embedded ? null : <Button icon={Settings} label="设置" onPress={() => onOpenPreferences()} />}
            {embedded ? null : <Button icon={LayoutDashboard} label="进入工作台" onPress={onOpenDashboard} />}
            <Button disabled={!setup.ready || switchingAccount} icon={ArrowRight} iconAfter kind="primary" label="打开报告" onPress={onEnterWorkspace} />
          </View>
        </View>
      </View>

      {/* 整页锁在一屏里：两栏按剩下的高度伸缩，图表和提示按量到的空间决定画多少；ScrollView 只是兜底 */}
      <ScrollView contentContainerStyle={[styles.scrollContent, { paddingHorizontal: gutter }, short && styles.scrollShort, roomy && styles.scrollRoomy]} showsVerticalScrollIndicator={false} style={styles.scroll}>
        <View style={[styles.page, stacked && styles.stack]}>
          {/* 左右两列各自排：左列账号吃掉剩下的高度，换平台时不跟着右边的采集控制一起跳；右列记录吃掉剩下的高度 */}
          <View style={[styles.grid, { gap }, stacked && styles.stack]}>
            <View style={[styles.column, { width: leftW, gap }]}>
              {/* 各平台的账号；还没连上采集器时是连接用的地址和配对码（桌面版只有重连） */}
              <View style={[styles.panel, stacked ? styles.stackSource : styles.grow, pad]}>
                {connected ? (
                  // 账号列表不撑高卡片（高度由右边和窗口定）：多了在里面滚，下面总给报错留一行
                  <View style={styles.accountFill}>
                    <View style={styles.accountInner}>
                      <PlatformAccountList compact={tight} douyinStatus={status} platforms={platforms}
                        // 浏览器里打开的工作台是手动连的采集器，断开也在这里；桌面版采集器自己连
                        extra={desktopLogin ? null : <TextLink label="断开采集器" onPress={() => void onDisconnect()} testID="setup-disconnect" />} />
                      <FitSlot style={[styles.slotMessages, (error || statusMessage) && !collect ? styles.slotReserved : null]}>{(size) => <Messages error={collect ? null : error} size={size} status={statusMessage} tips={tips} />}</FitSlot>
                    </View>
                  </View>
                ) : desktopLogin ? <>
                  <View style={styles.accountCard}>
                    <View style={styles.avatar}><Glyph icon={UserRound} size={18} tint={color.textSecondary} /></View>
                    <View style={styles.flex}>
                      <Text numberOfLines={1} style={styles.strong}>本机采集器</Text>
                      <View style={styles.accountState}>
                        <View style={styles.dot} />
                        <Text numberOfLines={1} style={[styles.meta, styles.flex]}>{busy ? "正在连接本机采集器…" : "本机采集器还没连上"}</Text>
                      </View>
                    </View>
                  </View>
                  <Button busy={busy} disabled={busy} full icon={Link2} kind="primary" label="重新连接采集器" onPress={() => void onConnect()} />
                </> : <>
                  <PanelHead detail={short ? undefined : "本机采集器读取，不经过云端"} title="数据来源" />
                  <Field accessibilityLabel="采集服务地址" autoCapitalize="none" autoCorrect={false} editable={!busy} inline={short} label="服务地址" onChangeText={onChangeCollectorUrl} placeholder="http://127.0.0.1:4765" value={collectorUrl} />
                  {/* 配对码先挑出数字再截 8 位：粘贴带空格或前缀的也认得出来 */}
                  <Field accessibilityLabel="8 位配对码" editable={!busy} icon={LockKeyhole} inline={short} keyboardType="number-pad" label="配对码" onChangeText={(value) => onChangePairingCode(value.replace(/\D/gu, "").slice(0, 8))} placeholder="连接时自动获取" value={pairingCode} />
                  <Button busy={busy} disabled={busy} full icon={Link2} kind="primary" label="连接采集器" onPress={() => void onConnect()} />
                </>}
                {/* 状态、报错和提示共用按钮下面这块地方：报错先排，然后是采集器的原话（至少一行），剩下的再放提示 */}
                {connected ? null : <FitSlot style={styles.slotMessages}>{(size) => <Messages error={error} size={size} status={statusMessage} tips={tips} />}</FitSlot>}
              </View>
              <View style={[styles.panel, pad]} testID="archive-card">
                <View style={styles.archiveHead}>
                  <Text numberOfLines={1} style={styles.panelTitle}>或者导入个人档案</Text>
                  {archive?.loaded ? <Text numberOfLines={1} style={styles.inUse}>正在使用</Text> : null}
                </View>
                {archive ? <Text numberOfLines={1} style={styles.archiveName}>{archive.name}</Text> : null}
                {/* 档案说明写全（最多 6 行）：上面的消息区是伸缩的，会自己让出高度 */}
                <Text numberOfLines={archive ? 6 : 2} style={styles.meta}>{archive?.detail ?? "JSON 或 ZIP，只在本次打开时读取"}</Text>
                <View style={styles.archiveActions}>
                  <Button busy={pickingArchive} compact={narrow} disabled={pickingArchive} icon={FileArchive} label={archive ? "重新选择" : "选择文件"} onPress={() => void onPickArchive()} size="small" />
                  {web && <LocalChatReport>{open => <Button compact={narrow} icon={MessageSquareText} label="导入微信 / QQ 单聊" onPress={open} size="small" />}</LocalChatReport>}
                  {archive?.mergeable && !pickingArchive ? <Button compact={narrow} disabled={busy} icon={Database} label="并入本机记录" onPress={onMergeArchive} size="small" /> : null}
                  {archive && !pickingArchive ? <Button compact={narrow} icon={X} label="移除" onPress={onRemoveArchive} size="small" /> : null}
                </View>
              </View>
            </View>
            <View style={[styles.column, !stacked && styles.right, { gap }]}>
              {/* 读到了什么 */}
              <View style={[styles.panel, stacked ? styles.stackRecords : styles.grow, pad]}>
                <View style={styles.recordHead}>
                  <Text numberOfLines={1} style={styles.panelTitle}>{platformLabels[platforms.selected]}记录</Text>
                  <Text numberOfLines={1} style={[styles.meta, styles.flex]}>{!collect || digest.total ? recordSummary(collect ? digest.total : total, digest.first) : collect.options.map((option) => option.label).join("、")}</Text>
                  {recordsUpdatedAt && !narrow ? <Text numberOfLines={1} style={styles.fine}>更新于 {formatDate(recordsUpdatedAt)}</Text> : null}
                </View>
                <View style={[styles.counts, short && styles.countsShort]}>
                  {(collect?.counts ?? [{ label: "观看历史", value: counts.watch }, { label: "喜欢", value: counts.liked }, { label: "收藏", value: counts.favorite }, { label: "聊天", value: counts.chat }])
                    .map((item, index) => <Count first={!index} key={`${platforms.selected}-${item.label}`} label={item.label} size={numberSize} value={item.value} />)}
                </View>
                <FitSlot style={[styles.slotData, short && styles.slotDataShort]}>{(size) => <DataArea digest={digest} roomy={roomy} size={size} />}</FitSlot>
              </View>
              {/* 怎么读 */}
              <View onLayout={onRightLayout} style={[styles.panel, pad]}>
                <View style={styles.collectHead}>
                  <Text numberOfLines={1} style={styles.panelTitle}>{platformLabels[platforms.selected]}采集</Text>
                  <Text numberOfLines={1} style={[styles.meta, styles.flex]}>{collect ? collect.name : connected ? accountName : ""}</Text>
                  {collect ? <ReadTypePicker options={collect.options} types={collect.picked} onToggle={collect.toggle} disabled={collect.busy} textStyle={styles.meta} activeStyle={styles.readTypeOn} />
                    : <ReadTypePicker options={DOUYIN_READ_TYPES} types={readTypes} onToggle={onToggleReadType} disabled={busy || !setup.videosAllowed} textStyle={styles.meta} activeStyle={styles.readTypeOn} />}
                </View>
                {collect ? <>
                  <ReadButtons actions={collect.actions} oneRow onRun={collect.run} />
                  <Text accessibilityLiveRegion="polite" numberOfLines={2} style={[styles.hint, collect.failed && styles.hintFailed]} testID="platform-collect-note">{collect.hint}</Text>
                  {collect.feedback && <FeedbackButton entry={collect.feedback} />}
                  <View style={[styles.rule, short && styles.ruleShort]} />
                  <AutoRow detail={tight ? undefined : `回到前台时自动采集新增的记录，至少隔 ${AUTO_COLLECT_GAP_MS[collect.platform] / 60_000} 分钟一次。`} disabled={collect.auto.disabled} on={collect.auto.on} onToggle={collect.auto.toggle} state={collect.auto.state} />
                </> : <>
                <ChatProgress progress={setup.chatProgress} />
                <ReadButtons actions={actions} oneRow={oneRow} onRun={run} />
                <Text style={styles.hint}>{status?.readPermissions ? `视频读取${setup.videosAllowed ? "已开启" : "未开启"} · 聊天读取${setup.chatAllowed ? "已开启" : "未开启"}。重新登录时可调整。` : "凭据有效时，完整和增量读取均无需打开浏览器。"}</Text>
                <View style={[styles.rule, short && styles.ruleShort]} />
                <AutoRow detail={tight ? undefined : "应用回到前台时，自动读取新增的记录。"} disabled={!setup.videosAllowed} on={autoSyncEnabled && setup.videosAllowed} onToggle={onToggleAutoSync} state={!setup.videosAllowed ? "未授权" : autoSyncEnabled ? "已开启" : "已暂停"} />
                </>}
              </View>
            </View>
          </View>
        </View>
      </ScrollView>

      {/* 桌面版没登录（或点了「重新扫码登录」）：一个小窗口浮在采集器页上，后面的记录照样看得见 */}
      {showLogin && login ? (
        <View style={styles.loginLayer} testID="login-screen">
          <View {...fx({ motion: "rise" })} accessibilityViewIsModal style={[styles.loginWindow, short && styles.loginWindowShort]}>
            <Pressable accessibilityLabel={loginOpen ? "关闭，回到账号与采集" : "先不登录，看已有记录"} accessibilityRole="button" onPress={() => { setSkipLogin(true); platforms.onLogin(null); }}
              style={(state) => [styles.loginClose, hovered(state) && styles.loginCloseHover, pointer, ease("background-color", 140)]} testID="login-close">
              <Glyph icon={X} size={16} tint={color.textMuted} />
            </Pressable>
            {/* 采集器那边的报错（多半是「凭据失效，请重新扫码」）在这里不再重复，登录本身的报错由登录块自己显示 */}
            <FirstScreenLogin busy={busy} login={login} onConnect={() => void onConnect()} renderStart={(start) => <LoginStart {...start} small={short} />} status={status} />
            <View style={styles.loginFoot}>
              <Glyph icon={LockKeyhole} size={13} tint={color.textMuted} />
              <Text numberOfLines={1} style={[styles.fine, styles.flex]}>记录只存在这台电脑上，不上传</Text>
              <TextLink disabled={pickingArchive} label={pickingArchive ? "正在读取文件…" : "导入个人档案"} onPress={() => void onPickArchive()} testID="login-import-archive" />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

// ---------- 小部件 ----------

/** lucide 的裸 svg 在 RN-web 的 flex 里会被压没，外面套一个定宽定高的盒子 */
function Glyph({ icon: GlyphIcon, size = 16, tint }: { icon: Icon; size?: number; tint: string }) {
  return <View style={[styles.glyph, { width: size, height: size }]}><GlyphIcon color={tint} size={size} strokeWidth={1.75} /></View>;
}

function Button({ accessibilityLabel, active, busy, compact, disabled, full, icon, iconAfter, kind = "secondary", label, onPress, size = "medium", style, testID }: {
  accessibilityLabel?: string;
  active?: boolean;
  busy?: boolean;
  /** 窄栏里的小按钮：图标和左右留白收一点，三个能排一行 */
  compact?: boolean;
  disabled?: boolean;
  full?: boolean;
  icon: Icon;
  iconAfter?: boolean;
  kind?: "primary" | "secondary";
  label: string;
  onPress: () => void;
  size?: "medium" | "small";
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const primary = kind === "primary";
  const small = size === "small";
  const tint = primary ? color.buttonText : color.text;
  const glyphSize = small ? (compact ? 13 : 14) : 16;
  const glyph = busy
    ? <View style={[styles.glyph, { width: glyphSize, height: glyphSize }]}><ActivityIndicator color={tint} size={glyphSize} /></View>
    : <Glyph icon={icon} size={glyphSize} tint={tint} />;
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled }}
      aria-busy={busy || undefined}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={(state) => [
        styles.button,
        small && styles.buttonSmall,
        small && compact && styles.buttonCompact,
        primary ? styles.primary : styles.secondary,
        active && styles.active,
        !disabled && hovered(state) && (primary ? styles.primaryHover : styles.secondaryHover),
        !disabled && state.pressed && (primary ? styles.primaryPressed : styles.secondaryPressed),
        disabled ? styles.disabled : pointer,
        full && styles.full,
        ease("background-color, border-color", 140),
        style,
      ]}
    >
      {iconAfter ? null : glyph}
      <Text numberOfLines={1} style={[styles.buttonText, small && styles.buttonTextSmall, { color: tint }]}>{label}</Text>
      {iconAfter ? glyph : null}
    </Pressable>
  );
}

/** 带标签的输入框；矮窗口里标签放到框的左边，省一行。聚焦时描边变成墨色（浏览器自带的外框关掉了） */
function Field({ dim, icon, inline, label, ...input }: Omit<TextInputProps, "style" | "onFocus" | "onBlur" | "placeholderTextColor"> & { dim?: boolean; icon?: Icon; inline?: boolean; label: string }) {
  const [focused, setFocused] = useState(false);
  const box = (
    <View style={[styles.field, inline && styles.fieldInline, input.editable === false && styles.fieldDisabled, focused && styles.fieldFocused, ease("border-color", 120)]}>
      {icon ? <Glyph icon={icon} size={14} tint={color.textMuted} /> : null}
      <TextInput {...input} onBlur={() => setFocused(false)} onFocus={() => setFocused(true)} placeholderTextColor={color.textMuted} style={[styles.input, noOutline, dim && styles.inputDisabled]} />
    </View>
  );
  return inline
    ? <View style={styles.fieldRow}><Text numberOfLines={1} style={[styles.label, styles.labelInline]}>{label}</Text>{box}</View>
    : <><Text style={styles.label}>{label}</Text>{box}</>;
}

// 首屏扫码登录：标题一句话，下面一个和二维码一样大的框。没点之前蒙着浅色遮罩（底下隐约是已经备好的码），点了遮罩消失
/**
 * 桌面版登录小窗口的内容：标题、一句说明、浅底板上的二维码，其他方式收成一行文字链接。
 * 码在后台早就备好了，进来直接亮出来，不用再点一下；点过「取消」才蒙回遮罩，不再自动亮。矮窗口（small）码缩一号。
 */
function LoginStart({ title, detail, label, busy, disabled, autoStart, done, revealed, image, verify, sms, onSms, onStart, actions, small }: LoginStartProps & { small?: boolean }) {
  const [code, setCode] = useState("");
  const shown = useRef(false);
  useEffect(() => {
    if (revealed) { shown.current = true; return; }
    if (!autoStart || shown.current || disabled || busy || verify) return;
    shown.current = true;
    onStart();
  // onStart 每次渲染都是新的，不放进依赖
  }, [autoStart, revealed, disabled, busy, verify]);
  return (
    <View style={styles.loginStart} testID="login-start">
      <View style={styles.loginHead}>
        <Text style={styles.loginTitle}>{title}</Text>
        <Text numberOfLines={3} style={styles.meta}>{detail}</Text>
      </View>
      {verify && sms ? (
        <View style={styles.smsBox} testID="sms-verify">
          {sms.stage === "choose" ? <Button full icon={MessageSquareText} kind="primary" label="用短信验证码验证" onPress={() => onSms("choose")} testID="sms-choose" /> : <>
            <Text style={styles.meta}>验证码会发到{sms.phone ? ` ${sms.phone}` : "你绑定的手机"}</Text>
            <Field accessibilityLabel="短信验证码" keyboardType="number-pad" label="短信验证码" maxLength={8} onChangeText={(value) => setCode(value.replace(/\D/gu, "").slice(0, 8))} placeholder="收到后自己填在这里" testID="sms-code" value={code} />
            <View style={styles.smsRow}>
              <Button disabled={!sms.canSend} icon={Send} label={sms.sendLabel ?? "获取验证码"} onPress={() => onSms("send")} testID="sms-send" />
              <View style={styles.flex}><Button disabled={code.length < 4} full icon={ShieldCheck} kind="primary" label="提交验证码" onPress={() => onSms("submit", code)} testID="sms-submit" /></View>
            </View>
            {sms.error ? <Text style={styles.smsError}>{sms.error}</Text> : null}
          </>}
        </View>
      ) : <View style={[styles.qrPad, small && styles.qrPadSmall]}><Pressable accessibilityLabel={revealed ? "抖音登录二维码" : label} accessibilityRole={revealed ? "image" : "button"} disabled={disabled || revealed} onPress={onStart}
        style={(state) => [styles.qrBox, small && styles.qrBoxSmall, !revealed && hovered(state) && styles.qrBoxHover, !revealed && pointer, ease("border-color", 140)]} testID="login-start-button">
        {image ? <Image source={{ uri: image }} style={styles.qrImage} testID={revealed ? "browser-login-qrcode" : undefined} /> : null}
        {revealed ? (image ? null : <ActivityIndicator color={color.textMuted} size="small" />) : (
          <View style={styles.qrMask}>
            {busy ? <ActivityIndicator color={color.textMuted} size="small" /> : <Glyph icon={verify ? ShieldAlert : done ? CircleCheck : QrCode} size={26} tint={done ? color.green : color.text} />}
            <Text style={styles.qrMaskText}>{label}</Text>
          </View>
        )}
      </Pressable></View>}
      {/* 「取消」不放：离开登录页就收掉了 */}
      {actions.length ? <View style={styles.loginLinks}>{actions.filter((action) => action.kind !== "cancel").map((action) => <TextLink key={action.testID} {...action} />)}</View> : null}
    </View>
  );
}

function TextLink({ disabled, label, onPress, testID }: { disabled?: boolean; label: string; onPress: () => void; testID?: string }) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={(state) => [!disabled && pointer, hovered(state) && styles.linkHover, disabled && styles.disabled]} testID={testID}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

function PanelHead({ detail, title }: { detail?: string; title: string }) {
  return (
    <View style={styles.panelHead}>
      <Text numberOfLines={1} style={styles.panelTitle}>{title}</Text>
      {detail ? <Text numberOfLines={1} style={styles.meta}>{detail}</Text> : null}
    </View>
  );
}

/** 「自动补读新记录」那一行，抖音和别的平台共用 */
function AutoRow({ detail, disabled, on, onToggle, state }: { detail?: string; disabled: boolean; on: boolean; onToggle: () => void; state: string }) {
  return (
    <Pressable accessibilityRole="switch" disabled={disabled} accessibilityState={{ checked: on, disabled }} aria-checked={on} onPress={onToggle} style={(press) => [styles.auto, pointer, press.pressed && styles.autoPressed]} testID="auto-read">
      <View style={styles.flex}>
        <Text style={styles.strong}>自动补读新记录</Text>
        {detail ? <Text numberOfLines={1} style={styles.fine}>{detail}</Text> : null}
      </View>
      <Text style={[styles.autoState, on && styles.autoStateOn]}>{state}</Text>
      <Switch on={on} />
    </Pressable>
  );
}

function Switch({ on }: { on: boolean }) {
  return (
    <View style={[styles.switch, on && styles.switchOn, ease("background-color", 160)]}>
      <View style={[styles.knob, ease("transform", 160), on && styles.knobOn]} />
    </View>
  );
}

/** 占住剩下的高度，按量到的空间决定里面画多少；内容绝对定位，不会反过来把栏撑高。 */
function FitSlot({ children, style }: { children: (size: Size) => React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const [size, onLayout] = useSize();
  return (
    <View onLayout={onLayout} style={[styles.slot, style]}>
      {size && size.h > 4 ? <View style={[styles.slotInner, { width: size.w, height: size.h }]}>{children(size)}</View> : null}
    </View>
  );
}

// ---------- 数据流向 ----------

const STEPS = [
  { label: "抖音网页", archive: "档案文件" },
  { label: "本机采集器", archive: "本机解析" },
  { label: "本地记录", archive: "本地记录" },
  { label: "报告", archive: "报告" },
];


// ---------- 状态、报错和提示 ----------

type Message = { key: string; tone: "status" | "error" | "inlineError" | "tip" | "note"; title?: string; body: string; lines: number; order: number };

// 估一段字要占几行：汉字和全角标点按一个字号宽，西文数字按 0.6 个；按宽度的 94% 折行，宁可估多
function lineCount(text: string, fontSize: number, width: number): number {
  let used = 0;
  for (const char of text) used += char.charCodeAt(0) < 0x2000 ? fontSize * 0.6 : fontSize;
  return Math.max(1, Math.ceil(used / Math.max(40, width * 0.94)));
}

const MESSAGE_GAP = 14;
// 每种消息除正文外占的高度（标题行 + 上下内边距）和正文的字号、行高
const LOOK = {
  status: { font: 13, line: 20, head: 0, pad: 0 },
  error: { font: 12, line: 18, head: 22, pad: 20 },
  inlineError: { font: 12, line: 18, head: 0, pad: 0 },
  tip: { font: 13, line: 20, head: 22, pad: 0 },
  note: { font: 12, line: 18, head: 20, pad: 0 },
} as const;

/**
 * 按剩下的高度挑着放：报错一定放（地方不够就缩成一行红字），其次是采集器的原话（至少留一行，常是「请登录」这类要用户动手的话），
 * 再是跟着状态走的提示，再有地方才放隐私和换电脑两条。行数是估的，Text 再用 numberOfLines 兜住，估少了只会省略、不会被切掉半行。
 */
function Messages({ error, size, status, tips }: { error: string | null; size: Size; status: string | null; tips: SetupTip[] }) {
  const shown: Message[] = [];
  let used = 0;
  const place = (item: Omit<Message, "lines">, mode: "full" | "shrink", height = size.h): boolean => {
    const look = LOOK[item.tone];
    const need = lineCount(item.body, look.font, size.w - (item.tone === "error" ? 24 : 0));
    const gap = shown.length ? MESSAGE_GAP : 0;
    const fit = Math.floor((height - used - gap - look.head - look.pad) / look.line);
    const lines = fit >= need ? need : mode === "shrink" && fit >= 1 ? fit : 0;
    if (!lines) return false;
    shown.push({ ...item, lines });
    used += gap + look.head + look.pad + lines * look.line;
    return true;
  };
  const tip = tips.find((item) => item.key === "tip");
  const rest = tips.filter((item) => item !== tip);
  // 报错先排，但给采集器的原话留出一行；实在挤不下才让报错用满
  const reserve = status ? MESSAGE_GAP + LOOK.status.head + LOOK.status.pad + LOOK.status.line : 0;
  if (error) {
    const box = { key: "error", tone: "error", title: "连接或读取失败", body: error, order: 1 } as const;
    const inline = { key: "error", tone: "inlineError", body: `连接或读取失败：${error}`, order: 1 } as const;
    if (!place(box, "shrink", size.h - reserve) && !place(inline, "shrink", size.h - reserve)) place(inline, "shrink");
  }
  if (status) place({ key: "status", tone: "status", body: status, order: 0 }, "shrink");
  if (tip) place({ key: tip.key, tone: "tip", title: tip.title, body: tip.body, order: 2 }, "shrink");
  for (const note of rest) place({ key: note.key, tone: "note", title: note.title, body: note.body, order: 3 }, "full");
  if (!shown.length) return null;
  return (
    <View style={styles.messages}>
      {shown.sort((a, b) => a.order - b.order).map((item) => item.tone === "error" ? (
        <View accessibilityRole="alert" key={item.key} style={styles.error}>
          <Text numberOfLines={1} style={styles.errorTitle}>{item.title}</Text>
          <Text numberOfLines={item.lines} style={styles.errorText}>{item.body}</Text>
        </View>
      ) : item.tone === "inlineError" ? (
        <Text accessibilityRole="alert" key={item.key} numberOfLines={item.lines} style={styles.errorInline}>{item.body}</Text>
      ) : item.tone === "status" ? (
        <Text key={item.key} numberOfLines={item.lines} style={styles.statusMessage}>{item.body}</Text>
      ) : (
        <View key={item.key}>
          <Text numberOfLines={1} style={item.tone === "tip" ? styles.tipTitle : styles.noteTitle}>{item.title}</Text>
          <Text numberOfLines={item.lines} style={item.tone === "tip" ? styles.tipBody : styles.noteBody}>{item.body}</Text>
        </View>
      ))}
    </View>
  );
}

// ---------- 计数、进度、按钮 ----------

function Count({ first, label, size, value }: { first?: boolean; label: string; size: number; value: number }) {
  const shown = useCountUp(value);
  const digits = value.toLocaleString("zh-CN").length;
  const fontSize = digits <= 5 ? size : digits === 6 ? Math.round(size * 0.88) : Math.round(size * 0.78);
  return (
    <View style={[styles.count, !first && styles.countRule]}>
      <Text numberOfLines={1} style={styles.countLabel}>{label}</Text>
      <Text numberOfLines={1} style={[styles.countValue, { fontSize, lineHeight: Math.round(size * 1.25) }]}>{shown.toLocaleString("zh-CN")}</Text>
    </View>
  );
}

function ChatProgress({ progress }: { progress: CollectorStatus["progress"] }) {
  if (!progress) return null;
  const percent = progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : null;
  return (
    <View
      accessibilityLabel="聊天全量读取进度"
      accessibilityRole="progressbar"
      accessibilityValue={progress.total > 0 ? { min: 0, max: progress.total, now: progress.current } : undefined}
      style={styles.progress}
    >
      <Text numberOfLines={1} style={styles.meta}>聊天历史整理</Text>
      <View style={styles.track}><View style={[styles.trackFill, { width: `${percent ?? 35}%` }, percent === null && styles.trackFillUnknown, ease("width", 300)]} /></View>
      <Text numberOfLines={1} style={styles.progressValue}>{progress.total > 0 ? `会话 ${progress.current}/${progress.total}` : "正在读取会话列表"}</Text>
    </View>
  );
}

function ReadButtons({ actions, onRun, oneRow }: { actions: ReadAction[]; onRun: (command: ReadCommand) => void; oneRow: boolean }) {
  const rows = oneRow ? [actions] : [actions.slice(0, 3), actions.slice(3)];
  return (
    <View style={styles.actions}>
      {rows.map((row, index) => (
        <View key={index} style={styles.actionRow}>
          {row.map((action) => (
            <Button
              active={action.icon === "pause"}
              busy={action.busy}
              disabled={action.disabled}
              icon={READ_ICONS[action.icon]}
              key={action.key}
              label={action.label}
              onPress={() => onRun(action.command)}
              style={styles.action}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

// ---------- 图表与最近记录 ----------

/** 右栏中间的数据区：按天的柱图，地方够就加一条一天 24 小时的分布；宽的时候右边再列最近的记录。 */
function DataArea({ digest, roomy, size }: { digest: RecordDigest; roomy: boolean; size: Size }) {
  const withList = size.w >= 700;
  const listW = withList ? Math.round(Math.min(380, Math.max(260, size.w * 0.36))) : 0;
  const gap = withList ? (size.w >= 1000 ? 48 : 32) : 0;
  const chartW = size.w - listW - gap;
  return (
    <View style={[styles.dataArea, { width: size.w, height: size.h }]}>
      <Charts digest={digest} height={size.h} roomy={roomy} width={chartW} />
      {withList ? <View style={[styles.dataDivider, { marginHorizontal: gap / 2 - 0.5 }]} /> : null}
      {withList ? <RecentList digest={digest} height={size.h} roomy={roomy} width={listW} /> : null}
    </View>
  );
}

const HEAD_H = 22;
const AXIS_H = 18;

function Charts({ digest, height, roomy, width }: { digest: RecordDigest; height: number; roomy: boolean; width: number }) {
  const length = width >= 320 ? 30 : 14;
  const win = useMemo(() => dayWindow(digest, length), [digest, length]);
  // 高度够就在下面加一天 24 小时：很高时画成细柱，中等时是一条小方格，再矮就不画
  // 按天那张先保证柱子有 80px 上下，剩下的才给按小时那条
  const hourMode: "bars" | "strip" | null = height >= 300 ? "bars" : height >= 215 ? "strip" : null;
  const hourH = hourMode === "bars" ? Math.round(Math.min(roomy ? 180 : 150, (height - 24) * 0.36)) : hourMode === "strip" ? HEAD_H + 6 + 18 + AXIS_H : 0;
  const gap = hourMode ? 24 : 0;
  const dayH = height - hourH - gap;
  if (!win) {
    // 空的时候按小时那张只画一条浅灰方格，省下的高度都给上面的占位
    const text = digest.total ? "读到的记录都没有日期，画不出按天的条数。" : "还没有带日期的记录。读取之后，这里会按天画出条数。";
    const stripH = hourMode ? HEAD_H + 6 + 18 + AXIS_H + gap : 0;
    return (
      <View style={{ width, height }}>
        <EmptyBars count={length} height={height - stripH} text={text} title={`最近 ${length} 天每天的记录`} width={width} />
        {hourMode ? <View style={{ marginTop: gap }}><HourChart hours={null} mode="strip" width={width} /></View> : null}
      </View>
    );
  }
  const first = win.days[0]!.day;
  const mid = win.days[Math.floor(win.days.length / 2)]!.day;
  const last = win.days[win.days.length - 1]!.day;
  const summary = !win.sum ? "这段时间没有记录" : win.activeDays === win.days.length ? `${win.days.length} 天里天天都有记录` : `${win.days.length} 天里有 ${win.activeDays} 天有记录`;
  if (dayH < HEAD_H + AXIS_H + 40) {
    return height >= 20 ? <Text numberOfLines={2} style={[styles.meta, { width }]}>{`${summary}${win.max ? `，最多的一天 ${win.max} 条` : ""}。`}</Text> : null;
  }
  const title = win.endsToday ? `最近 ${win.days.length} 天每天的记录` : `到 ${formatLongDay(last)}为止的 ${win.days.length} 天`;
  return (
    <View style={{ width, height }}>
      <View style={[styles.chartHead, { width }]}>
        <Text numberOfLines={1} style={[styles.chartTitle, styles.flex]}>{title}</Text>
        <Text numberOfLines={1} style={styles.fine}>{width >= 380 ? summary : win.max ? `最多 ${win.max} 条` : summary}</Text>
      </View>
      <Bars height={dayH - HEAD_H - AXIS_H} highlight={win.max ? win.maxIndex : -1} today={win.endsToday ? win.days.length - 1 : -1} values={win.days.map((day) => day.count)} width={width} />
      <Axis count={win.days.length} marks={[[0, formatDay(first)], [Math.floor(win.days.length / 2), formatDay(mid)], [win.days.length - 1, win.endsToday ? "今天" : formatDay(last)]]} width={width} />
      {hourMode ? <View style={{ marginTop: gap }}><HourChart barsHeight={hourMode === "bars" ? hourH - HEAD_H - AXIS_H : 0} hours={digest.perHour} mode={hourMode} width={width} /></View> : null}
    </View>
  );
}

/** 一排细柱：灰色，最高那天和今天用数据色；最高那根头上写条数，零值不画。 */
function Bars({ height, highlight, today, values, width }: { height: number; highlight: number; today: number; values: number[]; width: number }) {
  const max = Math.max(1, ...values);
  const slot = width / values.length;
  const barW = Math.max(3, Math.min(14, Math.round(slot * 0.5)));
  const labelRoom = highlight >= 0 && height >= 60 ? 16 : 0;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.bars, { height, width }]}>
      {values.map((value, index) => {
        const on = index === highlight || (index === today && value > 0);
        const barH = value ? Math.max(2, Math.round(((height - labelRoom) * value) / max)) : 0;
        return (
          <View key={index} style={[styles.barSlot, { width: slot }]}>
            {index === highlight && labelRoom ? <Text numberOfLines={1} style={styles.barValue}>{value}</Text> : null}
            {barH ? <View style={[styles.bar, { width: barW, height: barH }, on && styles.barOn]} /> : null}
          </View>
        );
      })}
    </View>
  );
}

/** 刻度字对准各自那根柱子的中线；两头的字不出图表边 */
function Axis({ count, marks, width }: { count: number; marks: Array<[number, string]>; width: number }) {
  const slot = width / count;
  return (
    <View style={[styles.axis, { width }]}>
      {marks.map(([index, label]) => {
        // 估字宽：数字按 0.62 个字号，汉字一个字号，空格 0.3 个
        const textW = Array.from(label).reduce((sum, char) => sum + (char === " " ? 3.3 : char.charCodeAt(0) < 0x2000 ? 6.8 : 11), 0) + 6;
        const left = Math.max(0, Math.min(width - textW, index * slot + slot / 2 - textW / 2));
        return <Text key={`${index}-${label}`} numberOfLines={1} style={[styles.axisText, { left, width: textW }]}>{label}</Text>;
      })}
    </View>
  );
}

const HOUR_MARKS: Array<[number, string]> = [[0, "0 点"], [6, "6 点"], [12, "12 点"], [18, "18 点"], [23, "23 点"]];

/** 一天 24 小时：矮的时候是一条小方格（颜色越深条数越多），高的时候画成细柱；没有数据时是一条浅灰方格。 */
function HourChart({ barsHeight = 0, hours, mode, width }: { barsHeight?: number; hours: number[] | null; mode: "bars" | "strip"; width: number }) {
  const values = hours ?? Array.from({ length: 24 }, () => 0);
  const max = Math.max(0, ...values);
  const peak = max ? values.indexOf(max) : -1;
  return (
    <View style={{ width }}>
      <View style={styles.chartHead}>
        <Text numberOfLines={1} style={[styles.chartTitle, hours ? null : styles.chartTitleEmpty, styles.flex]}>一天里各个钟点的记录</Text>
        {peak >= 0 ? <Text numberOfLines={1} style={styles.fine}>{`${hourName(peak)}最多，${max} 条`}</Text> : null}
      </View>
      {mode === "bars" && max ? (
        <Bars height={barsHeight} highlight={peak} today={-1} values={values} width={width} />
      ) : (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.strip}>
          {values.map((value, index) => {
            // 最多的那个钟点用最深的一档，其余按比例落在浅色四档里
            const level = !max || !value ? 0 : index === peak ? 5 : Math.min(4, 1 + Math.floor((value / max) * 3.999));
            return <View key={index} style={[styles.cell, { backgroundColor: color.heat[level] }]} />;
          })}
        </View>
      )}
      <Axis count={24} marks={HOUR_MARKS} width={width} />
    </View>
  );
}

/** 没数据时的占位：一排很浅的灰柱，上面一句话说清楚这里会画什么。 */
function EmptyBars({ count, height, text, title, width }: { count: number; height: number; text: string; title: string; width: number }) {
  const barsH = Math.max(0, height - HEAD_H - AXIS_H);
  const slot = width / count;
  const barW = Math.max(3, Math.min(14, Math.round(slot * 0.5)));
  return (
    <View style={{ width, height }}>
      <View style={styles.chartHead}><Text numberOfLines={1} style={[styles.chartTitle, styles.chartTitleEmpty]}>{title}</Text></View>
      <View style={[styles.bars, { height: barsH, width }]}>
        {Array.from({ length: count }, (_, index) => (
          <View key={index} style={[styles.barSlot, { width: slot }]}>
            <View style={[styles.bar, styles.barGhost, { width: barW, height: Math.round(barsH * (0.16 + 0.14 * (1 + Math.sin(index * 0.62 + 0.8)) / 2)) }]} />
          </View>
        ))}
        {barsH >= 40 ? <View style={styles.emptyNote}><Text numberOfLines={2} style={styles.emptyText}>{text}</Text></View> : null}
      </View>
      <View style={styles.axis} />
      {barsH < 40 ? <Text numberOfLines={1} style={styles.meta}>{text}</Text> : null}
    </View>
  );
}

const KIND_LABEL: Record<SetupRecordKind, string> = { watch: "看过", liked: "喜欢", favorite: "收藏" };

/** 最近的几条记录：按发生时间倒序，放得下几条列几条，行间一道发丝线。 */
function RecentList({ digest, height, roomy, width }: { digest: RecordDigest; height: number; roomy: boolean; width: number }) {
  const rowH = roomy ? 32 : 29;
  const rows = Math.max(0, Math.floor((height - HEAD_H - 6) / rowH));
  const items = digest.recent.slice(0, rows);
  return (
    <View style={{ width, height }}>
      <View style={styles.chartHead}>
        <Text numberOfLines={1} style={[styles.chartTitle, styles.flex]}>最近的记录</Text>
        <Text numberOfLines={1} style={styles.fine}>按发生时间</Text>
      </View>
      <View style={styles.recentList}>
        {items.length ? items.map((item) => (
          <View accessibilityLabel={`${KIND_LABEL[item.kind]}：${item.title}`} key={item.id} style={[styles.recentRow, { height: rowH }]}>
            <Text numberOfLines={1} style={styles.recentKind}>{KIND_LABEL[item.kind]}</Text>
            <Text numberOfLines={1} style={styles.recentTitle}>{item.title}</Text>
            <Text numberOfLines={1} style={styles.recentTime}>{formatWhen(item.at)}</Text>
          </View>
        )) : <>
          <Text numberOfLines={2} style={[styles.meta, styles.recentEmpty]}>{digest.total ? "这些记录没有日期，排不出先后。" : "读到记录以后，最近的几条会列在这里。"}</Text>
          {Array.from({ length: Math.max(0, Math.min(6, rows - 2)) }, (_, index) => (
            <View key={index} style={[styles.recentRow, { height: rowH }]}>
              <View style={[styles.ghostLine, { width: 24 }]} />
              <View style={[styles.ghostLine, styles.flex, { maxWidth: `${46 + ((index * 23) % 34)}%` }]} />
              <View style={[styles.ghostLine, { width: 30, marginLeft: "auto" }]} />
            </View>
          ))}
        </>}
      </View>
    </View>
  );
}

// ---------- 样式 ----------

const sans = font.sans;
const tabular: TextStyle = { fontVariant: ["tabular-nums"] };

const styles = StyleSheet.create({
  base: { fontFamily: sans, color: color.textSecondary },
  root: { flex: 1, minHeight: "100%", backgroundColor: color.canvas },
  flex: { flex: 1, minWidth: 0 },
  // 登录小窗口：盖住整页的半透明底，正中一个带投影的白窗口；右上角关闭，底下一条页脚
  // 遮罩只压一层很淡的墨色，后面的采集器页看得清；窗口和工作台的白面板一样：发丝线 + 一圈环境投影，不铺底色块
  loginLayer: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 10, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: alpha(color.text, 0.12) },
  loginWindow: { width: 380, maxWidth: "100%", paddingTop: 24, paddingHorizontal: 24, borderWidth: 1, borderColor: color.border, borderRadius: 16, backgroundColor: color.surface, boxShadow: "0 0 48px rgba(0,0,0,0.08), 0 0 12px rgba(0,0,0,0.06)" },
  loginWindowShort: { paddingTop: 18 },
  loginClose: { position: "absolute", top: 14, right: 14, zIndex: 1, width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  loginCloseHover: { backgroundColor: color.surfaceMuted },
  loginStart: { gap: 14 },
  loginHead: { gap: 4 },
  loginTitle: { paddingRight: 32, color: color.text, fontSize: 17, lineHeight: 24, fontWeight: "500" },
  // 二维码就放在白底上，一圈发丝线，上下留白
  qrPad: { alignItems: "center", paddingVertical: 8 },
  qrPadSmall: { paddingVertical: 2 },
  loginFoot: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 18, marginHorizontal: -24, paddingHorizontal: 24, paddingVertical: 14, borderTopWidth: 1, borderTopColor: color.borderSoft },
  loginLinks: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", columnGap: 20, rowGap: 6 },
  qrBox: { width: 200, height: 200, borderRadius: 12, borderWidth: 1, borderColor: color.border, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center", overflow: "hidden" },
  qrBoxSmall: { width: 160, height: 160 },
  qrBoxHover: { borderColor: color.textMuted },
  qrImage: { position: "absolute", top: 0, left: 0, width: "100%", height: "100%" },
  qrMask: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: alpha(color.surfaceMuted, 0.97) },
  link: { color: color.accentAction, fontSize: 13, lineHeight: 20 },
  linkHover: { opacity: 0.7 },
  smsBox: { gap: 10, padding: 14, borderRadius: 10, borderWidth: 1, borderColor: color.border, backgroundColor: color.surfaceMuted },
  smsRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  smsError: { color: color.danger, fontSize: 12, lineHeight: 18 },
  qrMaskText: { color: color.text, fontSize: 13, lineHeight: 20, fontWeight: "500" },
  glyph: { flexGrow: 0, flexShrink: 0, flexBasis: "auto", alignItems: "center", justifyContent: "center" },

  // 顶栏
  topbar: { height: 56, borderBottomWidth: 1, borderBottomColor: color.border, backgroundColor: color.canvas },
  topInner: { flex: 1, width: "100%", alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 14 },
  topInnerNarrow: { gap: 10 },
  brand: { flexShrink: 0, color: color.text, fontSize: 15, lineHeight: 22, fontWeight: "500" },
  // 和工作台其他页的标题一个字号
  pageName: { fontSize: 18, lineHeight: 24 },
  topDivider: { width: 1, height: 16, backgroundColor: color.border },
  topStatus: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.frame, flexShrink: 0 },
  dotOn: { backgroundColor: color.green },
  statusText: { flexShrink: 1, minWidth: 0, color: color.textMuted, fontSize: 13, lineHeight: 20 },
  pill: { flexShrink: 0, height: 24, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, borderRadius: 999, backgroundColor: color.cyanSoft },
  pillHover: { backgroundColor: alpha(color.accentAction, 0.14) },
  pillDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.accentAction },
  pillText: { color: color.accentAction, fontSize: 12, lineHeight: 16, fontWeight: "500" },
  topActions: { flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 8 },

  // 按钮：胶囊。主 = 森林绿实底（token button），次 = 白底发丝描边
  button: { height: 34, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1 },
  buttonSmall: { height: 30, gap: 5, paddingHorizontal: 10 },
  buttonCompact: { gap: 4, paddingHorizontal: 8 },
  primary: { backgroundColor: color.button, borderColor: color.button },
  primaryHover: { backgroundColor: color.accentPressed, borderColor: color.accentPressed },
  primaryPressed: { backgroundColor: color.accentPressed, borderColor: color.accentPressed },
  secondary: { backgroundColor: color.surface, borderColor: color.border },
  secondaryHover: { backgroundColor: color.surfaceMuted },
  secondaryPressed: { backgroundColor: color.accentSoft, borderColor: color.frame },
  active: { borderColor: color.text },
  disabled: { opacity: 0.4 },
  full: { alignSelf: "stretch" },
  buttonText: { flexShrink: 1, minWidth: 0, fontSize: 13, lineHeight: 18, fontWeight: "500" },
  buttonTextSmall: { fontSize: 12, lineHeight: 16 },

  // 页面骨架
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: { flexGrow: 1, paddingTop: 28, paddingBottom: 24 },
  scrollShort: { paddingTop: 18, paddingBottom: 18 },
  scrollRoomy: { paddingTop: 36, paddingBottom: 32 },
  page: { flex: 1, width: "100%", maxWidth: PAGE_MAX, alignSelf: "center" },

  // 流向
  noteGood: { color: color.green },
  noteWarn: { color: color.amber },

  // 两栏
  grid: { flex: 1, minHeight: 0, flexDirection: "row" },
  // 小屏给档案入口完整的一行，右栏接在下方，避免采集提示挤成竖排。
  stack: { flex: 0, flexDirection: "column" },
  stackSource: { minHeight: 320 },
  stackRecords: { minHeight: 228 },
  column: { minHeight: 0 },
  panel: { minHeight: 0, padding: 20, borderWidth: 1, borderColor: color.border, borderRadius: 16, backgroundColor: color.surface },
  panelTight: { padding: 16 },
  panelRoomy: { padding: 24 },
  right: { flex: 1, minWidth: 0 },
  // 左上的平台账号卡
  accountFill: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0 },
  accountInner: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  accountCard: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 14 },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: color.surfaceMuted },
  accountState: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  grow: { flex: 1 },
  panelHead: { marginBottom: 14, gap: 2 },
  panelTitle: { flexShrink: 0, color: color.text, fontSize: 15, lineHeight: 22, fontWeight: "500" },
  label: { color: color.textSecondary, fontSize: 12, lineHeight: 18, fontWeight: "500", marginBottom: 6 },
  meta: { color: color.textMuted, fontSize: 12, lineHeight: 18 },
  fine: { flexShrink: 0, color: color.textMuted, fontSize: 12, lineHeight: 18, ...tabular },
  strong: { color: color.text, fontSize: 13, lineHeight: 20, fontWeight: "500" },
  rule: { height: 1, alignSelf: "stretch", backgroundColor: color.borderSoft, marginVertical: 16 },
  ruleShort: { marginVertical: 12 },

  // 输入框
  fieldRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  labelInline: { width: 52, flexShrink: 0, marginBottom: 0 },
  fieldInline: { flex: 1, minWidth: 0, marginBottom: 0 },
  field: { height: 36, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, marginBottom: 12, borderWidth: 1, borderColor: color.border, borderRadius: 8, backgroundColor: color.surface },
  fieldDisabled: { backgroundColor: color.surfaceRaised },
  fieldFocused: { borderColor: color.text },
  input: { flex: 1, minWidth: 0, alignSelf: "stretch", color: color.text, fontSize: 13, fontFamily: sans, backgroundColor: "transparent", borderWidth: 0, ...tabular },
  inputDisabled: { color: color.textMuted },

  // 状态、报错、提示
  slot: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0, alignSelf: "stretch" },
  slotInner: { position: "absolute", left: 0, top: 0, overflow: "hidden" },
  slotMessages: { marginTop: 12 },
  slotReserved: { minHeight: 40 },
  messages: { gap: MESSAGE_GAP },
  statusMessage: { color: color.textSecondary, fontSize: 13, lineHeight: 20 },
  error: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, backgroundColor: color.dangerSoft },
  errorTitle: { color: color.danger, fontSize: 13, lineHeight: 20, fontWeight: "500", marginBottom: 2 },
  errorText: { color: color.textSecondary, fontSize: 12, lineHeight: 18 },
  errorInline: { color: color.danger, fontSize: 12, lineHeight: 18 },
  tipTitle: { color: color.text, fontSize: 13, lineHeight: 20, fontWeight: "500", marginBottom: 2 },
  tipBody: { color: color.textMuted, fontSize: 13, lineHeight: 20 },
  noteTitle: { color: color.textSecondary, fontSize: 12, lineHeight: 18, fontWeight: "500", marginBottom: 2 },
  noteBody: { color: color.textMuted, fontSize: 12, lineHeight: 18 },

  // 档案
  archiveHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 },
  inUse: { flexShrink: 0, color: color.green, fontSize: 12, lineHeight: 18 },
  archiveName: { color: color.text, fontSize: 13, lineHeight: 20, fontWeight: "500", marginBottom: 2 },
  archiveActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },

  // 内容记录
  recordHead: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  counts: { flexDirection: "row", marginTop: 16 },
  countsShort: { marginTop: 12 },
  count: { flex: 1, minWidth: 0, gap: 2 },
  countRule: { borderLeftWidth: 1, borderLeftColor: color.borderSoft, paddingLeft: 16 },
  countLabel: { color: color.textMuted, fontSize: 12, lineHeight: 18 },
  countValue: { color: color.text, fontWeight: "500", ...tabular },
  slotData: { marginTop: 22, marginBottom: 18 },
  slotDataShort: { marginTop: 16, marginBottom: 14 },
  dataArea: { flexDirection: "row" },
  dataDivider: { width: 1, alignSelf: "stretch", backgroundColor: color.borderSoft },
  chartHead: { height: HEAD_H, flexDirection: "row", alignItems: "flex-start", gap: 12 },
  chartTitle: { color: color.textSecondary, fontSize: 12, lineHeight: 18, fontWeight: "500" },
  chartTitleEmpty: { color: color.textMuted },
  bars: { flexDirection: "row", alignItems: "flex-end", borderBottomWidth: 1, borderBottomColor: color.border },
  barSlot: { height: "100%", alignItems: "center", justifyContent: "flex-end" },
  bar: { borderTopLeftRadius: 2, borderTopRightRadius: 2, backgroundColor: color.frame },
  barOn: { backgroundColor: color.accentAction },
  barGhost: { backgroundColor: color.surfaceMuted },
  barValue: { color: color.accentAction, fontSize: 11, lineHeight: 14, fontWeight: "500", marginBottom: 2, ...tabular },
  axis: { height: AXIS_H },
  axisText: { position: "absolute", bottom: 0, textAlign: "center", color: color.textMuted, fontSize: 11, lineHeight: 14, ...tabular },
  strip: { height: 18, marginTop: 6, flexDirection: "row", gap: 2 },
  cell: { flex: 1, borderRadius: 3 },
  emptyNote: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  emptyText: { color: color.textMuted, fontSize: 13, lineHeight: 20, textAlign: "center", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: color.surface },
  recentList: { borderTopWidth: 1, borderTopColor: color.borderSoft },
  recentRow: { flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderBottomColor: color.borderSoft },
  recentKind: { width: 26, flexShrink: 0, color: color.textMuted, fontSize: 12, lineHeight: 18 },
  recentTitle: { flex: 1, minWidth: 0, color: color.textSecondary, fontSize: 13, lineHeight: 18 },
  recentTime: { flexShrink: 0, color: color.textMuted, fontSize: 12, lineHeight: 18, ...tabular },
  recentEmpty: { paddingVertical: 8 },
  ghostLine: { height: 8, borderRadius: 4, backgroundColor: color.surfaceMuted },

  // 聊天整理进度
  progress: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 14 },
  track: { flex: 1, height: 4, borderRadius: 999, overflow: "hidden", backgroundColor: color.surfaceMuted },
  trackFill: { height: "100%", borderRadius: 999, backgroundColor: color.accentAction },
  trackFillUnknown: { opacity: 0.35 },
  progressValue: { flexShrink: 0, color: color.textSecondary, fontSize: 12, lineHeight: 18, fontWeight: "500", ...tabular },

  // 读取按钮与自动补读
  actions: { gap: 8 },
  actionRow: { flexDirection: "row", gap: 8 },
  action: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: 8 },
  collectHead: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 10 },
  hintFailed: { color: color.danger },
  hint: { marginTop: 8, color: color.textMuted, fontSize: 12, lineHeight: 18 },
  readTypeOn: { color: color.text, fontWeight: "600" },
  auto: { flexDirection: "row", alignItems: "center", gap: 12 },
  autoPressed: { opacity: 0.7 },
  autoState: { color: color.textMuted, fontSize: 12, lineHeight: 18 },
  autoStateOn: { color: color.text },
  switch: { width: 32, height: 18, borderRadius: 999, backgroundColor: color.border, flexShrink: 0 },
  switchOn: { backgroundColor: color.button },
  knob: { position: "absolute", left: 2, top: 2, width: 14, height: 14, borderRadius: 7, backgroundColor: color.white },
  knobOn: { transform: [{ translateX: 14 }] },
});
