import React, { useEffect, useMemo, useRef, useState } from "react";
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { FileText } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import { getHeyboxJob, getHeyboxStatus, heyboxJobActive, postHeybox, qrDataUrl, searchHeybox, type HeyboxItem, type HeyboxStatus } from "../../services/heybox";
import { ConnectLibrary, SearchField } from "./ContentWorkspaceControls";
import { Empty, ErrorLine, kit, Loading, SmallButton, Tabs } from "./CreatorKit";
import { workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";
import { ws } from "./motion";

type Tab = "history" | "favorites";
const STEP = 60;
const message = (error: unknown) => error instanceof Error && error.message ? error.message : "小黑盒操作失败，请重试。";
const when = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

export function HeyboxWorkspace({ connection: given, onOpenSettings, onOpen }: {
  connection: ExploreConnection | null; onOpenSettings: () => void; onOpen: (url: string) => Promise<void>;
}) {
  const baseUrl = given?.baseUrl;
  const token = given?.token;
  const connection = useMemo(() => baseUrl && token ? { baseUrl, token } : null, [baseUrl, token]);
  const [status, setStatus] = useState<HeyboxStatus | null>(null);
  const [tab, setTab] = useState<Tab>("history");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(STEP);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);

  const reload = async () => {
    if (!connection) return;
    const own = generation.current;
    try {
      const value = await getHeyboxStatus(connection);
      if (own === generation.current) { setStatus(value); setError(""); }
    } catch (cause) { if (own === generation.current) setError(message(cause)); }
  };
  useEffect(() => {
    generation.current += 1;
    setStatus(null); setError(""); setBusy(false);
    void reload();
    return () => { generation.current += 1; };
  }, [connection]);

  // 任务进行中只问进度；结束了再取整份记录
  const job = status?.job ?? null;
  const active = heyboxJobActive(job);
  useEffect(() => {
    if (!connection || !active) return undefined;
    const controller = new AbortController();
    const own = generation.current;
    const timer = setInterval(() => {
      getHeyboxJob(connection, controller.signal).then(reply => {
        if (controller.signal.aborted || own !== generation.current) return;
        if (heyboxJobActive(reply.job)) setStatus(current => current && { ...current, job: reply.job });
        else void reload();
      }, () => undefined);
    }, 1500);
    return () => { clearInterval(timer); controller.abort(); };
  }, [connection, active, job?.id]);

  const qrSource = useMemo(() => job?.qr ? { uri: qrDataUrl(job.qr) } : null, [job?.qr]);
  const items = useMemo(() => searchHeybox(status?.snapshot?.[tab] ?? [], query), [status?.snapshot, tab, query]);
  useEffect(() => setShown(STEP), [tab, query]);

  if (!connection) return <ConnectLibrary onConnect={onOpenSettings} />;
  const act = async (action: "login" | "sync" | "cancel" | "logout") => {
    const own = generation.current;
    setBusy(true); setError("");
    try { await postHeybox(connection, action); await reload(); }
    catch (cause) { if (own === generation.current) setError(message(cause)); }
    finally { if (own === generation.current) setBusy(false); }
  };
  const { account, snapshot } = status ?? {};
  const total = snapshot?.[tab].length ?? 0;

  return <ScrollView testID="heybox-workspace" style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <View style={{ gap: 5 }}>
      <Text accessibilityRole="header" style={styles.title}>小黑盒</Text>
      <Text style={kit.muted}>扫码登录后读取浏览历史和收藏，数据只存在这台电脑上，也会并进「全部」和专题。</Text>
    </View>
    <View {...ws("e-box")} style={styles.toolbar}>
      {job?.state === "login" && qrSource ? <View style={styles.qrBox} testID="heybox-login-qr">
        <Image source={qrSource} style={styles.qr} accessibilityLabel="小黑盒登录二维码" />
        <Text style={kit.body} accessibilityLiveRegion="polite">{job.message}</Text>
      </View> : active ? <Loading label={job?.message} /> : account ? <>
        <Text style={styles.account} numberOfLines={1}>{account.name ?? `用户 ${account.id}`}</Text>
        <Text style={kit.muted}>{snapshot?.fetchedAt ? `${when(snapshot.fetchedAt)} 读取` : "还没读取"}</Text>
        <SmallButton label="读取历史和收藏" disabled={busy} onPress={() => void act("sync")} />
        <SmallButton label="换号扫码" disabled={busy} onPress={() => void act("login")} />
        <SmallButton label="退出登录" disabled={busy} onPress={() => void act("logout")} />
      </> : <>
        <Text style={kit.muted}>{!status ? "正在读取…" : snapshot ? `已退出登录，下面是${snapshot.account.name ? `「${snapshot.account.name}」` : "上次"}读到的记录` : "还没登录小黑盒"}</Text>
        <SmallButton label="扫码登录" disabled={busy || !status} onPress={() => void act("login")} />
      </>}
      {active ? <SmallButton label="取消" disabled={busy} onPress={() => void act("cancel")} /> : null}
    </View>
    {job?.state === "done" ? <Text style={kit.muted} accessibilityLiveRegion="polite">{job.message}</Text> : null}
    {error || job?.state === "failed" ? <ErrorLine text={error || job!.message} onRetry={error ? () => void reload() : () => void act(account ? "sync" : "login")} /> : null}
    {snapshot ? <>
      <Tabs<Tab> value={tab} onChange={setTab} options={[{ value: "history", label: `浏览历史（${snapshot.history.length}）` }, { value: "favorites", label: `收藏（${snapshot.favorites.length}）` }]} />
      <SearchField label="搜索小黑盒记录" placeholder={tab === "history" ? "搜索帖子标题" : "搜索标题、作者、话题或简介"} value={query} onChange={setQuery} />
      {items.length ? <View style={{ gap: 4 }}>
        {items.slice(0, shown).map(item => <Row key={item.contentId} item={item} onPress={() => void onOpen(item.url)} />)}
        {items.length > shown ? <View style={[kit.row, { paddingTop: 8 }]}><SmallButton label={`再显示 ${Math.min(STEP, items.length - shown)} 条`} onPress={() => setShown(value => value + STEP)} /></View> : null}
      </View> : <Empty text={total ? "没有搜到。" : tab === "history" ? "还没有浏览历史。" : "还没有收藏。"} />}
    </> : null}
  </ScrollView>;
}

function Row({ item, onPress }: { item: HeyboxItem; onPress: () => void }) {
  const note = [item.author, ...item.topics.slice(0, 2), item.occurredAt ? `${when(item.occurredAt)} 看过` : item.publishedAt ? `${when(item.publishedAt)} 发布` : "", item.deleted ? "原帖已删除" : ""].filter(Boolean).join(" · ");
  return <Pressable accessibilityRole="link" accessibilityLabel={`打开小黑盒帖子：${item.title || item.contentId}`} onPress={onPress}
    style={({ pressed }) => [styles.row, pressed && { backgroundColor: color.surfaceMuted }, Platform.OS === "web" ? ({ cursor: "pointer" } as object) : null]}>
    {item.coverUrl ? <Image source={{ uri: item.coverUrl }} style={styles.cover} /> : <View style={[styles.cover, styles.coverFallback]}><FileText size={20} color={color.textMuted} /></View>}
    <View style={{ flex: 1, gap: 4 }}>
      <Text style={styles.rowTitle} numberOfLines={2}>{item.title || item.body || `帖子 ${item.contentId}`}</Text>
      <Text style={kit.muted} numberOfLines={1}>{note}</Text>
    </View>
  </Pressable>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  content: { maxWidth: 1100, width: "100%", alignSelf: "center", padding: 28, paddingBottom: 84, gap: 18 },
  title: { color: color.text, fontFamily: font.body, fontSize: 28, fontWeight: "800" },
  toolbar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, padding: 12, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  account: { color: color.text, fontFamily: font.body, fontWeight: "700", maxWidth: 220 },
  qrBox: { alignItems: "center", gap: 10, padding: 8 },
  qr: { width: 188, height: 188, borderRadius: radius.small, backgroundColor: "#fff" },
  row: { minHeight: 74, flexDirection: "row", alignItems: "center", gap: 12, padding: 10, borderRadius: radius.small },
  rowTitle: { color: color.text, fontFamily: font.body, fontSize: 14, lineHeight: 21, fontWeight: "600" },
  cover: { width: 96, height: 62, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  coverFallback: { alignItems: "center", justifyContent: "center" },
});
