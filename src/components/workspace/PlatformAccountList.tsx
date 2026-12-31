import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, type GestureResponderEvent, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Check, ChevronDown, Ellipsis, LogOut, Pencil, QrCode, Repeat2, Trash2, UserRound, UserRoundPlus } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import { accountChoiceLabel, accountLabel, platformLabels, withPlatform, workspacePlatforms, workspaceRequest, type LoginPlatform, type WorkspacePlatform, type PlatformAccount, type PlatformDirectory } from "../../services/contentWorkspace";
import { workspacePacks } from "../../platforms/workspacePacks";
import { findTwinAccount, formatAccountAddedDay, type CollectorStatus } from "../../services/localCollector";
import { COLLECT_LISTS, collectKey, readPlatformRecords, type CollectPlatform, type CollectPrefs, type CollectState } from "../../services/platformCollect";
import { useContextMenu, type MenuEntry } from "./ContextMenu";
import { contentStyles as style, SearchField } from "./ContentWorkspaceControls";
import { ErrorLine, kit, Loading, SmallButton, Tabs } from "./CreatorKit";
import { ease } from "./motion";
import { douyinAccountLoginState, formatDate, platformReadActions, type ReadCommand } from "./setupModel";
import { useCollectCooldown } from "./useCollectCooldown";
import { workspaceColors as color, workspaceFonts as font } from "./workspaceTheme";

const base = "/v1/platform-accounts";
export const accountPath = (platform: WorkspacePlatform, id?: string) => base + "/" + platform + (id ? "/" + encodeURIComponent(id) : "");
export function PlatformSwitcher({ platform, accounts, onSelect, onManage, disabled, compact = false }: {
  platform: WorkspacePlatform; accounts?: PlatformDirectory; onSelect: (id: string) => void; onManage: () => void; disabled: boolean; compact?: boolean;
}) {
  const group = accounts?.[platform];
  const menu = useContextMenu();
  const triggerRef = useRef<View>(null);
  if (compact) {
    const active = group?.accounts.find(a => a.id === group.activeId);
    const current = disabled ? "切换中…" : active ? accountChoiceLabel(active, group!.accounts) : group ? "未添加账号" : "读取中…";
    const open = (event: GestureResponderEvent) => {
      if (disabled) return;
      const rect = (triggerRef.current as unknown as HTMLElement | null)?.getBoundingClientRect?.();
      const at = rect ? { x: rect.right, y: rect.bottom + 6 } : { x: event.nativeEvent.pageX ?? 0, y: event.nativeEvent.pageY ?? 0 };
      const items: MenuEntry[] = [
        ...(group?.accounts ?? []).map((a) => ({
          id: a.id,
          label: accountChoiceLabel(a, group!.accounts),
          icon: a.id === group?.activeId ? <Check color={color.accentAction} size={14} strokeWidth={2.2} /> : undefined,
          hint: a.id === group?.activeId ? "当前" : undefined,
          onSelect: () => { if (a.id !== group?.activeId) onSelect(a.id); },
        })),
        ...(group?.accounts.length ? [{ id: "sep", separator: true as const }] : []),
        { id: "manage", label: "管理账号", onSelect: onManage },
      ];
      menu.open(at, items);
    };
    return (
      <>
        <Pressable
          ref={triggerRef}
          accessibilityRole="button"
          accessibilityLabel={`${platformLabels[platform]}操作账号：${current}，点按切换`}
          disabled={disabled}
          onPress={open}
          style={(state) => [styles.compactSwitcher, hovered(state) && styles.compactSwitcherHover, disabled && styles.locked, pointer]}
          testID="platform-switcher-compact"
        >
          <Text numberOfLines={1} style={styles.compactSwitcherPlatform}>{platformLabels[platform]}</Text>
          <View style={styles.compactSwitcherSep} />
          <Text numberOfLines={1} style={styles.compactSwitcherName}>{current}</Text>
          <ChevronDown color={color.textMuted} size={13} strokeWidth={2} />
        </Pressable>
        {menu.element}
      </>
    );
  }
  return <View style={style.switcher}><Text style={style.label}>{platformLabels[platform]} · 操作账号</Text>
    {group?.accounts.length && !disabled ? <Tabs options={group.accounts.map(a => ({ value: a.id, label: accountChoiceLabel(a, group.accounts) }))} value={group.activeId ?? ""} onChange={onSelect} />
      : <Text style={kit.muted}>{disabled ? "正在切换…" : group ? "未添加账号" : "正在读取账号"}</Text>}
    <SmallButton label="管理账号" onPress={onManage} /></View>;
}

/** 「账号与采集」那一页的账号部分：两套版式共用。选中的平台决定记录和采集控制显示哪一家的。 */
export interface SetupPlatforms {
  /** 采集器支持的平台，按这个顺序列 */
  available: readonly LoginPlatform[];
  selected: LoginPlatform;
  onSelect: (platform: LoginPlatform) => void;
  connection: ExploreConnection | null;
  directory: PlatformDirectory | null;
  error: string | null;
  onReload: () => void;
  /** 正在切换账号，先别动 */
  disabled: boolean;
  onActivate: (platform: WorkspacePlatform, id: string) => Promise<void>;
  onAddDouyin: () => Promise<void>;
  onDouyinSessionChange: () => Promise<void>;
  /** 正开着登录浮窗的平台；登录的总是那个平台正在用的账号 */
  loginTarget: LoginPlatform | null;
  onLogin: (platform: LoginPlatform | null) => void;
  /** B 站、快手、小黑盒的采集状态，键见 collectKey */
  collecting: Readonly<Record<string, CollectState>>;
  /** 手动采集，先问一声 */
  onCollect: (platform: CollectPlatform, full: boolean) => void;
  onStopCollect: (platform: CollectPlatform) => void;
  /** 刚登录好：接着采一次 */
  onLoggedIn: (platform: CollectPlatform, jobId?: string) => void;
  prefs: Readonly<Record<CollectPlatform, CollectPrefs>>;
  onChangePrefs: (platform: CollectPlatform, change: Partial<CollectPrefs>) => void;
}

/** 这个平台正在用的账号 */
export const activeAccount = (directory: PlatformDirectory | null | undefined, platform: LoginPlatform): PlatformAccount | null => {
  const group = directory?.[platform];
  return group?.accounts.find(account => account.id === group.activeId) ?? null;
};
const collectStateOf = (platforms: SetupPlatforms, platform: CollectPlatform): CollectState | undefined =>
  platforms.collecting[collectKey(platform, platforms.directory?.[platform]?.activeId)];

/** 本机已存的这个平台当前账号的记录；采集一停就重读。没选这类平台、还没读到时是 null */
function usePlatformRecords({ connection, directory }: SetupPlatforms, platform: CollectPlatform | null, busy: boolean) {
  const accountId = platform ? directory?.[platform]?.activeId ?? null : null;
  const key = connection && directory && platform ? [connection.baseUrl, platform, accountId].join("|") : null;
  const [result, setResult] = useState<Awaited<ReturnType<typeof readPlatformRecords>> & { key: string; error?: string } | null>(null);
  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    readPlatformRecords(connection!, platform!, accountId ?? "default", controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ key, ...value }); },
      cause => { if (!controller.signal.aborted) setResult({ key, records: { watch_history: [], liked_videos: [], favorite_videos: [] }, updatedAt: null, error: cause instanceof Error ? cause.message : "本机记录读取失败。" }); },
    );
    return () => controller.abort();
  }, [key, busy, connection]);
  return result?.key === key ? result : null;
}

/** 选中的不是抖音时，采集控制和记录那两块要显示什么；选的是抖音就是 null，照旧用抖音那一套 */
export function usePlatformCollect(platforms: SetupPlatforms) {
  const platform = platforms.selected === "douyin" ? null : platforms.selected;
  const state = platform ? collectStateOf(platforms, platform) : undefined;
  const busy = Boolean(state?.busy);
  const stored = usePlatformRecords(platforms, platform, busy);
  const cooldown = useCollectCooldown(state?.cooldown ?? stored?.cooldown);
  if (!platform) return null;
  const label = platformLabels[platform];
  const account = activeAccount(platforms.directory, platform);
  const loggedIn = Boolean(account?.loggedIn);
  const options = COLLECT_LISTS[platform];
  const { lists, auto } = platforms.prefs[platform];
  const names = options.map(option => option.label).join("、");
  return {
    platform, label, loggedIn, options, busy, stored,
    name: loggedIn ? accountLabel(account!) : "未登录",
    picked: lists,
    toggle: (id: string) => {
      // 按原来的顺序留着，至少留一类
      const next = options.map(option => option.id).filter(item => (item === id) !== lists.includes(item));
      if (next.length) platforms.onChangePrefs(platform, { lists: next });
    },
    counts: options.map(option => ({ label: option.label, value: stored?.records[option.record].length ?? 0 })),
    actions: platformReadActions({ busy, full: Boolean(state?.full), stopping: Boolean(state?.stopping), disabled: platforms.disabled || !platforms.connection || Boolean(loggedIn && cooldown && !busy) }),
    run: (command: ReadCommand) => {
      if (command === "stop-sync") platforms.onStopCollect(platform);
      else if (!loggedIn) platforms.onLogin(platform);
      else platforms.onCollect(platform, command === "start-full");
    },
    auto: { on: auto && loggedIn, disabled: !loggedIn, state: !loggedIn ? "未登录" : !auto ? "已暂停" : cooldown ? "冷却中" : "已开启", toggle: () => platforms.onChangePrefs(platform, { auto: !auto }) },
    failed: Boolean(state?.failed) && !busy,
    feedback: state?.feedback,
    hint: (loggedIn && !busy && cooldown?.message) || state?.note || stored?.error || (!loggedIn ? `${account?.lastSyncedAt ? "登录失效或已退出，重新登录后" : "登录后"}才能采集${names}，记录只存在这台电脑上。`
      : `${account!.lastSyncedAt ? `${formatDate(account!.lastSyncedAt)} 采集过` : "还没采集过"}。${platform === "kuaishou" ? "快手网页版没有观看历史，只能采集喜欢和收藏。" : `采集到的${names}会进内容库和专题。`}`),
  };
}

type Row = { platform: LoginPlatform; account: PlatformAccount | null; active: boolean };

const hovered = (state: unknown) => Boolean((state as { hovered?: boolean }).hovered);
const pointer = Platform.OS === "web" ? ({ cursor: "pointer" } as object) : null;

/** 自带标题行和滚动：放得下就有多高占多高，放不下在里面滚。extra 是标题右边多放的东西，compact 收紧行距 */
export function PlatformAccountList({ platforms, douyinStatus, extra, compact }: { platforms: SetupPlatforms; douyinStatus: CollectorStatus | null; extra?: React.ReactNode; compact?: boolean }) {
  const { available, connection, directory, disabled, selected } = platforms;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ key: string; note: string } | null>(null);
  const [removing, setRemoving] = useState<{ key: string; entryCount: number; topicCount: number } | null>(null);
  const menu = useContextMenu();
  if (!connection) return null;
  if (!directory) return platforms.error ? <ErrorLine text={platforms.error} onRetry={platforms.onReload} /> : <Loading label="正在读取账号" />;

  const locked = busy || disabled;
  const run = async (operation: () => Promise<unknown>) => {
    if (locked) return;
    setBusy(true); setError("");
    try { await operation(); platforms.onReload(); }
    catch (e) { setError(e instanceof Error ? e.message : "账号操作失败。"); }
    finally { setBusy(false); }
  };
  const rows: Row[] = available.flatMap((platform): Row[] => {
    const group = directory[platform];
    return group?.accounts.length ? group.accounts.map(account => ({ platform, account, active: account.id === group.activeId })) : [{ platform, account: null, active: true }];
  });
  const stateOf = ({ platform, account, active }: Row): { name: string; loggedIn: boolean; note: string; busy?: boolean } => {
    const loggedIn = Boolean(account?.loggedIn);
    const name = account ? accountLabel(account) : "未登录";
    // 同一个号添加了两次时两行长得一样，靠添加日期分清
    const added = account && findTwinAccount(directory[platform]!.accounts, account) ? formatAccountAddedDay(account.createdAt ?? null) : null;
    if (platform === "douyin") {
      const current = active ? douyinStatus : null;
      const state = douyinAccountLoginState(account, current);
      const nickname = state.loggedIn ? current?.account?.nickname : null;
      return { ...state, name: account?.note || nickname || name, note: added && !active ? `${added}添加 · ${state.note}` : state.note };
    }
    if (!active) return { name, loggedIn, note: [added && `${added}添加`, loggedIn ? "已登录" : "未登录"].filter(Boolean).join(" · ") };
    const collect = collectStateOf(platforms, platform);
    return { name: loggedIn ? name : account?.note || "未登录", loggedIn, busy: collect?.busy,
      note: collect?.busy ? collect.note || "正在采集…" : !loggedIn ? account?.lastSyncedAt ? "登录失效或已退出" : "扫码后才能采集" : account?.lastSyncedAt ? `${formatDate(account.lastSyncedAt)} 采集过` : "已登录，还没采集过" };
  };
  const twinNote = ({ platform, account }: Row) => {
    const accounts = directory[platform]?.accounts ?? [];
    const twin = account && findTwinAccount(accounts, account);
    if (!twin) return "";
    return accounts.indexOf(account) < accounts.indexOf(twin) ? "另一个账号登录的也是这个号，这是先添加的那个，之前读到的记录都在它这里。" : "另一个账号登录的也是这个号，这是后添加的那个。";
  };
  const activate = async (platform: LoginPlatform, account: PlatformAccount | null) => {
    if (platform !== "heybox" && account && account.id !== directory[platform].activeId) await platforms.onActivate(platform, account.id);
    platforms.onSelect(platform);
  };
  const login = ({ platform, account }: Row) => run(async () => { await activate(platform, account); platforms.onLogin(platform); });
  const logout = ({ platform, account, active }: Row) => run(async () => {
    if (platform === "heybox") {
      const { api } = await workspacePacks.heybox();
      await api.postHeybox(connection, "logout"); return;
    }
    await workspaceRequest(connection, accountPath(platform, account!.id) + "/logout", { method: "POST" });
    if (platform === "douyin" && active) await platforms.onDouyinSessionChange();
  });
  const add = (platform: WorkspacePlatform) => run(async () => {
    platforms.onSelect(platform);
    if (platform === "douyin") { await platforms.onAddDouyin(); return; }
    const { account } = await workspaceRequest<{ account: PlatformAccount }>(connection, accountPath(platform), { method: "POST" });
    await platforms.onActivate(platform, account.id);
    platforms.onLogin(platform);
  });
  const openMenu = (event: GestureResponderEvent, items: MenuEntry[]) => {
    const rect = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
    menu.open({ x: rect.left, y: rect.bottom + 4 }, items);
  };
  const icon = (Icon: typeof QrCode) => <Icon color={color.textSecondary} size={14} strokeWidth={2} />;
  const blocked = locked && "正在处理上一个操作";
  const rowMenu = (row: Row, key: string, loggedIn: boolean): MenuEntry[] => [
    ...(row.active ? [] : [{ id: "use", label: "切换到此账号", icon: icon(Repeat2), disabled: blocked, onSelect: () => void run(() => activate(row.platform, row.account)) }]),
    { id: "login", label: loggedIn ? "重新登录" : "登录", icon: icon(QrCode), disabled: blocked, onSelect: () => void login(row) },
    ...(row.account && row.platform !== "heybox" ? [{ id: "note", label: "编辑备注", icon: icon(Pencil), onSelect: () => { setRemoving(null); setEditing({ key, note: row.account!.note ?? "" }); } }] : []),
    ...(row.account && (loggedIn || row.account.loggedIn || row.account.uid) ? [{ id: "logout", label: "退出登录", icon: icon(LogOut), disabled: blocked, onSelect: () => void logout(row) }] : []),
    ...(row.account && row.platform !== "heybox" ? [
      { id: "sep", separator: true as const },
      { id: "remove", label: "删除本地资料", icon: icon(Trash2), danger: true, disabled: blocked, onSelect: () => void run(async () => {
        setEditing(null);
        setRemoving({ key, ...await workspaceRequest<{ entryCount: number; topicCount: number }>(connection, accountPath(row.platform as WorkspacePlatform, row.account!.id) + "/impact") });
      }) },
    ] : []),
  ];

  return <View style={styles.root} testID="platform-accounts">
    <View style={styles.head}>
      <Text numberOfLines={1} style={styles.title}>平台账号</Text>
      <Pressable accessibilityRole="button" aria-haspopup="menu" disabled={locked} testID="account-add" style={state => [styles.add, hovered(state) && styles.addHover, locked && styles.locked, pointer]}
        onPress={event => openMenu(event, workspacePlatforms.filter(platform => available.includes(platform)).map(platform => ({ id: platform, label: withPlatform("添加", platform, "账号"), onSelect: () => void add(platform) })))}>
        <UserRoundPlus color={color.accentAction} size={14} strokeWidth={1.75} /><Text style={styles.addText}>添加账号</Text>
      </Pressable>
      {extra}
    </View>
    <ScrollView style={styles.scroll}>
    {error ? <ErrorLine text={error} onRetry={() => { setError(""); platforms.onReload(); }} /> : null}
    <View accessibilityRole="radiogroup" accessibilityLabel="选择平台，采集控制跟着换">
      {rows.map(row => {
        const { platform, account, active } = row;
        const key = `${platform}-${account?.id ?? "none"}`;
        const state = stateOf(row);
        const on = active && platform === selected;
        return <View key={key}>
          <View style={[styles.row, compact && styles.rowCompact, on && styles.rowOn]}>
            <Pressable accessibilityRole="radio" accessibilityLabel={`${platformLabels[platform]}：${state.name}，${state.note}`} accessibilityState={{ checked: on }} aria-checked={on}
              onPress={() => platforms.onSelect(platform)} style={[styles.pick, pointer]} testID={`account-row-${key}`}>
              <View style={[styles.avatar, on && styles.tagOn, !active && styles.dim]}>
                {account?.avatar && state.loggedIn ? <Image accessibilityIgnoresInvertColors source={{ uri: account.avatar }} style={styles.avatarImage} /> : <UserRound color={color.textSecondary} size={15} strokeWidth={1.75} />}
              </View>
              <View style={styles.copy}>
                <View style={styles.titleRow}>
                  <Text style={[styles.tag, on && styles.tagOn]}>{platformLabels[platform]}</Text>
                  <Text numberOfLines={1} style={[styles.name, !active && styles.nameOff]}>{state.name}</Text>
                </View>
                <View style={styles.noteRow}>
                  {state.busy ? <ActivityIndicator color={color.textMuted} size={10} /> : <View style={[styles.dot, state.loggedIn && styles.dotOn]} />}
                  <Text numberOfLines={1} style={styles.note}>{state.note}</Text>
                </View>
              </View>
            </Pressable>
            {!active ? <RowButton disabled={locked} label="切换" onPress={() => void run(() => activate(platform, account))} testID={`account-use-${key}`} />
              : state.loggedIn ? null : <RowButton disabled={locked} label="登录" onPress={() => void login(row)} primary={on} testID={`account-login-${platform}`} />}
            <Pressable accessibilityLabel={`${platformLabels[platform]}「${state.name}」更多操作`} accessibilityRole="button" aria-haspopup="menu" onPress={event => openMenu(event, rowMenu(row, key, state.loggedIn))}
              style={pressState => [styles.more, hovered(pressState) && styles.moreHover, pointer, ease("background-color", 140)]} testID={`account-menu-${key}`}>
              <Ellipsis color={color.textSecondary} size={16} strokeWidth={2} />
            </Pressable>
          </View>
          {editing?.key === key ? <View style={styles.extra}>
            <View style={styles.noteField}><SearchField label="账号备注" value={editing.note} onChange={note => setEditing({ key, note })} /></View>
            <SmallButton label="保存" disabled={locked} onPress={() => void run(async () => {
              await workspaceRequest(connection, accountPath(platform as WorkspacePlatform, account!.id), { method: "PATCH", body: { note: editing.note.trim() } });
              setEditing(null);
            })} />
            <SmallButton label="取消" onPress={() => setEditing(null)} />
          </View> : null}
          {removing?.key === key ? <View style={styles.extra}>
            <Text style={[kit.body, styles.full]}>删除「{state.name}」的登录和本地资料？涉及 {removing.entryCount} 条内容、{removing.topicCount} 个专题，其他账号仍有来源的内容会保留。{twinNote(row)}</Text>
            <SmallButton label="取消" onPress={() => setRemoving(null)} />
            <SmallButton label="确认删除" disabled={locked} onPress={() => void run(async () => {
              await workspaceRequest(connection, accountPath(platform as WorkspacePlatform, account!.id), { method: "DELETE" });
              setRemoving(null);
              if (platform === "douyin" && active) await platforms.onDouyinSessionChange();
            })} />
          </View> : null}
        </View>;
      })}
    </View>
    </ScrollView>
    {menu.element}
  </View>;
}

function RowButton({ disabled, label, onPress, primary, testID }: { disabled: boolean; label: string; onPress: () => void; primary?: boolean; testID: string }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} testID={testID}
    style={state => [styles.button, primary && styles.buttonPrimary, hovered(state) && (primary ? styles.buttonPrimaryHover : styles.moreHover), disabled && styles.locked, pointer]}>
    <Text style={[styles.buttonText, primary && styles.buttonTextPrimary]}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  root: { flexShrink: 1, minHeight: 0 },
  head: { flexDirection: "row", alignItems: "center", gap: 14, marginBottom: 8 },
  title: { flex: 1, minWidth: 0, color: color.text, fontFamily: font.sans, fontSize: 15, lineHeight: 22, fontWeight: "500" },
  // 选中那行的底色比文字宽一圈：滚动区往两边各让出 8
  scroll: { flexGrow: 0, flexShrink: 1, minHeight: 0, marginHorizontal: -8 },
  rowCompact: { paddingVertical: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 7, paddingHorizontal: 8, borderRadius: 10 },
  rowOn: { backgroundColor: color.surfaceMuted },
  pick: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10 },
  avatar: { width: 32, height: 32, borderRadius: 16, flexShrink: 0, alignItems: "center", justifyContent: "center", backgroundColor: color.surfaceMuted, borderWidth: 1, borderColor: color.borderSoft, overflow: "hidden" },
  avatarImage: { width: 32, height: 32 },
  dim: { opacity: 0.55 },
  copy: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  tag: { flexShrink: 0, paddingHorizontal: 6, borderRadius: 4, backgroundColor: color.surfaceMuted, color: color.textSecondary, fontFamily: font.sans, fontSize: 11, lineHeight: 16, fontWeight: "500" },
  tagOn: { backgroundColor: color.surface },
  name: { flex: 1, minWidth: 0, color: color.text, fontFamily: font.sans, fontSize: 13, lineHeight: 20, fontWeight: "500" },
  nameOff: { color: color.textMuted },
  noteRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.frame, flexShrink: 0 },
  dotOn: { backgroundColor: color.green },
  note: { flex: 1, minWidth: 0, color: color.textMuted, fontFamily: font.sans, fontSize: 12, lineHeight: 18 },
  button: { flexShrink: 0, height: 28, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface, alignItems: "center", justifyContent: "center" },
  buttonPrimary: { backgroundColor: color.button, borderColor: color.button },
  buttonPrimaryHover: { backgroundColor: color.accentPressed, borderColor: color.accentPressed },
  buttonText: { color: color.text, fontFamily: font.sans, fontSize: 12, lineHeight: 16, fontWeight: "500" },
  buttonTextPrimary: { color: color.buttonText },
  more: { flexShrink: 0, width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  moreHover: { backgroundColor: color.accentSoft },
  extra: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 8 },
  noteField: { flex: 1, minWidth: 100 },
  full: { width: "100%" },
  add: { flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  addHover: { opacity: 0.7 },
  addText: { color: color.accentAction, fontFamily: font.sans, fontSize: 13, lineHeight: 20 },
  locked: { opacity: 0.4 },
  compactSwitcher: { height: 28, maxWidth: 220, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 10, paddingRight: 8, borderRadius: 14, backgroundColor: color.surfaceMuted },
  compactSwitcherHover: { backgroundColor: color.borderSoft },
  compactSwitcherPlatform: { color: color.textMuted, fontFamily: font.sans, fontSize: 12, fontWeight: "500" },
  compactSwitcherSep: { width: 1, height: 10, backgroundColor: color.frame },
  compactSwitcherName: { flexShrink: 1, color: color.text, fontFamily: font.sans, fontSize: 12, fontWeight: "500" },
});
