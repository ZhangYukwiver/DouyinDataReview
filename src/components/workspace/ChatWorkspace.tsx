import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FeedbackLink } from "./Feedback";
import { createPortal } from "react-dom";
import {
  ActivityIndicator,
  FlatList,
  Image,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text as RNText,
  type TextProps,
  TextInput,
  View,
} from "react-native";
import {
  Check,
  ChevronLeft,
  Download,
  Flame,
  LockKeyhole,
  MessageCircle,
  MessageSquareReply,
  Mic,
  Phone,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smile,
  UsersRound,
  Video,
  X,
  Ellipsis,
} from "lucide-react-native";

import {
  countChatMessages,
  groupSenderName,
  isOwnMessage,
  type ChatConversationKind,
  type ChatConversationSummary,
  type ChatMessage,
  hasChatShareEvidence,
} from "../../domain/chatRecords";
import { buildChatMemorial, scrubMemorial } from "../../domain/chatMemorial";
import { buildSparks, mergeOfficialSparks, shiftDay, SPARK_LIT_DAYS, sparkDayKey, type OfficialStreak, type Spark, type SparkDay } from "../../domain/chatSparks";
import { loadChatStreaks, loadGroupMessages, type GroupConnection, useGroupProfiles } from "../../services/chatLive";
import { loadChatImage, loadVoiceAudio, markVoiceHeard, transcribeVoice, voiceHeard, voicePlayer, type VoiceTarget } from "../../services/chatVoice";
import { CommentImagePreview } from "./CommentImagePreview";
import { CHAT_SEND_UNCONFIRMED, sendChatMessage, type ChatSendConnection, type ChatSendOutcome } from "../../services/chatSend";
import { MAX_SPARK_BATCH, sparkRenewJob, type SparkPayload, type SparkRenewRun, type SparkSendState, type SparkSendUpdate } from "../../services/sparkRenew";
import { closeExplore, readExplore, type ExploreComment, type ExploreVideo } from "../../services/explorer";
import {
  COMMENT_DM_NAME, MAX_COMMENT_DM_BATCH, commentDmBadge, commentDmJob, commentDmReport, commentDmStoreKey, commentDmTargets, fillCommentDm, loadCommentDmDraft,
  loadCommentDmSent, markCommentDmSent, readVideoComments, saveCommentDmDraft, videoQueryFromText, type CommentDmFilter, type CommentDmRun,
} from "../../services/commentDm";
import type { PersonalRecordCollection, PersonalVideoRecord } from "../../domain/personalRecords";
import { type CollectorStatus, LocalCollectorError, isChatReceiving } from "../../services/localCollector";
import { alpha, workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";
import { ease, fx, useCountUp, ws } from "./motion";
import { CHAT_EMOJI } from "../../domain/chatEmoji";
import { renderEmojiText } from "./emojiText";
import { SparkCardPreview } from "./SparkCardPreview";
import { useContextMenu, type MenuEntry } from "./ContextMenu";
import { contextMenuProps, type MenuPoint } from "./recordMenu";
import { studioHandoff, type StudioHandoff } from "../../services/chatStudioBridge";
import { ChatReportDialog, FriendExportDialog, GroupExportDialog } from "./DataExportDialog";
import { reportTitles, saveChatVideo, type ChatReportStyle } from "../../services/conversationExport";
import type { CommentRecipient } from "./CommentChatAvatar";

export { isOwnMessage };

type ChatRecipient = CommentRecipient & { id: string };

const webPointer = Platform.OS === "web" ? ({ cursor: "pointer" } as object) : null;
// 与抖音网页输入框的上限一致
const CHAT_TEXT_LIMIT = 16_000;
// 原生 textarea 按内容长高（Chromium 123+）
const webAutoHeight = Platform.OS === "web" ? ({ fieldSizing: "content" } as object) : null;

type ChatFilter = "all" | "friend" | "group";

export interface ChatWorkspaceProps {
  recipient?: ChatRecipient | null;
  mobile: boolean;
  messages: ChatMessage[];
  conversations: ChatConversationSummary[];
  privacy: boolean;
  busy: boolean;
  connected?: boolean;
  status?: CollectorStatus | null;
  onToggleReception?: () => void;
  onCollectHistory?: () => void;
  /** 删掉本机存的这个会话；不给（没连采集器、看的是导入文件）就没有这一项 */
  onDeleteConversation?: (id: string, name: string) => void;
  /** 有连接才能发送；消息经采集器里的抖音网页发出。 */
  sendConnection?: ChatSendConnection | null;
  /** 界面上当前选中的抖音账号 ID，发私信时交给采集器核对，防止双窗口切号后发错号。 */
  accountId?: string | null;
  /** 续火花选视频用：喜欢和收藏里的作品。 */
  videoRecords?: PersonalRecordCollection;
  onOpenRecord: (url: string) => Promise<void>;
  onOpenSettings: () => void;
  /** 工作台里有演绎台时给：把会话带过去并切到演绎台；不给就不显示按钮 */
  onOpenStudio?: (handoff: StudioHandoff) => void;
}

export interface ChatConversationRow {
  id: string;
  kind: ChatConversationKind;
  name: string;
  avatarUrl: string | null;
  messages: ChatMessage[];
  messageCount: number;
  ownMessageCount: number;
  latest: ChatMessage | null;
  latestAt: string | null;
  lastActiveAt: string | null;
  preview: string;
  initials: string;
  accent: string;
}

const avatarPalette = color.avatars;
const MESSAGE_AUTO_SCROLL_THRESHOLD = 72;
/**
 * Build the list shown by the chat UI from the collector's normalized
 * conversation catalog and friend message snapshot. Group message bodies are
 * intentionally absent at the collector boundary, so group rows remain
 * summary-only and never pretend to contain readable content.
 */
export function buildChatConversationRows(
  messages: readonly ChatMessage[],
  conversations: readonly ChatConversationSummary[],
  recipient?: ChatRecipient | null,
): ChatConversationRow[] {
  const byId = new Map<string, {
    id: string;
    kind: ChatConversationKind;
    rawName: string | null;
    avatarUrl: string | null;
    messages: ChatMessage[];
    messageCount: number;
    ownMessageCount: number;
    lastActiveAt: string | null;
  }>();

  for (const conversation of conversations) {
    byId.set(conversation.id, {
      id: conversation.id,
      kind: conversation.kind,
      rawName: cleanText(conversation.name),
      avatarUrl: safeChatAvatarUrl(conversation.avatarUrl),
      messages: [],
      messageCount: Math.max(0, conversation.messageCount),
      ownMessageCount: Math.max(0, conversation.ownMessageCount),
      lastActiveAt: conversation.lastActiveAt ?? null,
    });
  }

  for (const message of messages) {
    if (message.conversationType === "group") continue;
    const id = message.conversationId?.trim()
      || (message.conversationName?.trim() ? `name:${message.conversationName.trim()}` : `message:${message.id}`);
    const current = byId.get(id) ?? {
      id,
      kind: message.conversationType ?? "unknown",
      rawName: cleanText(message.conversationName),
      avatarUrl: null,
      messages: [],
      messageCount: 0,
      ownMessageCount: 0,
      lastActiveAt: null,
    };
    current.kind = current.kind === "friend" || message.conversationType === "friend"
      ? "friend"
      : current.kind;
    current.rawName ??= cleanText(message.conversationName);
    current.avatarUrl ??= safeChatAvatarUrl(message.senderAvatarUrl);
    current.messages.push(message);
    current.messageCount = Math.max(current.messageCount, current.messages.length);
    byId.set(id, current);
  }

  if (recipient) {
    const current = byId.get(recipient.id);
    if (current) {
      current.rawName ||= recipient.name;
      current.avatarUrl ??= safeChatAvatarUrl(recipient.avatarUrl);
    } else {
      byId.set(recipient.id, { id: recipient.id, kind: "unknown", rawName: recipient.name,
        avatarUrl: safeChatAvatarUrl(recipient.avatarUrl), messages: [], messageCount: 0, ownMessageCount: 0, lastActiveAt: null });
    }
  }

  // 只有抖音系统提示、没有一句真消息的会话不算聊天（比如抖音顺手建出来的空会话），不进列表
  const rows = [...byId.values()].filter((entry) => entry.id === recipient?.id || entry.kind === "group" || !entry.messages.length || entry.messages.some((message) => message.type !== "system")).map((entry) => {
    const sortedMessages = [...entry.messages].sort(compareMessageTime);
    const latest = sortedMessages[sortedMessages.length - 1] ?? null;
    // Unsupported payloads can arrive after a readable message. Keep the
    // newest timestamp for ordering, but prefer the newest useful preview so
    // the list does not become a wall of identical "暂未解析" labels.
    const readableLatest = [...sortedMessages].reverse().find((message) => {
      const preview = chatPreview(message);
      return preview !== "暂未解析的消息";
    }) ?? latest;
    return {
      id: entry.id,
      kind: entry.kind,
      name: entry.rawName ?? "",
      avatarUrl: entry.avatarUrl,
      messages: sortedMessages,
      messageCount: entry.messageCount,
      ownMessageCount: entry.ownMessageCount,
      latest,
      latestAt: latest?.sentAt ?? null,
      lastActiveAt: entry.lastActiveAt,
      preview: readableLatest ? chatPreview(readableLatest) : entry.kind === "group" ? `群聊 · 已采集 ${entry.messageCount} 条消息` : "暂无可显示的消息正文",
      initials: "",
      accent: avatarPalette[hashString(entry.id) % avatarPalette.length] ?? avatarPalette[0]!,
    } satisfies ChatConversationRow;
  });

  rows.sort((left, right) => {
    const timeDiff = messageTime(right.latestAt) - messageTime(left.latestAt);
    return timeDiff || right.messageCount - left.messageCount || left.id.localeCompare(right.id);
  });

  return rows.map((row, index) => {
    // 1:1 会话 ID 两边是同一个 uid，就是发给自己的那个会话
    const fallback = row.kind === "group" ? `群聊 ${String(index + 1).padStart(2, "0")}` : /^0:1:(\d+):\1$/u.test(row.id) ? "我自己" : `好友会话 ${String(index + 1).padStart(2, "0")}`;
    const name = row.name || fallback;
    return { ...row, name, initials: initialsFor(name, row.kind) };
  });
}

export function ChatWorkspace({
  recipient = null,
  mobile,
  messages,
  conversations,
  privacy,
  busy,
  connected = false,
  status = null,
  onToggleReception,
  onCollectHistory,
  onDeleteConversation,
  sendConnection = null,
  accountId = null,
  videoRecords,
  onOpenRecord,
  onOpenSettings,
  onOpenStudio,
}: ChatWorkspaceProps) {
  const rows = useMemo(() => buildChatConversationRows(messages, conversations, recipient), [conversations, messages, recipient]);
  // Use the authenticated Douyin UID, not the local account directory ID or
  // the most frequent sender (which can be a friend or the self-chat thread).
  const selfId = status?.account?.uid?.trim() || null;
  const selectedAccountId = accountId ?? status?.account?.id ?? null;
  // 右边那栏换成哪块看板：火花，或者评论私信
  const [board, setBoard] = useState<"sparks" | "comments" | null>(null);
  const sparkBoard = board === "sparks";
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(recipient?.id ?? null);
  const [mobileDetail, setMobileDetail] = useState(Boolean(recipient));
  const searchRef = useRef<TextInput>(null);
  const now = useMinuteClock();
  const friendRows = useMemo(() => rows.filter((row) => row.kind !== "group"), [rows]);
  // 抖音自己的火花（好友和群都有）从采集器里开着的聊天页现读，每 5 分钟和打开看板时刷新一次
  const liveReady = Boolean(sendConnection && connected && status?.chat.state === "observing" && (status.chat.directoryReady ?? !status.chat.progress));
  const [official, setOfficial] = useState<OfficialStreak[] | null>(null);
  useEffect(() => {
    if (!liveReady || !sendConnection) { setOfficial(null); return; }
    let current = true;
    const load = () => loadChatStreaks(sendConnection).then((value) => { if (current) setOfficial(value); }).catch(() => {});
    void load();
    const timer = setInterval(load, 5 * 60_000);
    return () => { current = false; clearInterval(timer); };
  }, [liveReady, sendConnection?.baseUrl, sendConnection?.token, sparkBoard]);
  // 抖音给的火花里有本机删掉的会话：列表里没有就不算
  const sparks = useMemo(() => {
    const listed = new Set(rows.map((row) => row.id));
    return mergeOfficialSparks(buildSparks(friendRows, selfId, now), official, now).filter((spark) => listed.has(spark.id));
  }, [friendRows, now, official, rows, selfId]);
  const sparkAlerts = sparks.filter((spark) => spark.state === "pending" && (spark.official !== undefined || spark.days >= SPARK_LIT_DAYS)).length;
  const shareVideos = useMemo(() => {
    const seen = new Set<string>();
    // 喜欢按点赞先后排、最新的在前；收藏没有时间又很少变，放后面，否则前 60 条永远是那几个收藏
    return [...(videoRecords?.liked_videos ?? []), ...(videoRecords?.favorite_videos ?? [])].filter((record) => {
      if (!record.videoId || !record.url || record.mediaType === "image" || record.mediaType === "live" || seen.has(record.videoId)) return false;
      seen.add(record.videoId);
      return true;
    }).slice(0, 60);
  }, [videoRecords]);

  const filteredRows = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("zh-CN");
    return rows.filter((row) => {
      if (filter === "group" && row.kind !== "group") return false;
      if (filter === "friend" && row.kind === "group") return false;
      if (!normalizedQuery) return true;
      if (privacy) {
        const masked = `${row.kind === "group" ? "群聊" : "好友"} 聊天内容已隐藏`.toLocaleLowerCase("zh-CN");
        return masked.includes(normalizedQuery);
      }
      if (`${row.name} ${row.preview}`.toLocaleLowerCase("zh-CN").includes(normalizedQuery)) return true;
      return row.messages.some((message) => {
        const searchable = [message.text, message.senderName, message.share?.title, message.share?.author, message.comment?.author, message.comment?.text]
          .filter(Boolean)
          .join(" ")
          .toLocaleLowerCase("zh-CN");
        return searchable.includes(normalizedQuery);
      });
    });
  }, [filter, privacy, query, rows]);

  useEffect(() => {
    if (!selectedId || !rows.some((row) => row.id === selectedId)) {
      const fallback = filteredRows[0] ?? rows[0] ?? null;
      if (fallback?.id !== selectedId) setSelectedId(fallback?.id ?? null);
      return;
    }
    // On desktop, changing a filter/search term should make the detail pane
    // follow the first visible result instead of leaving an unrelated chat
    // open on the right.
    if (filteredRows.length > 0 && !filteredRows.some((row) => row.id === selectedId)) {
      setSelectedId(filteredRows[0]!.id);
    }
  }, [filteredRows, rows, selectedId]);

  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const selectedForDetail = query.trim() && filteredRows.length === 0 ? null : selected;
  const reportMatches = conversations.filter(conversation => conversation.id === selectedForDetail?.id);
  const reportConversation = reportMatches.length === 1 && reportMatches[0]?.kind === "friend" ? reportMatches[0] : null;
  const showDetail = !mobile || mobileDetail || board !== null;
  const totalMessages = countChatMessages(messages, conversations);

  const selectConversation = (row: ChatConversationRow) => {
    setBoard(null);
    setSelectedId(row.id);
    if (mobile) setMobileDetail(true);
  };
  // 从看板跳过去时清掉筛选和搜索，否则被筛掉的会话会被上面的 effect 换成列表第一项。
  const openFromBoard = (row: ChatConversationRow) => {
    setFilter("all");
    setQuery("");
    selectConversation(row);
  };

  // 隐私模式看不到名字，容易删错；旧快照里没有会话 ID 的那几条（ID 是界面拼的）采集器认不出来
  const deleteItem = (row: ChatConversationRow): MenuEntry[] => !onDeleteConversation || privacy || row.messages.some((message) => message.conversationId !== row.id) ? []
    : [{ id: "delete", label: "删除会话", danger: true, onSelect: () => onDeleteConversation(row.id, row.name) }];
  const rowMenu = useContextMenu();
  const openRowMenu = (row: ChatConversationRow, at: MenuPoint) => {
    const items = deleteItem(row);
    if (items.length) rowMenu.open(at, items);
  };

  const receiving = isChatReceiving(status);
  const chatAllowed = status?.readPermissions?.chat !== false;
  const chatError = status?.chat.state === "error" ? status.chat.message : null;
  const groups = status?.chat.groupProgress;
  const receptionLabel = !connected ? "未连接采集器"
    : !chatAllowed ? "聊天读取未开启 · 在「账号与采集」里重新导入凭据可开启"
    : chatError ? "聊天接收失败"
      : !receiving ? "已暂停接收"
      : status?.chatConnection === "connected" ? "实时接收中"
        : status?.chatConnection === "reconnecting" ? "连接中断，正在重连" : "正在连接消息";
  const controlDisabled = connected && !receiving && (busy || !chatAllowed);
  // 历史还在整理时「采集聊天记录」变成停止键，和采集器页一样
  const reading = connected && receiving && (status?.chat.state !== "observing" || Boolean(status?.chat.progress));
  const historyDisabled = !connected || !onCollectHistory || (!reading && (busy || !chatAllowed));
  // 发送借用正在接收的抖音网页，所以要等历史整理完、连接就绪。
  const sendBlock = !sendConnection || !connected ? "连接采集器后才能发消息"
    : !chatAllowed ? "当前账号未开启聊天读取"
    : !receiving ? "开始接收后才能发消息"
      : status?.chat.state !== "observing" || status.chat.progress ? "聊天历史整理完就能发消息"
        : status.chatConnection !== "connected" ? "消息连接好了才能发"
          : privacy ? "隐私模式下不能发消息" : null;
  const sendMessage = (conversationId: string, text: string) =>
    sendChatMessage(sendConnection!, conversationId, text, selectedAccountId, recipient?.id === conversationId ? recipient.uid : undefined);
  const renewRun = useSyncExternalStore(sparkRenewJob.subscribe, sparkRenewJob.snapshot);
  const dmRun = useSyncExternalStore(commentDmJob.subscribe, commentDmJob.snapshot);
  const dmStoreKey = commentDmStoreKey(status?.account?.id);
  // 语音播放、转文字走采集器；连上了就能用，不用先开始接收
  const voiceTarget = useMemo<VoiceTarget | null>(() => sendConnection && connected ? { connection: sendConnection, accountId: selectedAccountId } : null,
    [sendConnection?.baseUrl, sendConnection?.token, connected, selectedAccountId]);

  return (
    <View style={styles.workspace} testID="chat-workspace">
      {rowMenu.element}
      <View {...ws("c-bar g-ink")} style={styles.receptionBar}>
        <View style={styles.receptionCopy}>
          <View {...ws("dot", receiving && status?.chatConnection === "connected" && "on")} style={[styles.receptionDot, { backgroundColor: receiving && status?.chatConnection === "connected" ? color.green : color.textMuted }]} />
          <Text {...ws("mono")} accessibilityLiveRegion="polite" style={styles.receptionLabel}>{receptionLabel}</Text>
          {chatError
            ? <Text accessibilityLiveRegion="polite" numberOfLines={1} style={styles.receptionError}>{chatError}</Text>
            : receiving && status?.chat.progress
              ? <Text style={styles.receptionProgress}>整理历史 {status.chat.progress.current}/{status.chat.progress.total || "…"}</Text>
              : null}
          {receiving && groups && (groups.current < groups.total || groups.skipped > 0) ?
            <Text style={styles.receptionProgress}>{groups.current < groups.total
              ? `后台采集群聊 ${groups.current}/${groups.total}`
              : `${groups.skipped} 个群未读完，下次接收时续读`}</Text> : null}
        </View>
        <View style={styles.receptionActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={!connected ? "连接采集器" : receiving ? "暂停接收" : "开始接收"}
            accessibilityState={{ disabled: controlDisabled }}
            disabled={controlDisabled}
            onPress={!connected ? onOpenSettings : onToggleReception}
            {...ws("btn small")}
            style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, controlDisabled && { opacity: 0.45 }, webPointer]}
          >
            {receiving ? <Pause color={color.textSecondary} size={13} /> : <Play color={color.textSecondary} size={13} />}
            <Text style={styles.receptionButtonText}>{!connected ? "连接采集器" : receiving ? "暂停接收" : "开始接收"}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={reading ? "停止读取聊天记录" : "采集聊天记录"}
            accessibilityState={{ disabled: historyDisabled }}
            disabled={historyDisabled}
            onPress={reading ? onToggleReception : onCollectHistory}
            {...ws("btn small")}
            style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, historyDisabled && { opacity: 0.45 }, webPointer]}
          >
            {reading ? <Pause color={color.textSecondary} size={13} /> : busy ? <ActivityIndicator color={color.textSecondary} size="small" /> : <RefreshCw color={color.textSecondary} size={13} />}
            <Text style={styles.receptionButtonText}>{reading ? "停止读取" : "采集聊天记录"}</Text>
          </Pressable>
        </View>
      </View>
      <View style={[styles.root, mobile && styles.rootMobile]}>
      {!showDetail ? (
        <ChatListPane
          busy={busy}
          filter={filter}
          mobile={mobile}
          onChangeFilter={setFilter}
          onFocusSearch={() => searchRef.current?.focus()}
          onOpenSettings={onOpenSettings}
          onSelect={selectConversation}
          onRowMenu={openRowMenu}
          onToggleSparks={() => setBoard((open) => open === "sparks" ? null : "sparks")}
          onToggleComments={() => setBoard((open) => open === "comments" ? null : "comments")}
          commentBoard={board === "comments"}
          sparkAlerts={sparkAlerts}
          sparkBoard={sparkBoard}
          query={query}
          allRows={rows}
          rows={filteredRows}
          searchRef={searchRef}
          setQuery={setQuery}
          totalMessages={totalMessages}
          privacy={privacy}
        />
      ) : (
        <>
          {!mobile ? (
            <ChatListPane
              busy={busy}
              filter={filter}
              mobile={mobile}
              onChangeFilter={setFilter}
              onFocusSearch={() => searchRef.current?.focus()}
              onOpenSettings={onOpenSettings}
              onSelect={selectConversation}
              onRowMenu={openRowMenu}
              onToggleSparks={() => setBoard((open) => open === "sparks" ? null : "sparks")}
              onToggleComments={() => setBoard((open) => open === "comments" ? null : "comments")}
              commentBoard={board === "comments"}
              sparkAlerts={sparkAlerts}
              sparkBoard={sparkBoard}
              query={query}
              allRows={rows}
              rows={filteredRows}
              searchRef={searchRef}
              setQuery={setQuery}
              totalMessages={totalMessages}
              privacy={privacy}
              selectedId={board ? null : selectedId}
            />
          ) : null}
          {sparkBoard ? (
            <SparkBoard
              accountId={selectedAccountId}
              live={receiving && status?.chatConnection === "connected"}
              mobile={mobile}
              now={now}
              onBack={() => setBoard(null)}
              onOpen={openFromBoard}
              privacy={privacy}
              rows={rows}
              sendBlock={sendBlock}
              sendConnection={sendConnection}
              selfId={selfId}
              sparks={sparks}
              draftKey={renewDraftKey(status?.account?.id)}
              targets={rows}
              videos={shareVideos}
            />
          ) : <ChatDetailPane
            key={`${selectedAccountId}:${selectedForDetail?.id ?? "none"}`}
            onOpenStudio={onOpenStudio}
            deleteItem={deleteItem}
            mobile={mobile}
            onBack={() => setMobileDetail(false)}
            onOpenRecord={onOpenRecord}
            privacy={privacy}
            row={selectedForDetail}
            reportConversation={reportConversation}
            selfId={selfId}
            sendBlock={sendBlock}
            spark={sparks.find((spark) => spark.id === selectedForDetail?.id) ?? null}
            onSend={sendMessage}
            groupConnection={connected && chatAllowed && sendConnection ? { ...sendConnection, accountId: selectedAccountId } : null}
            liveReady={liveReady}
            selfAvatarUrl={status?.account?.avatar ?? null}
            voice={voiceTarget}
          />}
        </>
      )}
      </View>
    </View>
  );
}

function ChatListPane({
  busy,
  filter,
  mobile,
  onChangeFilter,
  onFocusSearch,
  onOpenSettings,
  onSelect,
  onRowMenu,
  onToggleSparks,
  onToggleComments,
  commentBoard,
  sparkAlerts,
  sparkBoard,
  query,
  allRows,
  rows,
  searchRef,
  setQuery,
  totalMessages,
  privacy,
  selectedId,
}: {
  busy: boolean;
  filter: ChatFilter;
  mobile: boolean;
  onChangeFilter: (filter: ChatFilter) => void;
  onFocusSearch: () => void;
  onOpenSettings: () => void;
  onSelect: (row: ChatConversationRow) => void;
  onRowMenu: (row: ChatConversationRow, at: MenuPoint) => void;
  onToggleSparks: () => void;
  onToggleComments: () => void;
  commentBoard: boolean;
  sparkAlerts: number;
  sparkBoard: boolean;
  query: string;
  allRows: ChatConversationRow[];
  rows: ChatConversationRow[];
  searchRef: React.RefObject<TextInput | null>;
  setQuery: (value: string) => void;
  totalMessages: number;
  privacy: boolean;
  selectedId?: string | null;
}) {
  const filters: Array<{ id: ChatFilter; label: string; count: number }> = [
    { id: "all", label: "全部", count: allRows.length },
    { id: "friend", label: "好友", count: allRows.filter((row) => row.kind !== "group").length },
    { id: "group", label: "群聊", count: allRows.filter((row) => row.kind === "group").length },
  ];

  return (
    <View {...ws("c-list")} style={[styles.listPane, mobile && styles.listPaneMobile]}>
      <View {...ws("c-head")} style={styles.listHeader}>
        <View style={styles.listHeaderCopy}>
          <Text {...ws("c-title")} style={styles.chatTitle}>消息</Text>
          <Text {...ws("mono")} style={styles.chatSubtitle}>{allRows.length ? `${formatCount(allRows.length)} 个会话 · ${formatCount(totalMessages)} 条消息` : "消息会保存在本机"}</Text>
        </View>
        <Pressable
          accessibilityLabel={sparkAlerts ? `火花看板，${sparkAlerts} 位好友的火花今天还没续` : "火花看板"}
          accessibilityRole="button"
          accessibilityState={{ selected: sparkBoard }}
          {...fx({ hover: "raise", ws: sparkBoard ? "btn square on" : "btn square" })}
          onPress={onToggleSparks}
          style={({ pressed }) => [styles.iconButton, sparkBoard && styles.iconButtonActive, pressed && styles.pressed, webPointer]}
          testID="chat-spark-toggle"
        >
          <Flame color={sparkBoard || sparkAlerts ? color.amber : color.textSecondary} size={19} strokeWidth={2} />
          {sparkAlerts ? (
            <View {...ws("stamp-sig c-badge")} style={styles.sparkBadge}>
              <Text style={styles.sparkBadgeText}>{sparkAlerts}</Text>
            </View>
          ) : null}
        </Pressable>
        <Pressable
          accessibilityLabel="聚焦搜索聊天"
          accessibilityRole="button"
          {...fx({ hover: "raise", ws: "btn square" })}
          onPress={onFocusSearch}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, webPointer]}
        >
          <Search color={color.textSecondary} size={19} strokeWidth={2} />
        </Pressable>
      </View>

      <View {...ws("c-search")} style={styles.searchBox}>
        <Search color={color.textMuted} size={16} strokeWidth={2} />
        <TextInput
          accessibilityLabel="搜索聊天"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setQuery}
          placeholder="搜索会话或消息"
          placeholderTextColor={color.textMuted}
          ref={searchRef}
          returnKeyType="search"
          selectionColor={color.cyan}
          style={styles.searchInput}
          value={query}
        />
        {query ? (
          <Pressable accessibilityLabel="清除聊天搜索" accessibilityRole="button" onPress={() => setQuery("")} style={[styles.searchClear, webPointer]}>
            <X color={color.textMuted} size={14} />
          </Pressable>
        ) : null}
      </View>

      <View {...ws("c-filters")} accessibilityRole="tablist" style={styles.filterRow}>
        {filters.map((item) => (
          <Pressable
            accessibilityLabel={`${item.label}，${item.count} 个会话`}
            accessibilityRole="tab"
            accessibilityState={{ selected: filter === item.id }}
            key={item.id}
            {...fx({ hover: "tint", ws: filter === item.id ? "c-filter on" : "c-filter" })}
            onPress={() => onChangeFilter(item.id)}
            style={({ pressed }) => [styles.filterTab, filter === item.id && styles.filterTabActive, pressed && styles.pressed, webPointer]}
          >
            <Text style={[styles.filterTabText, filter === item.id && styles.filterTabTextActive]}>{item.label}</Text>
            <Text style={[styles.filterTabCount, filter === item.id && styles.filterTabCountActive]}>{item.count}</Text>
          </Pressable>
        ))}
      </View>

      <FlatList
        contentContainerStyle={[styles.conversationListContent, rows.length === 0 && styles.conversationListEmpty]}
        data={rows}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={(
          <ChatListEmpty busy={busy} hasQuery={Boolean(query.trim())} onOpenSettings={onOpenSettings} privacy={privacy} />
        )}
        renderItem={({ item, index }) => (
          <ConversationListItem
            index={index}
            onMenu={(at) => onRowMenu(item, at)}
            onPress={() => onSelect(item)}
            privacy={privacy}
            row={item}
            selected={item.id === selectedId}
          />
        )}
        showsVerticalScrollIndicator={false}
        style={styles.conversationList}
      />
    </View>
  );
}

function ConversationListItem({
  index,
  onMenu,
  onPress,
  privacy,
  row,
  selected,
}: {
  index: number;
  onMenu: (at: MenuPoint) => void;
  onPress: () => void;
  privacy: boolean;
  row: ChatConversationRow;
  selected: boolean;
}) {
  const visibleName = privacy ? (row.kind === "group" ? "群聊" : "好友") : row.name;
  const visiblePreview = privacy ? "聊天内容已隐藏" : row.preview;
  return (
    <Pressable
      {...fx({ motion: "rise", i: index < 12 ? index + 1 : 0, hover: "tint", ws: selected ? "c-conv on" : "c-conv" })}
      {...contextMenuProps(onMenu)}
      accessibilityLabel={`${visibleName}，${row.messageCount} 条聊天消息`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.conversationItem, selected && styles.conversationItemSelected, pressed && styles.pressed, webPointer]}
      testID={`chat-conversation-${row.id}`}
    >
      <ChatAvatar avatarUrl={row.avatarUrl} initials={row.initials} accent={row.accent} kind={row.kind} privacy={privacy} size={48} />
      <View style={styles.conversationCopy}>
        <View style={styles.conversationTopLine}>
          <Text {...ws("c-name")} numberOfLines={1} style={styles.conversationName}>{visibleName}</Text>
          <Text {...ws("mono")} style={styles.conversationTime}>{formatChatListTime(row.latestAt)}</Text>
        </View>
        <Text numberOfLines={1} style={styles.conversationPreview}>{visiblePreview}</Text>
        <View style={styles.conversationMeta}>
          <Text style={styles.conversationKind}>{row.kind === "group" ? "群聊摘要" : row.kind === "unknown" ? "私聊" : "好友对话"}</Text>
          <Text {...ws("mono c-count")} style={styles.conversationCount}>{formatCount(row.messageCount)} 条</Text>
        </View>
      </View>
      {selected ? <View {...ws("c-mark")} style={styles.conversationActiveMark} /> : null}
    </Pressable>
  );
}

function ChatListEmpty({ busy, hasQuery, onOpenSettings, privacy }: { busy: boolean; hasQuery: boolean; onOpenSettings: () => void; privacy: boolean }) {
  if (hasQuery) {
    return (
      <View {...fx({ motion: "rise" })} style={styles.listEmptyState}>
        <Search color={color.textMuted} size={26} strokeWidth={1.7} />
        <Text style={styles.listEmptyTitle}>没有匹配的会话</Text>
        <Text style={styles.listEmptyBody}>换一个关键词试试。</Text>
      </View>
    );
  }
  return (
    <View {...fx({ motion: "rise" })} style={styles.listEmptyState}>
      <View {...ws("w-emptyicon")} style={styles.emptyChatIcon}><MessageCircle color={color.cyan} size={25} strokeWidth={1.8} /></View>
      <Text {...ws("w-emptytitle small")} style={styles.listEmptyTitle}>{busy ? "正在整理聊天" : "还没有聊天快照"}</Text>
      <Text style={styles.listEmptyBody}>{privacy ? "隐私模式已开启；读取后仍只在本机显示。" : "连接采集器后读取聊天，即可在这里回看好友对话。"}</Text>
      <Pressable {...ws("btn-solid")} accessibilityRole="button" onPress={onOpenSettings} style={({ pressed }) => [styles.emptyAction, pressed && styles.pressed, webPointer]}>
        <Text style={styles.emptyActionText}>账号与采集</Text>
      </Pressable>
    </View>
  );
}

export function chatReportMenuItems(onSelect: (style: ChatReportStyle) => void) {
  return (Object.keys(reportTitles) as ChatReportStyle[]).map(style => ({
    id: style, label: `导出《${reportTitles[style]}》`, onSelect: () => onSelect(style),
  }));
}

function ChatDetailPane({
  groupConnection,
  liveReady,
  onOpenStudio,
  deleteItem,
  mobile,
  onBack,
  onOpenRecord,
  onSend,
  privacy,
  row,
  reportConversation,
  selfId,
  sendBlock,
  spark,
  selfAvatarUrl = null,
  voice = null,
}: {
  groupConnection: GroupConnection | null;
  liveReady: boolean;
  /** 自己的头像，消息里「我」那一侧用 */
  selfAvatarUrl?: string | null;
  /** 语音播放和转文字用的采集器连接 */
  voice?: VoiceTarget | null;
  mobile: boolean;
  onBack: () => void;
  onOpenRecord: (url: string) => Promise<void>;
  onSend: (conversationId: string, text: string) => Promise<ChatSendOutcome>;
  privacy: boolean;
  row: ChatConversationRow | null;
  reportConversation: ChatConversationSummary | null;
  selfId: string | null;
  sendBlock: string | null;
  /** 这个会话的火花（抖音给的或本机估算的），纪念卡用 */
  spark: Spark | null;
  onOpenStudio?: (handoff: StudioHandoff) => void;
  /** 「更多」里的删除会话；不能删时是空的 */
  deleteItem: (row: ChatConversationRow) => MenuEntry[];
}) {
  const messageListRef = useRef<FlatList<ChatMessage>>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [reportStyle, setReportStyle] = useState<ChatReportStyle | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const stickToBottomRef = useRef(true);
  const group = row?.kind === "group" ? groupConnection : null;
  const groupMessages = useGroupMessages(group, row?.id ?? null, liveReady);
  // 本地消息最新的放在索引 0，倒置列表从底部打开，往上翻时按需渲染完整历史。
  const localMessages = useMemo(() => row?.messages.slice().reverse() ?? [], [row?.messages]);
  // 换会话（这一栏按会话重挂）时，正在放的语音停下
  useEffect(() => () => voicePlayer.stop(), []);

  const scrollToBottom = () => {
    if (!group) {
      messageListRef.current?.scrollToOffset({ offset: 0, animated: false });
      return;
    }
    // 群聊列表按时间正序排列，用内容容器的实际高度定位，避开未测量行高和入场动画。
    const node = messageListRef.current?.getScrollableNode?.();
    if (typeof node?.scrollHeight !== "number") {
      messageListRef.current?.scrollToEnd({ animated: false });
      return;
    }
    node.scrollTop = (node.firstElementChild?.offsetHeight ?? node.scrollHeight) - node.clientHeight;
  };

  const latestLocalId = localMessages[0]?.id;
  useLayoutEffect(() => {
    if (latestLocalId && stickToBottomRef.current) scrollToBottom();
  }, [latestLocalId]);

  // 群消息：第一页到了拉到底；往上翻加载的更早消息插在前面时，保持眼前这一屏不动
  const firstGroupPageRef = useRef(true);
  useLayoutEffect(() => {
    const node = messageListRef.current?.getScrollableNode?.();
    if (!group || !groupMessages.messages.length || typeof node?.scrollHeight !== "number") return;
    const height = node.firstElementChild?.offsetHeight ?? node.scrollHeight;
    if (groupMessages.keepFromBottom.current !== null) {
      node.scrollTop = height - groupMessages.keepFromBottom.current;
      groupMessages.keepFromBottom.current = null;
    } else if (firstGroupPageRef.current || stickToBottomRef.current) scrollToBottom();
    firstGroupPageRef.current = false;
  }, [groupMessages.messages]);

  if (!row) {
    return (
      <View style={[styles.detailPane, mobile && styles.detailPaneMobile]}>
        <View {...fx({ motion: "rise" })} style={styles.detailEmptyState}>
          <View {...ws("w-emptyicon")} style={styles.emptyChatIcon}><MessageCircle color={color.cyan} size={26} strokeWidth={1.8} /></View>
          <Text {...ws("w-emptytitle small")} style={styles.detailEmptyTitle}>选择一个会话</Text>
          <Text style={styles.detailEmptyBody}>从左侧列表打开好友对话。</Text>
        </View>
      </View>
    );
  }

  const visibleName = privacy ? (row.kind === "group" ? "群聊" : "好友") : row.name;
  const conversation = { id: row.id, kind: row.kind, name: row.name, avatarUrl: row.avatarUrl,
    messageCount: row.messageCount, ownMessageCount: row.ownMessageCount };
  // 群聊只把当前已加载的消息带到演绎台。
  const studioMessages = group ? groupMessages.messages : row.messages;
  const openStudio = () => {
    if (!onOpenStudio) return;
    try {
      onOpenStudio(studioHandoff(conversation, studioMessages, selfId, { sparkDays: spark?.days ?? 0 }));
      setExportError(null);
    } catch (error) { setExportError(error instanceof Error ? error.message : "没能打开演绎台，请重试。"); }
  };
  const more = useContextMenu();
  const moreRef = useRef<View>(null);
  const menuItems: MenuEntry[] = Platform.OS !== "web" || privacy ? [] : [
    ...(group || (row.kind === "friend" && row.messages.length > 0)
      ? [{ id: "export", label: "导出记录", onSelect: () => setExportOpen(true) }] : []),
    ...(reportConversation && row.kind === "friend" && row.messages.length ? chatReportMenuItems(setReportStyle) : []),
    ...(onOpenStudio && studioMessages.length > 0 ? [{ id: "studio-sep", separator: true as const }, { id: "studio", label: "送去演绎台", onSelect: openStudio }] : []),
  ];
  const removal = deleteItem(row);
  if (Platform.OS === "web" && removal.length) menuItems.push(...(menuItems.length ? [{ id: "delete-sep", separator: true as const }] : []), ...removal);
  const openMore = () => {
    const rect = (moreRef.current as unknown as HTMLElement | null)?.getBoundingClientRect?.();
    if (rect) more.open({ x: rect.right - 180, y: rect.bottom + 6 }, menuItems);
  };
  const visibleMessages = group ? groupMessages.messages : localMessages;
  const loadOlder = () => {
    const node = messageListRef.current?.getScrollableNode?.();
    groupMessages.loadOlder(typeof node?.scrollHeight === "number" ? (node.firstElementChild?.offsetHeight ?? node.scrollHeight) - node.scrollTop : null);
  };
  const handleMessageScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distanceFromBottom = group ? contentSize.height - contentOffset.y - layoutMeasurement.height : contentOffset.y;
    if (Number.isFinite(distanceFromBottom)) {
      stickToBottomRef.current = distanceFromBottom <= MESSAGE_AUTO_SCROLL_THRESHOLD;
    }
    // 只有往上滑到顶才去抖音那边翻更早的一页
    if (group && contentOffset.y < 80 && groupMessages.hasMore && !groupMessages.loading) loadOlder();
  };

  return (
    <View {...fx({ motion: "fade" })} style={[styles.detailPane, mobile && styles.detailPaneMobile]}>
      <View {...ws("c-dhead")} style={styles.detailHeader}>
        {mobile ? (
          <Pressable accessibilityLabel="返回聊天列表" accessibilityRole="button" onPress={onBack} style={({ pressed }) => [styles.detailBackButton, pressed && styles.pressed, webPointer]}>
            <ChevronLeft color={color.textSecondary} size={21} strokeWidth={2} />
          </Pressable>
        ) : null}
        <ChatAvatar avatarUrl={row.avatarUrl} initials={row.initials} accent={row.accent} kind={row.kind} privacy={privacy} size={38} />
        <View style={styles.detailHeaderCopy}>
          <Text {...ws("c-dtitle")} numberOfLines={1} style={styles.detailTitle}>{visibleName}</Text>
          <Text {...ws("mono")} style={styles.detailMeta}>
            {row.kind === "group" ? group ? "群消息保存在这台电脑，导出读取本地记录" : "群聊统计摘要" : `${formatCount(row.messageCount)} 条，只存在这台电脑`}
          </Text>
        </View>
        <View style={styles.detailHeaderActions}>
          {/* 一条消息都没有、也没有火花的会话，卡上没什么可写 */}
          {row.messageCount > 0 || spark ? (
            <Pressable {...ws("btn small")} accessibilityLabel="火花纪念卡" accessibilityRole="button" onPress={() => setCardOpen(true)}
              style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, webPointer]} testID="chat-memorial-open">
              <Flame color={color.amber} size={13} strokeWidth={2} />
              <Text style={styles.receptionButtonText}>纪念卡</Text>
            </Pressable>
          ) : null}
          {menuItems.length ? (
            <Pressable {...ws("btn small")} ref={moreRef} accessibilityRole="button" accessibilityLabel="更多：导出、演绎台、删除"
              onPress={openMore} style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, webPointer]} testID="chat-more">
              <Ellipsis color={color.textSecondary} size={15} strokeWidth={2} />
            </Pressable>
          ) : null}
          {more.element}
        </View>
      </View>

      {exportError ? <Text accessibilityRole="alert" style={styles.messageLimitNotice}>{exportError}</Text> : null}
      {privacy ? (
        <View {...ws("stamp-bar")} style={styles.privacyNotice}>
          <LockKeyhole color={color.cyan} size={15} strokeWidth={2} />
          <Text style={styles.privacyNoticeText}>隐私模式已开启，联系人和消息正文已隐藏。</Text>
        </View>
      ) : null}

      {row.kind === "group" && !group ? (
        <GroupSummary row={row} privacy={privacy} />
      ) : (
        <View {...ws("c-im")} style={styles.imArea}>
        <FlatList
          contentContainerStyle={styles.messageListContent}
          data={visibleMessages}
          inverted={!group && visibleMessages.length > 0}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={group ? <Text style={styles.messageLimitNotice}>{groupMessages.error ?? (groupMessages.loading ? "正在读取本地群消息…" : liveReady ? "本地暂无消息，后台会自动补齐可读记录" : "本地暂无消息，开始接收后会自动采集")}</Text> : <MessageListEmpty privacy={privacy} />}
          ListHeaderComponent={group && visibleMessages.length ? <GroupHistoryHeader error={groupMessages.error} hasMore={groupMessages.hasMore} loading={groupMessages.loading} onLoad={loadOlder} /> : null}
          // 群消息是用户自己一页页翻出来的，全部渲染，免得虚拟列表估高让插入的旧消息跳位
          initialNumToRender={group ? Math.max(320, visibleMessages.length) : 24}
          windowSize={group ? 999 : undefined}
          onContentSizeChange={() => {
            if (group && stickToBottomRef.current) scrollToBottom();
          }}
          onScroll={handleMessageScroll}
          ref={messageListRef}
          renderItem={({ item, index }) => {
            // 本地列表是倒着放的（最新在 0），时间上的前一条在 index + 1；群消息按时间正着放
            const step = group ? 1 : -1;
            const layout = chatMessageLayout(visibleMessages[index - step], item, visibleMessages[index + step]);
            return <>
              {!group && index === visibleMessages.length - 1 ? <ImText style={[styles.imTime, styles.imEarliest]}>已到最早的本地消息</ImText> : null}
              <ChatMessageBubble message={item} onOpenRecord={onOpenRecord} privacy={privacy} avatarUrl={row.avatarUrl} accent={row.accent} selfId={selfId}
                selfAvatarUrl={selfAvatarUrl} group={row.kind === "group"} first={!visibleMessages[index - step]} showTime={layout.showTime}
                showAvatar={layout.showAvatar} largeMargin={layout.largeMargin} voice={voice} />
            </>;
          }}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          style={styles.messageList}
        />
        </View>
      )}

      {reportStyle && reportConversation && !privacy ? <ChatReportDialog style={reportStyle} onClose={() => setReportStyle(null)}
        input={{ conversation: reportConversation, messages: row.messages, selfId, selfAvatarUrl, spark }} /> : null}
      {exportOpen && !privacy && group ? <GroupExportDialog connection={group} conversation={conversation}
        onClose={() => setExportOpen(false)} selfId={selfId} /> : null}
      {exportOpen && !privacy && row.kind === "friend" ? <FriendExportDialog conversation={conversation}
        target={voice} messages={row.messages} sparkDays={spark?.days ?? 0} onClose={() => setExportOpen(false)} selfId={selfId} /> : null}
      {cardOpen ? <MemorialCard group={group ? groupMessages.messages : null} onClose={() => setCardOpen(false)} privacy={privacy} row={row} selfId={selfId} spark={spark} /> : null}
    </View>
  );
}

// 群聊统计卡仅使用已经加载到当前列表的消息。
function MemorialCard({ group, onClose, privacy, row, selfId, spark }: { group: ChatMessage[] | null; onClose: () => void; privacy: boolean; row: ChatConversationRow; selfId: string | null; spark: Spark | null }) {
  const [memorial] = useState(() => {
    const built = buildChatMemorial({ id: row.id, kind: row.kind, name: row.name, messages: group ?? (row.kind === "group" ? [] : row.messages), messageCount: row.messageCount, ownMessageCount: row.ownMessageCount }, selfId, spark);
    return privacy ? scrubMemorial(built) : built;
  });
  return <SparkCardPreview memorial={memorial} onClose={onClose} />;
}

// 本地翻页和后台采集使用不同的游标。暂停接收时仍能翻阅已保存的消息。
function useGroupMessages(connection: GroupConnection | null, conversationId: string | null, liveReady: boolean) {
  const [state, setState] = useState<{ messages: ChatMessage[]; hasMore: boolean; loading: boolean; error: string | null }>({ messages: [], hasMore: false, loading: false, error: null });
  const keepFromBottom = useRef<number | null>(null);
  const busy = useRef(false);
  // 补新消息不动已加载的早期记录位置；后台刚补齐旧消息时允许继续翻页。
  const cursor = useRef<string | null | undefined>(undefined);
  const load = async (older: boolean, fromBottom: number | null = null) => {
    if (!connection || !conversationId || busy.current || (older && !cursor.current)) return;
    busy.current = true;
    setState((value) => ({ ...value, loading: true }));
    try {
      const page = await loadGroupMessages(connection, conversationId, older ? cursor.current : null);
      if (older || !cursor.current) cursor.current = page.cursor;
      setState((value) => {
        const byId = new Map(value.messages.map((message) => [message.id, message]));
        const before = byId.size;
        for (const message of page.messages) byId.set(message.id, message);
        if (older) keepFromBottom.current = byId.size > before ? fromBottom : null;
        return {
          messages: [...byId.values()].sort((left, right) => messageTime(left.sentAt) - messageTime(right.sentAt)),
          hasMore: page.oldestId ? !byId.has(page.oldestId) : page.hasMore,
          loading: false,
          error: null,
        };
      });
    } catch (error) {
      setState((value) => ({ ...value, loading: false, error: error instanceof Error ? error.message : "暂时读不到群消息，请稍后再试。" }));
    } finally { busy.current = false; }
  };
  useEffect(() => {
    if (!connection || !conversationId) return;
    void load(false);
    const timer = setInterval(() => void load(false), 5_000);
    return () => clearInterval(timer);
  }, [connection?.baseUrl, connection?.token, conversationId]);
  const messages = useGroupProfiles(liveReady ? connection : null, conversationId, state.messages);
  return { ...state, messages, keepFromBottom, loadOlder: (fromBottom: number | null) => void load(true, fromBottom), refresh: () => void load(false) };
}

function GroupHistoryHeader({ error, hasMore, loading, onLoad }: { error: string | null; hasMore: boolean; loading: boolean; onLoad: () => void }) {
  if (loading) return <View style={styles.groupHistoryHead}><ActivityIndicator color={color.textMuted} size="small" /><Text style={styles.messageLimitNotice}>正在加载更早的消息…</Text></View>;
  if (error) return <Text style={styles.messageLimitNotice}>{error}</Text>;
  if (!hasMore) return <Text style={styles.messageLimitNotice}>已到最早的本地消息</Text>;
  // 第一页不满一屏时滑不动，给个按钮
  return (
    <Pressable accessibilityRole="button" onPress={onLoad} style={({ pressed }) => [styles.groupHistoryHead, pressed && styles.pressed, webPointer]} testID="chat-group-older">
      <Text style={[styles.messageLimitNotice, styles.groupHistoryLink]}>往上滑或点这里加载更早的消息</Text>
    </Pressable>
  );
}

function GroupSummary({ row, privacy }: { row: ChatConversationRow; privacy: boolean }) {
  return (
    <ScrollView contentContainerStyle={styles.groupSummaryContent} showsVerticalScrollIndicator={false}>
      <View {...ws("w-emptyicon")} style={[styles.groupSummaryIcon, { backgroundColor: alpha(row.accent, 0.16) }]}>
        <UsersRound color={row.accent} size={30} strokeWidth={1.7} />
      </View>
      <Text {...ws("w-emptytitle")} style={styles.groupSummaryTitle}>{privacy ? "群聊" : row.name}</Text>
      <Text style={styles.groupSummaryBody}>这里显示群聊统计。连接当前账号的本地采集器后，可以查看和导出已保存的群消息。</Text>
      <View style={styles.groupFacts}>
        <ChatFact label="已采集消息" value={formatCount(row.messageCount)} />
        <ChatFact label="本人发言" value={formatCount(row.ownMessageCount)} />
      </View>
      <View {...ws("stamp-bar")} style={styles.groupPrivacyNote}>
        <ShieldCheck color={color.green} size={16} strokeWidth={2} />
        <Text style={styles.groupPrivacyNoteText}>群聊正文按账号保存在这台电脑上。</Text>
      </View>
    </ScrollView>
  );
}

function ChatFact({ label, value }: { label: string; value: string }) {
  return (
    <View {...ws("c-fact")} style={styles.chatFact}>
      <Text {...ws("c-factvalue")} style={styles.chatFactValue}>{value}</Text>
      <Text style={styles.chatFactLabel}>{label}</Text>
    </View>
  );
}

function SparkBoard({
  accountId,
  draftKey,
  live,
  mobile,
  now,
  onBack,
  onOpen,
  privacy,
  rows,
  sparks,
  sendBlock,
  sendConnection,
  selfId,
  targets,
  videos,
}: {
  accountId: string | null;
  /** 续火花草稿按抖音账号分开存，换了号不会勾上另一个号的会话 */
  draftKey: string;
  live: boolean;
  mobile: boolean;
  now: Date;
  onBack: () => void;
  onOpen: (row: ChatConversationRow) => void;
  privacy: boolean;
  rows: ChatConversationRow[];
  sparks: Spark[];
  sendBlock: string | null;
  sendConnection: ChatSendConnection | null;
  /** 续火花能选的对象：所有会话，好友和群都算，有没有火花都能发 */
  targets: ChatConversationRow[];
  selfId: string | null;
  videos: PersonalVideoRecord[];
}) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const alive = sparks.filter((spark) => spark.state === "pending" || spark.state === "done");
  // 已按天数从长到短排好，lit[0] 就是最久的一簇；抖音给的天数本身就是亮着的
  const lit = alive.filter((spark) => spark.official !== undefined || spark.days >= SPARK_LIT_DAYS);
  const waiting = lit.filter((spark) => spark.state === "pending").length;
  // 没点亮的单独一组，免得「今天还没续」的组内条数和上面的数字对不上
  const sections = [
    { title: "今天还没续", items: lit.filter((spark) => spark.state === "pending") },
    { title: "今天续上了", items: lit.filter((spark) => spark.state === "done") },
    { title: "重燃中", items: sparks.filter((spark) => spark.state === "recover") },
    { title: "快点亮了", items: alive.filter((spark) => !lit.includes(spark)) },
    { title: "最近断了", items: sparks.filter((spark) => spark.state === "broken") },
  ].filter((section) => section.items.length > 0);
  const reigniting = sparks.filter((spark) => spark.state === "recover").length;
  const summary = waiting ? `离今天结束还有 ${formatTimeLeft(now)}，${waiting} 个火花还没续${reigniting ? `，另有 ${reigniting} 个在重燃` : ""}。`
    : reigniting ? `${reigniting} 个火花在重燃，每天都聊上才能重新点亮。`
    : lit.length ? "亮着的火花今天都续上了。"
      : alive.length ? `还没有点亮的火花，连着聊满 ${SPARK_LIT_DAYS} 天就会亮起来。`
        : "最近没有连着聊天的好友。";
  let order = 0;

  // 续火花：勾选对象、选好内容，一个一个发出去；看板关掉就停。
  const [renewing, setRenewing] = useState(false);
  const [draft] = useState(() => loadRenewDraft(draftKey));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // 发送在看板外面跑（sparkRenewJob），关掉看板也接着发
  const run = useSyncExternalStore(sparkRenewJob.subscribe, sparkRenewJob.snapshot);
  const progress = run?.progress ?? {};
  const running = run?.running ?? false;
  // 「今天还没续、而且今天你还没发过」的火花；已经发过的只能等对方回
  const unrenewed = () => new Set(sparks.filter((spark) => (spark.state === "pending" && spark.today !== "mine") || spark.state === "recover").map((spark) => spark.id));
  // 打开时沿用上次发过的对象（每天续的多半是同一批），第一次用才按火花来勾
  const initialPick = () => {
    const known = new Set(targets.map((row) => row.id));
    const last = draft?.picked.filter((id) => known.has(id)) ?? [];
    return last.length ? new Set(last) : unrenewed();
  };
  const toggle = (id: string) => setPicked((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const start = (payload: SparkPayload, content: Omit<RenewDraft, "picked">) => {
    if (!sendConnection || running) return;
    const ids = targets.map((row) => row.id).filter((id) => picked.has(id));
    saveRenewDraft(draftKey, { ...content, picked: ids });
    sparkRenewJob.start(sendConnection, ids, payload, selfId, accountId);
  };

  return (
    <View {...fx({ motion: "fade" })} style={[styles.detailPane, mobile && styles.detailPaneMobile]} testID="chat-spark-board">
      <View {...ws("c-dhead")} style={styles.detailHeader}>
        {mobile ? (
          <Pressable accessibilityLabel="返回聊天列表" accessibilityRole="button" onPress={onBack} style={({ pressed }) => [styles.detailBackButton, pressed && styles.pressed, webPointer]}>
            <ChevronLeft color={color.textSecondary} size={21} strokeWidth={2} />
          </Pressable>
        ) : null}
        <View style={styles.detailHeaderCopy}>
          <Text {...ws("c-dtitle")} style={styles.detailTitle}>火花</Text>
          <Text style={styles.detailMeta}>{summary}</Text>
        </View>
        {!mobile ? (
          <Pressable accessibilityLabel="关闭火花看板" accessibilityRole="button" {...fx({ hover: "raise", ws: "btn square" })} onPress={onBack} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, webPointer]}>
            <X color={color.textSecondary} size={17} />
          </Pressable>
        ) : null}
      </View>

      {!live ? (
        <View {...ws("stamp-bar")} style={[styles.privacyNotice, styles.sparkNotice]}>
          <Pause color={color.amber} size={14} strokeWidth={2} />
          <Text style={[styles.privacyNoticeText, styles.sparkNoticeText]}>现在没有在接收新消息，今天的情况可能还没更新。</Text>
        </View>
      ) : null}

      <ScrollView contentContainerStyle={styles.sparkContent} showsVerticalScrollIndicator={false}>
        <View style={styles.sparkFacts}>
          <ChatFact label="亮着的火花" value={formatCount(lit.length)} />
          <ChatFact label="今天还没续" value={formatCount(waiting)} />
          <ChatFact label="最久的火花" value={lit[0] ? `${lit[0].days} 天` : "—"} />
        </View>

        {sections.length ? sections.map((section) => (
          <View key={section.title} style={styles.sparkSection}>
            <View style={styles.sparkSectionHead}>
              <Text {...ws("c-sectiontitle")} style={styles.sparkSectionTitle}>{section.title}</Text>
              <Text style={styles.sparkSectionCount}>{section.items.length}</Text>
            </View>
            <View {...ws("c-sparklist")} style={styles.sparkList}>
              {section.items.map((spark, index) => {
                const row = byId.get(spark.id);
                order += 1;
                return row ? (
                  <SparkRow first={index === 0} i={Math.min(order, 16)} key={spark.id} mobile={mobile} now={now} onPress={() => onOpen(row)} privacy={privacy} row={row} spark={spark} />
                ) : null;
              })}
            </View>
          </View>
        )) : (
          <View {...fx({ motion: "rise" })} style={styles.sparkEmpty}>
            <View {...ws("w-emptyicon")} style={[styles.emptyChatIcon, styles.sparkEmptyIcon]}><Flame color={color.amber} size={25} strokeWidth={1.8} /></View>
            <Text {...ws("w-emptytitle small")} style={styles.detailEmptyTitle}>还没有火花</Text>
            <Text style={styles.listEmptyBody}>{rows.length ? "和好友连着几天互相发消息，这里就会开始计天数。" : "连接采集器读取聊天后，这里会显示你和好友的火花。"}</Text>
          </View>
        )}

        <Text style={styles.sparkNote}>
          {sparks.some((spark) => spark.official !== undefined) ? "亮着的和重燃中的火花是抖音自己的数据，接收消息时每 5 分钟刷新一次。" : ""}
          「快点亮了」「最近断了」按本机保存的聊天记录估算：同一天你们都发过消息才算一天，连着聊满 {SPARK_LIT_DAYS} 天会点亮火花。抖音没有公开它的算法，以抖音里显示的为准。
          {mobile ? "" : "右边的小方格是最近两周，实心表示那天你们都发过消息，浅色表示只有一方发过。"}
        </Text>
      </ScrollView>
    </View>
  );
}

const SPARK_KINDS = [["text", "一句话"], ["emoji", "表情"], ["video", "视频"]] as const;
const SPARK_EMOJI_DEFAULT = CHAT_EMOJI.some(([code]) => code === "[续火花吧]") ? "[续火花吧]" : CHAT_EMOJI[0]?.[0] ?? "";
const sparkStateLabel: Record<SparkSendState, string> = {
  waiting: "排队中", sending: "发送中", sent: "已发送", failed: "没发出去", unknown: "待确认", skipped: "没发",
};

// 粘贴的链接或作品 ID 变成一条只够分享用的视频记录；短链接要先在浏览器里打开拿到完整地址。
function videoFromLink(value: string): PersonalVideoRecord | null {
  const id = /^(?:https?:\/\/(?:www\.)?douyin\.com\/(?:video|note)\/)?(\d{15,30})(?:[/?#].*)?$/u.exec(value.trim())?.[1];
  return id ? { id: `link:${id}`, title: "粘贴的视频", author: null, occurredAt: null, url: `https://www.douyin.com/video/${id}`, videoId: id, mediaType: "video" } : null;
}

function renewReport(progress: Record<string, SparkSendUpdate>, running: boolean): string | null {
  const results = Object.values(progress);
  if (!results.length) return null;
  const tally = (state: SparkSendState) => results.filter((item) => item.state === state).length;
  const done = results.length - tally("waiting") - tally("sending");
  return running ? `正在发第 ${Math.min(done + 1, results.length)} 个，共 ${results.length} 个。`
    : [`这一轮 ${tally("sent")} 个已发送`, tally("failed") && `${tally("failed")} 个没发出去`, tally("unknown") && `${tally("unknown")} 个待确认`, tally("skipped") && `${tally("skipped")} 个没发`].filter(Boolean).join("，") + "。";
}

// 聊天页顶上的一条进度：看板关了也看得到，发着的时候能停下，发完能收起。
function SparkRenewStatus({ run }: { run: SparkRenewRun }) {
  return (
    <View style={styles.renewStatus} testID="chat-spark-renew-status">
      <Flame color={color.amber} fill={run.running ? color.amber : "none"} size={12} strokeWidth={2} />
      <Text accessibilityLiveRegion="polite" numberOfLines={1} style={styles.renewStatusText}>续火花：{renewReport(run.progress, run.running)}</Text>
      <Pressable accessibilityLabel={run.running ? "停下续火花" : "收起续火花结果"} accessibilityRole="button" onPress={run.running ? sparkRenewJob.stop : sparkRenewJob.dismiss}
        {...ws("btn small")} style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, webPointer]} testID="chat-spark-renew-status-action">
        {run.running ? <Pause color={color.textSecondary} size={13} /> : <X color={color.textSecondary} size={13} />}
        <Text style={styles.receptionButtonText}>{run.running ? "停下" : "收起"}</Text>
      </Pressable>
    </View>
  );
}

// 聊天页顶上的一条进度：评论私信在看板外面接着发
function CommentDmStatus({ run }: { run: CommentDmRun }) {
  return (
    <View style={styles.renewStatus} testID="chat-comment-dm-status">
      <MessageSquareReply color={color.amber} size={12} strokeWidth={2} />
      <Text accessibilityLabel={`评论私信：${commentDmReport(run)}`} accessibilityLiveRegion="polite" numberOfLines={1} style={styles.renewStatusText}>{commentDmBadge(run)}</Text>
      <Pressable accessibilityLabel={run.running ? "停下评论私信" : "收起评论私信结果"} accessibilityRole="button" onPress={run.running ? commentDmJob.stop : commentDmJob.dismiss}
        {...ws("btn small")} style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, webPointer]} testID="chat-comment-dm-status-action">
        {run.running ? <Pause color={color.textSecondary} size={13} /> : <X color={color.textSecondary} size={13} />}
        <Text style={styles.receptionButtonText}>{run.running ? "停下" : "收起"}</Text>
      </Pressable>
    </View>
  );
}

const COMMENT_DM_DAYS: ReadonlyArray<[number | null, string]> = [[null, "全部"], [1, "24 小时内"], [3, "3 天内"], [7, "7 天内"]];
type CommentReadState = "idle" | "reading" | "done" | "limited" | "stopped";

// 评论私信：粘贴视频链接读评论 → 按关键词和时间筛出评论的人 → 一人一条私信，在看板外面一位位发。
function CommentDmBoard({ accountId, connection, mobile, onBack, privacy, selfUid, sendBlock, storeKey }: {
  accountId: string | null;
  connection: ChatSendConnection | null;
  mobile: boolean;
  onBack: () => void;
  privacy: boolean;
  /** 当前登录的抖音 UID：私信会话 ID 要用它 */
  selfUid: string | null;
  sendBlock: string | null;
  /** 草稿和「已私信过谁」按抖音账号分开存 */
  storeKey: string;
}) {
  const [draft] = useState(() => loadCommentDmDraft(storeKey));
  const [link, setLink] = useState(draft.link);
  const [template, setTemplate] = useState(draft.template);
  const [filter, setFilter] = useState(draft.filter);
  const [video, setVideo] = useState<ExploreVideo | null>(null);
  const [comments, setComments] = useState<ExploreComment[]>([]);
  const [readState, setReadState] = useState<CommentReadState>("idle");
  const [error, setError] = useState<string | null>(null);
  // 默认全选；这里记的是手动取消勾选的人，换筛选条件时新出来的人照样勾上
  const [unpicked, setUnpicked] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const reader = useRef<AbortController | null>(null);
  useEffect(() => () => reader.current?.abort(), []);
  useEffect(() => saveCommentDmDraft(storeKey, { link, template, filter }), [filter, link, storeKey, template]);
  const run = useSyncExternalStore(commentDmJob.subscribe, commentDmJob.snapshot);
  const running = run?.running ?? false;
  const videoId = video?.videoId ?? null;
  // 发出去一位就记一位；run 每变一次重读，发过的人马上从名单里拿掉（勾着「跳过」时）
  const sent = useMemo(() => (videoId ? loadCommentDmSent(storeKey, videoId) : {}), [run, storeKey, videoId]);
  const targets = useMemo(() => commentDmTargets(comments, filter, { selfUid, sent }), [comments, filter, selfUid, sent]);
  const chosen = targets.filter((target) => !unpicked.has(target.uid));
  const batch = chosen.slice(0, MAX_COMMENT_DM_BATCH);
  const query = videoQueryFromText(link);
  const reading = readState === "reading";
  const thisRun = run && run.videoId === videoId ? run : null;
  const nameOf = (name: string) => privacy ? "评论者" : name;
  const updateFilter = (patch: Partial<CommentDmFilter>) => { setFilter((value) => ({ ...value, ...patch })); setConfirming(false); };
  const toggle = (uid: string) => {
    setConfirming(false);
    setUnpicked((value) => { const next = new Set(value); if (!next.delete(uid)) next.add(uid); return next; });
  };

  async function read() {
    if (!connection || !query || reading) return;
    const controller = new AbortController();
    reader.current = controller;
    setReadState("reading"); setError(null); setVideo(null); setComments([]); setUnpicked(new Set()); setConfirming(false);
    const last = { pages: 0, limited: false };
    try {
      const detail = await readExplore(connection, query, controller.signal);
      void closeExplore(connection, [detail.sessionId]).catch(() => {});
      if (!detail.video?.videoId) throw new Error("没读到这条视频，换个链接试试。");
      setVideo(detail.video);
      await readVideoComments(connection, detail.video.videoId, {
        signal: controller.signal,
        onPage: (page) => { last.pages += 1; last.limited = page.limited; setComments(page.items as ExploreComment[]); },
      });
      setReadState(last.limited ? "limited" : "done");
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取失败，请重试。");
      setReadState(last.pages ? "stopped" : "idle");
    } finally {
      if (reader.current === controller) reader.current = null;
    }
  }
  function start() {
    if (!connection || !selfUid || !videoId || !batch.length) return;
    setConfirming(false);
    commentDmJob.start(connection, selfUid, videoId, batch, template, (uid) => markCommentDmSent(storeKey, videoId, uid), accountId);
  }

  const readLabel = reading ? `正在读评论，已读 ${comments.length} 条…`
    : readState === "done" ? `评论读完了，共 ${comments.length} 条。`
      : readState === "limited" ? `读了最前面的 ${comments.length} 条（一条视频最多读 500 条）。`
        : readState === "stopped" ? `读了 ${comments.length} 条，没读完。` : null;
  const reason = running ? null : sendBlock ?? (!selfUid ? "没读到当前登录的抖音账号，重新连接采集器后再发"
    : !videoId ? "先读一条视频的评论" : reading ? "评论还在读，读完再发"
      : !batch.length ? (targets.length ? "先勾选要私信的人" : "没有要私信的人") : !template.trim() ? "先写好私信内容" : null);
  const plan = `会给 ${batch.length} 位评论者各发一条私信，一条隔 10–20 秒，发完前可以随时停下。`
    + (chosen.length > batch.length ? `选了 ${chosen.length} 位，这一轮先发前 ${batch.length} 位，发完再点一次接着发（发过的会跳过）。` : "");
  const preview = batch[0] && template.trim() ? fillCommentDm(template, nameOf(batch[0].name)) : null;

  return (
    <View {...fx({ motion: "fade" })} style={[styles.detailPane, mobile && styles.detailPaneMobile]} testID="chat-comment-dm-board">
      <View {...ws("c-dhead")} style={styles.detailHeader}>
        {mobile ? (
          <Pressable accessibilityLabel="返回聊天列表" accessibilityRole="button" onPress={onBack} style={({ pressed }) => [styles.detailBackButton, pressed && styles.pressed, webPointer]}>
            <ChevronLeft color={color.textSecondary} size={21} strokeWidth={2} />
          </Pressable>
        ) : null}
        <View style={styles.detailHeaderCopy}>
          <Text {...ws("c-dtitle")} style={styles.detailTitle}>评论私信</Text>
          <Text style={styles.detailMeta}>读一条视频的评论，挑出要回的人，一人发一条私信。</Text>
        </View>
        {!mobile ? (
          <Pressable accessibilityLabel="关闭评论私信" accessibilityRole="button" {...fx({ hover: "raise", ws: "btn square" })} onPress={onBack} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, webPointer]}>
            <X color={color.textSecondary} size={17} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView contentContainerStyle={styles.sparkContent} showsVerticalScrollIndicator={false}>
        <View {...ws("c-sparklist")} style={styles.renewPanel} testID="chat-comment-dm-video">
          <Text style={styles.renewLabel}>视频</Text>
          <View style={styles.dmLinkRow}>
            <TextInput accessibilityLabel="视频链接" autoCapitalize="none" autoCorrect={false} editable={!reading} onChangeText={setLink} onSubmitEditing={() => void read()}
              placeholder="粘贴视频链接、分享口令或作品 ID" placeholderTextColor={color.textMuted} {...ws("c-input")} style={styles.composerInput} value={link} />
            {reading ? (
              <Pressable accessibilityRole="button" onPress={() => reader.current?.abort()} {...ws("btn small")} style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, webPointer]} testID="chat-comment-dm-stop-read">
                <Pause color={color.textSecondary} size={13} />
                <Text style={styles.receptionButtonText}>停下</Text>
              </Pressable>
            ) : (
              <Pressable accessibilityRole="button" aria-disabled={!connection || !query} disabled={!connection || !query} onPress={() => void read()}
                {...ws("btn small")} style={({ pressed }) => [styles.receptionButton, (!connection || !query) && styles.composerDisabled, pressed && styles.pressed, webPointer]} testID="chat-comment-dm-read">
                <RefreshCw color={color.textSecondary} size={13} />
                <Text style={styles.receptionButtonText}>{video ? "重新读取" : "读取评论"}</Text>
              </Pressable>
            )}
          </View>
          {!connection ? <Text style={styles.renewHint}>连接采集器后才能读评论。</Text>
            : link.trim() && !query ? <Text style={styles.renewHint}>认不出这个链接：粘贴抖音视频链接（v.douyin.com 短链接也行）、整段分享口令或作品 ID。</Text> : null}
          {video ? (
            <View style={styles.dmVideo}>
              {video.coverUrl && !privacy ? <Image resizeMode="cover" source={{ uri: video.coverUrl }} style={styles.dmCover} />
                : <View style={[styles.dmCover, styles.renewCoverEmpty]}><Video color={color.textMuted} size={16} /></View>}
              <View style={styles.sparkCopy}>
                <Text numberOfLines={2} style={styles.renewTargetName}>{privacy ? "视频标题已隐藏" : renderEmojiText(video.title || "无标题", 12)}</Text>
                <Text numberOfLines={1} style={styles.renewHint}>{[video.author && !privacy ? `@${video.author}` : null, typeof video.stats?.commentCount === "number" ? `抖音显示 ${formatCount(video.stats.commentCount)} 条评论` : null].filter(Boolean).join(" · ")}</Text>
              </View>
            </View>
          ) : null}
          {readLabel ? <Text accessibilityLiveRegion="polite" style={styles.renewHint}>{readLabel}{readState !== "idle" && !reading ? " 只读一级评论，楼里的回复不算。" : ""}</Text> : null}
          {error ? <Text accessibilityLiveRegion="polite" style={[styles.renewHint, styles.renew_failed]}>{error}</Text> : null}
        </View>

        {video ? (
          <View {...ws("c-sparklist")} style={styles.renewPanel} testID="chat-comment-dm-filter">
            <View style={styles.renewLine}>
              <Text style={styles.renewLabel}>筛选评论</Text>
              <Text style={styles.renewCount}>{targets.length} 人符合</Text>
            </View>
            <TextInput accessibilityLabel="评论里包含" editable={!running} onChangeText={(value) => updateFilter({ include: value })} placeholder="评论里包含哪些词，空格隔开，有一个就算；不填就是全部"
              placeholderTextColor={color.textMuted} {...ws("c-input")} style={[styles.composerInput, styles.renewInput]} value={filter.include} />
            <TextInput accessibilityLabel="评论里有这些词的不发" editable={!running} onChangeText={(value) => updateFilter({ exclude: value })} placeholder="评论里有这些词的不发，空格隔开"
              placeholderTextColor={color.textMuted} {...ws("c-input")} style={[styles.composerInput, styles.renewInput]} value={filter.exclude} />
            <View style={styles.renewLine}>
              <View accessibilityRole="tablist" style={styles.renewTabs}>
                {COMMENT_DM_DAYS.map(([days, label]) => (
                  <Pressable accessibilityRole="tab" aria-selected={filter.days === days} disabled={running} key={label} onPress={() => updateFilter({ days })}
                    {...ws("btn small", filter.days === days && "on")} style={({ pressed }) => [styles.receptionButton, filter.days === days && styles.renewTabOn, pressed && styles.pressed, webPointer]}>
                    <Text style={[styles.receptionButtonText, filter.days === days && styles.renewTabTextOn]}>{label}</Text>
                  </Pressable>
                ))}
              </View>
              <Pressable accessibilityRole="checkbox" aria-checked={filter.skipSent} disabled={running} onPress={() => updateFilter({ skipSent: !filter.skipSent })}
                style={({ pressed }) => [styles.dmSkip, pressed && styles.pressed, webPointer]} testID="chat-comment-dm-skip-sent">
                <View style={[styles.renewCheck, filter.skipSent && styles.renewCheckOn]}>{filter.skipSent ? <Check color={color.canvas} size={12} strokeWidth={3} /> : null}</View>
                <Text style={styles.renewHint}>跳过这条视频下私信过的人</Text>
              </Pressable>
            </View>
            <View style={styles.renewLine}>
              <Text style={styles.renewLabel}>私信谁</Text>
              <Text style={styles.renewCount}>已选 {chosen.length} 人</Text>
              <View style={styles.renewChips}>
                {([["全选", () => setUnpicked(new Set())], ["清空", () => setUnpicked(new Set(targets.map((target) => target.uid)))]] as Array<[string, () => void]>).map(([label, action]) => (
                  <Pressable accessibilityRole="button" disabled={running} key={label} onPress={() => { setConfirming(false); action(); }} {...ws("btn small")}
                    style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, running && styles.composerDisabled, webPointer]}>
                    <Text style={styles.receptionButtonText}>{label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
            <ScrollView style={styles.renewTargets} testID="chat-comment-dm-targets">
              {targets.map((target, index) => {
                const checked = !unpicked.has(target.uid);
                const name = nameOf(target.name);
                return (
                  <Pressable accessibilityLabel={`${name}：${privacy ? "评论内容已隐藏" : target.comment.text || "图片或表情"}`} accessibilityRole="checkbox" aria-checked={checked} disabled={running} key={target.uid}
                    onPress={() => toggle(target.uid)} style={({ pressed }) => [styles.renewTarget, index > 0 && styles.sparkRowDivided, pressed && styles.pressed, webPointer]}>
                    <View style={[styles.renewCheck, checked && styles.renewCheckOn, ease("background-color,border-color", 160)]}>{checked ? <View {...fx({ motion: "pop" })}><Check color={color.canvas} size={12} strokeWidth={3} /></View> : null}</View>
                    <ChatAvatar accent={avatarPalette[hashString(target.uid) % avatarPalette.length]!} avatarUrl={target.avatar} initials={initialsFor(target.name, "friend")} kind="friend" privacy={privacy} size={28} />
                    <View style={styles.sparkCopy}>
                      <Text numberOfLines={1} style={styles.renewTargetName}>{name}</Text>
                      <Text numberOfLines={2} style={styles.renewHint}>{privacy ? "评论内容已隐藏" : target.comment.text ? renderEmojiText(target.comment.text, 12) : "[图片或表情]"}</Text>
                    </View>
                    <View style={styles.dmMeta}>
                      <Text style={styles.sparkLeft}>{formatChatListTime(target.comment.publishedAt)}</Text>
                      {target.sentAt ? <Text style={[styles.sparkLeft, styles.renew_sent]}>私信过</Text> : null}
                    </View>
                  </Pressable>
                );
              })}
              {!targets.length ? <Text style={[styles.renewHint, styles.renewEmpty]}>{reading ? "正在读评论…" : comments.length ? "没有对得上的评论，换个词或放宽时间试试。" : "这条视频还没有读到评论。"}</Text> : null}
            </ScrollView>
          </View>
        ) : null}

        <View {...ws("c-sparklist")} style={styles.renewPanel} testID="chat-comment-dm-compose">
          <View style={styles.renewLine}>
            <Text style={styles.renewLabel}>私信内容</Text>
            <View style={styles.renewChips}>
              <Pressable accessibilityRole="button" disabled={running} onPress={() => { setConfirming(false); setTemplate((value) => value + COMMENT_DM_NAME); }} {...ws("btn small")}
                style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, running && styles.composerDisabled, webPointer]}>
                <Text style={styles.receptionButtonText}>插入昵称</Text>
              </Pressable>
            </View>
          </View>
          <TextInput accessibilityLabel="私信内容" editable={!running} maxLength={1000} multiline onChangeText={(value) => { setConfirming(false); setTemplate(value); }}
            placeholder={`想说的话，${COMMENT_DM_NAME} 会换成对方的昵称`}
            placeholderTextColor={color.textMuted} {...ws("c-input")} style={[styles.composerInput, styles.renewInput, webAutoHeight]} value={template} />
          {preview ? <Text style={styles.renewHint}>预览 · 发给「{nameOf(batch[0]!.name)}」：{privacy ? "内容已隐藏" : preview}</Text> : null}
          <View style={styles.renewFooter}>
            <Text accessibilityLiveRegion="polite" style={[styles.renewHint, styles.renewReport]}>
              {thisRun ? commentDmReport(thisRun) : confirming ? `确定给这 ${batch.length} 位各发一条私信？发出去就撤不回了。` : reason ?? plan}
            </Text>
            {running ? (
              <Pressable accessibilityRole="button" onPress={commentDmJob.stop} {...ws("btn small")} style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, webPointer]} testID="chat-comment-dm-stop">
                <Pause color={color.textSecondary} size={13} />
                <Text style={styles.receptionButtonText}>停下</Text>
              </Pressable>
            ) : confirming && !reason ? (
              <>
                <Pressable accessibilityRole="button" onPress={() => setConfirming(false)} {...ws("btn small")} style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, webPointer]}>
                  <Text style={styles.receptionButtonText}>再看看</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={start} {...ws("btn-solid", "on")} style={({ pressed }) => [styles.renewStart, pressed && styles.pressed, webPointer]} testID="chat-comment-dm-confirm">
                  <Send color={color.canvas} size={13} strokeWidth={2} />
                  <Text style={styles.renewStartText}>确认发送</Text>
                </Pressable>
              </>
            ) : (
              <Pressable accessibilityRole="button" aria-disabled={Boolean(reason)} disabled={Boolean(reason)} onPress={() => setConfirming(true)}
                {...ws("btn-solid", !reason && "on")} style={({ pressed }) => [styles.renewStart, reason && styles.composerDisabled, pressed && styles.pressed, webPointer]} testID="chat-comment-dm-start">
                <Send color={color.canvas} size={13} strokeWidth={2} />
                <Text style={styles.renewStartText}>私信 {batch.length} 位</Text>
              </Pressable>
            )}
          </View>
          {thisRun && !running && reason ? <Text style={styles.renewHint}>{reason}</Text> : null}
          {thisRun ? (
            <View style={styles.renewTargets} testID="chat-comment-dm-progress">
              {thisRun.targets.map(({ uid, name }, index) => {
                const update = thisRun.progress[uid];
                const state = update?.state ?? "waiting";
                return (
                  <View key={uid} style={[styles.renewTarget, index > 0 && styles.sparkRowDivided]}>
                    <View style={styles.sparkCopy}>
                      <Text numberOfLines={1} style={styles.renewTargetName}>{nameOf(name)}</Text>
                      {update?.message && state !== "sent" ? <Text numberOfLines={2} style={styles.renewHint}>{update.message}</Text> : null}
                    </View>
                    <Text style={[styles.sparkLeft, styles[`renew_${state}`]]}>{sparkStateLabel[state]}</Text>
                  </View>
                );
              })}
            </View>
          ) : null}
          <Text style={styles.renewNote}>
            抖音的规矩：对方回复或关注你之前，只能给 TA 发一条文字消息；对方关了陌生人私信的会发不出去。一轮最多 {MAX_COMMENT_DM_BATCH} 位、一条隔 10–20 秒，短时间给很多人发一样的话可能被限制，带上{COMMENT_DM_NAME}会好一些。发出去的消息和普通私信一样，在聊天列表里看得到。
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const RENEW_DRAFT_KEY = "content-insights.spark-renew";
// 第一个账号沿用原来的键，多账号以前存的草稿就是它的
function renewDraftKey(accountId: string | undefined): string {
  return accountId && accountId !== "default" ? `${RENEW_DRAFT_KEY}:${accountId}` : RENEW_DRAFT_KEY;
}
type RenewDraft = { picked: string[]; kind: (typeof SPARK_KINDS)[number][0]; text: string; emoji: string };
// 只是本机的使用习惯（上次发给谁、发什么），读写失败就当第一次用
function loadRenewDraft(key: string): RenewDraft | null {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(key) ?? "null");
    return value && Array.isArray(value.picked) && SPARK_KINDS.some(([kind]) => kind === value.kind) ? value : null;
  } catch { return null; }
}
function saveRenewDraft(key: string, draft: RenewDraft) {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(draft)); } catch { /* 存不下就下次重选 */ }
}
const sparkSummary = (spark: Spark) => spark.state === "recover" ? `${spark.days} 天，${spark.official}` : spark.state === "broken" ? `断了，之前 ${spark.days} 天`
  : spark.state === "done" ? `${spark.days} 天，今天续上了` : spark.today === "mine" ? `${spark.days} 天，你今天发过了` : `${spark.days} 天，今天还没续`;

function SparkRenewPanel({ blocked, draft, onClear, onPick, onPickUnrenewed, onStart, onStop, onToggle, picked, privacy, progress, running, sparks, targets, videos }: {
  blocked: string | null;
  draft: RenewDraft | null;
  onClear: () => void;
  onPick: (ids: string[]) => void;
  onPickUnrenewed: (() => void) | null;
  onStart: (payload: SparkPayload, content: Omit<RenewDraft, "picked">) => void;
  onStop: () => void;
  onToggle: (id: string) => void;
  picked: ReadonlySet<string>;
  privacy: boolean;
  progress: Record<string, SparkSendUpdate>;
  running: boolean;
  sparks: Spark[];
  targets: ChatConversationRow[];
  videos: PersonalVideoRecord[];
}) {
  const [kind, setKind] = useState<RenewDraft["kind"]>(draft?.kind ?? "text");
  const [text, setText] = useState(draft?.text ?? "");
  const [emoji, setEmoji] = useState(draft?.emoji && CHAT_EMOJI.some(([code]) => code === draft.emoji) ? draft.emoji : SPARK_EMOJI_DEFAULT);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [query, setQuery] = useState("");
  const sparkById = new Map(sparks.map((spark) => [spark.id, spark]));
  const keyword = query.trim().toLocaleLowerCase("zh-CN");
  const shown = keyword && !privacy ? targets.filter((row) => row.name.toLocaleLowerCase("zh-CN").includes(keyword)) : targets;
  const linked = link.trim() ? videoFromLink(link) : null;
  const video = link.trim() ? linked : videos.find((item) => item.id === videoId) ?? null;
  const payload: SparkPayload | null = kind === "text" ? (text.trim() ? { kind: "text", text: text.trim() } : null)
    : kind === "emoji" ? (emoji ? { kind: "text", text: emoji } : null)
      : video ? { kind: "video", record: video } : null;
  const count = picked.size;
  // 勾一下，「已选」和发送按钮上的数一起滚过去
  const pickedShown = useCountUp(count, 360);
  const sendShown = useCountUp(Math.min(count, MAX_SPARK_BATCH), 360);
  const report = renewReport(progress, running);
  const capped = count > MAX_SPARK_BATCH;
  const reason = blocked ?? (!count ? "先在上面勾选要发给谁" : capped ? `一次最多发 ${MAX_SPARK_BATCH} 个` : !payload ? kind === "video" && link.trim() ? "这个链接认不出来，粘贴 douyin.com/video/ 开头的链接或作品 ID" : "先选好要发的内容" : null);

  return (
    <View {...ws("c-sparklist")} style={styles.renewPanel} testID="chat-spark-renew">
      <View style={styles.renewLine}>
        <Text style={styles.renewLabel}>发给谁</Text>
        <Text style={styles.renewCount}>已选 {pickedShown} 个</Text>
        <View style={styles.renewChips}>
          {([onPickUnrenewed ? ["今天没续的火花", onPickUnrenewed] : null, ["全选", () => onPick(shown.map((row) => row.id))], ["清空", onClear]].filter(Boolean) as Array<[string, () => void]>).map(([label, action]) => (
            <Pressable accessibilityRole="button" disabled={running} key={label} onPress={action} {...ws("btn small")} style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, running && styles.composerDisabled, webPointer]}>
              <Text style={styles.receptionButtonText}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      <TextInput accessibilityLabel="搜索好友或群聊" editable={!running} onChangeText={setQuery} placeholder="搜索好友或群聊"
        placeholderTextColor={color.textMuted} {...ws("c-input")} style={[styles.composerInput, styles.renewInput]} value={query} />
      <ScrollView style={styles.renewTargets} testID="chat-spark-targets">
        {shown.map((row, index) => {
          const spark = sparkById.get(row.id);
          const update = progress[row.id];
          const checked = picked.has(row.id);
          const note = update?.message && update.state !== "sent" ? update.message
            : spark ? sparkSummary(spark) : row.kind === "group" ? "群聊" : "好友";
          return (
            <Pressable accessibilityLabel={`${privacy ? (row.kind === "group" ? "群聊" : "好友") : row.name}，${note}`} accessibilityRole="checkbox" aria-checked={checked} disabled={running} key={row.id} onPress={() => onToggle(row.id)}
              style={({ pressed }) => [styles.renewTarget, index > 0 && styles.sparkRowDivided, pressed && styles.pressed, webPointer]}>
              <View style={[styles.renewCheck, checked && styles.renewCheckOn, ease("background-color,border-color", 160)]}>{checked ? <View {...fx({ motion: "pop" })}><Check color={color.canvas} size={12} strokeWidth={3} /></View> : null}</View>
              <ChatAvatar accent={row.accent} avatarUrl={row.avatarUrl} initials={row.initials} kind={row.kind} privacy={privacy} size={28} />
              <View style={styles.sparkCopy}>
                <Text numberOfLines={1} style={styles.renewTargetName}>{privacy ? (row.kind === "group" ? "群聊" : "好友") : row.name}</Text>
                <View style={styles.renewTargetNote}>
                  {spark && !update ? <Flame color={spark.state === "broken" ? color.textMuted : color.amber} size={10} strokeWidth={2} /> : null}
                  <Text numberOfLines={1} style={styles.renewHint}>{note}</Text>
                </View>
              </View>
              {update ? <Text style={[styles.sparkLeft, styles[`renew_${update.state}`]]}>{sparkStateLabel[update.state]}</Text> : null}
            </Pressable>
          );
        })}
        {!shown.length ? <Text style={[styles.renewHint, styles.renewEmpty]}>{targets.length ? "没有搜到这个名字" : "还没有聊天会话，先连接采集器读取聊天。"}</Text> : null}
      </ScrollView>

      <View style={styles.renewLine}>
        <Text style={styles.renewLabel}>发什么</Text>
        <View accessibilityRole="tablist" style={styles.renewTabs}>
          {SPARK_KINDS.map(([value, label]) => (
            <Pressable accessibilityRole="tab" aria-selected={kind === value} disabled={running} key={value} onPress={() => setKind(value)}
              {...ws("btn small", kind === value && "on")} style={({ pressed }) => [styles.receptionButton, kind === value && styles.renewTabOn, pressed && styles.pressed, webPointer]}>
              <Text style={[styles.receptionButtonText, kind === value && styles.renewTabTextOn]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {kind === "text" ? (
        <TextInput accessibilityLabel="要发的话" editable={!running} maxLength={500} multiline onChangeText={setText} placeholder="想说的话，比如：早呀，今天也续上"
          placeholderTextColor={color.textMuted} {...ws("c-input")} style={[styles.composerInput, styles.renewInput, webAutoHeight]} value={text} />
      ) : kind === "emoji" ? (
        <ScrollView contentContainerStyle={styles.emojiGrid} style={styles.renewEmoji} testID="chat-spark-emoji">
          {CHAT_EMOJI.map(([code, url]) => (
            <Pressable accessibilityLabel={code} accessibilityRole="button" aria-pressed={emoji === code} disabled={running} key={code} onPress={() => setEmoji(code)}
              style={({ pressed }) => [styles.emojiCell, emoji === code && styles.renewPicked, pressed && styles.pressed, webPointer]}>
              <Image source={{ uri: url }} style={styles.emojiImage} />
            </Pressable>
          ))}
        </ScrollView>
      ) : (
        <View style={styles.renewVideos}>
          {videos.length ? (
            <ScrollView contentContainerStyle={styles.renewVideoRow} horizontal showsHorizontalScrollIndicator={false}>
              {videos.map((item) => (
                <Pressable accessibilityLabel={`发送视频：${item.title}`} accessibilityRole="button" aria-pressed={!link.trim() && videoId === item.id} disabled={running} key={item.id}
                  onPress={() => { setVideoId(item.id); setLink(""); }} style={({ pressed }) => [styles.renewVideo, !link.trim() && videoId === item.id && styles.renewPicked, pressed && styles.pressed, webPointer]}>
                  {item.coverUrl ? <Image resizeMode="cover" source={{ uri: item.coverUrl }} style={styles.renewCover} /> : <View style={[styles.renewCover, styles.renewCoverEmpty]}><Video color={color.textMuted} size={18} /></View>}
                  <Text numberOfLines={2} style={styles.renewVideoTitle}>{renderEmojiText(item.title, 12)}</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : <Text style={styles.renewHint}>还没有喜欢或收藏的视频，可以直接粘贴链接。</Text>}
          <TextInput accessibilityLabel="视频链接" editable={!running} onChangeText={setLink} placeholder="或者粘贴抖音视频链接 / 作品 ID"
            placeholderTextColor={color.textMuted} {...ws("c-input")} style={[styles.composerInput, styles.renewInput]} value={link} />
          <Text style={styles.renewHint}>视频只能发给抖音分享名单里的人（最近聊过的和你关注的），不在名单里的会跳过。一句话和表情不受这个限制。</Text>
        </View>
      )}

      <View style={styles.renewFooter}>
        <Text accessibilityLiveRegion="polite" style={[styles.renewHint, styles.renewReport]}>{report ?? reason ?? `会给 ${count} 个对象各发一条，发完一个隔几秒再发下一个。`}</Text>
        {running ? (
          <Pressable accessibilityRole="button" onPress={onStop} {...ws("btn small")} style={({ pressed }) => [styles.receptionButton, pressed && styles.pressed, webPointer]} testID="chat-spark-renew-stop">
            <Pause color={color.textSecondary} size={13} />
            <Text style={styles.receptionButtonText}>停下</Text>
          </Pressable>
        ) : (
          <Pressable accessibilityRole="button" aria-disabled={Boolean(reason)} disabled={Boolean(reason)} onPress={() => payload && onStart(payload, { kind, text, emoji })}
            {...ws("btn-solid", !reason && "on")} style={({ pressed }) => [styles.renewStart, reason && styles.composerDisabled, pressed && styles.pressed, webPointer]} testID="chat-spark-renew-start">
            <Flame color={color.canvas} fill={color.canvas} size={13} strokeWidth={2} />
            <Text style={styles.renewStartText}>发给 {sendShown} 个对象</Text>
          </Pressable>
        )}
      </View>
      {report && reason && !running ? <Text style={styles.renewHint}>{reason}</Text> : null}
      <Text style={styles.renewNote}>短时间给很多人发一样的内容，抖音可能会限制发送，别一天连着点好几轮。群里发的消息不会存到本机。</Text>
    </View>
  );
}

function SparkRow({
  first,
  i,
  mobile,
  now,
  onPress,
  privacy,
  row,
  spark,
}: {
  first: boolean;
  i: number;
  mobile: boolean;
  now: Date;
  onPress: () => void;
  privacy: boolean;
  row: ChatConversationRow;
  spark: Spark;
}) {
  const name = privacy ? (row.kind === "group" ? "群聊" : "好友") : row.name;
  const burning = spark.state === "pending" || spark.state === "done" ? spark.official !== undefined || spark.days >= SPARK_LIT_DAYS : false;
  const status = sparkStatus(spark, now);
  const countdown = burning && spark.state === "pending";
  return (
    <Pressable
      {...fx({ motion: "rise", i, hover: "tint" })}
      accessibilityLabel={`${name}，${spark.state === "broken" ? "之前" : ""}连着聊了 ${spark.days} 天，${status}`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.sparkRow, !first && styles.sparkRowDivided, pressed && styles.pressed, webPointer]}
      testID={`chat-spark-${row.id}`}
    >
      <ChatAvatar accent={row.accent} avatarUrl={row.avatarUrl} initials={row.initials} kind={row.kind} privacy={privacy} size={40} />
      <View style={styles.sparkCopy}>
        <Text numberOfLines={1} style={styles.sparkName}>{name}</Text>
        <Text numberOfLines={2} style={styles.sparkStatus}>{status}</Text>
      </View>
      {!mobile && spark.recent.length ? <SparkStrip days={spark.recent} /> : null}
      <View style={styles.sparkCount}>
        <View style={styles.sparkDays}>
          <Flame color={burning ? color.amber : color.textMuted} fill={burning ? color.amber : "none"} size={14} strokeWidth={2} />
          <Text {...ws("c-sparkdays")} style={[styles.sparkDaysValue, !burning && styles.sparkDaysMuted]}>{spark.days}</Text>
          <Text style={styles.sparkDaysUnit}>天</Text>
        </View>
        {countdown ? <Text style={[styles.sparkLeft, msUntilMidnight(now) < 3 * 3_600_000 && styles.sparkLeftUrgent]}>还剩 {formatTimeLeft(now)}</Text> : null}
      </View>
    </Pressable>
  );
}

function SparkStrip({ days }: { days: SparkDay[] }) {
  return (
    <View {...ws("c-sparkstrip")} style={styles.sparkStrip}>
      {days.map((day, index) => (
        <View key={index} style={[styles.sparkCell, day === "both" ? styles.sparkCellBoth : day !== "none" && styles.sparkCellHalf]} />
      ))}
    </View>
  );
}

const pendingSparkStatus: Record<SparkDay, string> = {
  theirs: "对方今天发过消息了，就等你回。",
  mine: "你今天发过了，还在等对方回。",
  one: "今天只有一方发过消息。",
  none: "今天你们还没聊过。",
  both: "今天已经续上了。",
};

function sparkStatus(spark: Spark, now: Date): string {
  if (spark.state === "recover") return `抖音显示「${spark.official}」，每天都聊上才能重新点亮。`;
  if (spark.official !== undefined) {
    if (spark.state === "done") return "今天已经续上了。";
    return spark.recent.length ? pendingSparkStatus[spark.today] : "今天还没续上。";
  }
  if (spark.state === "broken") return `${sparkDayLabel(spark.brokeOn, now)}没接上，之前连着聊了 ${spark.days} 天。`;
  const needed = SPARK_LIT_DAYS - spark.days;
  if (spark.state === "done") return needed > 0 ? `再聊 ${needed} 天就能点亮。` : "今天已经续上了。";
  if (needed === 1) return "今天聊上就能点亮。";
  if (needed > 1) return `从今天起连着聊 ${needed} 天就能点亮。`;
  return pendingSparkStatus[spark.today];
}

function sparkDayLabel(key: string | null, now: Date): string {
  if (key === sparkDayKey(shiftDay(now, -1))) return "昨天";
  if (key === sparkDayKey(shiftDay(now, -2))) return "前天";
  const [, month, day] = key?.split("-") ?? [];
  return month && day ? `${Number(month)} 月 ${Number(day)} 日` : "那天";
}

// 倒计时和跨零点都靠它：每分钟换一次 now，火花状态跟着重算。
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function msUntilMidnight(now: Date): number {
  return shiftDay(now, 1).setHours(0, 0, 0, 0) - now.getTime();
}

function formatTimeLeft(now: Date): string {
  const minutes = Math.max(1, Math.ceil(msUntilMidnight(now) / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} 分钟`;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function MessageListEmpty({ privacy }: { privacy: boolean }) {
  return (
    <View {...fx({ motion: "rise" })} style={styles.messageEmptyState}>
      <MessageCircle color={color.textMuted} size={24} strokeWidth={1.6} />
      <Text style={styles.messageEmptyText}>{privacy ? "消息正文已隐藏" : "这个会话没有可显示的正文"}</Text>
    </View>
  );
}

// 消息区照抖音网页私信（douyin.com/chat 的 pcim 模块）画：头像 36、气泡圆角 12、正文 17/24、自己的气泡蓝底白字，
// 相邻五分钟以上才插一行时间，同一个人连着发只第一条带头像。颜色取 --ws-im-*（浅色风格用抖音浅色、深色风格用抖音深色）。
const IM_FONT = 'PingFang SC, -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
// 自己的气泡：极简下跟配色走（--mp-im-own，默认抖音红）；别的风格没有这个变量，退回抖音网页的蓝
const IM_OWN = Platform.OS === "web" ? "var(--mp-im-own, #168EF9)" : "#168EF9";
const IM_OWN_VOICE = Platform.OS === "web" ? "var(--mp-im-own, #298CFF)" : "#298CFF";
const IM_UNREAD = "#FF9417";
const IM_FIVE_MINUTES = 5 * 60_000;
// 抖音分享卡、视频消息上的白色播放三角和图文角标，原图取自抖音网页
const IM_PLAY_ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAD4AAABRCAMAAAC9veX5AAAAM1BMVEX///8AAAD///////////////////////////////////////////////////////////+Q8lQ3AAAAEXRSTlOyAIUWnKcLb05ZQyxkkCE3emdFBY0AAAEzSURBVFjD1dhLbsMwEARRUvxpJCv2/U+bxEBQWYrFbNL7Bw/aQ4l2yl/pcbVrlDyfb3609M4ohj/TT+oheE1kK7P8TL/TjkkeWBq4zweSBu7zF5AB7vMtEQZQnDy64aSeipNQnNSiOAnJGUBxEpJzigwnbZecJXacJZacARxnAMXJ6I5zihQnITlLrDgJyRlAcRKKk6s4zimSnCV2nCWGqzwkp0G48h1uEmu8wlX+M9/W+LnEI6/wPS/w+pEX+KtnuHlewMVZM5xLn+G8qzzfejaczgTnyzaczjxv7v3OBc9wOhOczgynM8/b090q6cxzOhOczgSnM8HpTHA6E5zOBKczwelMcDoTnM7u8aE6g5uf3vBddPZ3f7z0JjqDMz3Psxmeg482PJfRUtsofIq/07PKJ5mjDMWBE0ufAAAAAElFTkSuQmCC";
const IM_PHOTOS_ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAABYlAAAWJQFJUiTwAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAEKSURBVHgB7ZftDYIwEECvxgEcoSPgBjiBI+gGOoJMYJxAN0AngA1gA9gANjjvIiSmQtHQUhL7kvtBerSvX8kVgEDEgCJBs2QUOxiCkiRFhfY4DgkkaBee3KpvfMEZYJ+1ECLvaljANPSuwFQCMBsB2vEAXAoQMUkU7e1YghskxZkkStdn4OBaIPy/W+AFvIAX8AKzFEjBPjloBC5gl4jqwfrtW35kcHHQFAmmq+GTMs5eTRJKApdLvQXkD/CMS2Xm3H+hrEANU0GDXztW6Q424QcJRYivZ1oX26XmZ96OGMYhNW032qKH0CSwRAVmzoRKSbEhgcGiNALzpO3gX2U3VyfDcRTNIQzV/p8lNEgwjnOJswAAAABJRU5ErkJggg==";
const imWeb = Platform.OS === "web";
const imPointer = imWeb ? ({ cursor: "pointer" } as object) : null;
// 分享卡底部那条往下变黑的渐变（RN 的类型里没有 backgroundImage，网页上原样交给 CSS）
const imShade = (imWeb ? { backgroundImage: "linear-gradient(180deg, transparent, rgba(0,0,0,.7))" } : { backgroundColor: "rgba(0,0,0,0.35)" }) as object;
const imSelectable = imWeb ? ({ userSelect: "text", overflowWrap: "anywhere", whiteSpace: "pre-wrap" } as object) : null;

function ImText({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={[styles.imFont, style]} />;
}

/** 抖音网页的规则：跟前一条隔五分钟以上（或第一条）出时间；跟前一条换了人、隔五分钟、前一条是系统提示时出头像；下一条换人或隔五分钟时留大间距 */
export function chatMessageLayout(previous: ChatMessage | undefined, message: ChatMessage, next: ChatMessage | undefined): { showTime: boolean; showAvatar: boolean; largeMargin: boolean } {
  const at = messageTime(message.sentAt), before = previous ? messageTime(previous.sentAt) : 0, after = next ? messageTime(next.sentAt) : 0;
  return {
    showTime: !before || at - before >= IM_FIVE_MINUTES,
    showAvatar: !previous || previous.type === "system" || previous.senderId !== message.senderId || !before || at - before >= IM_FIVE_MINUTES,
    largeMargin: message.type === "system" || next?.type === "system" || Boolean(next && (next.senderId !== message.senderId || (after && after - at >= IM_FIVE_MINUTES))),
  };
}

/** 抖音私信时间线上的写法：刚刚 / N分钟前 / 今天 HH:mm / 昨天 HH:mm / 前天 / 周几 / MM/DD / YYYY/MM/DD */
export function formatChatTimeTip(value: string | null, now = Date.now()): string {
  const at = messageTime(value);
  if (!at) return "";
  const diff = now - at, date = new Date(at), today = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const dayStart = (offset: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime();
  if (diff < 5 * 60_000) return "刚刚";
  if (diff < 60 * 60_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (at >= dayStart(0)) return hm;
  if (at >= dayStart(-1)) return `昨天 ${hm}`;
  if (at >= dayStart(-2)) return "前天";
  if (at >= dayStart(-6)) return ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()]!;
  return date.getFullYear() === today.getFullYear() ? `${pad(date.getMonth() + 1)}/${pad(date.getDate())}` : `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

/** 语音条宽度：抖音按秒数，54 起、2 秒以上每秒加 2.4、最宽 200 */
export function voiceBubbleWidth(seconds: number | null): number {
  const second = Math.max(1, Math.floor(seconds ?? 1));
  return Math.min(200, second > 2 ? 54 + 2.4 * second : 54);
}

// react-native-web 的列表单元每次滚动都整列重渲染，一个会话几百个气泡全挂着，不 memo 的话滚一下就重画几百个
const ChatMessageBubble = memo(function ChatMessageBubble({
  message,
  onOpenRecord,
  privacy,
  avatarUrl,
  accent,
  selfId,
  selfAvatarUrl = null,
  group = false,
  first = false,
  showTime = true,
  showAvatar = true,
  largeMargin = true,
  voice = null,
}: {
  message: ChatMessage;
  onOpenRecord: (url: string) => Promise<void>;
  privacy: boolean;
  // 只要会话的头像和颜色：来一条消息会话行就整个换新，传整行的话 memo 拦不住
  avatarUrl: string | null;
  accent: string;
  selfId: string | null;
  selfAvatarUrl?: string | null;
  group?: boolean;
  first?: boolean;
  showTime?: boolean;
  showAvatar?: boolean;
  largeMargin?: boolean;
  voice?: VoiceTarget | null;
}) {
  const time = showTime ? formatChatTimeTip(message.sentAt) : "";
  const box = [styles.imRow, first && styles.imRowFirst, largeMargin && styles.imRowLarge];
  if (message.type === "system") {
    return (
      <View style={box}>
        {time ? <ImText style={styles.imTime}>{time}</ImText> : null}
        <ImText {...ws("c-system")} style={styles.imSystem}>{privacy ? "系统消息已隐藏" : chatPreview(message)}</ImText>
      </View>
    );
  }
  const own = !privacy && isOwnMessage(message, selfId);
  const sender = privacy ? "好友" : cleanText(message.senderName) ?? (own ? "我" : group ? groupSenderName(message) : "对方");
  const memberColor = group && !privacy && message.senderId ? avatarPalette[hashString(message.senderId) % avatarPalette.length] : null;
  const avatar = own
    // 消息自带的头像是每次读取时抖音新给的；账号列表里存的那个签名地址会过期
    ? <ChatAvatar accent={color.cyan} avatarUrl={message.senderAvatarUrl ?? selfAvatarUrl} initials="我" kind="friend" privacy={privacy} size={36} />
    : <ChatAvatar avatarUrl={message.senderAvatarUrl ?? (group ? null : avatarUrl)} accent={memberColor ?? accent}
        initials={group && !message.senderName && message.senderNumber ? String(message.senderNumber) : initialsFor(sender, "friend")}
        kind="friend" privacy={privacy} size={36} />;
  return (
    <View style={box} testID="chat-message">
      {time ? <ImText style={styles.imTime}>{time}</ImText> : null}
      <View style={[styles.imContent, own && styles.imContentOwn]}>
        {showAvatar ? avatar : <View style={styles.imAvatarGap} />}
        <View style={[styles.imColumn, own && styles.imColumnOwn]}>
          {/* 抖音只在群里、带头像的那条上面写名字 */}
          {group && showAvatar ? <ImText numberOfLines={1} style={[styles.imName, own && styles.imNameOwn]}>{sender}</ImText> : null}
          {privacy ? <View {...ws("c-bubble", own ? "own" : "in")} style={[styles.imBubble, own && styles.imBubbleOwn]}><ImText style={[styles.imBody, own && styles.imBodyOwn]}>消息内容已隐藏</ImText></View>
            : <MessageContent message={message} onOpenRecord={onOpenRecord} own={own} voice={voice} />}
        </View>
      </View>
    </View>
  );
});

function ImBubble({ own, children, style }: { own: boolean; children: React.ReactNode; style?: object }) {
  return <View {...ws("c-bubble", own ? "own" : "in")} style={[styles.imBubble, own && styles.imBubbleOwn, style]}>{children}</View>;
}

/** 抖音的「无法查看」灰块：视频、评论不可见时用 */
function ImTip({ own, children }: { own: boolean; children: React.ReactNode }) {
  return <View style={[styles.imTip, own && styles.imTipOwn]}><ImText style={styles.imTipText}>{children}</ImText></View>;
}

export function MessageContent({ message, onOpenRecord, own = false, voice = null }: { message: ChatMessage; onOpenRecord: (url: string) => Promise<void>; own?: boolean; voice?: VoiceTarget | null }) {
  if (message.type === "comment") {
    const comment = message.comment;
    const video = message.share;
    const fromText = comment?.sourceType === "image" ? "来自图文" : "来自视频";
    const card = (
      <View {...ws("c-bubble c-card", own ? "own" : "in")} style={[styles.imCommentCard, own && styles.imBubbleOwn]} testID="chat-comment-card">
        <ImText numberOfLines={1} style={[styles.imCardMuted, own && styles.imCardMutedOwn]}>{comment?.author ? `分享 @${comment.author} 的评论` : "分享评论"}</ImText>
        {comment?.text || message.text ? <ImText numberOfLines={2} style={[styles.imCommentText, own && styles.imBodyOwn]}>{renderEmojiText(comment?.text ?? message.text ?? "", 18)}</ImText> : null}
        {comment?.mediaUrl && comment.mediaType !== "video"
          ? <Image accessibilityLabel="评论图片" resizeMode="cover" source={{ uri: comment.mediaUrl }} style={styles.imCommentCover} />
          : !comment?.text && !message.text ? <ImText style={[styles.imCommentInvalid, own && styles.imCardMutedOwn]}>当前评论不可见</ImText> : null}
        <View style={[styles.imCardDivider, own && styles.imCardDividerOwn]} />
        {video ? (
          <View style={styles.imCommentSource}>
            <View style={styles.imCommentSourceCover}>
              {video.coverUrl ? <Image accessibilityLabel="评论来源封面" resizeMode="cover" source={{ uri: video.coverUrl }} style={styles.imFill} /> : null}
              {comment?.sourceType !== "image" ? <View pointerEvents="none" style={styles.imCenter}><Image source={{ uri: IM_PLAY_ICON }} style={styles.imPlaySmall} /></View> : null}
            </View>
            <View style={styles.imCommentSourceMeta}>
              <ImText numberOfLines={1} style={[styles.imCardMuted, own && styles.imCardMutedOwn]}>{fromText}</ImText>
              {video.title ? <ImText numberOfLines={2} style={[styles.imCommentSourceTitle, own && styles.imBodyOwn]}>{renderEmojiText(video.title, 16)}</ImText> : null}
            </View>
          </View>
        ) : <ImText style={[styles.imCommentInvalid, own && styles.imCardMutedOwn]}>当前视频不可见</ImText>}
      </View>
    );
    return video?.url ? <Pressable accessibilityLabel="打开评论来源" accessibilityRole="link" onPress={() => void onOpenRecord(video.url!)} style={({ pressed }) => [pressed && styles.pressed, imPointer]}>{card}</Pressable> : card;
  }
  const onceView = message.type === "text" ? null : /^\[(仅看一次(?:图片|视频|消息))\]$/u.exec(message.text ?? "")?.[1];
  if (onceView) return <ImTip own={own}>{onceView}，请在抖音里查看</ImTip>;
  if (imWeb && message.type === "image" && (message.mediaUrl || voice)) return <ChatPhoto key={message.id} message={message} target={voice} />;
  if (message.type === "image" && message.mediaUrl) return <ChatImage uri={message.mediaUrl} />;
  if (message.type === "share" && message.share) {
    const share = message.share;
    // Older snapshots can contain a share-shaped object with only the text
    // title. It is not enough evidence for a media card, so keep it in the
    // ordinary text-bubble path instead of showing a misleading play button.
    if (!hasChatShareEvidence(share)) {
      const text = message.text && !/^\[分享\]$/u.test(message.text) ? message.text : share.title;
      return <ImBubble own={own}><ImText style={[styles.imBody, own && styles.imBodyOwn, imSelectable]}>{renderEmojiText(text ?? "文字消息", 18)}</ImText></ImBubble>;
    }
    const photos = /^\[分享(?:图文|图片)\]/u.test(message.text ?? share.title ?? "");
    // 抖音的分享卡：108×144 竖封面，左下作者小头像和名字，正中白色播放三角，图文右上角标；不带标题
    const card = (
      <View {...ws("c-share")} style={styles.imShare}>
        {share.coverUrl ? <Image accessibilityLabel="分享内容封面" resizeMode="cover" source={{ uri: share.coverUrl }} style={styles.imFill} /> : null}
        {photos ? <Image source={{ uri: IM_PHOTOS_ICON }} style={styles.imPhotosTag} /> : null}
        <View pointerEvents="none" style={styles.imCenter}><Image source={{ uri: IM_PLAY_ICON }} style={styles.imPlay} /></View>
        <View style={styles.imShareAuthor}>
          {share.authorAvatarUrl ? <Image source={{ uri: share.authorAvatarUrl }} style={styles.imShareAvatar} /> : null}
          {share.author ? <ImText numberOfLines={1} style={styles.imShareName}>{share.author}</ImText> : null}
        </View>
      </View>
    );
    return share.url ? (
      <Pressable accessibilityLabel={share.title ? `打开分享的视频：${share.title}` : "打开分享的视频"} accessibilityRole="link" onPress={() => void onOpenRecord(share.url!)} style={({ pressed }) => [pressed && styles.pressed, imPointer]}>
        {card}
      </Pressable>
    ) : card;
  }
  if (message.type === "voice") return <VoiceMessage message={message} own={own} voice={voice} />;
  if (message.type === "video") {
    if (imWeb && voice) return <ChatVideo key={message.id} message={message} target={voice} />;
    return <View style={styles.imVideo}><View pointerEvents="none" style={styles.imCenter}><Image source={{ uri: IM_PLAY_ICON }} style={styles.imPlay} /></View>
      <ImText style={styles.imVideoText}>{message.callDurationSeconds !== null ? formatDuration(message.callDurationSeconds) : "视频消息"} · 请在抖音里查看</ImText></View>;
  }
  if (message.type === "call") {
    return <ImBubble own={own}><View style={styles.imCall}><Phone color={own ? "#FFFFFF" : color.imText} size={18} strokeWidth={2} />
      <ImText style={[styles.imBody, own && styles.imBodyOwn]}>{message.callDurationSeconds !== null ? `通话时长 ${formatDuration(message.callDurationSeconds)}` : "通话记录 · 时长未提供"}</ImText></View></ImBubble>;
  }
  if (message.type === "sticker") {
    // 抖音的大表情：不套气泡，最大 110×110、圆角 10
    if (message.mediaUrl) return <ChatImage label="聊天表情包" max={110} uri={message.mediaUrl} sticker />;
    return <ImBubble own={own}><ImText style={[styles.imBody, own && styles.imBodyOwn]}>{renderEmojiText(message.text && !/^\[表情包\]$/u.test(message.text) ? message.text : "[表情包]", 18)}</ImText></ImBubble>;
  }
  if (message.type === "image") return <ImTip own={own}>[图片]</ImTip>;
  if (message.type === "unknown" && !message.text) return <ImTip own={own}>该消息类型暂不能展示</ImTip>;
  return <ImBubble own={own}><ImText style={[styles.imBody, own && styles.imBodyOwn, imSelectable]}>{renderEmojiText(message.text ?? chatPreview(message), 18)}</ImText></ImBubble>;
}

function ChatVideo({ message, target }: { message: ChatMessage; target: VoiceTarget }) {
  const controller = useRef<AbortController | null>(null);
  const [state, setState] = useState("下载视频");
  const [error, setError] = useState("");
  useEffect(() => () => controller.current?.abort(), []);
  const download = async () => {
    if (controller.current) { controller.current.abort(); return; }
    const stop = new AbortController();
    controller.current = stop;
    setState("取消下载");
    setError("");
    try {
      await saveChatVideo(message, target, stop.signal);
      setState("再次下载");
    } catch (reason) {
      setState("下载视频");
      if (!stop.signal.aborted) setError(reason instanceof Error ? reason.message : "下载失败，请重试。");
    } finally { controller.current = null; }
  };
  return <View style={{ maxWidth: 245, gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={state} testID="chat-video-save"
      onPress={() => void download()} style={[styles.imVideo, imPointer]}>
      <View style={styles.imCenter}>
        {state === "取消下载" ? <ActivityIndicator color="#fff" /> : <Download color="#fff" size={26} />}
        <ImText style={{ color: "#fff", marginTop: 8, fontSize: 13 }}>{state}</ImText>
      </View>
      {message.callDurationSeconds !== null ? <ImText style={styles.imVideoText}>{formatDuration(message.callDurationSeconds)}</ImText> : null}
    </Pressable>
    {error ? <ImText accessibilityRole="alert" style={{ color: color.danger, fontSize: 12 }}>{error}</ImText> : null}
    {error && <FeedbackLink operation="download" platform="douyin" stage="chat_messages" cause={error} />}
  </View>;
}

function ChatPhoto({ message, target }: { message: ChatMessage; target: VoiceTarget | null }) {
  const button = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [retry, setRetry] = useState(0);
  const [fallback, setFallback] = useState(false);
  const [failed, setFailed] = useState(false);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [original, setOriginal] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 160, height: 120 });
  const { id, conversationId, mediaUrl } = message;
  const useCollector = target && (fallback || !mediaUrl || mediaUrl.includes("~tplv-x-get:"));
  const src = useCollector ? thumbnail : mediaUrl;
  const inView = visible || preview;

  // 群聊翻过的页都会留在列表里，只为靠近视口的消息请求图片。
  useEffect(() => {
    if (!button.current || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)), { rootMargin: "400px" });
    observer.observe(button.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!target || !useCollector || !inView || failed) return;
    const stop = new AbortController();
    loadChatImage(target, message, false, stop.signal).then(url => {
      if (!stop.signal.aborted) setThumbnail(url);
    }).catch(() => { if (!stop.signal.aborted) setFailed(true); });
    return () => { stop.abort(); setThumbnail(null); };
  }, [target, useCollector, inView, id, conversationId, failed, retry]);
  useEffect(() => {
    if (!preview || !target || !useCollector) return;
    const stop = new AbortController();
    loadChatImage(target, message, true, stop.signal).then(url => {
      if (!stop.signal.aborted) setOriginal(url);
    }).catch(() => { /* 原图暂不可用时继续显示已加载的大图。 */ });
    return () => { stop.abort(); setOriginal(null); };
  }, [preview, target, useCollector, id, conversationId]);

  return <>
    <button type="button" ref={button} aria-label={failed ? "重新加载聊天图片" : "放大聊天图片"} aria-haspopup="dialog"
      style={{ ...size, maxWidth: "100%", borderRadius: 10, overflow: "hidden", background: "rgba(128,128,128,.12)",
        color: color.textMuted, fontSize: 12, border: 0, padding: 0, cursor: failed ? "pointer" : src ? "zoom-in" : "wait" }}
      onClick={() => {
        if (failed) { setFailed(false); setRetry(n => n + 1); }
        else if (src) setPreview(true);
      }}>
      {failed ? "图片加载失败，点击重试" : src ? <img key={retry} src={src} alt="聊天图片" referrerPolicy="no-referrer" loading="lazy"
        style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }}
        onLoad={({ currentTarget: image }) => {
          const ratio = image.naturalWidth / image.naturalHeight;
          setSize(ratio < 1 ? { width: Math.max(54, 144 * ratio), height: 144 } : { width: 224, height: Math.max(54, 224 / ratio) });
        }}
        onError={() => { if (target && !useCollector) setFallback(true); else setFailed(true); }} /> : "图片加载中…"}
    </button>
    {preview && src ? <CommentImagePreview src={original ?? src} label="聊天图片" onClose={() => setPreview(false)} /> : null}
  </>;
}

/** 抖音的图片消息：按原图比例，竖图高 144、横图宽 224，圆角 10；大表情最大 110 */
function ChatImage({ uri, label = "聊天图片", max, sticker = false }: { uri: string; label?: string; max?: number; sticker?: boolean }) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    let live = true;
    Image.getSize?.(uri, (width, height) => { if (live && width > 0 && height > 0) setSize({ width, height }); }, () => {});
    return () => { live = false; };
  }, [uri]);
  const ratio = size ? size.height / size.width : 1;
  const box = sticker
    ? { width: max!, height: Math.min(max!, max! * ratio) }
    : ratio > 1 ? { width: 144 / ratio, height: 144 } : { width: 224, height: 224 * ratio };
  if (sticker && ratio > 1) Object.assign(box, { width: max! / ratio, height: max! });
  return <Image accessibilityLabel={label} resizeMode={sticker ? "contain" : "cover"} source={{ uri }} style={[sticker ? styles.imSticker : styles.imImage, box]} />;
}

// 三格喇叭（点、小弧、大弧）：放的时候每 300ms 轮着亮一格，停了三格全亮；自己发的在右侧水平翻转朝里发散
function VoiceWaves({ playing, tint, own = false }: { playing: boolean; tint: string; own?: boolean }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!playing) { setStep(0); return; }
    const timer = setInterval(() => setStep(value => value + 1), 300);
    return () => clearInterval(timer);
  }, [playing]);
  const lit = (index: number) => !playing || step % 3 === index;
  if (!imWeb) return <Mic color={tint} size={18} />;
  return (
    <svg aria-hidden width={20} height={20} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0, transform: own ? "scaleX(-1)" : undefined }}>
      <path fill={tint} opacity={lit(0) || lit(1) || lit(2) ? 1 : 0} d="M5.313 11.354a1.354 1.354 0 1 1 0-2.708 1.354 1.354 0 0 1 0 2.708" />
      <path stroke={tint} strokeLinecap="round" strokeWidth={2.083} opacity={lit(1) || lit(2) ? 1 : 0} d="M9.023 6.724A4.38 4.38 0 0 1 10.488 10c0 1.301-.566 2.47-1.465 3.275" />
      <path stroke={tint} strokeLinecap="round" strokeWidth={2.083} opacity={lit(2) ? 1 : 0} d="M12.083 3.026A9.74 9.74 0 0 1 15.013 10a9.74 9.74 0 0 1-2.93 6.974" />
    </svg>
  );
}

function VoiceMessage({ message, own, voice }: { message: ChatMessage; own: boolean; voice: VoiceTarget | null }) {
  const playingId = useSyncExternalStore(voicePlayer.subscribe, voicePlayer.playingId, () => null);
  const playing = playingId === message.id;
  const [heard, setHeard] = useState(() => own || voiceHeard(message.id));
  const [text, setText] = useState<string | null>(message.voiceTranscription?.status === "done" && message.text?.trim() ? message.text.trim() : null);
  const [showText, setShowText] = useState(false);
  const [busy, setBusy] = useState<"play" | "text" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // 没存时长的旧语音先不写秒数，放一次从音频里读出来再补上
  const [measured, setMeasured] = useState<number | null>(null);
  const seconds = message.callDurationSeconds ?? measured;
  const second = seconds === null ? null : Math.max(1, Math.floor(seconds));
  const tint = own ? "#FFFFFF" : color.imText;
  const unavailable = voice ? null : "连接采集器后才能听语音、转文字";
  const run = async (kind: "play" | "text", job: () => Promise<void>) => {
    setError(null); setBusy(kind);
    try { await job(); }
    catch (failure) { setError(failure instanceof Error && failure.message ? failure.message : kind === "play" ? "语音没放出来，请稍后再试。" : "没转出文字，请稍后再试。"); }
    finally { setBusy(null); }
  };
  const play = () => {
    if (!voice) { setError(unavailable); return; }
    if (!heard) { markVoiceHeard(message.id); setHeard(true); }
    void run("play", () => voicePlayer.toggle(message.id, () => loadVoiceAudio(voice, message), setMeasured));
  };
  const toggleText = () => {
    setMenu(null);
    if (showText) { setShowText(false); return; }
    if (text) { setShowText(true); markVoiceHeard(message.id); setHeard(true); return; }
    if (!voice) { setError(unavailable); return; }
    void run("text", async () => { setText(await transcribeVoice(voice, message)); setShowText(true); markVoiceHeard(message.id); setHeard(true); });
  };
  const openMenu = (event: { preventDefault: () => void; clientX: number; clientY: number; currentTarget?: unknown }) => {
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement | undefined)?.getBoundingClientRect?.();
    setMenu(rect ? { x: rect.left + rect.width / 2, y: rect.top } : { x: event.clientX, y: event.clientY });
  };
  const width = voiceBubbleWidth(seconds);
  return (
    <View style={[styles.imVoiceWrap, own && styles.imColumnOwn]}>
      <View style={styles.imVoiceRow}>
        <Pressable
          {...ws("c-bubble c-voice", own ? "own" : "in")}
          {...(imWeb ? { onContextMenu: openMenu } : {})}
          accessibilityLabel={`语音${second === null ? "" : ` ${second} 秒`}，${playing ? "点按停止" : "点按播放"}，右键转文字`}
          accessibilityRole="button"
          onLongPress={() => toggleText()}
          onPress={play}
          style={[styles.imVoice, own && styles.imVoiceOwn, showText && text ? styles.imVoiceOpen : null, imPointer]}
          testID="chat-voice"
        >
          <View style={[styles.imVoiceBar, own && styles.imVoiceBarOwn, { minWidth: width }]}>
            {busy === "play" && !playing ? <ActivityIndicator color={tint} size="small" /> : <VoiceWaves own={own} playing={playing} tint={tint} />}
            {second === null ? null : <ImText style={[styles.imVoiceSeconds, own && styles.imBodyOwn]}>{second}"</ImText>}
          </View>
          {showText && text ? <>
            <View style={[styles.imVoiceDivider, own && styles.imVoiceDividerOwn]} />
            <ImText style={[styles.imVoiceText, own && styles.imBodyOwn, imSelectable]}>{text}</ImText>
          </> : null}
          {!heard ? <View accessibilityLabel="未听" style={styles.imVoiceUnread} /> : null}
        </Pressable>
        {busy === "text" ? <ActivityIndicator color={color.imMuted} size="small" /> : null}
      </View>
      {error ? <ImText accessibilityRole="alert" style={styles.imVoiceError}>{error}</ImText> : null}
      {menu && imWeb ? <VoiceMenu at={menu} label={showText ? "收起文字" : "转文字"} onClose={() => setMenu(null)} onSelect={toggleText} /> : null}
    </View>
  );
}

// 抖音右键气泡上的那个深灰小菜单（#4d4d4d、圆角 12、下面带个小尖角），这里只有「转文字 / 收起文字」一项
function VoiceMenu({ at, label, onClose, onSelect }: { at: { x: number; y: number }; label: string; onClose: () => void; onSelect: () => void }) {
  useEffect(() => {
    const close = () => onClose();
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("pointerdown", close); window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close); window.removeEventListener("keydown", key); };
  }, [onClose]);
  const below = at.y < 90;
  return createPortal(
    <div role="menu" onPointerDown={(event) => event.stopPropagation()} style={{ position: "fixed", left: at.x - 33, top: below ? at.y + 48 : at.y - 79, zIndex: 10080,
      display: "flex", flexDirection: below ? "column-reverse" : "column", alignItems: "center", fontFamily: IM_FONT }}>
      <button autoFocus role="menuitem" type="button" onClick={onSelect} style={{ width: 66, height: 74, padding: 8, border: 0, borderRadius: 12, background: "#4D4D4D", color: "#FFFFFF",
        boxShadow: "0 0 1px 0 rgba(0,0,0,.3),0 4px 14px 0 rgba(0,0,0,.1)", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3, font: `500 12px/17px ${IM_FONT}` }}>
        <svg aria-hidden width={24} height={24} viewBox="0 0 21 20" fill="none" style={{ padding: 1.5 }}>
          <path fill="#FFFFFF" d="M3.654 10a6.847 6.847 0 1 1 4.179 6.308c-.556-.236-1.216-.342-1.874-.17l-2.038.537.52-1.937c.183-.684.064-1.37-.193-1.943A6.8 6.8 0 0 1 3.654 10M10.5 1.653a8.347 8.347 0 0 0-7.62 11.755c.15.335.186.664.112.941l-.593 2.214a1.334 1.334 0 0 0 1.628 1.635l2.313-.609c.267-.07.583-.038.908.1A8.346 8.346 0 1 0 10.5 1.653m-.295 4.016a.65.65 0 0 1 .79.47l.267 1.049h2.775a.65.65 0 1 1 0 1.3h-.874c-.162.871-.652 2.064-1.663 3.146.661.476 1.465.857 2.433 1.047a.65.65 0 1 1-.25 1.275 7.4 7.4 0 0 1-3.174-1.437c-.793.591-1.794 1.098-3.043 1.428a.65.65 0 0 1-.331-1.257c.978-.258 1.769-.638 2.404-1.076-.963-1.068-1.517-2.264-1.763-3.126h-.718a.65.65 0 1 1 0-1.3H9.92l-.186-.729a.65.65 0 0 1 .47-.79m1.627 2.819H9.141c.244.676.69 1.52 1.388 2.28.755-.798 1.143-1.652 1.303-2.28" />
        </svg>
        {label}
      </button>
      <svg aria-hidden width={20} height={7} viewBox="0 0 24 8" style={{ display: "block", marginTop: below ? 0 : -1, marginBottom: below ? -1 : 0, transform: below ? "rotate(180deg)" : undefined }}>
        <path fill="#4D4D4D" d="M0 0v1c4 0 5.5 1 7.5 3S10 7 12 7s2.5-1 4.5-3S20 1 24 1V0z" />
      </svg>
    </div>,
    document.body,
  );
}

function ChatComposer({
  blockedReason,
  hidden,
  onSend,
  onSent,
  sentNotice,
}: {
  blockedReason: string | null;
  /** 隐私模式：不显示已经打好的字，草稿留着，关掉后还在 */
  hidden: boolean;
  onSend: (text: string) => Promise<ChatSendOutcome>;
  onSent: () => void;
  sentNotice?: string;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ tone: "warn" | "error" | "ok"; text: string } | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const inputRef = useRef<TextInput>(null);
  const blocked = blockedReason !== null;
  const canSend = !blocked && !sending && text.trim().length > 0;

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    setNotice(null);
    setEmojiOpen(false);
    try {
      const result = await onSend(text);
      if (result.outcome === "confirmed") {
        setText("");
        onSent();
        if (sentNotice) setNotice({ tone: "ok", text: sentNotice });
      } else {
        // 没发出去或结果不明时留着原文，由用户决定要不要重发
        setNotice({ tone: result.outcome === "unknown" ? "warn" : "error", text: result.message });
      }
    } catch (error) {
      const unconfirmed = error instanceof LocalCollectorError && error.code === CHAT_SEND_UNCONFIRMED;
      setNotice({ tone: unconfirmed ? "warn" : "error", text: error instanceof Error ? error.message : "消息没发出去，请稍后再试。" });
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  // 网页端的 TextInput 就是 textarea；失焦后它仍记着光标位置（onSelectionChange 打字时不触发，靠不住）
  const insertEmoji = (code: string) => {
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    const start = node?.selectionStart ?? text.length;
    const end = node?.selectionEnd ?? start;
    const next = text.slice(0, start) + code + text.slice(end);
    if (next.length > CHAT_TEXT_LIMIT) return;
    setText(next);
    requestAnimationFrame(() => {
      node?.focus();
      node?.setSelectionRange?.(start + code.length, start + code.length);
    });
  };

  return (
    <View {...ws("c-composer")} style={styles.composerWrap}>
      {notice ? (
        <View style={[styles.composerNotice, notice.tone === "warn" && styles.composerNoticeWarn, notice.tone === "ok" && styles.composerNoticeOk]} testID="chat-send-notice">
          <Text accessibilityLiveRegion="polite" style={[styles.composerNoticeText, notice.tone === "warn" && styles.composerNoticeTextWarn, notice.tone === "ok" && styles.composerNoticeTextOk]}>{notice.text}</Text>
          <Pressable accessibilityLabel="关闭提示" accessibilityRole="button" hitSlop={8} onPress={() => setNotice(null)} style={webPointer}>
            <X color={color.textMuted} size={13} />
          </Pressable>
        </View>
      ) : null}
      {emojiOpen && !blocked ? (
        <ScrollView contentContainerStyle={styles.emojiGrid} style={styles.emojiPanel} testID="chat-emoji-panel">
          {CHAT_EMOJI.map(([code, url]) => (
            <Pressable accessibilityLabel={code} accessibilityRole="button" key={code} onPress={() => insertEmoji(code)} style={({ pressed }) => [styles.emojiCell, pressed && styles.pressed, webPointer]}>
              <Image source={{ uri: url }} style={styles.emojiImage} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <View style={styles.composer}>
        <Pressable
          accessibilityLabel={emojiOpen ? "收起表情" : "插入表情"}
          accessibilityRole="button"
          accessibilityState={{ disabled: blocked, expanded: emojiOpen }}
          disabled={blocked}
          onPress={() => setEmojiOpen((open) => !open)}
          style={({ pressed }) => [styles.composerTool, emojiOpen && styles.composerToolActive, pressed && styles.pressed, blocked && styles.composerDisabled, webPointer]}
          testID="chat-emoji-toggle"
        >
          <Smile color={emojiOpen ? color.accent : color.textMuted} size={19} strokeWidth={1.8} />
        </Pressable>
        <TextInput
          accessibilityLabel="消息内容"
          editable={!blocked && !sending}
          maxLength={CHAT_TEXT_LIMIT}
          multiline
          onChangeText={setText}
          onKeyPress={(event) => {
            // 回车发送，Shift+回车换行；输入法选词时的回车不算
            const key = event.nativeEvent as unknown as KeyboardEvent;
            if (key.key !== "Enter" || key.shiftKey || key.isComposing || key.keyCode === 229) return;
            event.preventDefault();
            void submit();
          }}
          placeholder={blockedReason ?? "发消息（回车发送，Shift+回车换行）"}
          placeholderTextColor={color.textMuted}
          ref={inputRef}
          {...ws("c-input")}
          style={[styles.composerInput, webAutoHeight, blocked && styles.composerDisabled]}
          testID="chat-composer-input"
          value={hidden ? "" : text}
        />
        <Pressable
          accessibilityLabel={sending ? "正在发送" : "发送"}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSend, busy: sending }}
          disabled={!canSend}
          onPress={() => void submit()}
          {...ws("c-send", canSend && "on")}
          style={({ pressed }) => [styles.composerSend, canSend && styles.composerSendReady, pressed && styles.pressed, webPointer]}
          testID="chat-send-button"
        >
          {sending
            ? <ActivityIndicator color={color.textMuted} size="small" />
            : <Send color={canSend ? color.canvas : color.textMuted} size={17} strokeWidth={1.8} />}
        </Pressable>
      </View>
    </View>
  );
}

function ChatAvatar({
  accent,
  initials,
  kind,
  privacy = false,
  avatarUrl,
  size,
}: {
  accent: string;
  initials: string;
  kind: ChatConversationKind;
  privacy?: boolean;
  avatarUrl?: string | null;
  size: number;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [avatarUrl]);
  const showImage = !privacy && !imageFailed && Boolean(safeChatAvatarUrl(avatarUrl));
  // 隐私模式下名字缩写也要藏：两个字的名字，缩写就是全名。
  return (
    <View {...ws("c-avatar")} style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: alpha(accent, 0.19) }]}>
      {showImage ? (
        <Image
          accessibilityLabel="联系人头像"
          onError={() => setImageFailed(true)}
          resizeMode="cover"
          source={{ uri: safeChatAvatarUrl(avatarUrl)! }}
          style={[styles.avatarImage, { width: size, height: size, borderRadius: size / 2 }]}
        />
      ) : kind === "group" ? <UsersRound color={accent} size={Math.round(size * 0.45)} strokeWidth={1.8} /> : <Text style={[styles.avatarText, { color: accent, fontSize: Math.max(11, Math.round(size * 0.32)) }]}>{privacy ? "友" : initials}</Text>}
    </View>
  );
}

function chatPreview(message: ChatMessage): string {
  const text = cleanText(message.text);
  if (message.type === "comment") return `[分享评论] ${cleanText(message.comment?.text) ?? text ?? (message.comment?.mediaType ? "评论附件" : "评论内容未提供")}`;
  if (text && !/^\[(?:图片|表情包|分享|通话)\]$/u.test(text)) return text;
  switch (message.type) {
    case "image": return "[图片]";
    case "sticker": return "[表情包]";
    case "share": return hasChatShareEvidence(message.share)
      ? message.share?.title ? `分享：${message.share.title}` : "[分享视频]"
      : message.share?.title ?? "文字消息";
    case "call": return "[通话]";
    case "voice": return "[语音]";
    case "video": return "[视频]";
    case "system": return text ?? "系统消息";
    case "unknown": return text ?? "暂未解析的消息";
    case "text": return text ?? "文字消息";
  }
}

function cleanText(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

const CHAT_AVATAR_HOST_SUFFIXES = [
  "douyin.com",
  "douyinpic.com",
  "douyinvod.com",
  "byteimg.com",
  "ibytedtos.com",
  "snssdk.com",
];

export function safeChatAvatarUrl(value: string | null | undefined): string | null {
  const text = cleanText(value);
  if (!text) return null;
  // 在线体验版的头像是演示数据现画的 SVG（src/demo），只在那个构建里放行
  if (process.env.EXPO_PUBLIC_DEMO === "1" && text.startsWith("data:image/svg+xml,")) return text;
  try {
    const url = new URL(text);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !CHAT_AVATAR_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function compareMessageTime(left: ChatMessage, right: ChatMessage): number {
  return messageTime(left.sentAt) - messageTime(right.sentAt) || left.id.localeCompare(right.id);
}

function messageTime(value: string | null): number {
  if (!value) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function formatChatListTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay ? LIST_TIME.format(date) : LIST_DAY.format(date);
}

// toLocaleString 带参数每次都新建一个格式器，一条消息约半毫秒；几百个气泡一起渲染时占掉大半时间，所以只建一次
const LIST_TIME = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const LIST_DAY = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" });


function formatDuration(seconds: number): string {
  const rounded = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(rounded / 60);
  return `${minutes}:${String(rounded % 60).padStart(2, "0")}`;
}

function formatCount(value: number): string {
  return value.toLocaleString("zh-CN");
}

function initialsFor(name: string, kind: ChatConversationKind): string {
  if (kind === "group") return "群";
  const compact = name.replace(/\s+/gu, "").trim();
  if (!compact) return "友";
  const latin = compact.match(/[A-Za-z0-9]/gu);
  if (latin && latin.length >= 2) return `${latin[0]}${latin[1]}`.toUpperCase();
  return compact.slice(0, 2);
}

function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  return Math.abs(hash);
}

// ponytail: 与档案风一致的默认衬线字体，见 workspaceTheme
const bodyType = { fontFamily: font.body } as const;
function Text({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={[bodyType, style]} />;
}

const styles = StyleSheet.create({
  workspace: { flex: 1, minWidth: 0, minHeight: 0 },
  receptionBar: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 16, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border, backgroundColor: color.sidebar },
  receptionCopy: { flex: 1, minWidth: 120, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  receptionActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: 6 },
  receptionDot: { width: 6, height: 6, borderRadius: 3 },
  receptionLabel: { color: color.textSecondary, fontSize: 11 },
  receptionProgress: { color: color.textMuted, fontSize: 10 },
  receptionError: { color: color.amber, fontSize: 10, flexShrink: 1 },
  receptionButton: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 6, paddingHorizontal: 9, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium },
  receptionButtonText: { color: color.textSecondary, fontSize: 10 },
  root: { flex: 1, flexDirection: "row", minWidth: 0, minHeight: 0, backgroundColor: color.canvas },
  rootMobile: { flexDirection: "column" },
  listPane: { width: 334, flexShrink: 0, minHeight: 0, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: color.border, backgroundColor: color.sidebar },
  listPaneMobile: { width: "100%", flex: 1, minHeight: 0, borderRightWidth: 0 },
  listHeader: { minHeight: 78, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  listHeaderCopy: { flex: 1, minWidth: 0 },
  chatTitle: { color: color.text, fontSize: 22, fontWeight: "900", letterSpacing: 0.2, fontFamily: font.serif },
  chatSubtitle: { color: color.textMuted, fontSize: 10, marginTop: 5 },
  iconButton: { width: 38, height: 38, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.medium, backgroundColor: color.surface },
  searchBox: { height: 40, flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 14, marginTop: 14, paddingHorizontal: 11, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  searchInput: { flex: 1, minWidth: 0, color: color.text, fontSize: 12, paddingVertical: 0 },
  searchClear: { width: 22, height: 22, alignItems: "center", justifyContent: "center" },
  filterRow: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  filterTab: { height: 30, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, borderRadius: radius.small },
  filterTabActive: { backgroundColor: color.cyanSoft },
  filterTabText: { color: color.textMuted, fontSize: 11, fontWeight: "800" },
  filterTabTextActive: { color: color.cyan },
  filterTabCount: { color: color.textMuted, fontSize: 9, fontVariant: ["tabular-nums"] },
  filterTabCountActive: { color: color.cyan },
  conversationListContent: { paddingVertical: 5 },
  conversationListEmpty: { flexGrow: 1 },
  conversationItem: { position: "relative", minHeight: 82, flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 14, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.borderSoft },
  conversationItemSelected: { backgroundColor: color.surfaceRaised },
  conversationActiveMark: { position: "absolute", top: 19, bottom: 19, left: 0, width: 3, borderTopRightRadius: 2, borderBottomRightRadius: 2, backgroundColor: color.cyan },
  avatar: { position: "relative", flexShrink: 0, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" },
  avatarImage: { backgroundColor: color.surfaceMuted },
  avatarText: { fontWeight: "900", letterSpacing: -0.4 },
  conversationCopy: { flex: 1, minWidth: 0 },
  conversationTopLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  conversationName: { flex: 1, color: color.text, fontSize: 13, fontWeight: "900" },
  conversationTime: { color: color.textMuted, fontSize: 9, fontVariant: ["tabular-nums"] },
  conversationPreview: { color: color.textSecondary, fontSize: 10, lineHeight: 16, marginTop: 4 },
  conversationMeta: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 5 },
  conversationKind: { color: color.textMuted, fontSize: 9 },
  conversationCount: { color: color.cyan, fontSize: 9, fontWeight: "800" },
  listEmptyState: { alignItems: "center", justifyContent: "center", paddingHorizontal: 28, paddingVertical: 70 },
  emptyChatIcon: { width: 54, height: 54, alignItems: "center", justifyContent: "center", borderRadius: 27, backgroundColor: color.cyanSoft },
  listEmptyTitle: { color: color.text, fontSize: 14, fontWeight: "900", marginTop: 15 },
  listEmptyBody: { maxWidth: 230, color: color.textMuted, fontSize: 10, lineHeight: 17, textAlign: "center", marginTop: 7 },
  emptyAction: { minHeight: 38, alignItems: "center", justifyContent: "center", marginTop: 18, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: color.cyan },
  emptyActionText: { color: color.black, fontSize: 11, fontWeight: "900" },
  detailPane: { flex: 1, minWidth: 0, minHeight: 0, backgroundColor: color.canvas },
  detailPaneMobile: { width: "100%", minHeight: 0 },
  detailHeader: { minHeight: 78, flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 18, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border, backgroundColor: color.canvas },
  detailBackButton: { width: 34, height: 34, alignItems: "center", justifyContent: "center", marginLeft: -5 },
  detailHeaderCopy: { flex: 1, minWidth: 120 },
  detailTitle: { color: color.text, fontSize: 16, fontWeight: "900", fontFamily: font.serif },
  detailMeta: { color: color.textMuted, fontSize: 10, marginTop: 4 },
  detailHeaderActions: { flexShrink: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, paddingVertical: 6 },
  readonlyBadge: { height: 27, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, borderWidth: 1, borderColor: alpha(color.green, 0.33), borderRadius: radius.small, backgroundColor: color.greenSoft },
  readonlyBadgeText: { color: color.green, fontSize: 9, fontWeight: "800" },
  privacyNotice: { minHeight: 34, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border, backgroundColor: color.cyanSoft },
  privacyNoticeText: { color: color.cyan, fontSize: 10 },
  messageListContent: { flexGrow: 1, paddingTop: 6, paddingBottom: 12 },
  // ---------- 消息区：抖音网页私信的尺寸 ----------
  imArea: { flex: 1, minHeight: 0, backgroundColor: color.imCanvas },
  imFont: { fontFamily: IM_FONT },
  imRow: { width: "100%", paddingHorizontal: 16, paddingBottom: 4 },
  imRowFirst: { paddingTop: 10 },
  imRowLarge: { paddingBottom: 16 },
  imTime: { alignSelf: "center", color: color.imMuted, fontSize: 12, lineHeight: 17, paddingBottom: 16 },
  imEarliest: { paddingTop: 10 },
  imSystem: { alignSelf: "center", maxWidth: "100%", paddingHorizontal: 32, color: color.imMuted, fontSize: 12, lineHeight: 17, textAlign: "center" },
  imContent: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  imContentOwn: { flexDirection: "row-reverse" },
  imAvatarGap: { width: 36, height: 36, flexShrink: 0 },
  imColumn: { flexShrink: 1, minWidth: 0, maxWidth: "min(100% - 112px, 375px)" as unknown as number, alignItems: "flex-start" },
  imColumnOwn: { alignItems: "flex-end" },
  imName: { maxWidth: "100%", paddingLeft: 4, paddingBottom: 4, color: color.imMuted, fontSize: 12, lineHeight: 17 },
  imNameOwn: { paddingLeft: 0, paddingRight: 4 },
  imBubble: { maxWidth: "100%", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: color.imBubble },
  imBubbleOwn: { backgroundColor: IM_OWN },
  imBody: { color: color.imText, fontSize: 17, lineHeight: 24, fontWeight: "400" },
  imBodyOwn: { color: "#FFFFFF" },
  imTip: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 12, backgroundColor: color.imVoice },
  imTipOwn: { backgroundColor: color.imVoice },
  imTipText: { color: color.imMuted, fontSize: 17, lineHeight: 24 },
  imImage: { maxWidth: 224, minWidth: 54, minHeight: 54, borderRadius: 10, backgroundColor: "rgba(0,0,0,0.32)" },
  imSticker: { borderRadius: 10 },
  imFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, width: "100%", height: "100%" },
  imCenter: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
  imPlay: { width: 20, height: 27 },
  imPlaySmall: { width: 15, height: 20 },
  imShare: { width: 108, height: 144, overflow: "hidden", borderRadius: 6, backgroundColor: "#000000" },
  imPhotosTag: { position: "absolute", top: 10, right: 10, width: 15, height: 15 },
  imShareAuthor: { position: "absolute", left: 0, right: 0, bottom: 0, height: 24, flexDirection: "row", alignItems: "center", ...imShade },
  imShareAvatar: { width: 16, height: 16, marginHorizontal: 4, borderRadius: 8, borderWidth: 1, borderColor: "rgba(255,255,255,0.2)" },
  imShareName: { flex: 1, minWidth: 0, marginRight: 10, marginLeft: 4, color: "#FFFFFF", fontSize: 12, lineHeight: 20, letterSpacing: 0.6 },
  imVideo: { width: 108, height: 144, overflow: "hidden", borderRadius: 10, backgroundColor: "#000000", justifyContent: "flex-end" },
  imVideoText: { paddingHorizontal: 6, paddingBottom: 6, color: "rgba(255,255,255,0.8)", fontSize: 11, lineHeight: 15 },
  imCall: { flexDirection: "row", alignItems: "center", gap: 8 },
  imCommentCard: { width: 218, maxWidth: "100%", padding: 12, borderRadius: 12, backgroundColor: color.imBubble },
  imCardMuted: { color: color.imMuted, fontSize: 14, lineHeight: 20 },
  imCardMutedOwn: { color: "rgba(255,255,255,0.6)" },
  imCommentText: { marginTop: 8, color: color.imText, fontSize: 14, lineHeight: 26 },
  imCommentCover: { width: 91.5, height: 122, marginTop: 8, borderRadius: 12, backgroundColor: color.imVoice },
  imCommentInvalid: { marginTop: 8, color: color.imMuted, fontSize: 14, lineHeight: 20 },
  imCardDivider: { height: StyleSheet.hairlineWidth, marginTop: 12, backgroundColor: color.imLine },
  imCardDividerOwn: { backgroundColor: "rgba(255,255,255,0.1)" },
  imCommentSource: { flexDirection: "row", gap: 12, marginTop: 12, minHeight: 64 },
  imCommentSourceCover: { width: 64, height: 64, overflow: "hidden", borderRadius: 12, backgroundColor: color.imVoice },
  imCommentSourceMeta: { flex: 1, minWidth: 0, justifyContent: "center" },
  imCommentSourceTitle: { marginTop: 4, color: color.imText, fontSize: 14, lineHeight: 20 },
  imVoiceWrap: { maxWidth: "100%", alignItems: "flex-start", gap: 4 },
  imVoiceRow: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%" },
  imVoice: { maxWidth: 228, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10, backgroundColor: color.imVoice },
  imVoiceOwn: { backgroundColor: IM_OWN_VOICE },
  // 转出文字以后气泡跟着文字变宽，不再卡 200
  imVoiceOpen: { maxWidth: 375 },
  imVoiceBar: { minHeight: 21, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  imVoiceBarOwn: { flexDirection: "row-reverse" },
  imVoiceSeconds: { color: color.imText, fontSize: 14, lineHeight: 20, fontWeight: "500" },
  imVoiceDivider: { height: 1, marginTop: 8, marginBottom: 6, backgroundColor: color.imText, opacity: 0.12 },
  imVoiceDividerOwn: { backgroundColor: "#FFFFFF" },
  imVoiceText: { color: color.imText, fontSize: 17, lineHeight: 24 },
  // 抖音：贴着气泡右边外侧 6px、离顶 10px
  imVoiceUnread: { position: "absolute", top: 10, right: -12, width: 6, height: 6, borderRadius: 3, backgroundColor: IM_UNREAD },
  imVoiceError: { color: color.danger, fontSize: 12, lineHeight: 17 },
  messageList: { flex: 1, minHeight: 0 },
  conversationList: { flex: 1, minHeight: 0 },
  messageLimitNotice: { alignSelf: "center", color: color.amber, fontSize: 9, lineHeight: 14, textAlign: "center", marginHorizontal: 20, marginBottom: 16 },
  bubbleText: { color: color.text, fontSize: 12, lineHeight: 19 },
  messageEmptyState: { alignItems: "center", justifyContent: "center", paddingVertical: 80 },
  messageEmptyText: { color: color.textMuted, fontSize: 11, marginTop: 10 },
  composerWrap: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border, backgroundColor: color.sidebar },
  composer: { minHeight: 72, flexDirection: "row", alignItems: "flex-end", gap: 10, paddingHorizontal: 18, paddingVertical: 17 },
  composerTool: { width: 34, height: 38, alignItems: "center", justifyContent: "center", borderRadius: radius.medium },
  composerToolActive: { backgroundColor: color.accentSoft },
  composerInput: { flex: 1, minWidth: 0, minHeight: 38, maxHeight: 132, color: color.text, fontSize: 12, lineHeight: 19, paddingHorizontal: 11, paddingVertical: 9, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  composerDisabled: { opacity: 0.55 },
  composerSend: { width: 38, height: 38, alignItems: "center", justifyContent: "center", borderRadius: radius.medium, backgroundColor: color.surfaceMuted },
  composerSendReady: { backgroundColor: color.accent },
  composerNotice: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 18, marginTop: 10, paddingHorizontal: 10, paddingVertical: 7, borderLeftWidth: 2, borderLeftColor: color.danger, backgroundColor: color.dangerSoft },
  composerNoticeWarn: { borderLeftColor: color.amber, backgroundColor: color.amberSoft },
  composerNoticeText: { flex: 1, color: color.danger, fontSize: 11, lineHeight: 17 },
  composerNoticeTextWarn: { color: color.amber },
  composerNoticeOk: { borderLeftColor: color.green, backgroundColor: alpha(color.green, 0.1) },
  groupHistoryHead: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 6 },
  groupHistoryLink: { color: color.cyan },
  composerNoticeTextOk: { color: color.green },
  emojiPanel: { maxHeight: 176, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  emojiGrid: { flexDirection: "row", flexWrap: "wrap", gap: 2, paddingHorizontal: 14, paddingVertical: 10 },
  emojiCell: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: radius.small },
  emojiImage: { width: 26, height: 26 },
  groupSummaryContent: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 28 },
  groupSummaryIcon: { width: 68, height: 68, alignItems: "center", justifyContent: "center", borderRadius: 34 },
  groupSummaryTitle: { color: color.text, fontSize: 20, fontWeight: "900", marginTop: 16 },
  groupSummaryBody: { maxWidth: 340, color: color.textSecondary, fontSize: 11, lineHeight: 18, textAlign: "center", marginTop: 8 },
  groupFacts: { width: "100%", maxWidth: 420, flexDirection: "row", gap: 8, marginTop: 24 },
  chatFact: { flex: 1, minHeight: 68, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  chatFactValue: { color: color.text, fontSize: 18, fontWeight: "900", fontVariant: ["tabular-nums"] },
  chatFactLabel: { color: color.textMuted, fontSize: 9, marginTop: 4 },
  groupPrivacyNote: { maxWidth: 420, flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 18, padding: 12, borderLeftWidth: 2, borderLeftColor: color.green, backgroundColor: color.greenSoft },
  groupPrivacyNoteText: { flex: 1, color: color.textSecondary, fontSize: 9, lineHeight: 15 },
  iconButtonActive: { borderColor: alpha(color.amber, 0.5), backgroundColor: color.amberSoft },
  sparkBadge: { position: "absolute", top: -6, right: -6, minWidth: 17, height: 17, alignItems: "center", justifyContent: "center", paddingHorizontal: 4, borderRadius: radius.pill, backgroundColor: color.danger },
  sparkBadgeText: { color: color.white, fontSize: 9, fontWeight: "900", fontVariant: ["tabular-nums"] },
  sparkNotice: { backgroundColor: color.amberSoft },
  sparkNoticeText: { color: color.amber },
  sparkContent: { flexGrow: 1, gap: 20, paddingHorizontal: 20, paddingVertical: 18 },
  sparkFacts: { flexDirection: "row", gap: 8 },
  sparkSection: { gap: 8 },
  sparkSectionHead: { flexDirection: "row", alignItems: "baseline", gap: 7 },
  sparkSectionTitle: { color: color.text, fontSize: 12, fontWeight: "900" },
  sparkSectionCount: { color: color.textMuted, fontSize: 10, fontVariant: ["tabular-nums"] },
  sparkList: { overflow: "hidden", borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  sparkRow: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  sparkRowDivided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.borderSoft },
  sparkCopy: { flex: 1, minWidth: 0 },
  sparkName: { color: color.text, fontSize: 13, fontWeight: "900" },
  sparkStatus: { color: color.textSecondary, fontSize: 10, lineHeight: 16, marginTop: 3 },
  sparkStrip: { flexDirection: "row", gap: 3, flexShrink: 0 },
  sparkCell: { width: 9, height: 9, backgroundColor: color.surfaceMuted },
  sparkCellBoth: { backgroundColor: color.amber },
  sparkCellHalf: { backgroundColor: alpha(color.amber, 0.32) },
  sparkCount: { width: 92, flexShrink: 0, alignItems: "flex-end" },
  sparkDays: { flexDirection: "row", alignItems: "center", gap: 4 },
  sparkDaysValue: { color: color.text, fontSize: 20, fontWeight: "900", fontFamily: font.serif, fontVariant: ["tabular-nums"] },
  sparkDaysMuted: { color: color.textMuted },
  sparkDaysUnit: { color: color.textMuted, fontSize: 10 },
  sparkLeft: { color: color.textMuted, fontSize: 9, marginTop: 3, fontVariant: ["tabular-nums"] },
  sparkLeftUrgent: { color: color.danger, fontWeight: "800" },
  sparkEmpty: { alignItems: "center", paddingVertical: 56 },
  sparkRenewToggleOn: { borderColor: color.amber, backgroundColor: color.amberSoft },
  renewPanel: { gap: 12, padding: 16, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  renewLine: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  renewLabel: { color: color.text, fontSize: 12, fontWeight: "900" },
  renewCount: { color: color.amber, fontSize: 11, fontWeight: "800", fontVariant: ["tabular-nums"] },
  renewChips: { flexDirection: "row", gap: 6, marginLeft: "auto" },
  renewTabs: { flexDirection: "row", gap: 6 },
  renewTabOn: { borderColor: color.amber, backgroundColor: color.amberSoft },
  renewTabTextOn: { color: color.amber, fontWeight: "800" },
  renewHint: { color: color.textMuted, fontSize: 10, lineHeight: 16 },
  renewReport: { flex: 1, minWidth: 0 },
  renewNote: { color: color.textMuted, fontSize: 9, lineHeight: 15 },
  renewInput: { flex: 0, width: "100%" },
  renewEmoji: { maxHeight: 132, borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.medium },
  renewPicked: { borderWidth: 1, borderColor: color.amber, backgroundColor: color.amberSoft },
  renewVideos: { gap: 10 },
  renewVideoRow: { gap: 8 },
  renewVideo: { width: 92, gap: 5, padding: 4, borderWidth: 1, borderColor: "transparent", borderRadius: radius.medium },
  renewCover: { width: 82, height: 110, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  renewCoverEmpty: { alignItems: "center", justifyContent: "center" },
  renewVideoTitle: { color: color.textSecondary, fontSize: 9, lineHeight: 13 },
  renewFooter: { flexDirection: "row", alignItems: "center", gap: 12 },
  renewStart: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8, paddingHorizontal: 14, borderRadius: radius.medium, backgroundColor: color.amber },
  renewStartText: { color: color.canvas, fontSize: 11, fontWeight: "900" },
  renewCheck: { width: 18, height: 18, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: color.textMuted, borderRadius: radius.small },
  renewCheckOn: { borderColor: color.amber, backgroundColor: color.amber },
  renewTargets: { maxHeight: 248, borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.medium },
  renewTarget: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 7 },
  renewTargetName: { color: color.text, fontSize: 12, fontWeight: "800" },
  renewTargetNote: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
  renewEmpty: { padding: 14, textAlign: "center" },
  dmLinkRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  dmVideo: { flexDirection: "row", alignItems: "center", gap: 10 },
  dmCover: { width: 42, height: 56, borderRadius: radius.small, backgroundColor: color.surfaceMuted },
  dmSkip: { flexDirection: "row", alignItems: "center", gap: 6, marginLeft: "auto" },
  dmMeta: { alignItems: "flex-end" },
  renewStatus: { flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1, minWidth: 0 },
  renewStatusText: { flexShrink: 1, color: color.amber, fontSize: 10, fontWeight: "800" },
  renew_waiting: { color: color.textMuted },
  renew_sending: { color: color.cyan, fontWeight: "800" },
  renew_sent: { color: color.green, fontWeight: "800" },
  renew_failed: { color: color.danger, fontWeight: "800" },
  renew_unknown: { color: color.amber, fontWeight: "800" },
  renew_skipped: { color: color.textMuted },
  sparkEmptyIcon: { backgroundColor: color.amberSoft },
  sparkNote: { color: color.textMuted, fontSize: 9, lineHeight: 15 },
  detailEmptyState: { flex: 1, alignItems: "center", justifyContent: "center" },
  detailEmptyTitle: { color: color.text, fontSize: 15, fontWeight: "900", marginTop: 14 },
  detailEmptyBody: { color: color.textMuted, fontSize: 10, marginTop: 6 },
  pressed: { opacity: 0.72 },
});
