import React, { useEffect, useRef, useState } from "react";
import { FlatList, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { Bookmark, BookmarkPlus, ChevronRight, Heart, History } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import { assistantConfigReady, isLocalAiRuntime, loadAssistantConfig } from "../../services/assistant";
import { accountChoiceLabel, accountLabel, libraryPlatforms, loadLibraryFilter, platformLabels, saveLibraryFilter, signalLabels, workspaceRequest,
  type LibraryAnswer, type LibraryFilter, type LibraryItem, type LibrarySignal, type LibraryTopic, type PlatformDirectory } from "../../services/contentWorkspace";
import { GalleryWithDetail, LibraryMediaGallery, type GalleryItem } from "./LibraryMediaGallery";
import { formatShortDate, LibraryLayoutSwitch, type LibraryLayout } from "./LibraryMediaTile";
import { Empty, ErrorLine, kit, Loading, Panel, SmallButton, Tabs } from "./CreatorKit";
import { ConnectLibrary, GallerySearch, GalleryTabs, contentStyles as style, SearchField, useWorkspaceRead } from "./ContentWorkspaceControls";
import { workspaceColors as color } from "./workspaceTheme";

import { useGalleryPages } from "./useGalleryPages";
import type { BilibiliRecordsCursor } from "./BilibiliDiscovery";
import { RecordVideoPlayer, type RecordVideoLoader } from "./RecordVideoPlayer";
import { historySource, watchTimeline, type TimelineCard } from "./watchTimeline";

type Page = "catalog" | "topics" | "knowledge";
type Props = { page: Page; connection: ExploreConnection | null; accounts?: PlatformDirectory; onConnect: () => void;
  platform?: "kuaishou";
  biliPack?: typeof import("../../platforms/bilibiliPack");
  ksPack?: typeof import("../../platforms/kuaishouPack");
  onLoadVideo: RecordVideoLoader;
  onOpen: (url: string) => Promise<void>; onAiSettings: () => void; biliEnabled: boolean; kuaishouEnabled?: boolean; heyboxEnabled: boolean; revision: number; askRequest: number };
const api = "/v1/library";
const pageSize = 40;
const allSignals = [
  { value: "watched", label: "观看历史", icon: History },
  { value: "liked", label: signalLabels.liked, icon: Heart }, { value: "favorited", label: signalLabels.favorited, icon: Bookmark },
  { value: "saved", label: signalLabels.saved, icon: BookmarkPlus },
];

export function CatalogWorkspace({ page, connection, accounts, onConnect, onOpen, onLoadVideo, onAiSettings, biliPack, ksPack, biliEnabled, kuaishouEnabled, heyboxEnabled, revision, askRequest, platform }: Props) {
  const [layout, setLayout] = useState<LibraryLayout>("grid");
  const [filter, setFilter] = useState<LibraryFilter>(loadLibraryFilter);
  const [catalogSignal, setSignal] = useState("watched");
  const signal = page === "catalog" ? catalogSignal : "";
  const [onlineVideo, setOnlineVideo] = useState<TimelineCard["onlineVideo"]>();
  const [onlineWarning, setOnlineWarning] = useState<{ scope: string; message: string }>();
  const timeline = useRef<{ abort: AbortSignal; read: ReturnType<typeof watchTimeline> } | null>(null);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [topicId, setTopic] = useState("");
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [nonce, refresh] = useState(0);
  const [offset, setOffset] = useState(0);
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(page === "knowledge");
  const scroll = useRef<ScrollView>(null);
  const galleryRef = useRef<FlatList<GalleryItem>>(null);
  const previousRequest = useRef(askRequest);
  useEffect(() => {
    if (previousRequest.current === askRequest) return;
    previousRequest.current = askRequest;
    if (page === "topics" && !topicId) { setActionError("先选择一个专题，再向其中的资料提问。"); return; }
    setAsking(true);
    const frame = requestAnimationFrame(() => (scroll.current ?? galleryRef.current)?.scrollToEnd({ animated: true }));
    return () => cancelAnimationFrame(frame);
  }, [askRequest, page, topicId]);
  const topics = useWorkspaceRead<{ topics: LibraryTopic[] }>(connection, api + "/topics", nonce + revision);
  const chosenTopic = topics?.value?.topics.find(t => t.id === topicId);
  const platformOptions = libraryPlatforms.filter(p => p === "douyin" || (p === "bilibili" ? biliEnabled : p === "kuaishou" ? kuaishouEnabled : heyboxEnabled));
  // 内容库的平台在工作台页顶切换，这一页展示全部资料。
  const libraryFilter: LibraryFilter = page === "knowledge" && filter.platform && platformOptions.includes(filter.platform)
    ? filter : { platform: "", accountId: "" };
  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
  if (libraryFilter.platform) params.set("platform", libraryFilter.platform);
  if (libraryFilter.accountId) params.set("accountId", libraryFilter.accountId);
  if (topicId) params.set("topicId", topicId);
  if (signal) params.set("signal", signal);
  if (query) params.set("query", query);
  const index = useWorkspaceRead<{ items: LibraryItem[]; total: number }>(connection,
    page === "catalog" || selected || (page === "topics" && !topicId) ? null : api + "?" + params, nonce + revision);
  const onlineAccounts = !platform && biliPack && signal === "watched" ? accounts?.bilibili.accounts.filter(a => a.loggedIn) ?? [] : [];
  const galleryScope = page === "catalog" && connection
    ? JSON.stringify([connection.baseUrl, connection.token, platform, accounts?.douyin.activeId, onlineAccounts.map(a => [a.id, a.uid]), signal, query, nonce, revision]) : null;
  const catalog = useGalleryPages<TimelineCard, number>(galleryScope, 0, async (start, abort) => {
    const readLocal = async (offset: number) => {
      const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset), signal });
      if (platform) params.set("platform", platform);
      if (query) params.set("query", query);
      const result = await workspaceRequest<{ items: LibraryItem[]; total: number }>(connection!, api + "?" + params, { signal: abort });
      const end = offset + result.items.length;
      return { items: result.items.map(entry => catalogCard(entry, accounts?.douyin.activeId, signal === "watched")),
        total: result.total, next: result.items.length && end < result.total ? end : null };
    };
    if (!onlineAccounts.length || !biliPack) return readLocal(start);
    if (timeline.current?.abort !== abort) {
      const keyword = query.normalize("NFKC").toLowerCase();
      const sources = onlineAccounts.map(account => historySource<BilibiliRecordsCursor>({}, async cursor => {
        try {
          const page = await biliPack.readBilibiliRecordsPage({ connection: connection!, accountId: account.id }, "history", cursor, abort);
          return { next: page.next, items: page.items.map(card => ({
            ...card, onlineVideo: { accountId: account.id, bvid: card.id }, id: "online:" + account.id + ":" + card.id,
            occurrenceKey: JSON.stringify(["bilibili:" + card.id, card.occurredAt]), info: "B 站 · 看过",
            matchesSearch: !keyword || [card.title, card.author].some(value => value?.normalize("NFKC").toLowerCase().includes(keyword)),
          })) };
        } catch (error) {
          if (abort.aborted || cursor.max || cursor.viewAt) throw error;
          setOnlineWarning({ scope: galleryScope!, message: accountLabel(account) + " 的 B 站在线历史暂时无法读取，已显示可用记录。" });
          return { items: [], next: null };
        }
      }));
      timeline.current = { abort, read: watchTimeline([historySource(0, readLocal), ...sources], 20) };
    }
    return timeline.current.read(start);
  }, card => card.occurrenceKey ?? card.id);
  const detail = useWorkspaceRead<{ item: LibraryItem }>(connection, selected ? api + "/items/" + encodeURIComponent(selected) + "?" + params : null, nonce + revision);
  const item = detail?.value?.item;
  const likeTime = item && kuaishouLikeTime(item);
  const playable = item?.platform === "douyin" && Platform.OS === "web" ? catalogCard(item, accounts?.douyin.activeId) : null;
  if (playable && !playable.url && playable.videoId && /^\d+$/.test(playable.videoId)) {
    playable.url = `https://www.douyin.com/${playable.mediaType === "image" ? "note" : "video"}/${playable.videoId}`;
  }
  useEffect(() => {
    if (accounts && filter.platform && filter.accountId && !accounts[filter.platform]?.accounts.some(a => a.id === filter.accountId)) {
      const next = { platform: filter.platform, accountId: "" };
      setFilter(next); saveLibraryFilter(next); setOffset(0);
    }
  }, [accounts, filter]);
  useEffect(() => {
    const timer = setTimeout(() => { setQuery(text.trim()); setOffset(0); }, 220);
    return () => clearTimeout(timer);
  }, [text]);
  const changeFilter = (next: LibraryFilter) => { setFilter(next); saveLibraryFilter(next); setOffset(0); setSelected(""); };
  const chooseTopic = (id: string) => { setTopic(id); setSelected(""); setText(""); setQuery(""); setOffset(0); setActionError(""); };
  const mutate = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setActionError("");
    try { await operation(); refresh(v => v + 1); }
    catch (error) { setActionError(error instanceof Error ? error.message : "保存失败。"); }
    finally { setBusy(false); }
  };
  if (!connection) return <ConnectLibrary onConnect={onConnect} />;
  const filteredAccounts = libraryFilter.platform && accounts?.[libraryFilter.platform]?.accounts;
  const toggleMember = (topic: LibraryTopic, key: string) => mutate(async () => {
    const path = api + "/topics/" + encodeURIComponent(topic.id) + "/items";
    await workspaceRequest(connection, path, { method: topic.items.includes(key) ? "DELETE" : "POST", body: { key } });
  });
  const createTopic = () => mutate(async () => {
    const result = await workspaceRequest<{ topic: LibraryTopic }>(connection, api + "/topics", { body: { name: name.trim() } });
    setName("");
    if (selected) await workspaceRequest(connection, api + "/topics/" + result.topic.id + "/items", { body: { key: selected } });
    else chooseTopic(result.topic.id);
  });
  const scopeAccount = filteredAccounts && filteredAccounts.find(a => a.id === libraryFilter.accountId);
  const scopeLabel = [selected ? item?.title || "当前内容" : chosenTopic?.name,
    libraryFilter.platform && platformLabels[libraryFilter.platform], scopeAccount && accountChoiceLabel(scopeAccount, filteredAccounts || []),
    !selected && signalLabels[signal as LibrarySignal], !selected && query && "搜索「" + query + "」"].filter(Boolean).join(" · ") || "全部内容";
  const question = (page !== "topics" || topicId) && <>
      <View style={kit.row}><SmallButton label={asking ? "收起资料问答" : "用 AI 问这些资料"} onPress={() => setAsking(!asking)} /></View>
      {asking && <ScopedQuestion key={JSON.stringify([selected, topicId, libraryFilter, signal, query])} connection={connection} label={scopeLabel}
        scope={{ scope: selected ? "item" : topicId ? "topic" : "library", topicId: topicId || undefined, key: selected || undefined,
          platform: platform || libraryFilter.platform || undefined, accountId: libraryFilter.accountId || undefined,
          signal: !selected && signal || undefined, filterQuery: !selected && query || undefined }}
        onOpenItem={setSelected} onAiSettings={onAiSettings} />}
    </>;
  let gallery;
  if (page === "catalog") {
    const feed = catalog.feed;
    gallery = <LibraryMediaGallery listRef={galleryRef} resetKey={galleryScope ?? ""} layout={layout} connection={connection}
      items={feed?.items ?? []}
      onLoadMore={catalog.loadMore} onSelect={id => {
        const video = feed?.items.find(card => card.id === id)?.onlineVideo;
        if (video) setOnlineVideo(video);
        else setSelected(id);
        setActionError("");
      }}
      header={<>
        <GalleryTabs value={signal} options={allSignals} onChange={setSignal} />
        {onlineWarning?.scope === galleryScope && onlineWarning && <ErrorLine text={onlineWarning.message} onRetry={() => refresh(v => v + 1)} />}
        <GallerySection title={signal === "watched" ? "观看历史" : signalLabels[signal as LibrarySignal]}
          subtitle={feed?.total != null ? feed.total + " 条" : feed?.items.length ? "已加载 " + feed.items.length + " 条" : undefined}
          extra={<View style={[kit.row, { maxWidth: "100%" }]}>
            <GallerySearch label="搜索内容" placeholder="搜索标题、作者、正文或逐字稿" value={text} onChange={setText} />
            <SmallButton label="刷新" onPress={() => refresh(v => v + 1)} /><LibraryLayoutSwitch layout={layout} onChange={setLayout} />
          </View>} />
      </>}
      empty={feed && !feed.loading && !feed.error ? <Empty small text={platform && signal === "watched" && !query
        ? "暂无快手观看历史，可切换到「喜欢」或「收藏」查看已同步的作品。" : "当前筛选下没有内容。"} /> : undefined}
      footer={<View style={{ gap: 16 }}>
        {(!feed || feed.loading) && <Loading label="正在读取记录" />}
        {feed?.error && <ErrorLine text={feed.error} onRetry={catalog.retry} />}
        {question}
      </View>} />;
  }
  const detailPage = <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={style.page} keyboardShouldPersistTaps="handled">
    {page === "topics" && !selected && <>
      <Panel title="本地专题">
        <View style={kit.row}><SearchField label="专题名称" placeholder="输入新专题名称" value={name} onChange={setName} onSubmit={name.trim() ? createTopic : undefined} />
          <SmallButton label="新建专题" disabled={busy || !name.trim()} onPress={createTopic} /></View>
        {topics?.value?.topics.length ? <Tabs value={topicId} options={topics.value.topics.map(t => ({ label: t.name + " · " + t.items.length, value: t.id }))} onChange={chooseTopic} />
          : topics?.value && <Empty small text="创建一个专题后，可以从内容库加入不同平台的资料。" />}
      </Panel>
    </>}
    {page === "knowledge" && !selected && <Panel title="检索资料">
      <Tabs<LibraryFilter["platform"]> value={libraryFilter.platform} onChange={platform => changeFilter({ platform, accountId: "" })}
        options={[{ value: "", label: "全部平台" }, ...platformOptions.map(value => ({ value, label: platformLabels[value] }))]} />
      {filteredAccounts && <Tabs value={filter.accountId} onChange={accountId => changeFilter({ ...filter, accountId })}
        options={[{ value: "", label: "全部账号" }, ...filteredAccounts.map(a => ({ value: a.id, label: accountChoiceLabel(a, filteredAccounts) }))]} />}
      {Boolean(topics?.value?.topics.length) && <Tabs value={topicId} onChange={chooseTopic}
        options={[{ value: "", label: "全部专题与资料" }, ...(topics?.value?.topics ?? []).map(t => ({ value: t.id, label: t.name }))]} />}
      <SearchField label="搜索内容" placeholder="搜索标题、作者、正文或逐字稿" value={text} onChange={setText} />
    </Panel>}
    {(detail?.error || index?.error || topics?.error || actionError) && <ErrorLine text={actionError || detail?.error || index?.error || topics?.error || ""} onRetry={() => { setActionError(""); refresh(v => v + 1); }} />}
    {selected ? <>
      <View style={kit.row}><SmallButton label="返回列表" onPress={() => { setSelected(""); setActionError(""); }} /></View>
      {item ? <Panel title={item.title || "未命名内容"} subtitle={platformLabels[item.platform]}>
        <Text style={kit.muted}>{[item.author, ...item.sourceAccounts.map(a => {
          // 小红书没有账号目录了，旧笔记就用存下来的账号名
          const account = item.platform === "xiaohongshu" ? undefined : accounts?.[item.platform]?.accounts.find(v => v.id === a.accountId);
          return account ? accountLabel(account) : a.accountName;
        })].filter(Boolean).join(" · ")}</Text>
        {item.platform === "kuaishou" && item.publishedAt && <Text style={kit.muted}>
          发布于 {new Date(item.publishedAt).toLocaleString("zh-CN", { dateStyle: "long", timeStyle: "short" })}
        </Text>}
        {likeTime && <Text style={kit.muted}>{likeTime}</Text>}
        {playable?.url && playable.mediaType !== "live" && <div style={{ display: "flex", height: "min(65vh, 520px)" }}>
          <RecordVideoPlayer key={item.key} record={playable} title="内容库" onLoadVideo={onLoadVideo} onOpenRecord={onOpen}
            commentsConnection={playable.coverOwner ? connection : null} accountId={playable.coverOwner} />
        </div>}
        {item.platform === "bilibili" && biliPack && <biliPack.BilibiliOfficialPlayer bvid={item.contentId} />}
        {item.platform === "kuaishou" && ksPack && Platform.OS === "web" && <ksPack.KuaishouLibraryPlayer key={item.key} connection={connection} item={item} />}
        {item.body && <Text selectable style={kit.body}>{item.body}</Text>}
        {item.materials?.map((material, i) => <View key={i} style={{ gap: 6 }}><Text style={kit.subhead}>{material.title || ({ transcript: "逐字稿", notes: "学习笔记", script: "分镜脚本" }[material.kind] ?? material.kind)}</Text><Text selectable style={kit.body}>{material.text}</Text></View>)}
        <View style={kit.row}>{item.url && <SmallButton label="打开原内容" onPress={() => void onOpen(item.url!)} />}</View>
        <Text style={style.label}>整理到专题</Text>
        <View style={kit.row}>{topics?.value?.topics.map(t => <SmallButton key={t.id} done={t.items.includes(item.key)} disabled={busy}
          label={(t.items.includes(item.key) ? "移出「" : "加入「") + t.name + "」"} onPress={() => void toggleMember(t, item.key)} />)}</View>
        <View style={kit.row}><SearchField label="新专题名称" value={name} onChange={setName} />
          <SmallButton label="新建并加入" disabled={busy || !name.trim()} onPress={createTopic} /></View>
      </Panel> : !detail?.error && <Loading label="正在读取内容" />}
    </> : (page !== "topics" || topicId) && <Panel title={chosenTopic?.name ?? (page === "knowledge" ? "资料" : "内容")} subtitle={index?.value ? index.value.total + " 条" : undefined}
      extra={<SmallButton label="刷新" onPress={() => refresh(v => v + 1)} />}>
      {page === "topics" && <SearchField label="在专题内搜索" value={text} onChange={setText} />}
      {!index ? <Loading label="正在读取本地内容" /> : index.value?.items.length ? index.value.items.map(entry =>
        <Pressable key={entry.key} accessibilityRole="button" accessibilityLabel={entry.title || entry.contentId} style={style.entry}
          onPress={() => { setSelected(entry.key); setActionError(""); }}>
          <View style={{ flex: 1, gap: 4 }}><Text numberOfLines={2} style={style.title}>{entry.title || entry.contentId}</Text>
            <Text style={kit.muted}>{[platformLabels[entry.platform], entry.author,
              ...new Set(entry.sourceAccounts.flatMap(a => a.signals.map(s => signalLabels[s as LibrarySignal] || (s === "manual" ? "手动保存" : s))))].filter(Boolean).join(" · ")}</Text></View>
          <ChevronRight size={16} color={color.textMuted} />
        </Pressable>) : index.value && <Empty small text={query || signal || libraryFilter.platform ? "当前筛选下没有内容。" : topicId ? "在内容详情中选择「加入专题」，资料就会出现在这里。" : "同步平台收藏或手动保存内容后，可在这里查找。"} />}
      {(offset > 0 || (index?.value?.total ?? 0) > pageSize) && <View style={kit.row}>
        <SmallButton label="上一页" disabled={!offset} onPress={() => setOffset(v => Math.max(0, v - pageSize))} />
        <Text style={kit.muted}>第 {1 + offset / pageSize} 页</Text>
        <SmallButton label="下一页" disabled={!index?.value || offset + pageSize >= index.value.total} onPress={() => setOffset(v => v + pageSize)} /></View>}
    </Panel>}
    {question}
  </ScrollView>;
  return gallery ? <GalleryWithDetail detail={onlineVideo && biliPack
    ? <biliPack.BilibiliVideoDetail connection={connection} {...onlineVideo} onBack={() => setOnlineVideo(undefined)} />
    : selected ? detailPage : null}>{gallery}</GalleryWithDetail> : detailPage;
}

function GallerySection({ title, subtitle, extra, children }: React.PropsWithChildren<{ title: string; subtitle?: string; extra?: React.ReactNode }>) {
  return <View style={{ gap: 16 }}>
    <View style={kit.between}><View style={kit.row}><Text style={kit.subhead}>{title}</Text><Text style={kit.muted}>{subtitle}</Text></View>{extra}</View>
    {children}
  </View>;
}

const likeDateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });

function kuaishouLikeTime(item: LibraryItem) {
  if (item.platform !== "kuaishou") return null;
  const accounts = item.sourceAccounts.filter(account => account.signals.includes("liked"));
  if (!accounts.length) return null;
  const latest = accounts.map(account => account.likedAt).filter((time): time is string => !!time).sort().pop();
  if (!latest) return "点赞时间未记录";
  const label = accounts.length > 1 ? "最近点赞于" : "点赞于";
  return label + " " + likeDateFormat.format(new Date(latest));
}

function catalogCard(item: LibraryItem, activeDouyinId?: string | null, watching = false): TimelineCard {
  const kind = item.mediaType || item.contentType;
  const signals = new Set(item.sourceAccounts.flatMap(a => a.signals.map(s => signalLabels[s as LibrarySignal] || (s === "manual" ? "手动保存" : s))));
  const latestProgress = item.sourceAccounts.filter(account => account.watchPercent != null)
    .sort((a, b) => (b.watchedAt ?? "").localeCompare(a.watchedAt ?? ""))[0]?.watchPercent;
  return {
    occurrenceKey: watching ? JSON.stringify([item.key, item.watchedAt ?? null]) : item.key,
    id: item.key, videoId: item.platform === "douyin" ? item.contentId : null,
    coverOwner: item.platform === "douyin" && activeDouyinId && item.sourceAccounts.some(a => a.accountId === activeDouyinId) ? activeDouyinId : undefined,
    title: item.title || item.contentId, url: item.url, author: item.author, coverUrl: item.coverUrl,
    dateLabel: !watching && item.platform === "kuaishou" && item.publishedAt ? "发布 " + formatShortDate(item.publishedAt) : undefined,
    mediaType: kind === "normal" || kind === "note" || kind === "image" ? "image" : kind === "live" ? "live" : kind === "video" ? "video" : "unknown",
    occurredAt: watching ? item.watchedAt === "1970-01-01T00:00:00.000Z" ? null : item.watchedAt ?? null
      : item.lastSeenAt && item.lastSeenAt !== "1970-01-01T00:00:00.000Z" ? item.lastSeenAt : item.platform === "douyin" || item.platform === "xiaohongshu" ? item.publishedAt ?? null : null,
    durationSeconds: item.durationSeconds, stats: item.stats, watchProgress: { percent: latestProgress },
    info: [platformLabels[item.platform], ...(watching ? [signalLabels.watched] : signals), !watching && kuaishouLikeTime(item)].filter(Boolean).join(" · "),
  };
}

function ScopedQuestion({ connection, label, scope, onOpenItem, onAiSettings }: { connection: ExploreConnection; label: string;
  scope: object; onOpenItem: (key: string) => void; onAiSettings: () => void }) {
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<LibraryAnswer>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const ask = async () => {
    if (!question.trim() || busy) return;
    const config = loadAssistantConfig();
    if (config.runtime === "cloud") { setError("云端只支持固定的视频精析任务。资料问答请切换到自配接口或本机 CLI。"); return; }
    if (!assistantConfigReady(config)) { onAiSettings(); return; }
    const current = new AbortController();
    controller.current = current; setBusy(true); setError(""); setResult(undefined);
    try {
      const value = await workspaceRequest<LibraryAnswer>(connection, api + "/ask", { signal: current.signal, body: {
        ...scope, question: question.trim(), config: isLocalAiRuntime(config.runtime) ? { runtime: config.runtime, model: config.model } : config } });
      if (!current.signal.aborted) setResult(value);
    } catch (e) { if (!current.signal.aborted) setError(e instanceof Error ? e.message : "问答失败。"); }
    finally { if (!current.signal.aborted) setBusy(false); }
  };
  return <Panel title="资料问答" subtitle={"范围 · " + label}>
    <View style={kit.row}><SearchField label="向这些资料提问" value={question} onChange={setQuestion} onSubmit={ask} />
      <SmallButton label={busy ? "正在查阅…" : "提问"} disabled={busy || !question.trim()} onPress={ask} /></View>
    {error && <ErrorLine text={error} />}
    {result && <><Text style={kit.body} selectable>{result.answer}</Text><View style={kit.row}>{result.sources.map(s =>
      <SmallButton key={s.citation} label={s.citation + " · " + platformLabels[s.platform] + " · " + s.title} onPress={() => onOpenItem(s.entryKey)} />)}</View></>}
  </Panel>;
}
