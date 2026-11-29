import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { closeExplore, readExplore, type ExploreConnection } from "../../services/explorer";
import { chatUid } from "../../../collector/chatRecipient.mjs";

export interface CommentRecipient {
  uid: string;
  name: string;
  avatarUrl: string | null;
}

export const CommentChatContext = createContext<{
  selfUid: string;
  connection: ExploreConnection | null;
  open: (recipient: CommentRecipient) => void;
} | null>(null);

export function CommentChatAvatar({ uid, secUid, name, labelName = name, avatarUrl, children }: {
  uid?: string | null; secUid?: string | null; name: string; labelName?: string; avatarUrl?: string | null; children: React.ReactNode;
}) {
  const chat = useContext(CommentChatContext);
  const pending = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    setNotice("");
    return () => { pending.current?.abort(); pending.current = null; };
  }, [chat?.selfUid, chat?.connection?.baseUrl, chat?.connection?.token, secUid, uid]);

  const knownUid = chatUid(uid);
  if (!chat || (!knownUid && (!secUid || !chat.connection))) return <>{children}</>;

  async function open() {
    if (!chat || pending.current) return;
    if (knownUid) { chat.open({ uid: knownUid, name, avatarUrl: avatarUrl ?? null }); return; }
    if (!secUid || !chat.connection) return;
    const controller = new AbortController();
    pending.current = controller;
    setNotice("正在读取用户资料…");
    try {
      const page = await readExplore(chat.connection, { kind: "profile", id: secUid }, controller.signal);
      void closeExplore(chat.connection, [page.sessionId]).catch(() => {});
      if (controller.signal.aborted) return;
      const peer = chatUid(page.profile?.uid);
      if (page.profile?.id !== secUid || !peer) {
        throw new Error("抖音未提供这位用户的私信账号。");
      }
      setNotice("");
      chat.open({ uid: peer, name, avatarUrl: avatarUrl ?? page.profile.avatar });
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "用户资料读取失败，请重试。");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  return <View style={{ alignSelf: "flex-start" }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`私信 ${labelName}`} onPress={() => void open()}>{children}</Pressable>
    {notice ? <Text accessibilityLiveRegion="polite" style={{ maxWidth: 110, fontSize: 12, color: "#97979e" }}>{notice}</Text> : null}
  </View>;
}
