import React, { useMemo, useState } from "react";
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text as RNText, type TextProps, useWindowDimensions, View } from "react-native";
import {
  ArrowRight, BookOpen, ChartColumn, Check, ChevronRight, Database, Eye, Flame, Funnel, Info, LayoutGrid, MessageCircle, Palette,
  Plus, RefreshCw, Search, Settings, Sparkles, UserRound, UsersRound,
} from "lucide-react-native";

import type { ChatConversationSummary, ChatMessage } from "../../domain/chatRecords";
import { buildSparks, SPARK_LIT_DAYS } from "../../domain/chatSparks";
import { progressPercentOf } from "../../domain/profile";
import type { PersonalRecordCollection, PersonalVideoRecord } from "../../domain/personalRecords";
import type { UserIdentity } from "../../services/appStyle";
import type { ExploreConnection } from "../../services/explorer";
import { useRecordCover } from "../../services/recordCovers";
import { searchRecords } from "../../services/recordSearch";
import { BadgeGrid } from "./AchievementShelf";
import { ACHIEVEMENTS, useAchievements } from "./achievements";
import { useCreator } from "./CreatorKit";
import { HotTopicsCard } from "./HotTopicsCard";
import type { WorkspaceViewKey } from "./LegacyContentWorkspace";
import { fallbackColor, formatCompactNumber, formatDuration, formatShortDate } from "./LibraryMediaTile";
import { fx } from "./motion";
import type { ReportModel } from "./ReportWorkspace";
import type { SettingsSection } from "./SettingsDialog";
import { workspaceColors as color, workspaceFonts as font } from "./workspaceTheme";

const web = Platform.OS === "web";
const pointer = web ? ({ cursor: "pointer" } as object) : null;
const bodyType = { fontFamily: font.body } as const;
function Text({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={[bodyType, style]} />;
}
const ON = "#FFFFFF";
const ON_SOFT = "rgba(255,255,255,0.72)";

// ---------- 小零件 ----------

function Cover({ record, connection, owner, width, height, progress, privacy, label }: {
  record: PersonalVideoRecord; connection: ExploreConnection | null; owner: string | null; width: number; height: number;
  progress?: number | null; privacy: boolean; label?: string;
}) {
  const cover = useRecordCover(record, connection, owner, !privacy);
  return (
    <View style={[st.cover, { width, height, backgroundColor: fallbackColor(record.id) }]}>
      {cover.coverUrl && !privacy ? (web
        ? <img alt="" loading="lazy" onError={cover.onError} referrerPolicy="no-referrer" src={cover.coverUrl} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        : <Image source={{ uri: cover.coverUrl }} style={StyleSheet.absoluteFill} />)
        : <Text numberOfLines={3} style={st.coverTitle}>{privacy ? "" : record.title}</Text>}
      {record.durationSeconds ? <Text style={st.coverBadge}>{formatDuration(record.durationSeconds)}</Text> : null}
      {label ? <Text style={[st.coverBadge, st.coverLabel]}>{label}</Text> : null}
      {progress != null ? <View style={st.coverBar}><View style={[st.coverBarFill, { width: `${Math.max(3, Math.min(100, progress))}%` }]} /></View> : null}
    </View>
  );
}

function Tile(props: { record: PersonalVideoRecord; connection: ExploreConnection | null; owner: string | null; width: number; privacy: boolean; meta: string; progress?: number | null; label?: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.privacy ? "已隐藏的视频" : props.record.title} onPress={props.onPress} style={[{ width: props.width }, pointer]}>
      <Cover {...props} height={Math.round(props.width * 4 / 3)} />
      <Text numberOfLines={1} style={st.tileTitle}>{props.privacy ? "内容标题已隐藏" : props.record.title}</Text>
      <Text numberOfLines={1} style={st.meta}>{props.meta}</Text>
    </Pressable>
  );
}

function Avatar({ name, size = 40, index = 0, uri, privacy }: { name: string | null; size?: number; index?: number; uri?: string | null; privacy?: boolean }) {
  const tone = color.avatars[index % color.avatars.length]!;
  if (uri && !privacy) return <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2 }} />;
  return (
    <View style={[st.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: tone }]}>
      <Text style={{ color: ON, fontSize: Math.round(size * 0.42), fontWeight: "500" }}>{privacy ? "" : (name ?? "?").trim().slice(0, 1) || "?"}</Text>
    </View>
  );
}

function Head({ title, sub, more }: { title: string; sub?: string; more?: { label: string; go: () => void } }) {
  return (
    <View style={st.head}>
      <Text accessibilityRole="header" style={st.h2}>{title}</Text>
      {sub ? <Text style={st.headSub}>{sub}</Text> : null}
      {more ? (
        <Pressable accessibilityRole="button" onPress={more.go} style={[st.more, pointer]}>
          <Text style={st.moreText}>{more.label}</Text>
          <ChevronRight color={color.textMuted} size={14} strokeWidth={2} />
        </Pressable>
      ) : null}
    </View>
  );
}

function Button({ label, onPress, kind = "line", icon: Icon, testID, disabled }: { label: string; onPress: () => void; kind?: "line" | "solid" | "white" | "ghost"; icon?: typeof ArrowRight; testID?: string; disabled?: boolean }) {
  const tone = kind === "solid" || kind === "ghost" ? ON : kind === "white" ? "#161823" : color.text;
  return (
    <Pressable accessibilityRole="button" disabled={disabled} {...fx({ hover: "tint" })} onPress={onPress} testID={testID}
      style={[st.btn, kind === "solid" && st.btnSolid, kind === "white" && st.btnWhite, kind === "ghost" && st.btnGhost, disabled && st.disabled, pointer]}>
      {Icon ? <Icon color={tone} size={15} strokeWidth={2} /> : null}
      <Text style={[st.btnText, { color: tone }]}>{label}</Text>
    </Pressable>
  );
}

const day = (value: string | null | undefined) => (value ? new Date(value).toDateString() : "");
const greeting = (hour: number) => (hour < 6 ? "夜深了" : hour < 11 ? "早上好" : hour < 13 ? "中午好" : hour < 18 ? "下午好" : "晚上好");
const timeOf = (value: string | null) => (value ? new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "");
const relative = (value: string | null) => {
  if (!value) return "";
  const days = Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000);
  return days <= 0 ? "今天" : days === 1 ? "昨天" : days < 7 ? `${days} 天前` : formatShortDate(value);
};

// ---------- 第一次打开：选身份 ----------

const IDENTITY_CARDS: ReadonlyArray<{ key: UserIdentity; title: string; detail: string; icon: typeof Eye }> = [
  { key: "viewer", title: "回看我的抖音", detail: "看过的、点赞的、收藏的、聊过的，都留一份；每年还有一份自己的报告。", icon: Eye },
  { key: "creator", title: "我也在发作品", detail: "多一个「创作」页：播放、粉丝、哪条作品涨得快。", icon: ChartColumn },
  { key: "multi", title: "我还用 B 站、快手", detail: "看过和收藏的按平台合在一起，一个框都能搜到。", icon: LayoutGrid },
];

export function IdentityPicker({ initial, connected, onDone, onImport }: { initial: UserIdentity[] | null; connected: boolean; onDone: (identity: UserIdentity[]) => void; onImport: () => void }) {
  const [picked, setPicked] = useState<UserIdentity[]>(initial?.length ? initial : ["viewer"]);
  const { width } = useWindowDimensions();
  const cardWidth = Math.min(300, Math.floor((width - 120) / 3));
  const toggle = (key: UserIdentity) => setPicked((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  return (
    <ScrollView contentContainerStyle={st.pickerWrap} testID="identity-picker">
      <Image source={require("../../../build/icon-128.png")} style={st.pickerLogo} />
      <Text accessibilityRole="header" style={st.pickerTitle}>你主要想用它做什么？</Text>
      <Text style={st.pickerSub}>可以多选，以后在「我」里能改。记录只存在这台电脑上，不上传。</Text>
      <View style={st.pickerCards}>
        {IDENTITY_CARDS.map((item) => {
          const on = picked.includes(item.key);
          const Icon = item.icon;
          return (
            <Pressable key={item.key} accessibilityRole="checkbox" accessibilityState={{ checked: on }} aria-checked={on} onPress={() => toggle(item.key)}
              style={[st.pickerCard, { width: cardWidth }, on && st.pickerCardOn, pointer]} testID={`identity-${item.key}`}>
              <View style={st.pickerIcon}><Icon color={color.accentAction} size={26} strokeWidth={2} /></View>
              <Text style={st.pickerCardTitle}>{item.title}</Text>
              <Text style={st.pickerCardText}>{item.detail}</Text>
              <View style={[st.pickerCheck, on && st.pickerCheckOn]}>{on ? <Check color={ON} size={15} strokeWidth={3} /> : null}</View>
            </Pressable>
          );
        })}
      </View>
      <Pressable accessibilityRole="button" disabled={!picked.length} onPress={() => onDone(picked)} style={[st.pickerGo, !picked.length && st.disabled, pointer]} testID="identity-done">
        <Text style={st.pickerGoText}>{connected ? "开始用" : "下一步：扫码登录抖音"}</Text>
        <ArrowRight color={ON} size={16} strokeWidth={2} />
      </Pressable>
      {connected ? null : (
        <Pressable accessibilityRole="link" onPress={onImport} style={pointer}>
          <Text style={st.pickerLink}>已经有导出的档案？<Text style={st.underline}>直接导入</Text></Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

// ---------- 首页 ----------

export interface HomePageProps {
  model: ReportModel;
  records: PersonalRecordCollection;
  chatMessages: ChatMessage[];
  chatConversations: ChatConversationSummary[];
  selfId: string | null;
  identity: UserIdentity[];
  name: string;
  updatedAt: string | null;
  busy: boolean;
  syncNote: string;
  privacy: boolean;
  connection: ExploreConnection | null;
  owner: string | null;
  onSync: () => void;
  onGo: (view: WorkspaceViewKey) => void;
  onPlay: (record: PersonalVideoRecord, list: PersonalVideoRecord[]) => void;
  onReplayStory: () => void;
  replayLabel: string;
  allBoardEnabled?: boolean;
}

export function HomePage(props: HomePageProps) {
  const { model, records, privacy } = props;
  const { width } = useWindowDimensions();
  const inner = Math.min(1240, width - 56);
  const stacked = inner < 980;
  const now = new Date();
  const today = now.toDateString();
  const watchedToday = useMemo(() => records.watch_history.filter(record => day(record.occurredAt) === today).length,
    [records.watch_history, today]);
  const chattedToday = useMemo(() => new Set(props.chatMessages
    .filter(message => message.conversationType !== "group" && day(message.sentAt) === today)
    .map(message => message.conversationId)).size, [props.chatMessages, today]);
  const achievements = useAchievements();

  const sparks = useMemo(() => {
    const byConversation = new Map<string, ChatMessage[]>();
    for (const message of props.chatMessages) {
      if (!message.conversationId || message.conversationType === "group") continue;
      const list = byConversation.get(message.conversationId) ?? [];
      list.push(message);
      byConversation.set(message.conversationId, list);
    }
    const names = new Map(props.chatConversations.map((row) => [row.id, row]));
    return buildSparks([...byConversation].map(([id, messages]) => ({ id, messages })), props.selfId)
      .filter((spark) => spark.days >= SPARK_LIT_DAYS && (spark.state === "pending" || spark.state === "done"))
      .sort((a, b) => Number(b.state === "pending") - Number(a.state === "pending") || b.days - a.days)
      .slice(0, 3)
      .map((spark) => ({ spark, row: names.get(spark.id) ?? null }));
  }, [props.chatConversations, props.chatMessages, props.selfId]);

  const newest = useMemo(() => {
    const got = ACHIEVEMENTS.filter((item) => achievements.got[item.id]);
    return got.sort((a, b) => (achievements.got[b.id] ?? "").localeCompare(achievements.got[a.id] ?? ""))[0] ?? null;
  }, [achievements.got]);

  const tileGap = 16;
  const tiles = Math.max(2, Math.floor((inner + tileGap) / (176 + tileGap)));
  const tileWidth = Math.floor(((inner - tileGap * (tiles - 1)) / tiles) * 10) / 10;
  // 接着看：看到一半的（5%–90%），够铺满一行才只用它们，不够就用最近看的，避免右侧留空位
  const { list: continueList, halfwayOnly, covers } = useMemo(() => {
    const videos: PersonalVideoRecord[] = [];
    const halfway: PersonalVideoRecord[] = [];
    const limit = Math.max(8, tiles);
    for (const record of records.watch_history) {
      if (record.mediaType === "live") continue;
      if (videos.length < Math.max(9, limit)) videos.push(record);
      const percent = progressPercentOf(record);
      if (percent != null && percent >= 5 && percent <= 90) halfway.push(record);
      if (halfway.length >= limit && videos.length >= 9) break;
    }
    const useHalfway = halfway.length >= tiles;
    return { list: (useHalfway ? halfway : videos).slice(0, limit), halfwayOnly: useHalfway, covers: videos.slice(0, 9) };
  }, [records.watch_history, tiles]);

  // 这周常看：近 7 天的博主，没有就用全年的
  const weekly = useMemo(() => {
    const since = Date.now() - 7 * 86_400_000;
    const counts = new Map<string, { count: number; avatar: string | null }>();
    for (const record of records.watch_history) {
      if (!record.author || !record.occurredAt || new Date(record.occurredAt).getTime() < since) continue;
      const entry = counts.get(record.author) ?? { count: 0, avatar: record.authorAvatarUrl ?? null };
      entry.count += 1;
      counts.set(record.author, entry);
    }
    const list = [...counts].sort((a, b) => b[1].count - a[1].count).slice(0, 5).map(([name, entry]) => ({ name, ...entry }));
    return list.length ? { week: true, list } : { week: false, list: model.creators.slice(0, 5).map((item) => ({ name: item.name, count: item.count, avatar: null })) };
  }, [model.creators, records.watch_history]);

  const creator = props.identity.includes("creator");
  const strip = useCreator(
    creator ? props.connection : null,
    creator ? [{ key: "user_info" }, { key: "work_list", params: { status: 0, count: 1, max_cursor: 0 } }] : null,
  );
  const info = strip.data?.[0] as Record<string, any> | null | undefined;
  const works = strip.data?.[1] as Record<string, any> | null | undefined;
  const profile: Record<string, any> = info?.user_profile ?? info?.douyin_user_verify_info ?? {};
  const workCount = profile.aweme_count ?? (works && (works.status_code ?? 0) === 0 ? works.total : null);

  const yearCard = (
    <View style={[st.year, stacked ? { height: 280 } : { flex: 1, height: 300 }]} testID="home-year">
      <View style={st.yearCovers} pointerEvents="none">
        {covers.map((record) => <Cover key={record.id} connection={props.connection} height={136} owner={props.owner} privacy={privacy} record={record} width={102} />)}
      </View>
      <Text style={st.yearKicker}>我的 {model.year} · 截至今天</Text>
      <View style={st.yearRow}>
        <Text style={st.yearNumber}>{model.activeDays}</Text>
        <Text style={st.yearUnit}>天留下了痕迹</Text>
      </View>
      <View style={st.yearStats}>
        <Text style={st.yearStat}>看了 <Text style={st.yearStrong}>{model.watch.toLocaleString("zh-CN")}</Text> 个视频</Text>
        <Text style={st.yearStat}>点了 <Text style={st.yearStrong}>{model.liked.toLocaleString("zh-CN")}</Text> 个赞</Text>
        <Text style={st.yearStat}>聊了 <Text style={st.yearStrong}>{model.chat.toLocaleString("zh-CN")}</Text> 条</Text>
      </View>
      <View style={st.yearActions}>
        <Button icon={ArrowRight} kind="white" label="看我的报告" onPress={() => props.onGo("summary")} testID="home-report" />
        {props.allBoardEnabled ? <Button icon={LayoutGrid} kind="ghost" label="多平台总览" onPress={() => props.onGo("reportAll")} testID="home-report-all" /> : null}
        <Button icon={BookOpen} kind="ghost" label={props.replayLabel} onPress={props.onReplayStory} testID="home-story" />
      </View>
    </View>
  );

  const side = (
    <View style={[st.sideCol, stacked ? { flexDirection: "row" } : { width: 380 }]}>
      <View style={[st.card, st.cardPad, { flex: 1 }]} testID="home-sparks">
        <View style={st.head}>
          <Flame color={color.accentAction} size={18} strokeWidth={2} />
          <Text style={st.h2}>火花</Text>
          <Pressable accessibilityRole="button" onPress={() => props.onGo("chat")} style={[st.more, pointer]}>
            <Text style={st.moreText}>去消息</Text><ChevronRight color={color.textMuted} size={14} strokeWidth={2} />
          </Pressable>
        </View>
        {sparks.length ? sparks.map(({ spark, row }, index) => (
          <View key={spark.id} style={st.sparkRow}>
            <Avatar index={index} name={row?.name ?? null} privacy={privacy} size={36} uri={row?.avatarUrl} />
            <View style={st.grow}>
              <Text numberOfLines={1} style={st.rowTitle}>{privacy ? "已隐藏" : row?.name ?? "好友"}</Text>
              <Text style={[st.meta, spark.state === "pending" && { color: color.accentAction }]}>{spark.state === "pending" ? "今天还没聊" : "今天聊过"}</Text>
            </View>
            <View style={st.tag}><Flame color={color.accentAction} size={12} strokeWidth={2} /><Text style={st.tagText}>{spark.official ?? spark.days} 天</Text></View>
          </View>
        )) : <Text style={[st.meta, { marginTop: 14 }]}>火花连上 {SPARK_LIT_DAYS} 天以上的好友会出现在这里。</Text>}
      </View>
      <Pressable accessibilityRole="button" onPress={() => props.onGo("me")} style={[st.card, st.medal, stacked && { flex: 1 }, pointer]} testID="home-medal">
        {newest && web ? <img alt="" src={newest.medal} style={{ width: 56, height: 56 }} /> : <View style={st.medalEmpty} />}
        <View style={st.grow}>
          <Text style={st.medalKicker}>{newest ? "新奖章" : "奖章"}</Text>
          <Text numberOfLines={1} style={st.rowTitle}>{newest ? newest.name : "还没拿到"}</Text>
          <Text numberOfLines={1} style={st.meta}>{newest ? newest.condition : "同步一次记录就有第一枚"}</Text>
        </View>
        <ChevronRight color={color.textMuted} size={18} strokeWidth={2} />
      </Pressable>
    </View>
  );

  return (
    <ScrollView contentContainerStyle={[st.page, { width: inner }]} testID="home-page">
      <View style={st.hello}>
        <View style={st.grow}>
          <Text accessibilityRole="header" style={st.h1}>{greeting(now.getHours())}，{privacy ? "你" : props.name}</Text>
          <Text style={st.sub}>{watchedToday || chattedToday ? `今天看了 ${watchedToday} 个视频，和 ${chattedToday} 个人聊过天` : "今天还没有新的记录"}</Text>
        </View>
        <View style={st.syncNote}>
          <View style={[st.dotSmall, { backgroundColor: props.busy ? color.amber : color.green }]} />
          <Text style={st.metaStrong}>{props.syncNote}</Text>
        </View>
        <Button disabled={props.busy} icon={RefreshCw} label={props.busy ? "同步中" : "同步"} onPress={props.onSync} testID="home-sync" />
      </View>

      {creator ? (
        <View style={[st.card, st.creatorStrip]} testID="home-creator">
          <View><Text style={st.metaStrong}>我的作品</Text><Text style={st.meta}>来自抖音创作者中心</Text></View>
          {([["粉丝", profile.follower_count], ["获赞", profile.total_favorited], ["作品", workCount]] as const).map(([label, value]) => (
            <View key={label}><Text style={st.meta}>{label}</Text><Text style={st.stripNumber}>{value != null ? formatCompactNumber(Number(value)) : strip.loading ? "…" : "—"}</Text></View>
          ))}
          <View style={st.grow} />
          <Button icon={ArrowRight} label="去创作页" onPress={() => props.onGo("creator")} />
        </View>
      ) : null}

      <View style={[st.split, stacked && { flexDirection: "column" }]}>
        {yearCard}
        {side}
      </View>

      {continueList.length ? <>
        <Head more={{ label: "看过的全部", go: () => props.onGo("watch_history") }} sub={halfwayOnly ? "上次看到一半的" : "最近看过的"} title="接着看" />
        <View style={st.tiles}>
          {continueList.slice(0, tiles).map((record) => (
            <Tile key={record.id} connection={props.connection} meta={`${privacy ? "" : record.author ?? ""} · ${relative(record.occurredAt)}`} onPress={() => props.onPlay(record, continueList)}
              owner={props.owner} privacy={privacy} progress={progressPercentOf(record)} record={record} width={tileWidth} />
          ))}
        </View>
      </> : null}

      <View style={[st.split, stacked && { flexDirection: "column" }]}>
        <View style={[st.card, st.cardPad, { flex: 1 }]}>
          <Head sub={weekly.week ? "近 7 天" : "今年"} title={weekly.week ? "这周你常看" : "你常看的博主"} />
          <View style={st.people}>
            {weekly.list.map((item, index) => (
              <View key={item.name} style={st.person}>
                <Avatar index={index + 2} name={item.name} privacy={privacy} size={52} uri={item.avatar} />
                <Text numberOfLines={1} style={st.personName}>{privacy ? "已隐藏" : item.name}</Text>
                <Text style={st.meta}>{item.count} 条</Text>
              </View>
            ))}
          </View>
        </View>
        <View style={[st.card, st.cardPad, { flex: 1 }]}>
          <Head more={{ label: "完整报告", go: () => props.onGo("summary") }} title="口味" />
          <View style={st.chipsWrap}>
            {model.topics.slice(0, 8).map((topic) => (
              <View key={topic.name} style={st.chip}><Text style={st.chipText}>{topic.name} <Text style={st.chipCount}>{Math.round(topic.share * 100)}%</Text></Text></View>
            ))}
            {model.topics.length ? null : <Text style={st.meta}>记录多一些就能看出口味。</Text>}
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

// ---------- 我 ----------

export interface MePageProps {
  avatar: string | null;
  name: string;
  note: string;
  dot: string;
  identity: UserIdentity[];
  onChangeIdentity: (identity: UserIdentity[]) => void;
  platforms: Array<{ key: string; label: string; on: boolean; note: string; onPress: () => void }>;
  autoSync: boolean;
  onToggleAutoSync: () => void;
  privacy: boolean;
  onTogglePrivacy: () => void;
  onOpenPreferences: (section?: SettingsSection) => void;
  onOpenSources: () => void;
  version: string;
}

export function MePage(props: MePageProps) {
  const { width } = useWindowDimensions();
  const inner = Math.min(1240, width - 56);
  const stacked = inner < 980;
  const [badgeCount, setBadgeCount] = useState<[number, number]>([0, ACHIEVEMENTS.length]);
  const toggleIdentity = (key: UserIdentity) => {
    const next = props.identity.includes(key) ? props.identity.filter((item) => item !== key) : [...props.identity, key];
    props.onChangeIdentity(next.length ? next : ["viewer"]);
  };
  const settings: Array<{ icon: typeof Eye; title: string; right?: React.ReactNode; onPress: () => void; testID: string }> = [
    { icon: Palette, title: "外观与配色", onPress: () => props.onOpenPreferences("appearance"), testID: "me-appearance" },
    { icon: Eye, title: "隐私模式（截图时隐藏头像和名字）", right: <Switch on={props.privacy} />, onPress: props.onTogglePrivacy, testID: "me-privacy" },
    { icon: Funnel, title: "推荐流过滤", onPress: () => props.onOpenPreferences("feed"), testID: "me-feed" },
    { icon: RefreshCw, title: "读取设置", onPress: () => props.onOpenPreferences("reading"), testID: "me-reading" },
    { icon: Database, title: "导出 / 导入 / 换电脑", onPress: () => props.onOpenPreferences("data"), testID: "me-data" },
    { icon: Sparkles, title: "AI", onPress: () => props.onOpenPreferences("ai"), testID: "me-ai" },
    { icon: Settings, title: "更多设置", onPress: () => props.onOpenPreferences("usage"), testID: "me-more" },
    { icon: Info, title: "关于与更新", right: <Text style={st.meta}>{props.version}</Text>, onPress: () => props.onOpenPreferences("about"), testID: "me-about" },
  ];
  return (
    <ScrollView contentContainerStyle={[st.page, { width: inner }]} testID="me-page">
      <View style={[st.split, stacked && { flexDirection: "column" }]}>
        <View style={[st.meLeft, !stacked && { width: 380 }]}>
          <View style={[st.card, st.cardPad]}>
            <View style={st.meHead}>
              <View>
                {props.avatar && !props.privacy ? <Image source={{ uri: props.avatar }} style={st.meAvatar} />
                  : <View style={[st.meAvatar, st.avatar, { backgroundColor: color.surfaceMuted }]}><UserRound color={color.textSecondary} size={30} strokeWidth={2} /></View>}
                <View style={[st.meDot, { backgroundColor: props.dot }]} />
              </View>
              <View style={st.grow}>
                <Text numberOfLines={1} style={st.meName}>{props.name}</Text>
                <Text numberOfLines={1} style={st.meta}>{props.note}</Text>
              </View>
            </View>
            <Text style={[st.meta, { marginTop: 22 }]}>我用它来</Text>
            <View style={st.chipsWrap}>
              {IDENTITY_CARDS.map((item) => {
                const on = props.identity.includes(item.key);
                return (
                  <Pressable key={item.key} accessibilityRole="checkbox" accessibilityState={{ checked: on }} aria-checked={on} onPress={() => toggleIdentity(item.key)}
                    style={[st.chip, on && st.chipOn, pointer]} testID={`me-identity-${item.key}`}>
                    {on ? <Check color={ON} size={13} strokeWidth={3} /> : null}
                    <Text style={[st.chipText, on && { color: ON }]}>{item.title}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
          <View style={[st.card, st.cardPad]}>
            <Head more={{ label: "账号与采集", go: props.onOpenSources }} title="已连接" />
            {props.platforms.map((item) => (
              <View key={item.key} style={st.platformRow}>
                <View style={[st.dotSmall, { backgroundColor: item.on ? color.green : color.frame }]} />
                <Text style={st.platformName}>{item.label}</Text>
                <Text numberOfLines={1} style={[st.meta, st.grow]}>{item.note}</Text>
                {item.on ? (
                  <Pressable accessibilityLabel={`管理${item.label}`} accessibilityRole="button" onPress={item.onPress} style={pointer}><ChevronRight color={color.textMuted} size={16} strokeWidth={2} /></Pressable>
                ) : <Button icon={Plus} label="添加" onPress={item.onPress} />}
              </View>
            ))}
            <Pressable accessibilityRole="switch" accessibilityState={{ checked: props.autoSync }} onPress={props.onToggleAutoSync} style={[st.autoRow, pointer]} testID="me-auto-sync">
              <Text style={st.rowTitle}>回到前台时自动同步</Text>
              <Switch on={props.autoSync} />
            </Pressable>
          </View>
        </View>
        <View style={[st.grow, { gap: 18 }]}>
          <View style={[st.card, st.cardPad]}>
            <Head sub={`${badgeCount[0]} / ${badgeCount[1]}`} title="徽章" />
            <View style={{ marginTop: 16 }}><BadgeGrid limit={stacked ? 11 : 17} onCount={(got, total) => setBadgeCount((current) => current[0] === got ? current : [got, total])} /></View>
          </View>
          <View style={[st.card, { paddingHorizontal: 24, paddingVertical: 6 }]}>
            {settings.map((item, index) => {
              const Icon = item.icon;
              return (
                <Pressable key={item.title} accessibilityRole="button" onPress={item.onPress} {...fx({ hover: "tint" })} style={[st.setRow, index > 0 && st.setRowLine, pointer]} testID={item.testID}>
                  <Icon color={color.textSecondary} size={18} strokeWidth={2} />
                  <Text style={[st.rowTitle, st.grow]}>{item.title}</Text>
                  {item.right ?? <ChevronRight color={color.textMuted} size={16} strokeWidth={2} />}
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

function Switch({ on }: { on: boolean }) {
  return <View style={[st.switch, on && st.switchOn]}><View style={[st.knob, on && st.knobOn]} /></View>;
}

// ---------- 搜索 ----------

export interface SearchPageProps {
  query: string;
  records: PersonalRecordCollection;
  chatMessages: ChatMessage[];
  chatConversations: ChatConversationSummary[];
  privacy: boolean;
  connection: ExploreConnection | null;
  owner: string | null;
  onPlay: (record: PersonalVideoRecord, list: PersonalVideoRecord[]) => void;
  onSearchDouyin: (query: string) => void;
  onOpenChat: () => void;
  onAskAi: () => void;
  onQuery: (query: string) => void;
}

const SOURCE_LABEL = { watch_history: "看过", liked_videos: "喜欢", favorite_videos: "收藏" } as const;

export function SearchPage(props: SearchPageProps) {
  const { query, privacy } = props;
  const q = query.trim();
  const { width } = useWindowDimensions();
  const inner = Math.min(1240, width - 56);
  const stacked = inner < 980;
  const [scope, setScope] = useState<"all" | "mine" | "chat">("all");
  const mine = useMemo(() => {
    if (!q) return [];
    const seen = new Set<string>();
    const rows: Array<{ record: PersonalVideoRecord; label: string }> = [];
    for (const type of ["liked_videos", "favorite_videos", "watch_history"] as const) {
      for (const record of searchRecords(props.records[type], q)) {
        const key = record.videoId ?? record.id;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ record, label: SOURCE_LABEL[type] });
      }
    }
    return rows;
  }, [props.records, q]);
  const chats = useMemo(() => {
    if (!q || privacy) return [];
    const lower = q.toLowerCase();
    const names = new Map(props.chatConversations.map((row) => [row.id, row]));
    return props.chatMessages.filter((message) => message.text?.toLowerCase().includes(lower)).slice(-30).reverse()
      .map((message) => ({ message, row: message.conversationId ? names.get(message.conversationId) ?? null : null }));
  }, [privacy, props.chatConversations, props.chatMessages, q]);
  const leftWidth = inner - (stacked ? 0 : 400);
  const tileGap = 16;
  const perRow = Math.max(2, Math.floor((leftWidth + tileGap) / (150 + tileGap)));
  const tileWidth = Math.floor(((leftWidth - tileGap * (perRow - 1)) / perRow) * 10) / 10;
  const list = mine.map((row) => row.record);

  const results = !q ? (
    <View style={[st.card, st.cardPad, st.searchEmpty]}>
      <Search color={color.textMuted} size={28} strokeWidth={1.8} />
      <Text style={st.rowTitle}>在顶上输入，一次搜三个地方</Text>
      <Text style={st.meta}>我看过、点赞、收藏的视频 · 我的聊天 · 抖音上的视频和用户</Text>
      {props.connection ? null : <Text style={st.meta}>连上采集器后还能直接搜抖音。</Text>}
    </View>
  ) : <>
    <View style={st.chipsWrap}>
      {([["all", "全部"], ["mine", `我看过的 ${mine.length}`], ["chat", `聊天 ${chats.length}`]] as const).map(([key, label]) => (
        <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: scope === key }} onPress={() => setScope(key)} style={[st.chip, scope === key && st.chipOn, pointer]}>
          <Text style={[st.chipText, scope === key && { color: ON }]}>{label}</Text>
        </Pressable>
      ))}
      <Pressable accessibilityRole="button" onPress={() => props.onSearchDouyin(q)} style={[st.chip, pointer]} testID="search-douyin">
        <Text style={st.chipText}>去抖音搜「{q}」</Text>
      </Pressable>
    </View>
    {scope !== "chat" ? <>
      <Head sub={`${mine.length} 条`} title="我看过的" />
      {mine.length ? (
        <View style={st.tiles}>
          {mine.slice(0, scope === "mine" ? 60 : perRow * 2).map(({ record, label }) => (
            <Tile key={record.id} connection={props.connection} label={label} meta={`${label} · ${formatShortDate(record.occurredAt)}`} onPress={() => props.onPlay(record, list)}
              owner={props.owner} privacy={privacy} record={record} width={tileWidth} />
          ))}
        </View>
      ) : <Text style={st.meta}>没在看过、喜欢、收藏里找到「{q}」。</Text>}
    </> : null}
    {scope !== "mine" ? <>
      <Head more={chats.length ? { label: "去消息", go: props.onOpenChat } : undefined} sub={privacy ? "隐私模式下不搜聊天" : `${chats.length} 条`} title="我的聊天" />
      {chats.length ? (
        <View style={st.card}>
          {chats.slice(0, scope === "chat" ? 30 : 5).map(({ message, row }, index) => (
            <View key={message.id} style={[st.chatHit, index > 0 && st.setRowLine]}>
              <Avatar index={index} name={row?.name ?? message.senderName} size={36} uri={row?.avatarUrl} />
              <View style={st.grow}>
                <Text numberOfLines={1} style={st.rowTitle}>{row?.name ?? message.conversationName ?? "聊天"}</Text>
                <Text numberOfLines={1} style={st.chatText}>{message.senderName ? `${message.senderName}：` : ""}{message.text}</Text>
              </View>
              <Text style={st.meta}>{formatShortDate(message.sentAt)}</Text>
            </View>
          ))}
        </View>
      ) : privacy ? null : <Text style={st.meta}>聊天里没有「{q}」。</Text>}
    </> : null}
  </>;

  return (
    <ScrollView contentContainerStyle={[st.page, { width: inner }]} testID="search-page">
      <View style={[st.split, stacked && { flexDirection: "column" }]}>
        <View style={[st.grow, { gap: 14 }]}>{results}</View>
        <View style={[{ gap: 18 }, !stacked && { width: 380 }]}>
          <View style={[st.card, st.cardPad, st.aiCard]}>
            <View style={st.head}><Sparkles color={ON} size={18} strokeWidth={2} /><Text style={[st.h2, { color: ON }]}>问 AI</Text></View>
            <Text style={st.aiText}>{q ? `根据你看过和收藏的内容回答「${q}」相关的问题，回答里带出处。` : "问它你看过什么、常看谁、某个视频说了什么。"}</Text>
            <Button icon={MessageCircle} kind="white" label="打开 AI 助手" onPress={props.onAskAi} testID="search-ask-ai" />
          </View>
          {props.connection ? <HotTopicsCard connection={props.connection} onSearch={(topic) => { props.onQuery(topic); props.onSearchDouyin(topic); }} /> : null}
          {q ? null : (
            <View style={[st.card, st.cardPad]}>
              <Head title="也可以这样搜" />
              {["抖音主页链接：直接打开这个人的主页", "视频链接：直接打开这条视频", "#话题：按话题搜你看过的"].map((line) => (
                <View key={line} style={st.tipRow}><UsersRound color={color.textMuted} size={15} strokeWidth={2} /><Text style={st.meta}>{line}</Text></View>
              ))}
            </View>
          )}
        </View>
      </View>
    </ScrollView>
  );
}

const st = StyleSheet.create({
  page: { alignSelf: "center", paddingTop: 12, paddingBottom: 48, gap: 22 },
  grow: { flex: 1, minWidth: 0 },
  h1: { color: color.text, fontSize: 28, fontWeight: "600" },
  h2: { color: color.text, fontSize: 17, fontWeight: "600" },
  sub: { color: color.textMuted, fontSize: 14, marginTop: 6 },
  meta: { color: color.textMuted, fontSize: 12, marginTop: 2 },
  metaStrong: { color: color.textSecondary, fontSize: 13 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  headSub: { color: color.textMuted, fontSize: 13 },
  more: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 2 },
  moreText: { color: color.textMuted, fontSize: 13 },
  card: { borderWidth: 1, borderColor: color.border, borderRadius: 20, backgroundColor: color.surface, overflow: "hidden" },
  cardPad: { padding: 22 },
  btn: { height: 36, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 16, borderRadius: 18, borderWidth: 1, borderColor: color.frame, backgroundColor: color.surface },
  btnSolid: { backgroundColor: color.accentAction, borderColor: color.accentAction },
  btnWhite: { backgroundColor: "#FFFFFF", borderColor: "#FFFFFF" },
  btnGhost: { backgroundColor: "transparent", borderColor: "rgba(255,255,255,0.35)" },
  btnText: { fontSize: 14, fontWeight: "500" },
  disabled: { opacity: 0.45 },
  hello: { flexDirection: "row", alignItems: "center", gap: 12 },
  syncNote: { flexDirection: "row", alignItems: "center", gap: 6 },
  dotSmall: { width: 7, height: 7, borderRadius: 4 },
  split: { flexDirection: "row", gap: 20 },
  year: { position: "relative", overflow: "hidden", borderRadius: 24, paddingHorizontal: 32, paddingVertical: 28, backgroundColor: color.black },
  yearCovers: { position: "absolute", right: -40, top: -30, width: 340, flexDirection: "row", flexWrap: "wrap", gap: 10, transform: [{ rotate: "-8deg" }], opacity: 0.9 },
  yearKicker: { color: ON_SOFT, fontSize: 14 },
  yearRow: { flexDirection: "row", alignItems: "baseline", gap: 8, marginTop: 8 },
  yearNumber: { color: ON, fontSize: 64, fontWeight: "700", letterSpacing: -1 },
  yearUnit: { color: ON, fontSize: 20, fontWeight: "500" },
  yearStats: { flexDirection: "row", flexWrap: "wrap", gap: 22, marginTop: 10, maxWidth: 420 },
  yearStat: { color: ON_SOFT, fontSize: 14 },
  yearStrong: { color: ON, fontWeight: "600" },
  yearActions: { position: "absolute", left: 32, right: 32, bottom: 28, flexDirection: "row", flexWrap: "wrap", gap: 10 },
  sideCol: { gap: 20 },
  sparkRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 14 },
  rowTitle: { color: color.text, fontSize: 14, fontWeight: "500" },
  tag: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: color.cyanSoft },
  tagText: { color: color.accentAction, fontSize: 12, fontWeight: "500" },
  medal: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 20, paddingVertical: 16 },
  medalEmpty: { width: 56, height: 56, borderRadius: 28, borderWidth: 1, borderStyle: "dashed", borderColor: color.frame },
  medalKicker: { color: color.accentAction, fontSize: 12, fontWeight: "500" },
  creatorStrip: { flexDirection: "row", alignItems: "center", gap: 36, paddingHorizontal: 24, paddingVertical: 16 },
  stripNumber: { color: color.text, fontSize: 22, fontWeight: "600", marginTop: 2 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 16, marginTop: -8 },
  cover: { position: "relative", overflow: "hidden", borderRadius: 14 },
  coverTitle: { position: "absolute", left: 10, right: 10, top: 30, color: ON, fontSize: 14, fontWeight: "600", lineHeight: 19 },
  coverBadge: { position: "absolute", right: 8, top: 8, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: "rgba(0,0,0,0.4)", color: ON, fontSize: 11 },
  coverLabel: { right: undefined, left: 8 },
  coverBar: { position: "absolute", left: 0, right: 0, bottom: 0, height: 4, backgroundColor: "rgba(255,255,255,0.3)" },
  coverBarFill: { height: 4, backgroundColor: ON },
  tileTitle: { color: color.text, fontSize: 13, marginTop: 8 },
  avatar: { alignItems: "center", justifyContent: "center" },
  people: { flexDirection: "row", gap: 12, marginTop: 16 },
  person: { flex: 1, minWidth: 0, alignItems: "center" },
  personName: { color: color.text, fontSize: 12, marginTop: 6, maxWidth: "100%" },
  chipsWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  chip: { height: 32, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, borderRadius: 16, backgroundColor: color.surfaceMuted },
  chipOn: { backgroundColor: color.accentAction },
  chipText: { color: color.textSecondary, fontSize: 13 },
  chipCount: { color: color.textMuted },
  // 选身份
  pickerWrap: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingVertical: 40, paddingHorizontal: 24 },
  pickerLogo: { width: 64, height: 64, borderRadius: 16 },
  pickerTitle: { color: color.text, fontSize: 30, fontWeight: "600", marginTop: 22 },
  pickerSub: { color: color.textMuted, fontSize: 15, marginTop: 8 },
  pickerCards: { flexDirection: "row", gap: 20, marginTop: 36 },
  pickerCard: { minHeight: 240, padding: 26, borderWidth: 2, borderColor: color.border, borderRadius: 20, backgroundColor: color.surface },
  pickerCardOn: { borderColor: color.accentAction },
  pickerIcon: { width: 52, height: 52, alignItems: "center", justifyContent: "center", borderRadius: 16, backgroundColor: color.cyanSoft },
  pickerCardTitle: { color: color.text, fontSize: 19, fontWeight: "600", marginTop: 22 },
  pickerCardText: { color: color.textMuted, fontSize: 14, lineHeight: 22, marginTop: 8 },
  pickerCheck: { position: "absolute", right: 20, top: 20, width: 26, height: 26, alignItems: "center", justifyContent: "center", borderRadius: 13, borderWidth: 2, borderColor: color.frame },
  pickerCheckOn: { borderColor: color.accentAction, backgroundColor: color.accentAction },
  pickerGo: { height: 48, flexDirection: "row", alignItems: "center", gap: 8, marginTop: 40, paddingHorizontal: 32, borderRadius: 24, backgroundColor: color.accentAction },
  pickerGoText: { color: ON, fontSize: 15, fontWeight: "500" },
  pickerLink: { color: color.textMuted, fontSize: 13, marginTop: 16 },
  underline: { textDecorationLine: "underline" },
  // 我
  meLeft: { gap: 18 },
  meHead: { flexDirection: "row", alignItems: "center", gap: 16 },
  meAvatar: { width: 64, height: 64, borderRadius: 32 },
  meDot: { position: "absolute", right: 2, bottom: 2, width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: color.surface },
  meName: { color: color.text, fontSize: 22, fontWeight: "600" },
  platformRow: { minHeight: 36, flexDirection: "row", alignItems: "center", gap: 12, marginTop: 10 },
  platformName: { width: 56, color: color.text, fontSize: 14, fontWeight: "500" },
  autoRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.borderSoft },
  setRow: { height: 54, flexDirection: "row", alignItems: "center", gap: 14 },
  setRowLine: { borderTopWidth: 1, borderTopColor: color.borderSoft },
  switch: { width: 40, height: 24, borderRadius: 12, backgroundColor: color.frame, justifyContent: "center", paddingHorizontal: 3 },
  switchOn: { backgroundColor: color.accentAction },
  knob: { width: 18, height: 18, borderRadius: 9, backgroundColor: "#FFFFFF" },
  knobOn: { alignSelf: "flex-end" },
  // 搜索
  searchEmpty: { alignItems: "center", gap: 8, paddingVertical: 48 },
  chatHit: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, paddingVertical: 12 },
  chatText: { color: color.textSecondary, fontSize: 13, marginTop: 2 },
  aiCard: { gap: 12, backgroundColor: color.black, borderColor: color.black },
  aiText: { color: ON_SOFT, fontSize: 14, lineHeight: 22 },
  tipRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
});
