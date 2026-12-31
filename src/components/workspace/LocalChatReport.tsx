import React, { createContext, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Check, Download, FileText, X } from "lucide-react-native";

import type { LocalChatSource } from "../../services/chatReport";
import { buildChatReport, reportTitles, saveChatReport } from "../../services/conversationExport";
import { ChatFileError, checkChatSize } from "../../services/localChatFormats";
import { localReportInput, parseLocalChat, type LocalChat } from "../../services/localChatReport";
import { solidSurface, workspaceColors as color } from "./workspaceTheme";

// 工作台变窄会换一套外壳。弹窗独立挂载，入口只拿到打开动作，文件不经过个人档案或账号快照。
const OpenReport = createContext<() => void>(() => {});
export const LocalChatReport = OpenReport.Consumer;

export function LocalChatReportProvider({ children }: React.PropsWithChildren) {
  const [open, setOpen] = useState(false);
  if (Platform.OS !== "web") return children;
  return <OpenReport.Provider value={() => setOpen(true)}>
    {children}
    {open && <ImportDialog onClose={() => setOpen(false)} />}
  </OpenReport.Provider>;
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [chat, setChat] = useState<LocalChat | null>(null);
  const [self, setSelf] = useState<LocalChat["self"]>(null);
  const [source, setSource] = useState<LocalChatSource>("通用");
  const [anonymous, setAnonymous] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  useEffect(() => () => { request.current++; }, []);

  async function read(file: File) {
    const id = ++request.current;
    setChat(null);
    setSelf(null);
    setBusy("正在识别…");
    setError("");
    setDone("");
    try {
      checkChatSize(file.size);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (id !== request.current) return;
      const next = parseLocalChat(file.name, bytes);
      setSource(next.source);
      setSelf(next.self);
      setChat(next);
    } catch (e) {
      if (id === request.current) setError(e instanceof ChatFileError ? e.message : "文件读取失败，请确认内容是已导出的明文单聊记录。");
    } finally { if (id === request.current) setBusy(""); }
  }

  async function download(style: "holo" | "vinyl") {
    if (!chat || self === null || busy) return;
    const id = ++request.current;
    setBusy("正在生成…");
    setDone("");
    setError("");
    try {
      const payload = await buildChatReport(localReportInput(chat, self, source), { anonymize: anonymous });
      if (id === request.current) setDone("已生成 " + saveChatReport(payload, style).filename);
    } catch {
      if (id === request.current) setError("生成失败，请检查文件或分时间段导出后重试。");
    } finally { if (id === request.current) setBusy(""); }
  }

  const blocked = self === null || !!busy;
  return <Modal transparent visible animationType="fade" onRequestClose={onClose}>
    <View style={s.backdrop}>
      <View accessibilityViewIsModal style={[s.dialog, solidSurface]} testID="local-chat-dialog">
        <View style={s.header}>
          <Text accessibilityRole="header" style={[s.title, s.flex]}>微信 / QQ 聊天报告</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭聊天报告" onPress={onClose} style={s.close}><X color={color.text} size={19} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={s.body}>
          <Text style={s.detail}>选择已导出的一对一聊天，无需登录。只在本机读取，不上传、不并入资料库，关闭后清空。图片、语音等只保留文字或占位。</Text>
          <input hidden ref={picker} type="file" accept=".csv,.json,.html,.htm,.txt" onChange={e => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void read(file);
          }} />
          <View style={s.row}>
            <Pressable accessibilityRole="button" disabled={!!busy} onPress={() => picker.current?.click()} style={[s.button, !chat && s.primary]}>
              <FileText size={16} color={chat ? color.text : color.buttonText} />
              <Text style={[s.label, !chat && s.primaryText]}>{chat ? "换个文件" : "选择聊天文件"}</Text>
            </Pressable>
            <Text style={[s.detail, s.flex]} accessibilityLiveRegion="polite">{busy || (chat ? chat.format + " · " + chat.messages.length.toLocaleString() + " 条记录" : "单个明文文件，最大 64 MB")}</Text>
          </View>
          {error ? <Text accessibilityRole="alert" style={[s.detail, s.error]}>{error}</Text> : null}
          {!chat ? <View style={s.info}>
            <Text style={s.label}>支持的单聊文件</Text>
            <Text style={s.detail}>微信　CSV、JSON、HTML、TXT{"\n"}QQ　消息管理器 TXT、JSON、CSV</Text>
            <Text style={s.detail}>请保留时间、发送者和正文。HTML 需要包含消息内容，不能只引用其他文件。</Text>
          </View> : <>
            <View style={s.section}>
              <View style={s.row} accessibilityRole="radiogroup" accessibilityLabel="聊天来源">
                <Text style={s.label}>来源</Text>
                {(["微信", "QQ", "通用"] as const).map(item => <Pressable accessibilityRole="radio" key={item}
                  accessibilityState={{ checked: source === item }} aria-checked={source === item}
                  disabled={!!busy} onPress={() => { setSource(item); setDone(""); }} style={[s.choice, source === item && s.chosen]}>
                  <Text style={[s.text, source === item && s.active]}>{item}</Text>
                </Pressable>)}
              </View>
              <Text style={s.detail}>{chat.start === chat.end ? chat.start : chat.start + " 至 " + chat.end}
                {chat.system ? "　含 " + chat.system + " 条系统提示" : ""}</Text>
            </View>
            <View style={s.section} accessibilityRole="radiogroup" accessibilityLabel="选择本人">
              <Text style={s.label}>哪一位是你？</Text>
              <Text style={s.detail}>{chat.self === null ? "文件没有标明本人，请点选你自己。" : "已根据「" + chat.reason + "」预选，点另一方可互换。"}</Text>
              {([0, 1] as const).map(index => {
                const party = chat.parties[index], selected = self === index;
                return <Pressable key={index} accessibilityRole="radio" accessibilityState={{ checked: selected }} aria-checked={selected}
                  disabled={!!busy} onPress={() => { setSelf(index); setDone(""); }} style={[s.party, selected && s.chosen]}>
                  <View style={s.flex}>
                    <View style={s.row}>
                      <Text numberOfLines={1} style={[s.label, s.shrink]}>{party.name || (party.count ? "发言人 " + (index ? "B" : "A") : "未发言的一方")}</Text>
                      <Text style={s.detail}>{party.count.toLocaleString()} 条</Text>
                    </View>
                    {party.example ? <Text numberOfLines={1} style={s.detail}>{party.example}</Text> : null}
                  </View>
                  {selected && <Check size={15} color={color.accent} />}
                  <Text style={[s.text, selected && s.active]}>{self === null ? "选为本人" : selected ? "本人" : "好友"}</Text>
                </Pressable>;
              })}
            </View>
            <Pressable accessibilityRole="checkbox" accessibilityLabel="匿名导出" aria-checked={anonymous} accessibilityState={{ checked: anonymous }}
              disabled={!!busy} onPress={() => { setAnonymous(!anonymous); setDone(""); }} style={s.row}>
              <View style={[s.check, anonymous && s.primary]}>{anonymous && <Check size={14} color={color.buttonText} />}</View>
              <View style={s.flex}>
                <Text style={s.label}>匿名导出</Text>
                <Text style={s.detail}>隐藏已知姓名、账号、外链和热词。两款均含原文，经历仍可能暴露身份，分享前请复查。</Text>
              </View>
            </Pressable>
            <View style={s.row}>
              {(["holo", "vinyl"] as const).map(style => <Pressable key={style} accessibilityRole="button" disabled={blocked} accessibilityState={{ disabled: blocked }}
                onPress={() => void download(style)} style={[s.button, s.download, s.primary, blocked && s.disabled]}>
                <Download size={15} color={color.buttonText} />
                <Text style={[s.label, s.primaryText]}>下载《{reportTitles[style]}》</Text>
              </Pressable>)}
            </View>
            <Text style={s.detail} accessibilityLiveRegion="polite">{done || "下载为单个 HTML 文件，用浏览器离线打开。"}</Text>
          </>}
        </ScrollView>
      </View>
    </View>
  </Modal>;
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: color.scrim, alignItems: "center", justifyContent: "center", padding: 14 },
  dialog: { width: "100%", maxWidth: 506, maxHeight: "96%", borderRadius: 16, borderWidth: 1, borderColor: color.border, overflow: "hidden" },
  header: { paddingTop: 16, paddingBottom: 12, paddingLeft: 20, paddingRight: 14, flexDirection: "row", alignItems: "center" },
  close: { padding: 7 },
  body: { paddingHorizontal: 20, paddingBottom: 20, gap: 14 },
  title: { fontSize: 19, fontWeight: "600", color: color.text },
  label: { color: color.text, fontSize: 14, lineHeight: 21, fontWeight: "600" },
  text: { color: color.text, fontSize: 13 },
  detail: { color: color.textSecondary, fontSize: 13, lineHeight: 20 },
  active: { color: color.accent, fontWeight: "600" },
  error: { color: color.danger },
  section: { gap: 7, borderTopWidth: 1, borderColor: color.borderSoft, paddingTop: 12 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  info: { borderRadius: 10, padding: 14, gap: 8, backgroundColor: color.surfaceMuted },
  choice: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: color.border },
  party: { flexDirection: "row", gap: 7, alignItems: "center", borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: color.border },
  chosen: { backgroundColor: color.accentSoft, borderColor: color.accent },
  button: { flexDirection: "row", gap: 6, justifyContent: "center", alignItems: "center", borderRadius: 9, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: color.border },
  check: { width: 18, height: 18, borderWidth: 1, borderColor: color.frame, borderRadius: 4, alignItems: "center", justifyContent: "center" },
  primary: { borderColor: color.button, backgroundColor: color.button },
  primaryText: { color: color.buttonText },
  download: { flexGrow: 1, flexBasis: 162 },
  disabled: { opacity: 0.45 },
});
