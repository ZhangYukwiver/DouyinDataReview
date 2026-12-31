import React, { useEffect, useMemo, useRef, useState } from "react";
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text as RNText, TextInput, type TextProps, useWindowDimensions, View } from "react-native";
import {
  ArrowRight, BookOpen, ChartColumn, Check, ChevronRight, Database, Eye, Flame, Funnel, Info, LayoutGrid, MessageCircle, Palette,
  Plus, RefreshCw, Search, Settings, Sparkles, UserRound, UsersRound,
} from "lucide-react-native";

import type { ChatConversationSummary, ChatMessage } from "../../domain/chatRecords";
import { buildSparks, SPARK_LIT_DAYS } from "../../domain/chatSparks";
import { progressPercentOf } from "../../domain/profile";
import type { PersonalRecordCollection, PersonalVideoRecord } from "../../domain/personalRecords";
import type { UserIdentity } from "../../services/appStyle";
import { closeExplore, readExplore, type ExploreConnection } from "../../services/explorer";
import { useRecordCover } from "../../services/recordCovers";
import { getKnowledgeModel, searchVideoPassages, type VideoPassageHit } from "../../services/knowledge";
import { buildVideoLibrary, filterVideos, findVideos, passageTerms, suggestTerms, videoQuery, VIDEO_SOURCES, type VideoMatch, type VideoType } from "../../services/videoSearch";
import { mergeVideoMatches, semanticQuery, similarVideos } from "../../services/videoSemantic";
import { useVideoSemantic } from "./useVideoSemantic";
import { useVideoAutoIndex } from "./useVideoAutoIndex";
import { BadgeGrid } from "./AchievementShelf";
import { ACHIEVEMENTS, useAchievements } from "./achievements";
import { useCreator } from "./CreatorKit";
import { HotTopicsCard } from "./HotTopicsCard";
import type { WorkspaceViewKey } from "./LegacyContentWorkspace";
import { fallbackColor, formatCompactNumber, formatDuration, formatShortDate } from "./LibraryMediaTile";
import { LocalChatReport } from "./LocalChatReport";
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
        : <Text numberOfLines={width < 80 ? 2 : 3} style={[st.coverTitle, width < 80 && st.searchCoverTitle]}>{privacy ? "" : record.title}</Text>}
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

function Head({ title, sub, more }: { title: string; sub?: string; more?: { label: string; go: () => void; testID?: string } }) {
  return (
    <View style={st.head}>
      <Text accessibilityRole="header" style={st.h2}>{title}</Text>
      {sub ? <Text style={st.headSub}>{sub}</Text> : null}
      {more ? (
        <Pressable accessibilityRole="button" onPress={more.go} testID={more.testID} style={[st.more, pointer]}>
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
      <View style={st.pickerImports}>
        {connected ? null : (
          <Pressable accessibilityRole="link" onPress={onImport} style={pointer}>
            <Text style={st.pickerLink}>已经有导出的档案？<Text style={st.underline}>直接导入</Text></Text>
          </Pressable>
        )}
        {web && <LocalChatReport>{open => <Pressable accessibilityRole="button" onPress={open} style={pointer}>
          <Text style={[st.pickerLink, st.underline]}>导入微信 / QQ 单聊</Text>
        </Pressable>}</LocalChatReport>}
      </View>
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
  searchConnection: ExploreConnection | null;
  pageWidth: number;
  showInput: boolean;
  onPlay: (record: PersonalVideoRecord, list: PersonalVideoRecord[], startMs?: number) => void;
  onSearchDouyin: (query: string) => void;
  onOpenChat: () => void;
  onAskAi: () => void;
  onQuery: (query: string) => void;
}

const FILTERS = { all: "全部", ...VIDEO_SOURCES, chat: "聊天正文" };
const TYPES = { all: "全部类型", video: "视频", image: "图文" };
const SEARCH_MODES = { combined: "综合", semantic: "按大意", keyword: "仅关键词" };
type SearchFilter = keyof typeof FILTERS;
const highlightPattern = (terms: string[]) => new RegExp(`(${terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
const highlight = (text: string, pattern: RegExp) => text.split(pattern).map((part, i) => i % 2 ? <Text key={i} style={st.mark}>{part}</Text> : part);

function useVideoPassages(connection: ExploreConnection | null, owner: string | null, terms: string[], library: ReturnType<typeof buildVideoLibrary>) {
  const [reply, setReply] = useState<{ terms: string[]; hits: VideoPassageHit[]; analyzedVideos?: number; error?: string }>();
  useEffect(() => {
    if (!connection || !owner || !terms.length) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        let result = await searchVideoPassages(connection, owner, terms, signal);
        const words = result.analyzedVideos ? passageTerms(terms) : [];
        if (words.length) {
          const first = findVideos(library, terms, result.hits)[0];
          if (!first || first.related || first.fuzzy) {
            result = await searchVideoPassages(connection, owner, words, signal);
          }
        }
        if (!controller.signal.aborted) setReply({ terms, ...result });
      } catch {
        if (!controller.signal.aborted) setReply({ terms, hits: [], error: "暂时无法搜索解析原文，仍可查找本机记录和聊天。" });
      }
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [connection, owner, terms, library]);
  return connection && owner && terms.length && reply?.terms === terms ? reply : undefined;
}

function ResolveShortLink({ link, connection, onQuery }: { link: string; connection: ExploreConnection | null; onQuery: (query: string) => void }) {
  const [state, setState] = useState<"idle" | "pending" | "failed">("idle");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [connection, link]);
  async function resolve() {
    if (!connection || state === "pending") return;
    const controller = new AbortController();
    request.current = controller;
    setState("pending");
    try {
      const page = await readExplore(connection, { kind: "detail", link }, controller.signal);
      void closeExplore(connection, [page.sessionId]).catch(() => {});
      const id = page.video?.videoId;
      if (!id || !/^\d{8,24}$/u.test(id)) throw new Error();
      if (!controller.signal.aborted) onQuery(id);
    } catch {
      if (!controller.signal.aborted) setState("failed");
    }
  }
  return <View style={[st.card, st.cardPad, { alignItems: "flex-start", gap: 10 }]}>
    <Text style={st.metaStrong}>{state === "failed" ? "短链接解析失败，请重试或粘贴作品编号。" : "本机没有保存这条短链接。请粘贴作品长链接或编号。"}{connection ? "也可以联网向抖音查询作品编号。" : ""}</Text>
    {connection ? <Button label={state === "pending" ? "正在解析…" : "联网解析短链接"} disabled={state === "pending"} onPress={resolve} /> : null}
  </View>;
}

function VideoResult({ row, pattern: exactPattern, play, owner, scope, onQuery }: {
  row: VideoMatch; pattern: RegExp; play: (startMs?: number) => void; owner: string | null; scope: SearchFilter; onQuery: (query: string) => void;
}) {
  const { record, sources, watchedAt } = row;
  const pattern = row.related ?? row.fuzzy ? highlightPattern(row.related ?? row.fuzzy!) : exactPattern;
  const passages = row.passages.filter(hit => !["transcript", "subtitle", "script", "notes"].includes(scope) || hit.kind === scope);
  const labels = sources.map(source => source === "watch_history" && watchedAt ? `${formatShortDate(watchedAt)} 看过` : VIDEO_SOURCES[source]);
  return <View style={[st.card, st.videoResult]}>
    {row.related ? <View style={st.searchFilters}>
      <Text style={st.metaStrong}>可能相关 · 按「{row.related.join(" + ")}」匹配</Text>
      <Pressable accessibilityRole="button" onPress={() => onQuery(row.related!.join(" "))} style={pointer}><Text style={st.moreText}>用这些词搜</Text></Pressable>
    </View> : null}
    <Pressable accessibilityRole="button" accessibilityLabel={`打开${record.title}`} disabled={!record.url} onPress={() => play()} style={[st.videoInfo, record.url && pointer]}>
      <Cover record={record} connection={null} owner={owner} width={60} height={80} privacy={false} />
      <View style={[st.grow, { gap: 6 }]}>
        <Text style={st.resultTitle}>{highlight(record.title, pattern)}</Text>
        {record.author ? <Text style={st.metaStrong}>{highlight(record.author, pattern)}</Text> : null}
        <View style={st.searchFilters}>
          {row.fuzzy ? <View style={[st.tag, st.tagMuted]}><Text style={[st.tagText, st.tagMutedText]}>可能相关</Text></View> : null}
          {row.semantic ? <View style={st.tag}><Sparkles color={color.accentAction} size={11} strokeWidth={2} /><Text style={st.tagText}>{row.passages.length ? "内容相近" : "标题相近"}</Text></View> : null}
          <Text style={st.meta}>{labels.join(" · ")}{record.url ? "" : "  ·  缺少作品链接"}</Text>
        </View>
      </View>
      {record.url ? <ChevronRight color={color.textMuted} size={16} /> : null}
    </Pressable>
    {row.details.map(([detail, label]) => <Text key={detail} style={st.metaStrong}>{label} · {highlight(detail, pattern)}</Text>)}
    {passages.map(hit => <View key={hit.kind} style={st.passage}>
      <Text style={st.meta}>{VIDEO_SOURCES[hit.kind]}{hit.semantic ? hit.kind === "script" ? "屏幕文字 · 意思相近" : " · 意思相近" : ""}{hit.count > 1 ? ` · 命中 ${hit.count} 处` : ""}{hit.count > hit.matches.length ? `，展示 ${hit.matches.length} 处` : ""}</Text>
      {hit.matches.map(({ quote, startMs }, i) => <View style={st.quoteLine} key={i}>
        <Text selectable style={st.quote}>{highlight(quote, pattern)}</Text>
        {web && record.url && record.mediaType !== "image" && startMs !== null ? <Pressable accessibilityRole="button" onPress={() => play(startMs)} style={[st.timeButton, pointer]}>
          <Text style={st.timeText}>从 {formatDuration(Math.floor(startMs / 1000))} 播放</Text>
        </Pressable> : null}
      </View>)}
    </View>)}
  </View>;
}

export function SearchPage(props: SearchPageProps) {
  const { query, privacy } = props;
  const q = privacy ? "" : query.trim();
  const inner = Math.min(1240, props.pageWidth - (props.pageWidth < 720 ? 28 : 56));
  const stacked = inner < 980;
  const [scope, setScope] = useState<SearchFilter>("all");
  const [month, setMonth] = useState("");
  const [type, setType] = useState<VideoType>("all");
  const [mode, setMode] = useState<keyof typeof SEARCH_MODES>("combined");
  const [refresh, refreshContent] = useState(0);
  const preference = `content-insights.video-semantic.${props.owner}`;
  const [enabled, setEnabled] = useState(() => {
    try { return web && !!props.owner && globalThis.localStorage?.getItem(preference) === "on"; }
    catch { return false; }
  });
  // 模型已经在本机、用户也没关过，就直接用「综合」；首次下载仍要手动开
  useEffect(() => {
    if (enabled || !web || !props.owner || !props.searchConnection) return;
    try { if (globalThis.localStorage?.getItem(preference) === "off") return; } catch { return; }
    const controller = new AbortController();
    getKnowledgeModel(props.searchConnection, controller.signal)
      .then(model => { if (model.status === "ready" && !controller.signal.aborted) setEnabled(true); }, () => {});
    return () => controller.abort();
  }, [enabled, preference, props.owner, props.searchConnection]);
  const toggleSemantic = (value: boolean) => {
    setMode("combined");
    setEnabled(value);
    try { globalThis.localStorage?.setItem(preference, value ? "on" : "off"); }
    catch { /* 浏览器不允许保存时，本次页面仍可使用。 */ }
  };
  const scroll = useRef<ScrollView>(null);
  const [limit, setLimit] = useState(20);
  const resetFilters = () => { setMonth(""); setType("all"); setScope("all"); };
  useEffect(() => {
    setLimit(20);
    scroll.current?.scrollTo({ y: 0, animated: false });
    if (!q) resetFilters();
  }, [q, scope, month, type, mode, enabled]);
  const { terms, shortLink } = useMemo(() => videoQuery(q), [q, refresh]);
  const pattern = useMemo(() => highlightPattern(terms), [terms]);
  const library = useMemo<ReturnType<typeof buildVideoLibrary>>(() => privacy ? new Map() : buildVideoLibrary(props.records, props.chatMessages, props.chatConversations),
    [props.records, props.chatMessages, props.chatConversations, privacy]);
  const months = useMemo(() => {
    const choices = new Set<string>();
    for (const item of library.values()) for (const key of item.watches.keys()) choices.add(key);
    return [...choices].sort().reverse();
  }, [library]);
  const connection = shortLink ? null : props.searchConnection;
  const reply = useVideoPassages(connection, props.owner, terms, library);
  const available = web && !privacy && props.owner && props.searchConnection;
  const description = semanticQuery(terms);
  const semantic = useVideoSemantic(enabled && available ? available : null, props.owner, library, mode === "keyword" ? "" : description, refresh);
  const autoIndex = useVideoAutoIndex(available ? props.searchConnection : null, props.owner, Boolean(available));
  const onlyMeaning = mode === "semantic" && !!semantic.scores;
  const pending = Boolean(connection && props.owner && terms.length && !reply) || semantic.searching;
  const keyword = useMemo(() => findVideos(library, terms, reply?.hits ?? []), [library, terms, reply]);
  const exactCount = keyword.filter(row => !row.fuzzy && !row.related).length;
  const suggestions = useMemo(() => !shortLink && exactCount < 5 ? suggestTerms(library, terms) : [], [library, terms, shortLink, exactCount]);
  const matches = useMemo(() => {
    if (!semantic.scores) return keyword;
    const related = similarVideos(library, semantic.scores, month, type);
    return onlyMeaning ? related : mergeVideoMatches(keyword, related);
  }, [library, keyword, semantic.scores, month, type, onlyMeaning]);
  const { videos, counts } = useMemo(() => filterVideos(library, matches, month, type), [library, matches, month, type]);
  const mine = useMemo(() => scope === "all" || scope === "chat" ? videos : videos.filter(row => row.sources.includes(scope)), [videos, scope]);
  const list = useMemo(() => mine.map(row => row.record), [mine]);
  const names = useMemo(() => new Map(props.chatConversations.map(row => [row.id, row])), [props.chatConversations]);
  const chats = useMemo(() => {
    if (!terms.length) return [];
    return props.chatMessages.filter(message => {
      const contact = message.conversationId ? names.get(message.conversationId) : null;
      if (!message.text || message.conversationType === "group" || contact?.kind === "group") return false;
      const text = [message.text, message.senderName, message.conversationName, contact?.name].join("\n").toLowerCase();
      return terms.every(term => text.includes(term));
    }).reverse();
  }, [props.chatMessages, terms, names]);
  const totals = { all: videos.length, ...counts, chat: chats.length };
  const filtered = month || type !== "all" || scope !== "all";
  const status = pending ? "正在搜索解析原文…" : !reply ? "当前仅搜索本机记录和聊天，未连接此账号的解析库。"
    : reply.error ?? (reply.analyzedVideos === 0 ? "当前账号暂无字幕、逐字稿、笔记和分镜可搜。"
    : reply.analyzedVideos ? `搜索本机记录和 ${reply.analyzedVideos} 个已解析作品的原文。` : "仅搜索本机记录和已生成的解析原文。");
  if (privacy) return <View style={st.searchEmpty}><Text style={st.metaStrong}>隐私模式已开启，关闭后可搜索本机记录。</Text></View>;
  // 搜索模式贴在结果上方，像顶栏一样的分段切换；没开语义时只留一个开启入口
  const showModes = enabled && (!q || !!description);
  const semanticControls = available && (enabled || !q || !!description) ? <View style={st.modeRow} testID="video-semantic">
    {showModes ? <View accessibilityRole="tablist" style={st.segment}>
      {(Object.keys(SEARCH_MODES) as (keyof typeof SEARCH_MODES)[]).map(key => <Pressable key={key} accessibilityRole="tab"
        accessibilityState={{ selected: mode === key }} aria-selected={mode === key} onPress={() => setMode(key)} style={[st.segmentItem, mode === key && st.segmentOn, pointer]}>
        <Text style={[st.segmentText, mode === key && st.segmentTextOn]}>{SEARCH_MODES[key]}</Text>
      </Pressable>)}
    </View> : null}
    {enabled ? <Text numberOfLines={1} style={[st.meta, st.grow, { marginTop: 0 }]}>{semantic.message}</Text>
      : <Text style={[st.meta, st.grow, { marginTop: 0 }]}>想不起标题？用自己的话描述视频，在本机按大意找。</Text>}
    {enabled && semantic.failed ? <Button label="重试" onPress={semantic.retry} />
      : enabled ? null : <Button icon={Sparkles} label="开启语义搜索" onPress={() => toggleSemantic(true)} />}
  </View> : null;
  const job = autoIndex.value;
  const jobState = !job || job.status === "off" ? "idle" : job.status === "running" ? "running" : job.status === "paused" ? "paused" : job.done >= job.total && job.total ? "done" : "idle";
  const indexCard = available ? <View style={[st.card, st.cardPad, { gap: 12 }]} testID="video-index-card">
    <View style={st.head}>
      <Database color={color.accentAction} size={18} strokeWidth={2} />
      <Text style={st.h2}>视频内容索引</Text>
      {enabled ? <Pressable accessibilityRole="button" onPress={() => toggleSemantic(false)} style={[st.more, pointer]}><Text style={st.moreText}>关闭语义搜索</Text></Pressable> : null}
    </View>
    <Text style={st.meta}>在本机把看过的视频转成文字，之后搜一句口播也能找到，5 分钟以上的排在最后。音频和搜索词不离开这台电脑。</Text>
    {job && jobState !== "idle" ? <>
      <View style={st.indexHead}>
        <Text style={st.indexNumber}>{job.done}<Text style={st.indexTotal}> / {job.total}</Text></Text>
        <Text style={[st.meta, jobState === "paused" && { color: color.accentAction }]}>{jobState === "running" ? job.message || "处理中" : jobState === "paused" ? "已暂停" : "已完成"}</Text>
      </View>
      <View style={st.track}><View style={[st.trackFill, { width: `${job.total ? Math.max(2, job.done * 100 / job.total) : 0}%` }]} /></View>
      <Text style={st.meta}>可搜 {job.indexed} · 没有口播 {job.empty}{job.skipped ? ` · 跳过 ${job.skipped}（无音轨或已下架）` : ""}{job.failed ? ` · 失败 ${job.failed}` : ""}</Text>
      {jobState === "paused" && job.message ? <Text style={st.metaStrong}>{job.message}</Text> : null}
    </> : null}
    <View style={st.searchFilters}>
      {jobState === "running" ? <Button label="暂停" onPress={autoIndex.pause} />
        : jobState === "paused" ? <Button kind="solid" label={job?.failed ? "继续并重试失败项" : "继续"} onPress={autoIndex.resume} />
        : <>
          {jobState === "done" && job?.failed ? <Button label="重试失败项" onPress={autoIndex.retry} /> : null}
          {([[100, "最近 100 条"], [500, "最近 500 条"], [0, "全部历史"]] as const).map(([limit, label]) =>
            <Button key={limit} kind={jobState === "idle" && limit === 100 ? "solid" : "line"} label={label} onPress={() => autoIndex.start(limit)} />)}
        </>}
    </View>
    {enabled && !semantic.failed ? <View style={[st.searchFilters, st.indexFoot]}>
      <Text style={[st.meta, st.grow]}>也可以在「解析视频」导入字幕，或在内容库批量解析。</Text>
      <Pressable accessibilityRole="button" onPress={() => refreshContent(v => v + 1)} style={pointer}><Text style={st.moreText}>刷新内容索引</Text></Pressable>
    </View> : null}
    {autoIndex.error ? <Text style={st.metaStrong}>{autoIndex.error}</Text> : null}
  </View> : null;
  const results = !terms.length ? (
    <View style={[st.card, st.cardPad, st.searchEmpty]}>
      <Search color={color.textMuted} size={28} strokeWidth={1.8} />
      <Text style={st.rowTitle}>找回刷过的抖音视频</Text>
      <Text style={st.meta}>试试标题、作者、话题、音乐、分享人、聊天对象，或粘贴作品链接和编号。</Text>
      <Text style={st.meta}>字幕、口播、笔记和分镜只搜索本机已有的内容。</Text>
    </View>
  ) : <>
    <View accessibilityRole="tablist" style={st.chipsWrap}>
      {(Object.keys(FILTERS) as SearchFilter[]).filter(key => key === "all" || key === scope || totals[key]).map(key => (
        <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: scope === key }} aria-selected={scope === key} onPress={() => setScope(key)} style={[st.chip, scope === key && st.chipOn, pointer]}>
          <Text style={[st.chipText, scope === key && { color: ON }]}>{FILTERS[key]} {totals[key]}</Text>
        </Pressable>
      ))}
    </View>
    {suggestions.length ? <View style={st.searchFilters} testID="search-suggestions">
      <Text style={st.metaStrong}>你是不是要找</Text>
      {suggestions.map(item => <Pressable key={item.query} accessibilityRole="button" onPress={() => props.onQuery(item.query)} style={[st.suggest, pointer]}>
        <Text style={st.suggestText}>{item.query}</Text><Text style={st.meta}>{item.count} 条</Text>
      </Pressable>)}
    </View> : null}
    {shortLink && !matches.length ? <ResolveShortLink key={q} link={shortLink} connection={props.searchConnection} onQuery={props.onQuery} /> : null}
    {scope !== "chat" ? <>
      <View style={st.searchFilters}>
        {web ? <select aria-label="观看月份" value={month} onChange={event => setMonth(event.target.value)}
          style={{ fontFamily: font.body, height: 32, fontSize: 13, padding: "0 10px", borderRadius: 16, border: `1px solid ${color.frame}`, backgroundColor: color.surface, color: color.text }}>
          <option value="">全部观看月份</option>
          {months.map(value => <option key={value} value={value}>{value.replace("-", " 年 ")} 月看过</option>)}
        </select> : <ScrollView horizontal contentContainerStyle={{ gap: 8 }}>{["", ...months].map(value =>
          <Button key={value} label={value ? `${value} 看过` : "全部观看月份"} kind={month === value ? "solid" : "line"} onPress={() => setMonth(value)} />)}</ScrollView>}
        {(Object.keys(TYPES) as VideoType[]).map(key => <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: type === key }}
          onPress={() => setType(key)} style={[st.chip, type === key && st.chipOn, pointer]}>
          <Text style={[st.chipText, type === key && { color: ON }]}>{TYPES[key]}</Text>
        </Pressable>)}
        {filtered ? <Pressable accessibilityRole="button" onPress={resetFilters} style={pointer}><Text style={st.moreText}>清除筛选</Text></Pressable> : null}
      </View>
      <Head sub={`${mine.length} 条`} title="抖音作品" more={{ label: "去抖音搜", go: () => props.onSearchDouyin(q), testID: "search-douyin" }} />
      {!shortLink ? <Text accessibilityLiveRegion="polite" style={st.meta}>{semantic.searching ? "正在按大意查找…" : onlyMeaning ? "按标题、话题、字幕和口播的相似程度显示，最多 100 个作品。" : status}</Text> : null}
      {mine.slice(0, limit).map(row => <VideoResult key={row.key} row={row} pattern={pattern} owner={props.owner} scope={scope} onQuery={props.onQuery}
        play={startMs => props.onPlay(row.record, list, startMs)} />)}
      {mine.length > limit ? <Button label={`查看更多（剩余 ${mine.length - limit} 条）`} onPress={() => setLimit(limit + 20)} /> : null}
      {!mine.length && !pending && (!shortLink || matches.length) ? <Text style={st.meta}>{filtered ? "当前筛选下没有匹配的作品，试试清除筛选。" : "本机没找到匹配的作品，试试其他线索。"}</Text> : null}
    </> : null}
    {scope === "all" || scope === "chat" ? <>
      <Head more={chats.length ? { label: "去消息", go: props.onOpenChat } : undefined} sub={`${chats.length} 条`} title="我的聊天" />
      {chats.length ? (
        <View style={st.card}>
          {chats.slice(0, scope === "chat" ? limit : 5).map((message, index) => {
            const row = message.conversationId ? names.get(message.conversationId) : null;
            return <View key={message.id} style={[st.chatHit, index > 0 && st.setRowLine]}>
              <Avatar index={index} name={row?.name ?? message.senderName} size={36} uri={row?.avatarUrl} />
              <View style={st.grow}>
                <Text numberOfLines={1} style={st.rowTitle}>{highlight(row?.name ?? message.conversationName ?? "聊天", pattern)}</Text>
                <Text style={st.chatText}>{highlight(`${message.senderName ? `${message.senderName}：` : ""}${message.text ?? ""}`, pattern)}</Text>
              </View>
              <Text style={st.meta}>{formatShortDate(message.sentAt)}</Text>
            </View>;
          })}
        </View>
      ) : <Text style={st.meta}>聊天里没有「{q}」。</Text>}
      {scope === "chat" && chats.length > limit ? <Button label="更多聊天记录" onPress={() => setLimit(limit + 20)} /> : null}
    </> : null}
  </>;

  return (
    <ScrollView ref={scroll} contentContainerStyle={[st.page, { width: inner }]} testID="search-page">
      {props.showInput ? <TextInput testID="video-search-input" accessibilityLabel="搜索抖音记录" placeholder="搜标题、聊天对象、原文、链接或编号" placeholderTextColor={color.textMuted}
        style={[st.card, st.searchInput]} value={query} onChangeText={props.onQuery} /> : null}
      <View style={[st.split, stacked && { flexDirection: "column" }]}>
        <View style={[!stacked && st.grow, { gap: 14 }]}>{semanticControls}{results}</View>
        <View style={[{ gap: 18 }, !stacked && { width: 380 }]}>
          {indexCard}
          <View style={[st.card, st.cardPad, st.aiCard]}>
            <View style={st.head}><Sparkles color={ON} size={18} strokeWidth={2} /><Text style={[st.h2, { color: ON }]}>问 AI</Text></View>
            <Text style={st.aiText}>{q ? `根据你看过和收藏的内容回答「${q}」相关的问题，回答里带出处。` : "问它你看过什么、常看谁、某个视频说了什么。"}</Text>
            <Button icon={MessageCircle} kind="white" label="打开 AI 助手" onPress={props.onAskAi} testID="search-ask-ai" />
          </View>
          {!q && props.connection ? <HotTopicsCard connection={props.connection} onSearch={(topic) => { props.onQuery(topic); props.onSearchDouyin(topic); }} /> : null}
          {q ? null : (
            <View style={[st.card, st.cardPad]}>
              <Head title="也可以这样搜" />
              {["用空格组合多个线索，如「小林 折射」", "按来源、观看月份和作品类型筛选", "点原文旁的时间，回到对应片段"].map((line) => (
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
  tagMuted: { backgroundColor: color.surfaceMuted },
  tagMutedText: { color: color.textSecondary },
  suggest: { height: 30, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, borderRadius: 15, borderWidth: 1, borderColor: color.frame, backgroundColor: color.surface },
  suggestText: { color: color.accentAction, fontSize: 13, fontWeight: "600" },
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
  searchFilters: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  modeRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, minHeight: 36 },
  segment: { flexDirection: "row", gap: 3, padding: 3, borderRadius: 18, backgroundColor: color.surfaceMuted },
  segmentItem: { height: 30, justifyContent: "center", paddingHorizontal: 14, borderRadius: 15 },
  segmentOn: { backgroundColor: color.surface, shadowColor: "#000", shadowOpacity: 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  segmentText: { color: color.textSecondary, fontSize: 13 },
  segmentTextOn: { color: color.accentAction, fontWeight: "600" },
  indexHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
  indexNumber: { color: color.text, fontSize: 28, fontWeight: "600" },
  indexTotal: { color: color.textMuted, fontSize: 15, fontWeight: "400" },
  track: { height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: color.surfaceMuted },
  trackFill: { height: 6, borderRadius: 3, backgroundColor: color.accentAction },
  indexFoot: { paddingTop: 12, borderTopWidth: 1, borderTopColor: color.borderSoft },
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
  pickerImports: { flexDirection: "row", justifyContent: "center", flexWrap: "wrap", columnGap: 20 },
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
  searchInput: { fontFamily: font.body, fontSize: 15, color: color.text, height: 44, paddingHorizontal: 16 },
  searchCoverTitle: { color: color.textSecondary, fontSize: 12, lineHeight: 17, left: 6, right: 6, textAlign: "center" },
  videoResult: { padding: 16, gap: 12 },
  videoInfo: { flexDirection: "row", gap: 14, alignItems: "center" },
  resultTitle: { fontSize: 16, fontWeight: "600", color: color.text, lineHeight: 23 },
  passage: { gap: 8, borderTopColor: color.borderSoft, borderTopWidth: 1, paddingTop: 10 },
  quoteLine: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  quote: { flexGrow: 1, flexBasis: 180, color: color.text, fontSize: 14, lineHeight: 22 },
  mark: { fontWeight: "700", color: color.accentAction, backgroundColor: color.accentSoft },
  timeButton: { backgroundColor: color.accentSoft, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16 },
  timeText: { color: color.accentAction, fontSize: 13, fontWeight: "600" },
  chatHit: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, paddingVertical: 12 },
  chatText: { color: color.textSecondary, fontSize: 13, marginTop: 2 },
  aiCard: { gap: 12, backgroundColor: color.black, borderColor: color.black },
  aiText: { color: ON_SOFT, fontSize: 14, lineHeight: 22 },
  tipRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
});
