import { useEffect, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { fx } from "./motion";

// 入口卡的墨夜底色，iframe 首帧还没画出来时不闪白
const STORY_BACKGROUND = "#1F1F29";

/**
 * 内容年志（public/story 下的静态页）在应用内以同源 iframe 承载：采集器 token 与内存里的记录都还在，
 * 卷尾的「进入持续报告」和导航上的「工作台」通过 postMessage({ type: "trace:open-dashboard" }) 交还给 App。
 * 多平台画布视图也用它：浅色页面传浅色 background，免得首帧先闪一下深色底。
 */
export function StoryFrame({ src, title = "抖音内容年志", background = STORY_BACKGROUND }: { src: string; title?: string; background?: string }) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    frameRef.current?.focus();
  }, [src]);
  if (Platform.OS !== "web") return null;
  return (
    <View {...fx({ motion: "fade" })} style={[styles.root, { backgroundColor: background }]} testID="story-frame">
      <iframe ref={frameRef} src={src} style={{ ...frameStyle, background }} title={title} />
    </View>
  );
}

const frameStyle = { border: 0, display: "block", width: "100%", height: "100%" } as const;

const styles = StyleSheet.create({
  root: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, zIndex: 100 },
});
