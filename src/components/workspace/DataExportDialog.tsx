import React, { useEffect, useMemo, useRef, useState } from "react";
import { FeedbackButton, FeedbackLink } from "./Feedback";
import { rememberFailure, type FeedbackEntry } from "../../services/feedback";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ChatConversationSummary, ChatMessage } from "../../domain/chatRecords";
import { extendLiveHistory, loadGroupMessages, type GroupConnection, type LiveHistory } from "../../services/chatLive";
import { CHAT_EXPORT_TYPES, selectChatMessages, type ChatExportContent, type ChatExportType } from "../../services/chatExportContent";
import type { ChatExportProgress } from "../../services/chatMediaExport";
import type { VoiceTarget } from "../../services/chatVoice";
import { buildChatReport, buildConversationExport, groupSenders, reportTitles, saveChatReport, saveConversationExport,
  type ChatReportInput, type ChatReportStyle, type ConversationExportFormat, type ReportMediaProgress } from "../../services/conversationExport";
import type { CollectorSnapshot, MyComment } from "../../services/localCollector";
import { commentThreads, saveMyComments, type CommentExportFormat, type CommentThread } from "../../services/myCommentsExport";
import { transcribeDataVoices, type DataExportSelection } from "../../services/exportData";
import { ease, useCountUp } from "./motion";
import { workspaceColors as color } from "./workspaceTheme";

const RANGES = [{ label: "全部", days: 0 }, { label: "近一年", days: 365 }, { label: "近 30 天", days: 30 }, { label: "近 7 天", days: 7 }] as const;
const CONTENT_TYPES = [null, ...Object.keys(CHAT_EXPORT_TYPES) as ChatExportType[]];

function progressText(progress: ChatExportProgress) {
  if (progress.phase === "zip") return "正在打包 ZIP…";
  return `${progress.phase === "media" ? "正在下载媒体" : "正在转写语音"} ${progress.completed} / ${progress.total}…`;
}

function mediaAction(content: ChatExportContent, downloadVideos: boolean) {
  if (!content || content.some(type => type !== "image" && type !== "video")) return null;
  if (!content.includes("image")) return downloadVideos && content.includes("video") ? "下载视频文件" : null;
  if (!content.includes("video")) return "导出原图";
  return downloadVideos ? "导出原图和视频" : "导出原图和链接";
}

function ChatContentPicker({ value, onChange, count, disabled = false, downloadVideos, onVideoChange }: {
  value: ChatExportContent;
  onChange: (value: ChatExportContent) => void;
  count: number;
  disabled?: boolean;
  downloadVideos: boolean;
  onVideoChange: (download: boolean) => void;
}) {
  const toggle = (type: ChatExportType | null) => {
    if (type === null) onChange(value === null ? [] : null);
    else if (value?.includes(type)) onChange(value.filter(item => item !== type));
    else onChange([...(value ?? []), type]);
  };
  return <View style={{ gap: 8 }}>
    <View style={styles.statusRow}>
      <Text style={[styles.text, { flex: 1 }]}>聊天内容（可多选）</Text>
      <Text accessibilityLiveRegion="polite" style={styles.detail} testID="chat-export-count">
        {value?.length === 0 ? "请至少选择一项" : count ? `已选 ${count.toLocaleString("zh-CN")} 条` : "没有匹配的消息"}
      </Text>
    </View>
    <View style={styles.ranges}>
      {CONTENT_TYPES.map(type => {
        const checked = type === null ? value === null : value?.includes(type) ?? false;
        const label = type === null ? "全部消息" : CHAT_EXPORT_TYPES[type];
        return <Pressable key={type ?? "all"} accessibilityRole="checkbox" accessibilityLabel={label} aria-checked={checked}
          accessibilityState={{ checked, disabled }} disabled={disabled} onPress={() => toggle(type)} testID={`chat-export-type-${type ?? "all"}`}
          style={[styles.range, styles.contentType, checked && styles.checked]}>
          <Text style={[styles.text, checked && styles.checkedText]}>{checked ? "✓ " : ""}{label}</Text>
        </Pressable>;
      })}
    </View>
    {value === null || value.includes("video") ? <View accessibilityRole="radiogroup" accessibilityLabel="视频导出方式" style={styles.statusRow}>
      <Text style={styles.text}>视频</Text>
      {[false, true].map(download => {
        const checked = download === downloadVideos;
        return <Pressable key={String(download)} accessibilityRole="radio" aria-checked={checked} accessibilityState={{ checked, disabled }}
          disabled={disabled} onPress={() => onVideoChange(download)} style={[styles.range, checked && styles.selected]}
          testID={download ? "chat-video-download" : "chat-video-links"}>
          <Text style={styles.text}>{download ? "下载视频" : "仅导出链接"}</Text>
        </Pressable>;
      })}
    </View> : null}
  </View>;
}

export function MyCommentsExportDialog({ threads, onClose }: { threads: CommentThread[]; onClose: () => void }) {
  const [result, setResult] = useState("");
  const replies = threads.reduce((sum, comment) => sum + comment.replies.length, 0);
  const missing = threads.filter(comment => !comment.videoUrl).length;
  function download(format: CommentExportFormat) {
    try {
      const name = saveMyComments(threads, format);
      setResult(`已生成 ${name}`);
    } catch {
      setResult("评论导出失败，请重试。");
    }
  }
  return <Modal transparent visible animationType="fade" onRequestClose={onClose}>
    <View style={styles.backdrop}>
      <View accessibilityViewIsModal style={styles.dialog} testID="my-comments-export-dialog">
        <Text accessibilityRole="header" style={styles.title}>导出我的评论</Text>
        <Text style={styles.text}>本机共 {threads.length} 条评论 · {replies} 条回复</Text>
        <Text style={styles.detail}>每条评论附上视频链接和本机保存的全部回复，含回复人昵称和引用原文。HTML 可点击链接查看视频，JSON 供整理数据用，无法导回应用。</Text>
        {missing > 0 && <Text style={styles.detail}>有 {missing} 条评论缺少视频链接，仍会保留评论和回复。</Text>}
        {result ? <Text accessibilityLiveRegion="polite" style={styles.detail}>{result}</Text> : null}
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.button}><Text style={styles.text}>关闭</Text></Pressable>
          {(["html", "txt", "json"] as const).map(format => <Pressable key={format} accessibilityRole="button"
            onPress={() => download(format)} style={[styles.button, format === "html" && styles.selected]} testID={`my-comments-export-${format}`}>
            <Text style={styles.text}>{format === "txt" ? "导出文本" : `导出 ${format.toUpperCase()}`}</Text>
          </Pressable>)}
        </View>
      </View>
    </View>
  </Modal>;
}

export function DataExportDialog({ snapshot, onClose, onExport, progress = null, readComments }: {
  snapshot: CollectorSnapshot;
  onClose: () => void;
  onExport: (selection: DataExportSelection, since: string | null, content: ChatExportContent, downloadVideos: boolean) => void;
  progress?: ChatExportProgress | null;
  readComments?: () => Promise<MyComment[]>;
}) {
  // 评论单独存放，按需读取，不混进可重新导入的备份。
  const [comments, setComments] = useState<CommentThread[] | "loading" | "failed" | null>(null);
  const [selection, setSelection] = useState<DataExportSelection>({ watch_history: true, liked_videos: true, favorite_videos: true, chat: false });
  const [content, setContent] = useState<ChatExportContent>(null);
  const [downloadVideos, setDownloadVideos] = useState(false);
  const [days, setDays] = useState(0);
  // 时间范围只筛观看历史和聊天：喜欢、收藏抖音几乎不给时间
  const since = useMemo(() => (days ? new Date(Date.now() - days * 86_400_000).toISOString() : null), [days]);
  const [watchCount, messages] = useMemo(() => {
    const from = since ? Date.parse(since) : null;
    const inRange = (at: string | null | undefined) => from === null || (at ? Date.parse(at) >= from : false);
    return [snapshot.records.watch_history.filter(record => inRange(record.occurredAt)).length,
      since ? snapshot.chatMessages.filter(message => inRange(message.sentAt)) : snapshot.chatMessages] as const;
  }, [snapshot, since]);
  const messageCount = useMemo(() => selectChatMessages(messages, selection.chat ? content : null, downloadVideos).length, [messages, selection.chat, content, downloadVideos]);
  const parts = [
    { key: "watch_history", label: "观看历史", count: watchCount, detail: `${watchCount} 条记录` },
    { key: "liked_videos", label: "喜欢的视频", count: snapshot.records.liked_videos.length, detail: `${snapshot.records.liked_videos.length} 条记录${days ? " · 不分时间" : ""}` },
    { key: "favorite_videos", label: "收藏的视频", count: snapshot.records.favorite_videos.length, detail: `${snapshot.records.favorite_videos.length} 条记录${days ? " · 不分时间" : ""}` },
    { key: "chat", label: "聊天数据", count: messageCount, detail: selection.chat && content
      ? `${messageCount} 条好友消息 · 仅含匹配的会话` : `${messages.length} 条好友消息 · ${snapshot.chatConversations.length} 个会话（含群聊统计）` },
  ] as const;
  const empty = !Object.values(selection).some(Boolean) || (selection.chat && content !== null && !messageCount);
  const exporting = progress !== null || comments === "loading";
  // 勾选和导出按钮联动：按钮上直接写要导出多少条，勾一项数字滚一次
  const total = useCountUp(parts.reduce((sum, part) => sum + (selection[part.key] ? part.count : 0), 0), 360);
  if (readComments && Array.isArray(comments) && comments.length) {
    return <MyCommentsExportDialog threads={comments} onClose={() => setComments(null)} />;
  }
  return <Modal transparent visible animationType="fade" onRequestClose={onClose}>
    <View style={styles.backdrop}>
      <View accessibilityViewIsModal style={styles.dialog} testID="data-export-dialog">
        <Text accessibilityRole="header" style={styles.title}>选择导出数据</Text>
        <ScrollView contentContainerStyle={{ gap: 10 }}>
          <Text style={styles.detail}>只导出勾选的本地数据，JSON 文件可重新导入。</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="时间范围" style={styles.ranges}>
            {RANGES.map(range => <Pressable key={range.days} accessibilityRole="radio" accessibilityState={{ checked: days === range.days, disabled: exporting }} aria-checked={days === range.days}
              disabled={exporting} onPress={() => setDays(range.days)} style={[styles.range, days === range.days && styles.selected, ease("background-color,border-color", 160)]} testID={`data-export-range-${range.days}`}>
              <Text style={[styles.text, days === range.days && { fontWeight: "600" }]}>{range.label}</Text>
            </Pressable>)}
          </View>
          {days ? <Text style={styles.detail}>时间范围只筛观看历史和聊天。喜欢和收藏会全部导出。</Text> : null}
          {parts.map(({ key, label, detail }) => <Pressable key={key} accessibilityRole="checkbox" accessibilityLabel={label}
            accessibilityState={{ checked: selection[key], disabled: exporting }} aria-checked={selection[key]} disabled={exporting}
            onPress={() => setSelection(current => ({ ...current, [key]: !current[key] }))}
            style={[styles.option, selection[key] && styles.selected, ease("background-color,border-color", 160)]} testID={`data-export-${key}`}>
            <Text style={styles.text}>{selection[key] ? "✓ " : "○ "}{label}</Text><Text style={[styles.detail, { flexShrink: 1 }]}>{detail}</Text>
          </Pressable>)}
          {selection.chat ? <>
            <ChatContentPicker value={content} onChange={setContent} count={messageCount} disabled={exporting}
              downloadVideos={downloadVideos} onVideoChange={setDownloadVideos} />
            <Text style={styles.detail}>图片按原图保存，媒体文件与 JSON 打包为 ZIP。{content === null || content.includes("voice") ? "语音通过抖音联网转写，失败时保留原消息和原因。" : ""}</Text>
          </> : null}
          {!selection.chat && empty ? <Text style={styles.detail}>请至少选择一部分数据。</Text> : null}
          {readComments && <View style={styles.statusRow}>
            <Text accessibilityLiveRegion="polite" style={[styles.detail, { flex: 1 }]}>
              {comments === "loading" ? "正在读取本机评论…" : comments === "failed" ? "评论读取失败，请重试。" : comments ? "还没读到评论。" : "本机评论、回复和视频链接可单独保存。"}
            </Text>
            <Pressable accessibilityRole="button" disabled={exporting} style={styles.range} testID="data-export-comments"
              onPress={async () => {
                setComments("loading");
                try { setComments(commentThreads(await readComments(), snapshot.records)); }
                catch { setComments("failed"); }
              }}>
              <Text style={styles.text}>导出我的评论</Text>
            </Pressable>
          </View>}
        </ScrollView>
        {progress ? <Text accessibilityLiveRegion="polite" style={styles.detail}>{progressText(progress)}</Text> : null}
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.button} testID="data-export-cancel"><Text style={styles.text}>取消</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="导出所选数据" accessibilityState={{ disabled: empty || exporting }} disabled={empty || exporting}
            onPress={() => onExport(selection, since, selection.chat ? content : null, downloadVideos)} style={[styles.button, styles.selected, (empty || exporting) && { opacity: 0.4 }]} testID="data-export-confirm"><Text style={styles.text}>{progress ? "正在导出…" : empty ? "导出所选数据" : `导出 ${total.toLocaleString("zh-CN")} 条`}</Text></Pressable>
        </View>
      </View>
    </View>
  </Modal>;
}

interface ConversationExportProps {
  target: VoiceTarget | null;
  conversation: ChatConversationSummary;
  messages: ChatMessage[];
  selfId: string | null;
  onClose: () => void;
  sparkDays?: number;
}

function ConversationExportOptions({ conversation, messages, selfId, onClose, sparkDays, note, reading, target, onBusy }: ConversationExportProps & {
  note?: string; reading?: boolean; onBusy?: (busy: boolean) => void;
}) {
  const [content, setContent] = useState<ChatExportContent>(null);
  const [downloadVideos, setDownloadVideos] = useState(false);
  const [progress, setProgress] = useState<ChatExportProgress | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const [feedback, setFeedback] = useState<FeedbackEntry>();
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => { setResult(null); setFeedback(undefined); }, [messages, content, downloadVideos]);
  const count = useMemo(() => selectChatMessages(messages, content, downloadVideos).length, [messages, content, downloadVideos]);
  const blocked = Boolean(reading || progress) || !count;
  const mediaOnly = mediaAction(content, downloadVideos);
  const exportAs = async (format: ConversationExportFormat | "media") => {
    if (controller.current) return;
    const stop = new AbortController();
    controller.current = stop;
    setResult(null); setFeedback(undefined);
    onBusy?.(true);
    try {
      const summary = conversation.kind === "group" && content === null
        ? { ...conversation, ownMessageCount: messages.filter(message => selfId && message.senderId === selfId).length }
        : conversation;
      const data = buildConversationExport(summary, messages, note, content, selfId, downloadVideos);
      // 语音先交给抖音转写，HTML/文本/JSON 都带上文字；转不了的保留原消息并写明原因
      if (format !== "media") await transcribeDataVoices(data, { connection: target?.connection ?? null, accountId: target?.accountId ?? null, signal: stop.signal, onProgress: setProgress });
      const { saved, failed, parts } = await saveConversationExport(data, selfId, format, {
        sparkDays, downloadVideos, target, signal: stop.signal, onProgress: setProgress,
      });
      if (failed) setFeedback(rememberFailure({ operation: "export", platform: "douyin", stage: "media", symptom: "partial" }));
      setResult((format === "media" ? `已保存 ${saved} 个媒体文件` : `已导出 ${data.chatMessages.length.toLocaleString("zh-CN")} 条`)
        + (failed ? `，${failed} 项失败，详见包内清单` : "") + (parts ? `。请将 ${parts} 个 ZIP 解压到同一目录。` : ""));
    } catch (reason) {
      if (!stop.signal.aborted) setFeedback(rememberFailure({ operation: "export", platform: "douyin", stage: "archive", cause: reason }));
      if (!stop.signal.aborted) setResult(reason instanceof Error ? reason.message : "导出失败，请重试。");
    } finally {
      controller.current = null;
      if (!stop.signal.aborted) { setProgress(null); onBusy?.(false); }
    }
  };
  return <>
    <ChatContentPicker value={content} onChange={setContent} count={count} disabled={Boolean(progress)}
      downloadVideos={downloadVideos} onVideoChange={setDownloadVideos} />
    <Text accessibilityLiveRegion="polite" style={styles.detail}>{progress ? progressText(progress) : mediaOnly
      ? "单个文件直接保存，多个文件打包为 ZIP。"
      : content?.length === 1 && content.includes("video") ? "文本格式每行一个链接。没有链接的直发视频请选择「下载视频」。"
      : `图片保存原图，媒体文件与聊天记录打包为 ZIP。${content === null || content.includes("voice") ? "语音通过抖音联网转写成文字，失败时保留原消息和原因。" : ""}`}</Text>
    {result ? <Text accessibilityRole="alert" style={styles.detail}>{result}</Text> : null}
    {feedback && <FeedbackButton entry={feedback} />}
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" onPress={() => { controller.current?.abort(); onClose(); }} style={styles.button} testID={`${conversation.kind}-export-cancel`}><Text style={styles.text}>{progress ? "取消导出" : "关闭"}</Text></Pressable>
      {mediaOnly ? <Pressable accessibilityRole="button" disabled={blocked} onPress={() => void exportAs("media")}
        style={[styles.button, styles.checked, blocked && { opacity: 0.4 }]} testID={`${conversation.kind}-export-media`}>
        <Text style={styles.checkedText}>{mediaOnly}</Text>
      </Pressable> : (["html", "txt", "json"] as const).map(format => <Pressable key={format} accessibilityRole="button" accessibilityState={{ disabled: blocked }} disabled={blocked}
        onPress={() => void exportAs(format)} style={[styles.button, format === "html" && styles.selected, blocked && { opacity: 0.4 }]} testID={`${conversation.kind}-export-${format}`}>
        <Text style={styles.text}>{format === "html" ? "导出 HTML" : format === "txt" ? "导出文本" : "导出 JSON"}</Text>
      </Pressable>)}
    </View>
  </>;
}

export function ChatReportDialog({ input, style, onClose }: { input: ChatReportInput; style: ChatReportStyle; onClose: () => void }) {
  const [embedMedia, setEmbed] = useState(true), [anonymize, setAnon] = useState(false);
  const [progress, setProgress] = useState<ReportMediaProgress | null>(null);
  const [result, setResult] = useState("");
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  async function download() {
    setResult("");
    try {
      const payload = await buildChatReport(input, { anonymize, embedMedia, onProgress: p => { if (active.current) setProgress(p); } });
      if (!active.current) return;
      const file = saveChatReport(payload, style);
      setResult(`已生成 ${file.filename} · HTML 共 ${file.bytes.toLocaleString()} 字节 · 内嵌 ${payload.media.embedded} 项，缺失 ${payload.media.missing} 项。`);
    } catch (error) { if (active.current) setResult(error instanceof Error ? error.message : "报告生成失败。"); }
    finally { if (active.current) setProgress(null); }
  }
  return <Modal transparent visible animationType="fade" onRequestClose={onClose}>
    <View style={styles.backdrop}><View accessibilityViewIsModal style={styles.dialog}>
      <Text accessibilityRole="header" style={styles.title}>导出《{reportTitles[style]}》</Text>
      <Text style={styles.detail}>文件含已保存的好友聊天原文，可离线打开。</Text>
      <Pressable accessibilityRole="checkbox" accessibilityLabel="内嵌图片" aria-checked={embedMedia} accessibilityState={{ checked: embedMedia }}
        disabled={!!progress} onPress={() => setEmbed(!embedMedia)} style={[styles.option, embedMedia && styles.selected]}>
        <Text style={styles.text}>{embedMedia ? "✓ " : "○ "}内嵌图片</Text><Text style={[styles.detail, { flex: 1 }]}>生成时会联网读取图片、头像、表情和封面，无法读取时保留占位。</Text>
      </Pressable>
      <Pressable accessibilityRole="checkbox" accessibilityLabel="匿名导出" aria-checked={anonymize} accessibilityState={{ checked: anonymize }}
        disabled={!!progress} onPress={() => setAnon(!anonymize)} style={[styles.option, anonymize && styles.selected]}>
        <Text style={styles.text}>{anonymize ? "✓ " : "○ "}匿名导出</Text><Text style={[styles.detail, { flex: 1 }]}>替换已知身份、联系方式和外链，省略私人图片与热词。原文中的经历仍可能被认出。</Text>
      </Pressable>
      {progress || result ? <Text accessibilityLiveRegion="polite" style={styles.detail}>{progress ? `处理图片 ${progress.completed} / ${progress.total} 项` : result}</Text> : null}
      <View style={styles.actions}><Pressable accessibilityRole="button" onPress={onClose} style={styles.button}><Text style={styles.text}>关闭</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={!!progress} onPress={download} style={[styles.button, styles.selected]}>
          <Text style={styles.text}>下载 HTML</Text>
        </Pressable></View>
    </View></View>
  </Modal>;
}

export function FriendExportDialog(props: ConversationExportProps) {
  return <Modal transparent visible animationType="fade" onRequestClose={props.onClose}>
    <View style={styles.backdrop}>
      <View accessibilityViewIsModal style={styles.dialog} testID="friend-export-dialog">
        <Text accessibilityRole="header" style={styles.title}>导出好友聊天记录</Text>
        <Text numberOfLines={1} style={styles.detail}>{props.conversation.name} · 本地共 {props.messages.length.toLocaleString("zh-CN")} 条</Text>
        <ConversationExportOptions {...props} />
      </View>
    </View>
  </Modal>;
}

const GROUP_RANGES = [{ label: "近 7 天", days: 7 }, { label: "近 30 天", days: 30 }, { label: "近 90 天", days: 90 }, { label: "全部", days: 0 }] as const;
const sentMs = (message: ChatMessage) => Date.parse(message.sentAt ?? "") || 0;
const day = (ms: number) => new Date(ms).toLocaleDateString("sv-SE");

// 只翻本机数据库，切换到更长的范围时接着读。后台新增的消息在点刷新后加入。
export function GroupExportDialog({ connection, conversation, selfId, onClose }: {
  connection: GroupConnection;
  conversation: ChatConversationSummary;
  selfId: string | null;
  onClose: () => void;
}) {
  const [days, setDays] = useState<number>(30);
  const [refresh, setRefresh] = useState(0);
  const sinceMs = useMemo(() => (days ? Date.now() - days * 86_400_000 : 0), [days, refresh]);
  const [history, setHistory] = useState<LiveHistory | null>(null);
  const [reading, setReading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 记没勾的人：后面翻出来的新成员默认就在里面
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const historyRef = useRef<LiveHistory | null>(null);
  const stopRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    stopRef.current = stop;
    setReading(true);
    setError(null);
    extendLiveHistory((before) => loadGroupMessages(connection, conversation.id, before, { forExport: true, signal: stop.signal }), historyRef.current, sinceMs, {
      signal: stop.signal, onPage: (next) => { historyRef.current = next; setHistory(next); },
    }).catch((reason) => { if (!stop.signal.aborted) setError(reason instanceof Error ? reason.message : "暂时读不到群消息，请稍后再试。"); })
      .finally(() => { if (!stop.signal.aborted) setReading(false); });
    return () => stop.abort();
  }, [sinceMs, refresh]);
  const stopReading = () => { stopRef.current?.abort(); setReading(false); };

  const inRange = useMemo(() => (history?.messages ?? []).filter((message) => !sinceMs || sentMs(message) >= sinceMs), [history, sinceMs]);
  const senders = useMemo(() => groupSenders(inRange, selfId), [inRange, selfId]);
  const chosen = useMemo(() => inRange.filter((message) => !excluded.has(message.senderId ?? "")), [inRange, excluded]);
  const pickedPeople = senders.filter((sender) => !excluded.has(sender.id)).length;
  const earliest = inRange.find(message => sentMs(message) > 0);
  const partial = !history?.historyComplete && (days === 0 || !history?.messages.some(message => sentMs(message) > 0 && sentMs(message) < sinceMs));
  const status = error ?? (reading ? "正在读取本地记录…" : `本地 ${inRange.length.toLocaleString("zh-CN")} 条${earliest ? `，最早到 ${day(sentMs(earliest))}` : ""}。${partial ? "历史可能尚未采集完整。" : ""}`);
  const rangeLabel = GROUP_RANGES.find((range) => range.days === days)?.label ?? "全部";
  const note = `群消息来自本地记录。范围：${rangeLabel}${sinceMs ? `（${day(sinceMs)} 起）` : ""}；成员：${pickedPeople === senders.length ? "全部" : pickedPeople > 10 ? `${pickedPeople} 人` : senders.filter((sender) => !excluded.has(sender.id)).map((sender) => sender.name).join("、")}。`
    + `${partial ? "历史可能尚未采集完整。" : ""}语音未转写。`;
  const toggle = (id: string) => setExcluded((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return <Modal transparent visible animationType="fade" onRequestClose={onClose}>
    <View style={styles.backdrop}>
      <View accessibilityViewIsModal style={styles.dialog} testID="group-export-dialog">
        <Text accessibilityRole="header" style={styles.title}>导出群聊记录</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="时间范围" style={styles.ranges}>
          {GROUP_RANGES.map((range) => <Pressable key={range.days} accessibilityRole="radio" accessibilityState={{ checked: days === range.days }} aria-checked={days === range.days}
            disabled={exporting} onPress={() => setDays(range.days)} style={[styles.range, days === range.days && styles.selected, ease("background-color,border-color", 160)]} testID={`group-export-range-${range.days}`}>
            <Text style={[styles.text, days === range.days && { fontWeight: "600" }]}>{range.label}</Text>
          </Pressable>)}
        </View>
        <View style={styles.statusRow}>
          <Text accessibilityLiveRegion="polite" style={[styles.detail, { flex: 1 }]} testID="group-export-status">{status}</Text>
          {error && <FeedbackLink operation="export" platform="douyin" stage="chat_messages" cause={error} />}
          {reading ? <Pressable accessibilityRole="button" onPress={stopReading} style={styles.range} testID="group-export-stop"><Text style={styles.text}>停止</Text></Pressable>
            : <Pressable accessibilityRole="button" disabled={exporting} onPress={() => { historyRef.current = null; setHistory(null); setRefresh(n => n + 1); }} style={styles.range}><Text style={styles.text}>刷新本地记录</Text></Pressable>}
        </View>
        <View style={styles.statusRow}>
          <Text style={[styles.text, { flex: 1 }]}>成员 {pickedPeople} / {senders.length}</Text>
          <Pressable accessibilityRole="button" disabled={exporting} onPress={() => setExcluded(new Set())} style={styles.range} testID="group-export-all"><Text style={styles.text}>全选</Text></Pressable>
          {selfId && senders.some((sender) => sender.id === selfId) ? <Pressable accessibilityRole="button" disabled={exporting} onPress={() => setExcluded(new Set(senders.filter((sender) => sender.id !== selfId).map((sender) => sender.id)))} style={styles.range} testID="group-export-self"><Text style={styles.text}>只选我</Text></Pressable> : null}
        </View>
        <ScrollView style={styles.members} contentContainerStyle={{ gap: 6 }}>
          {senders.map((sender) => {
            const checked = !excluded.has(sender.id);
            return <Pressable key={sender.id} accessibilityRole="checkbox" accessibilityLabel={sender.name} accessibilityState={{ checked }} aria-checked={checked}
              disabled={exporting} onPress={() => toggle(sender.id)} style={[styles.member, checked && styles.selected, ease("background-color,border-color", 160)]} testID={`group-export-member-${sender.id}`}>
              <Text numberOfLines={1} style={[styles.text, { flex: 1 }]}>{checked ? "✓ " : "○ "}{sender.name}</Text>
              <Text style={styles.detail}>{sender.count.toLocaleString("zh-CN")} 条</Text>
            </Pressable>;
          })}
          {!senders.length && !reading ? <Text style={styles.detail}>这个范围里没有消息。</Text> : null}
        </ScrollView>
        <ConversationExportOptions conversation={conversation} messages={chosen}
          selfId={selfId} onClose={onClose} note={note} reading={reading} onBusy={setExporting}
          target={{ connection, accountId: connection.accountId }} />
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  members: { maxHeight: 240 },
  member: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: color.border, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 6 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", alignItems: "center", padding: 20 },
  dialog: { width: "100%", maxWidth: 480, maxHeight: "100%", padding: 24, gap: 12, borderRadius: 12, backgroundColor: color.surface },
  title: { color: color.text, fontSize: 18, fontWeight: "600" },
  text: { color: color.text, fontSize: 14 },
  detail: { color: color.textSecondary, fontSize: 12, lineHeight: 19 },
  option: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderWidth: 1, borderColor: color.border, padding: 10, gap: 8, borderRadius: 6 },
  ranges: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  range: { borderWidth: 1, borderColor: color.border, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6 },
  contentType: { flexBasis: "23%", flexGrow: 1, minWidth: 88, paddingHorizontal: 6, alignItems: "center" },
  checked: { borderColor: color.button, backgroundColor: color.button },
  checkedText: { color: color.buttonText, fontWeight: "600" },
  selected: { borderColor: color.accent, backgroundColor: color.surfaceMuted },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 10, marginTop: 4 },
  button: { borderWidth: 1, borderColor: color.border, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 6 },
});
