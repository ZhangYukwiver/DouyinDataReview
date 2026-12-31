import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Bookmark, Heart, History, Radio, Video, type LucideIcon } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import {
  BILIBILI_LIST_LABEL, bilibiliJobActive, cancelBilibiliJob, filterBilibiliItems,
  getBilibiliStatus, saveBilibiliItem, startBilibiliSync,
  type BilibiliFolder, type BilibiliItem, type BilibiliStatus,
} from "../../services/bilibili";
import { BilibiliLivePlayer, BilibiliOnlineRecords } from "./BilibiliDiscovery";
import { BilibiliVideoDetail } from "./BilibiliVideoDetail";
import { Empty, ErrorLine, kit, SmallButton, Tabs } from "./CreatorKit";
import { workspaceColors as color, workspaceRadii as radius } from "./workspaceTheme";
import { ws } from "./motion";
import { GalleryWithDetail, LibraryMediaGallery, type GalleryItem } from "./LibraryMediaGallery";
import { LibraryLayoutSwitch, type LibraryLayout } from "./LibraryMediaTile";
import { GallerySearch, GalleryTabs, LoginGate } from "./ContentWorkspaceControls";
import { useCollectCooldown } from "./useCollectCooldown";

type Props = { connection: ExploreConnection | null; accountId?: string; onOpenSettings: () => void; enabled?: boolean;
  onAccountChanged?: () => void; /** 登录、换号、退出都在「账号与采集」 */ onAccounts: (login: boolean) => void; onOpenAuthor?: (mid: string) => void };
type Tab = "favorites" | "history" | "likes" | "live";
const tabs: Array<{ label: string; value: Tab; icon: LucideIcon }> = [
  { label: "观看历史", value: "history", icon: History }, { label: "直播", value: "live", icon: Radio }, { label: "喜欢", value: "likes", icon: Heart }, { label: "收藏夹", value: "favorites", icon: Bookmark },
];

const message = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;
const when = (iso?: string | null) => iso ? new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/** 入口随当前采集器支持的平台而显示。与快手共享同一套页面骨架。 */
export function BilibiliWorkspace({ connection: given, accountId = "default", onOpenSettings, enabled = false, onAccountChanged, onAccounts, onOpenAuthor }: Props) {
  const baseUrl = given?.baseUrl;
  const token = given?.token;
  const connection = useMemo(() => baseUrl && token ? { baseUrl, token } : null, [baseUrl, token]);
  const [status, setStatus] = useState<BilibiliStatus | null>(null);
  const cooldown = useCollectCooldown(status?.cooldown);
  const [tab, setTab] = useState<Tab>("history");
  const [historyView, setHistoryView] = useState<"local" | "online">("online");
  const [onlineRevision, setOnlineRevision] = useState(0);
  const [liveView, setLiveView] = useState<"following" | "liveHistory">("following");
  const [layout, setLayout] = useState<LibraryLayout>("grid");
  const [showTools, setShowTools] = useState(false);
  const [query, setQuery] = useState("");
  const [folderId, setFolderId] = useState("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [room, setRoom] = useState<string | null>(null);
  const [bvid, setBvid] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const viewGeneration = useRef(0);
  const previousLogin = useRef<boolean | undefined>(undefined);

  const reload = (expectedGeneration = viewGeneration.current) => {
    if (!connection) return Promise.resolve();
    const controller = new AbortController();
    return getBilibiliStatus(connection, accountId, controller.signal).then(value => {
      if (expectedGeneration === viewGeneration.current) {
        setStatus(value);
        if (value.cooldown) setHistoryView("local");
        setError("");
      }
      return value;
    }, cause => {
      if (expectedGeneration === viewGeneration.current && !controller.signal.aborted) setError(message(cause, "读取 B 站状态失败。"));
      throw cause;
    }).finally(() => controller.abort());
  };
  useEffect(() => {
    const generation = ++viewGeneration.current;
    previousLogin.current = undefined;
    setStatus(null); setSelected(null); setRoom(null); setFolderId("all"); setError("");
    if (connection) void reload(generation).catch(() => undefined);
    return () => { viewGeneration.current += 1; };
  }, [connection, accountId]);
  useEffect(() => {
    if (!connection || !bilibiliJobActive(status?.job)) return undefined;
    const timer = setInterval(() => { void reload(viewGeneration.current).catch(() => undefined); }, 1200);
    return () => clearInterval(timer);
  }, [connection, accountId, status?.job?.id, status?.job?.state]);
  useEffect(() => {
    if (!status) return;
    const loggedIn = status.account?.isLogin === true;
    if (previousLogin.current !== undefined && previousLogin.current !== loggedIn) onAccountChanged?.();
    previousLogin.current = loggedIn;
  }, [status]);

  if (!enabled) return <View style={styles.root}><View style={styles.gate} {...ws("e-empty")}>
    <Video size={34} color={color.accent} /><Text style={styles.gateTitle}>当前采集器已关闭 B 站接入</Text>
  </View></View>;
  if (!connection) return <View style={styles.root}><View style={styles.gate} {...ws("e-empty")}>
    <Video size={34} color={color.accent} /><Text style={styles.gateTitle}>连接采集器后使用 B 站</Text>
    <Text style={kit.body}>登录和读取都通过本机独立浏览器会话完成。</Text><SmallButton label="前往连接" onPress={onOpenSettings} />
  </View></View>;

  const account = status?.account?.isLogin ? status.account : null;
  const folders = status?.snapshot?.folders ?? [];
  const folderNames = new Map(folders.map(folder => [folder.id, folder.title]));
  const tabItems = filterBilibiliItems(status?.snapshot?.items ?? [], "", tab === "favorites" ? "favorites" : "history");
  const items = tabItems.filter(item => tab !== "favorites" || folderId === "all" || item.folderIds.includes(folderId));
  const matching = filterBilibiliItems(items, query);
  const active = bilibiliJobActive(status?.job);
  const syncActive = active && status?.job?.type === "sync";
  // 最近一次同步没成功（也可能是后台自动读取的那次），重试照那次的范围和方式再读一遍
  const failedSync = status?.job?.type === "sync" && status.job.state === "failed" ? status.job : null;

  const run = (operation?: () => Promise<unknown>) => {
    const generation = viewGeneration.current;
    setBusy(true); setError("");
    void (operation?.() ?? Promise.resolve()).then(() => reload(generation).then(() => undefined).catch(() => undefined), cause => {
      if (generation === viewGeneration.current) setError(message(cause, "B 站操作失败，请重试。"));
    }).finally(() => { if (generation === viewGeneration.current) setBusy(false); });
  };
  const save = () => {
    const value = bvid.trim();
    if (!value) return;
    run(async () => {
      await saveBilibiliItem(connection, accountId, { bvid: value, url: value });
      setBvid(current => current.trim() === value ? "" : current);
    });
  };

  const session = { connection, accountId };
  let detail = null;
  if (selected) detail = <BilibiliVideoDetail key={selected} {...session} bvid={selected} onBack={() => setSelected(null)} onOpenAuthor={onOpenAuthor} />;
  else if (room) detail = <View style={styles.root}>
    <View style={styles.back}><SmallButton label="返回记录" onPress={() => setRoom(null)} /></View>
    <BilibiliLivePlayer session={session} roomId={room} />
  </View>;

  const cachedHistory = tab === "history" && historyView === "online" && Boolean(status && !account && tabItems.length);
  const online = tab === "likes" ? "likes" : tab === "live" ? liveView : tab === "history" && historyView === "online" && !cachedHistory && !cooldown ? "history" : null;

  const header = <>
    <GalleryTabs options={tabs} value={tab} onChange={value => { setTab(value); setQuery(""); }} />
    {tab === "history" && (cooldown ? <Text style={kit.muted}>采集暂停期间显示本地记录。</Text>
      : <Tabs value={historyView} options={[{ value: "online", label: "在线历史" }, { value: "local", label: "本地记录" }]} onChange={setHistoryView} />)}
    {cachedHistory && <Text style={kit.muted}>当前未登录 B 站，显示已同步的观看历史。</Text>}
    {tab === "live" ? <Tabs value={liveView} options={[{ value: "following", label: "关注开播" }, { value: "liveHistory", label: "直播历史" }]} onChange={setLiveView} /> : null}
    {folders.length > 0 && tab === "favorites" ? <Tabs value={folderId} options={[{ value: "all", label: `全部收藏（${tabItems.length}）` }, ...folders.map((folder: BilibiliFolder) => ({ value: folder.id, label: `${folder.title}（${folder.mediaCount}）` }))]} onChange={setFolderId} /> : null}
    <View style={kit.between}>
      <View style={kit.row}><Text style={kit.subhead}>{online ? tabs.find(option => option.value === tab)?.label : "全部"}</Text>
        {!online && <Text style={kit.muted}>{matching.length.toLocaleString("zh-CN")} 条</Text>}
        {account ? <Text style={kit.muted}>{account.uname}</Text> : null}
      </View>
      <View style={[kit.row, { maxWidth: "100%" }]}>
        {!online && <GallerySearch label="搜索 B 站内容" placeholder="搜索标题、作者或 BVID" value={query} onChange={setQuery} />}
        <SmallButton label="刷新" disabled={busy || active} onPress={() => { setOnlineRevision(value => value + 1); run(); }} />
        <SmallButton label="同步与保存" done={showTools} onPress={() => setShowTools(!showTools)} />
        <LibraryLayoutSwitch layout={layout} onChange={setLayout} />
      </View>
    </View>
    {showTools && <>
    <View style={styles.toolbar}>
      {account ? (
        <>
          <Text style={kit.muted}>已登录 · {status?.snapshot?.fetchedAt ? `上次同步 ${when(status.snapshot.fetchedAt)}` : "尚未同步"}</Text>
          <SmallButton label={syncActive ? "正在同步…" : "同步收藏和历史"} disabled={busy || active || Boolean(cooldown)} onPress={() => run(() => startBilibiliSync(connection, accountId))} />
          <SmallButton label="管理账号" onPress={() => onAccounts(false)} />
        </>
      ) : (
        <>
          <Text style={kit.muted}>{status?.snapshot ? "已退出登录 · 本地收藏和历史仍可查看" : "还没有登录 B 站"}</Text>
          <SmallButton label="去登录" onPress={() => onAccounts(true)} />
        </>
      )}
      {syncActive ? <SmallButton label="取消" onPress={() => run(() => cancelBilibiliJob(connection, accountId, status!.job!.id))} /> : null}
    </View>
    <View style={styles.saveBox}>
      <Text style={kit.subhead}>手动保存视频</Text>
      <View style={styles.saveRow}>
        <TextInput value={bvid} onChangeText={setBvid} onSubmitEditing={save} placeholder="粘贴 BVID 或视频链接" placeholderTextColor={color.textMuted} style={styles.input} accessibilityLabel="BVID" />
        <SmallButton label="保存到内容库" disabled={!bvid.trim() || busy} onPress={save} />
      </View>
    </View>
    </>}
    {status?.job?.type === "sync" && (active || status.job.state === "done") ? <Text style={kit.muted} accessibilityLiveRegion="polite">{status.job.message}</Text> : null}
    {error ? <ErrorLine text={error} onRetry={() => void reload().catch(() => undefined)} />
      : cooldown ? <Text style={kit.muted} accessibilityLiveRegion="polite">{cooldown.message}</Text>
      : failedSync ? <ErrorLine feedback={{ operation: "sync", platform: "bilibili", code: failedSync.error, mode: failedSync.full ? "full" : "incremental" }} text={failedSync.error === "bilibili_rate_limited" && status?.cooldown !== undefined ? "上次同步被 B 站限制，现在可以继续读取。" : `同步失败：${failedSync.message}`} onRetry={() => {
        if (!account) onAccounts(true);
        else if (!busy) run(() => startBilibiliSync(connection, accountId, failedSync.lists, failedSync.full));
      }} /> : null}
  </>;
  const empty = online ? "登录 B 站后可读取在线记录。" : query.trim() ? "没有匹配的 B 站内容。"
    : `还没有${BILIBILI_LIST_LABEL[tab === "favorites" ? "favorites" : "history"]}记录${account ? "，可以先同步。" : "，登录后可同步。"}`;
  return <GalleryWithDetail detail={detail}>{online && account
    ? <BilibiliOnlineRecords session={session} kind={online} layout={layout}
        header={header} revision={onlineRevision} onVideo={setSelected} onRoom={setRoom} />
    : <LibraryMediaGallery testID="bilibili-workspace" header={header} layout={layout} onSelect={setSelected}
    resetKey={JSON.stringify([accountId, tab, historyView, folderId, query])}
    items={online ? [] : matching.map(item => biliCard(item, folderNames, tab))}
    empty={!status ? undefined : account ? <Empty text={empty} /> : online ? <LoginGate platform="bilibili" onLogin={() => onAccounts(true)} /> : <Empty text={empty} />} />}</GalleryWithDetail>;
}

function biliCard(item: BilibiliItem, folderNames: Map<string, string>, tab: Tab): GalleryItem {
  return {
    id: item.bvid, title: item.title, url: item.url, author: item.author, coverUrl: item.cover, mediaType: "video",
    occurredAt: tab === "history" ? item.watchedAt : item.favoritedAt ?? null,
    durationSeconds: item.durationSeconds, stats: item.stats,
    watchProgress: item.progress != null && item.durationSeconds ? { percent: item.progress * 100 / item.durationSeconds } : null,
    accessibilityLabel: "查看 B 站视频：" + item.title,
    info: [item.sources.includes("favorite") && "收藏", item.sources.includes("history") && "看过", ...item.folderIds.map(id => folderNames.get(id))].filter(Boolean).join(" · "),
  };
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  gate: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  gateTitle: { color: color.text, fontSize: 18, fontWeight: "700" },
  toolbar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, padding: 12, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  saveBox: { gap: 10, padding: 14, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  saveRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  input: { flex: 1, minWidth: 220, minHeight: 38, paddingHorizontal: 11, borderWidth: 1, borderColor: color.border, borderRadius: radius.small, color: color.text, backgroundColor: color.canvas },
  back: { alignItems: "flex-start", paddingHorizontal: 20, paddingTop: 12 },
});
