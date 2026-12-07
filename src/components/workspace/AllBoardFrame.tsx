import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { buildAllBoardUrl } from "../../services/appStyle";

// 多平台总览看板、多平台年度报告自己的底色（极简风格的浅色 canvas），iframe 首帧画出来之前不闪别的颜色
export const ALL_PAGE_BACKGROUND = "#F2F4F2";
const BOARD_BACKGROUND = ALL_PAGE_BACKGROUND;

export interface AllBoardFrameProps {
  /** 合计里有没有东西：没有就不挂页面，只说一句 */
  empty: boolean;
  /** 还在算（第一次，或者输入换了、新的一份还没算好）：先不挂旧的 */
  pending: boolean;
  /** 算崩了（不该出现）：说一句，不一直转「正在合计」 */
  failed?: boolean;
  privacy: boolean;
  /** 从多平台年度报告回来：跳过开场 */
  again: boolean;
  onOpenCanvas: () => void;
}

/**
 * 报告 › 多平台总览看板（public/story/story-all-board.html），以同源 iframe 填满报告页内容区。
 * 数据由 App 写进 localStorage（content-insights.all），页面自己读、收 storage 事件；地址只在挂载时定一次，
 * 隐私开关之后都走 postMessage（all:privacy），不改地址（改了整页会重载）。不抢焦点：工作台的快捷键照常用。
 */
export function AllBoardFrame({ empty, pending, failed = false, privacy, again, onOpenCanvas }: AllBoardFrameProps) {
  if (Platform.OS !== "web") return null;
  if (empty || pending) {
    return (
      <View style={styles.empty} testID="all-board-empty">
        <Text style={styles.emptyText}>{pending ? "正在合计…" : failed ? "合计没算出来，点右上角刷新再试一次。" : "还没有可合计的记录，先读取一次。"}</Text>
      </View>
    );
  }
  return <BoardFrame privacy={privacy} again={again} onOpenCanvas={onOpenCanvas} />;
}

function BoardFrame({ privacy, again, onOpenCanvas }: Pick<AllBoardFrameProps, "privacy" | "again" | "onOpenCanvas">) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [src] = useState(() => buildAllBoardUrl({ privacy, again }));
  const privacyRef = useRef(privacy);
  privacyRef.current = privacy;
  const canvasRef = useRef(onOpenCanvas);
  canvasRef.current = onOpenCanvas;

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      // 只认这一个 iframe 发来的：同源别的页面（多平台年度报告、抖音内容年志）也会发 all:* / trace:*
      if (!frame || event.origin !== window.location.origin || event.source !== frame) return;
      const type = (event.data as { type?: unknown } | null)?.type;
      if (type === "all:ready") frame.postMessage({ type: "all:privacy", on: privacyRef.current }, window.location.origin);
      else if (type === "all:open-canvas") canvasRef.current();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    frameRef.current?.contentWindow?.postMessage({ type: "all:privacy", on: privacy }, window.location.origin);
  }, [privacy]);

  return (
    <View style={styles.root} testID="all-board">
      <iframe ref={frameRef} src={src} style={frameStyle} title="多平台总览看板" />
    </View>
  );
}

const frameStyle = { border: 0, display: "block", width: "100%", height: "100%", background: BOARD_BACKGROUND } as const;

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0, backgroundColor: BOARD_BACKGROUND },
  empty: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: BOARD_BACKGROUND },
  emptyText: { color: "#6B6A67", fontSize: 14 },
});
