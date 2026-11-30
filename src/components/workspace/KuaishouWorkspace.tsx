import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { CirclePlay, Download, ExternalLink, UserRound, Video } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import {
  exportKuaishou,
  fetchKuaishouDownloadFile,
  formatKuaishouCount,
  formatKuaishouDuration,
  getKuaishouDownload,
  getKuaishouStatus,
  KUAISHOU_QUALITIES,
  kuaishouJobActive,
  logoutKuaishou,
  saveKuaishouItem,
  startKuaishouDownload,
  syncKuaishou,
  triggerFileBlobDownload,
  type KuaishouDownloadJob,
  type KuaishouQualityOption,
  type KuaishouRecordList,
  type KuaishouSnapshotItem,
  type KuaishouSnapshotSource,
  type KuaishouStatusResponse,
} from "../../services/kuaishou";
import { Empty, ErrorLine, kit, Loading, Segmented, SmallButton, Tabs } from "./CreatorKit";
import { KuaishouVideoDetail } from "./KuaishouVideoDetail";
import { PlatformQrLoginPanel } from "./PlatformQrLoginCard";
import { alpha, workspaceColors as color, workspaceRadii as radius } from "./workspaceTheme";
import { ws } from "./motion";

export type KuaishouWorkspaceProps = {
  connection: ExploreConnection | null;
  accountId: string;
  enabled: boolean;
  onOpenSettings: () => void;
  onAccountChanged?: () => void;
  onOpenAuthor?: (userId: string) => void;
};

type FilterKey = "all" | KuaishouSnapshotSource;

const LIST_LABELS: Record<KuaishouRecordList, string> = {
  likes: "喜欢",
  favorites: "收藏",
  history: "观看历史",
};

const SOURCE_LABELS: Record<KuaishouSnapshotSource, string> = {
  likes: "喜欢",
  favorites: "收藏",
  history: "观看历史",
  manual: "手动保存",
};

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

const when = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/** 与 B 站和抖音保持统一的页面布局、顶栏工具条、应用内扫码登录与记录列表风格。 */
export function KuaishouWorkspace({
  connection,
  accountId,
  enabled,
  onOpenSettings,
  onAccountChanged,
  onOpenAuthor,
}: KuaishouWorkspaceProps) {
  const [status, setStatus] = useState<KuaishouStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [loginModalOpen, setLoginModalOpen] = useState(false);

  const [selectedLists, setSelectedLists] = useState<KuaishouRecordList[]>(["likes", "favorites", "history"]);
  const [linkInput, setLinkInput] = useState("");
  const [downloadQuality, setDownloadQuality] = useState<KuaishouQualityOption>("auto");
  const [downloads, setDownloads] = useState<KuaishouDownloadJob[]>([]);

  const [filter, setFilter] = useState<FilterKey>("all");
  const [searchText, setSearchText] = useState("");
  const [selectedItem, setSelectedItem] = useState<KuaishouSnapshotItem | null>(null);
  const previousLogin = useRef<boolean | undefined>(undefined);

  const refreshStatus = useCallback(async (silent = false) => {
    if (!connection || !enabled) return;
    if (!silent) setLoading(true);
    setError("");
    try {
      const next = await getKuaishouStatus(connection, accountId);
      setStatus(next);
      setDownloads(next.downloads ?? []);
    } catch (err) {
      setError(messageOf(err, "快手账号状态读取失败。"));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [accountId, connection, enabled]);

  useEffect(() => {
    previousLogin.current = undefined;
    setSelectedItem(null);
    setNotice("");
    setLoginModalOpen(false);
    void refreshStatus(false);
  }, [refreshStatus]);

  useEffect(() => {
    if (!status) return;
    const loggedIn = status.loggedIn === true;
    if (previousLogin.current !== undefined && previousLogin.current !== loggedIn) onAccountChanged?.();
    previousLogin.current = loggedIn;
  }, [onAccountChanged, status]);

  const hasActiveDownload = downloads.some((job) => job.status === "queued" || job.status === "running");
  useEffect(() => {
    if (!connection || !hasActiveDownload) return undefined;
    const timer = setInterval(() => {
      void Promise.all(
        downloads
          .filter((job) => job.status === "queued" || job.status === "running")
          .map((job) => getKuaishouDownload(connection, accountId, job.id).then((res) => res.job).catch(() => job)),
      ).then((updated) => {
        const byId = new Map(updated.map((job) => [job.id, job]));
        setDownloads((current) => current.map((job) => byId.get(job.id) ?? job));
      });
    }, 900);
    return () => clearInterval(timer);
  }, [accountId, connection, downloads, hasActiveDownload]);

  const runAction = async (key: string, task: () => Promise<void>) => {
    if (busyAction) return;
    setBusyAction(key);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (err) {
      setError(messageOf(err, "操作失败，请重试。"));
    } finally {
      setBusyAction(null);
    }
  };

  const toggleList = (key: KuaishouRecordList) => {
    setSelectedLists((current) => {
      const next = current.includes(key) ? current.filter((item) => item !== key) : [...current, key];
      return next.length ? next : current;
    });
  };

  const handleLogout = () => runAction("logout", async () => {
    if (!connection) return;
    await logoutKuaishou(connection, accountId);
    setNotice("已退出当前快手账号。");
    await refreshStatus(true);
    onAccountChanged?.();
  });

  const handleSync = (exportFile: boolean) => runAction(exportFile ? "export" : "sync", async () => {
    if (!connection) return;
    const result = exportFile
      ? await exportKuaishou(connection, accountId, { lists: selectedLists })
      : await syncKuaishou(connection, accountId, { lists: selectedLists });
    const summary = Object.entries(result.lists)
      .map(([key, value]) => `${LIST_LABELS[key as KuaishouRecordList] ?? key} ${value.count} 条`)
      .join("、");
    const extra = result.file ? ` · 备份文件：${result.file}` : "";
    const warn = result.warnings.length ? `（提示：${result.warnings.join("；")}）` : "";
    setNotice(`同步完成：${summary || "0 条"}${extra}${warn}`);
    await refreshStatus(true);
    onAccountChanged?.();
  });

  const handleManualSave = () => runAction("save", async () => {
    if (!connection || !linkInput.trim()) return;
    const result = await saveKuaishouItem(connection, accountId, { url: linkInput.trim() });
    setLinkInput("");
    setNotice(`已保存到内容库：${result.item.title || result.item.photo_id}`);
    await refreshStatus(true);
    onAccountChanged?.();
  });

  const handleQuickDownload = () => runAction("download", async () => {
    if (!connection || !linkInput.trim()) return;
    const { job } = await startKuaishouDownload(connection, accountId, linkInput.trim(), downloadQuality);
    setDownloads((current) => [job, ...current.filter((item) => item.id !== job.id)]);
    setNotice("已加入无水印下载队列。");
  });

  const handleSaveFile = async (job: KuaishouDownloadJob) => {
    if (!connection) return;
    try {
      const { blob, fileName } = await fetchKuaishouDownloadFile(connection, accountId, job.id, job.file_name || "kuaishou-video.mp4");
      triggerFileBlobDownload(blob, fileName);
    } catch (err) {
      setError(messageOf(err, "保存下载文件失败。"));
    }
  };

  const items = status?.snapshot?.items ?? [];
  const counts = useMemo(() => ({
    all: items.length,
    likes: items.filter((item) => item.sources.includes("likes")).length,
    favorites: items.filter((item) => item.sources.includes("favorites")).length,
    history: items.filter((item) => item.sources.includes("history")).length,
    manual: items.filter((item) => item.sources.includes("manual")).length,
  }), [items]);

  const filteredItems = useMemo(() => {
    const keyword = searchText.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== "all" && !item.sources.includes(filter)) return false;
      if (!keyword) return true;
      return [item.title, item.author, item.photo_id, ...item.tags]
        .some((field) => field && field.toLowerCase().includes(keyword));
    });
  }, [filter, items, searchText]);

  if (!enabled) {
    return (
      <View style={styles.root}>
        <View style={styles.gate} {...ws("e-empty")}>
          <Video size={34} color={color.accent} />
          <Text style={styles.gateTitle}>当前采集器已关闭快手接入</Text>
        </View>
      </View>
    );
  }
  if (!connection) {
    return (
      <View style={styles.root}>
        <View style={styles.gate} {...ws("e-empty")}>
          <Video size={34} color={color.accent} />
          <Text style={styles.gateTitle}>连接采集器后使用快手</Text>
          <Text style={kit.body}>扫码登录拿到本地 Cookie 后即由本机直连读取，不经云端。</Text>
          <SmallButton label="前往连接" onPress={onOpenSettings} />
        </View>
      </View>
    );
  }
  if (selectedItem) {
    return (
      <KuaishouVideoDetail
        connection={connection}
        accountId={accountId}
        target={selectedItem.photo_id}
        initialVideo={selectedItem}
        onOpenAuthor={onOpenAuthor}
        onBack={() => setSelectedItem(null)}
      />
    );
  }

  const loggedIn = status?.loggedIn === true;
  const loginActive = kuaishouJobActive(status?.job);

  return (
    <ScrollView testID="kuaishou-workspace" style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={kit.between}>
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={styles.title}>快手</Text>
          <Text style={kit.muted}>喜欢、收藏和观看历史按账号独立保存，可加入跨平台内容库和专题。</Text>
        </View>
        <View style={kit.row}>
          {loggedIn && status?.avatar ? <Image source={{ uri: status.avatar }} style={styles.avatar} /> : null}
          {loggedIn ? <Text style={styles.account}>{status?.nickname || status?.uid || "快手账号"}</Text> : null}
          <SmallButton label="刷新" disabled={loading || Boolean(busyAction)} onPress={() => void refreshStatus(false)} />
        </View>
      </View>

      {loading && !status ? (
        <Loading label="正在读取快手状态" />
      ) : (
        <View style={styles.toolbar}>
          {loggedIn ? (
            <>
              <Text style={kit.muted}>
                {[
                  "已登录",
                  status?.snapshot?.fetchedAt ? `上次同步 ${when(status.snapshot.fetchedAt)}` : "尚未同步",
                  status?.hasCreatorSession ? "含创作者中心态" : null,
                ].filter(Boolean).join(" · ")}
              </Text>
              <View style={styles.scopeChips}>
                {(["likes", "favorites", "history"] as KuaishouRecordList[]).map((key) => {
                  const on = selectedLists.includes(key);
                  return (
                    <Pressable
                      key={key}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      onPress={() => toggleList(key)}
                      style={[styles.scopeChip, on && styles.scopeChipOn]}
                    >
                      <Text style={[styles.scopeChipText, on && styles.scopeChipTextOn]}>{LIST_LABELS[key]}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <SmallButton label={busyAction === "sync" ? "正在同步…" : "同步个人记录"} disabled={Boolean(busyAction)} onPress={() => void handleSync(false)} />
              <SmallButton label={busyAction === "export" ? "正在导出…" : "导出 JSON"} disabled={Boolean(busyAction)} onPress={() => void handleSync(true)} />
              <SmallButton label="重新扫码" disabled={Boolean(busyAction)} onPress={() => setLoginModalOpen(true)} />
              <SmallButton label="退出登录" disabled={Boolean(busyAction)} onPress={() => void handleLogout()} />
            </>
          ) : (
            <>
              <Text style={kit.muted}>{status?.snapshot?.items?.length ? "已退出登录 · 本地同步记录仍可查看" : "还没有登录快手"}</Text>
              <SmallButton label={loginActive ? "正在扫码登录…" : "扫码登录"} disabled={Boolean(busyAction)} onPress={() => setLoginModalOpen(true)} />
            </>
          )}
        </View>
      )}

      {!loggedIn && !loading && !loginModalOpen ? (
        <PlatformQrLoginPanel
          accountId={accountId}
          autoStart={false}
          connection={connection}
          loggedIn={false}
          onSuccess={() => {
            void refreshStatus(true);
            onAccountChanged?.();
          }}
          platform="kuaishou"
          variant="inline"
        />
      ) : null}

      {loginModalOpen ? (
        <PlatformQrLoginPanel
          accountId={accountId}
          accountName={status?.nickname ?? status?.uid ?? null}
          autoStart
          connection={connection}
          loggedIn={loggedIn}
          onClose={() => {
            setLoginModalOpen(false);
            void refreshStatus(true);
          }}
          onSuccess={() => {
            setLoginModalOpen(false);
            void refreshStatus(true);
            onAccountChanged?.();
          }}
          platform="kuaishou"
          variant="modal"
        />
      ) : null}

      {error ? <ErrorLine text={error} onRetry={() => void refreshStatus(false)} /> : null}
      {notice ? <View style={styles.notice}><Text style={kit.body}>{notice}</Text></View> : null}

      <View style={styles.saveBox}>
        <Text style={kit.subhead}>手动保存与无水印下载</Text>
        <View style={styles.saveRow}>
          <TextInput
            accessibilityLabel="快手作品链接或 ID"
            onChangeText={setLinkInput}
            onSubmitEditing={linkInput.trim() && loggedIn ? () => void handleManualSave() : undefined}
            placeholder="粘贴快手作品链接、v.kuaishou.com 短链或作品 ID"
            placeholderTextColor={color.textMuted}
            style={styles.input}
            value={linkInput}
          />
          <SmallButton
            disabled={!loggedIn || !linkInput.trim() || Boolean(busyAction)}
            label={busyAction === "save" ? "正在保存…" : "保存到内容库"}
            onPress={() => void handleManualSave()}
          />
          <Segmented
            small
            value={downloadQuality}
            options={KUAISHOU_QUALITIES.map((q) => ({ value: q.value, label: q.label }))}
            onChange={setDownloadQuality}
          />
          <SmallButton
            disabled={!loggedIn || !linkInput.trim() || Boolean(busyAction)}
            label={busyAction === "download" ? "正在启动…" : "无水印下载"}
            onPress={() => void handleQuickDownload()}
          />
        </View>
        {downloads.length ? (
          <View style={styles.downloadsBox}>
            {downloads.slice(0, 5).map((job) => (
              <View key={job.id} style={styles.downloadRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text numberOfLines={1} style={kit.strong}>{job.title || job.photo_id || job.url}</Text>
                  <Text style={kit.muted}>
                    {job.status === "complete"
                      ? `完成 · ${job.is_atlas ? "图文 ZIP" : job.selected_quality || job.quality}${job.saved_path ? " · 已存副本" : ""}`
                      : job.status === "failed"
                        ? `失败：${job.error || "下载出错"}`
                        : `下载中 ${job.progress}%`}
                  </Text>
                </View>
                {job.status === "complete" && Platform.OS === "web" ? (
                  <SmallButton label="保存文件" onPress={() => void handleSaveFile(job)}>
                    <Download size={14} color={color.text} />
                  </SmallButton>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </View>

      <Tabs<FilterKey>
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: `全部（${counts.all}）` },
          { value: "likes", label: `喜欢（${counts.likes}）` },
          { value: "favorites", label: `收藏（${counts.favorites}）` },
          { value: "history", label: `观看历史（${counts.history}）` },
          { value: "manual", label: `手动保存（${counts.manual}）` },
        ]}
      />

      {items.length ? (
        <TextInput
          accessibilityLabel="筛选已同步的快手作品"
          onChangeText={setSearchText}
          placeholder="按标题、作者、标签或作品 ID 筛选"
          placeholderTextColor={color.textMuted}
          style={styles.searchInput}
          value={searchText}
        />
      ) : null}

      {filteredItems.length ? (
        <View style={styles.list}>
          {filteredItems.map((item) => (
            <View key={item.photo_id} style={styles.rowWrap}>
              <Pressable
                accessibilityLabel={`查看快手视频：${item.title || item.photo_id}`}
                accessibilityRole="button"
                onPress={() => setSelectedItem(item)}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: color.surfaceMuted }, Platform.OS === "web" ? ({ cursor: "pointer" } as object) : null]}
              >
                {item.cover_url
                  ? <Image source={{ uri: item.cover_url }} style={styles.cover} resizeMode="cover" />
                  : <View style={[styles.cover, styles.coverFallback]}><CirclePlay size={20} color={color.textMuted} /></View>}
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={kit.body} numberOfLines={2}>{item.title || item.photo_id}</Text>
                  <Text style={kit.muted} numberOfLines={1}>
                    {[
                      item.author,
                      item.is_atlas ? `图文 ${item.images.length} 张` : formatKuaishouDuration(item.duration_ms),
                      `赞 ${formatKuaishouCount(item.like_count, item.like_count_text)}`,
                    ].filter(Boolean).join(" · ")}
                  </Text>
                </View>
                <View style={styles.rowEnd}>
                  {item.sources.map((src) => (
                    <Text key={src} style={styles.badge} numberOfLines={1}>{SOURCE_LABELS[src]}</Text>
                  ))}
                  {item.author_id && onOpenAuthor ? (
                    <SmallButton label="作者" onPress={() => onOpenAuthor(item.author_id!)}>
                      <UserRound size={13} color={color.text} />
                    </SmallButton>
                  ) : null}
                  <SmallButton label="原链接" onPress={() => void Linking.openURL(item.url).catch(() => undefined)}>
                    <ExternalLink size={13} color={color.text} />
                  </SmallButton>
                </View>
              </Pressable>
            </View>
          ))}
        </View>
      ) : (
        <Empty text={items.length ? "当前筛选下没有匹配的快手作品。" : `还没有快手记录${loggedIn ? "，可以先同步个人记录或粘贴链接保存。" : "，登录后可同步。"}`} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  content: { maxWidth: 1100, width: "100%", alignSelf: "center", padding: 28, gap: 18 },
  gate: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  gateTitle: { color: color.text, fontSize: 18, fontWeight: "700" },
  title: { color: color.text, fontSize: 24, fontWeight: "700" },
  avatar: { width: 28, height: 28, borderRadius: 14, backgroundColor: color.surfaceMuted },
  account: { color: color.text, fontWeight: "600" },
  toolbar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, padding: 12, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  scopeChips: { flexDirection: "row", alignItems: "center", gap: 6 },
  scopeChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, borderWidth: 1, borderColor: color.border, backgroundColor: color.canvas },
  scopeChipOn: { borderColor: color.accent, backgroundColor: alpha(color.accent, 0.12) },
  scopeChipText: { color: color.textMuted, fontSize: 12 },
  scopeChipTextOn: { color: color.text, fontWeight: "600" },
  notice: { padding: 12, borderRadius: radius.small, backgroundColor: alpha(color.cyan, 0.12), borderWidth: 1, borderColor: alpha(color.cyan, 0.3) },
  saveBox: { gap: 10, padding: 14, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  saveRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  input: { flex: 1, minWidth: 220, minHeight: 38, paddingHorizontal: 11, borderWidth: 1, borderColor: color.border, borderRadius: radius.small, color: color.text, backgroundColor: color.canvas },
  searchInput: { minHeight: 38, paddingHorizontal: 11, borderWidth: 1, borderColor: color.border, borderRadius: radius.small, color: color.text, backgroundColor: color.surface },
  downloadsBox: { gap: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: color.borderSoft },
  downloadRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 },
  list: { gap: 4 },
  rowWrap: { borderBottomWidth: 1, borderBottomColor: color.borderSoft },
  row: { minHeight: 74, flexDirection: "row", alignItems: "center", gap: 12, padding: 10, borderRadius: radius.small },
  cover: { width: 110, height: 62, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  coverFallback: { alignItems: "center", justifyContent: "center" },
  rowEnd: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, overflow: "hidden", color: color.accent, backgroundColor: alpha(color.accent, 0.1), fontSize: 12 },
});

/** 快手内容库：作品画廊和同步、保存、下载两页；还没同步过先看后一页。 */
export function KuaishouLibrary({ gallery, tools, synced }: { gallery: React.ReactNode; tools: React.ReactNode; synced: boolean }) {
  const [tab, setTab] = useState(synced ? "gallery" : "tools");
  return <View style={{ flex: 1, minHeight: 0 }}>
    <View style={{ paddingHorizontal: 24, paddingTop: 16 }}>
      <Tabs options={[{ label: "作品", value: "gallery" }, { label: "同步与保存", value: "tools" }]} value={tab} onChange={setTab} />
    </View>
    {tab === "gallery" ? gallery : tools}
  </View>;
}
