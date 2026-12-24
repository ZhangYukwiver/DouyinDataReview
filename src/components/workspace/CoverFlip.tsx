import React, { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PersonalVideoRecord } from "../../domain/personalRecords";
import type { ExploreConnection } from "../../services/explorer";
import { activeSection, type FlipSection } from "../../services/coverFlip";
import { useRecordCover } from "../../services/recordCovers";
import { contextMenuProps, type MenuPoint } from "./recordMenu";
import { fallbackColor, formatShortDate } from "./LibraryMediaTile";
import { workspaceColors as color, workspaceRadii as radius } from "./workspaceTheme";

export const FLIP_GAP = 6;
export const FLIP_RAIL_WIDTH = 92;
const SETTLE_MS = 700;
const RETRY_MS = 1_500;

/** 在屏幕里停够一会儿才算数：补取过期封面要逐条请求抖音，快速滑过去的不该触发 */
function useSettled(ref: React.RefObject<View | null>): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const node = ref.current as unknown as Element | null;
    if (settled || !node || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      if (entries[entries.length - 1]!.isIntersecting) timer = setTimeout(() => setSettled(true), SETTLE_MS);
    });
    observer.observe(node);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [ref, settled]);
  return settled;
}

type TileProps = {
  note?: string;
  record: PersonalVideoRecord;
  cellStyle?: object | null;
  privacy: boolean;
  coverConnection?: ExploreConnection | null;
  coverOwner?: string;
  selection?: { checked: boolean; disabled: boolean; toggle: () => void };
  selectionMark?: React.ReactNode;
  onPress?: (record: PersonalVideoRecord) => void;
  onFolderMenu?: (record: PersonalVideoRecord, at: MenuPoint) => void;
};

/** 快翻的一格：只有封面，悬停或聚焦时才显示标题 */
export const FlipTile = memo(function FlipTile({ note, record, cellStyle, privacy, coverConnection, coverOwner, selection, selectionMark, onPress, onFolderMenu }: TileProps) {
  const ref = useRef<View | null>(null);
  const settled = useSettled(ref);
  const [active, setActive] = useState(false);
  const { coverUrl, onError } = useRecordCover(record, settled ? coverConnection : null, coverOwner, !privacy);
  // 滑得快时一下要几百张图，图片服务器会临时拒绝一部分；先原样重试一次，还不行才当成封面失效
  const [attempt, setAttempt] = useState<"first" | "waiting" | "retry">("first");
  useEffect(() => {
    if (attempt !== "waiting") return;
    const timer = setTimeout(() => setAttempt("retry"), RETRY_MS);
    return () => clearTimeout(timer);
  }, [attempt]);
  const title = privacy ? "已隐藏内容" : record.title || "未命名内容";
  const disabled = selection ? selection.disabled : !onPress;
  return <Pressable
    ref={ref}
    testID="flip-tile"
    accessibilityLabel={selection ? `${selection.disabled && !selection.checked ? "不可选择" : "选择视频"}：${title}` : title}
    accessibilityRole={selection ? "checkbox" : "button"}
    accessibilityState={selection ? { checked: selection.checked, disabled } : { disabled }}
    aria-checked={selection?.checked}
    disabled={disabled}
    onPress={() => selection ? selection.toggle() : onPress?.(record)}
    onHoverIn={() => setActive(true)} onHoverOut={() => setActive(false)}
    onFocus={() => setActive(true)} onBlur={() => setActive(false)}
    {...contextMenuProps(onFolderMenu && !selection ? (at) => onFolderMenu(record, at) : undefined)}
    style={[styles.tile, { backgroundColor: fallbackColor(record.id) }, cellStyle]}
  >
    {/* 标题垫在封面下面：封面还没到、或者已经失效时，至少看得出是哪条 */}
    <View style={[styles.fallback, selectionMark ? styles.fallbackSelecting : null]}><Text numberOfLines={4} style={styles.fallbackText}>{title}</Text></View>
    {coverUrl && attempt !== "waiting" && Platform.OS === "web"
      ? <img key={attempt} src={coverUrl} alt="" referrerPolicy="no-referrer" loading="lazy" decoding="async" onError={() => attempt === "first" ? setAttempt("waiting") : onError()}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
      : null}
    {selectionMark ? <View style={styles.mark}>{selectionMark}</View> : null}
    {active && !privacy ? <View pointerEvents="none" style={styles.caption}>
      <Text numberOfLines={3} style={styles.captionText}>{title}</Text>
      {record.author || note ? <Text numberOfLines={1} style={styles.captionMeta}>{[note, record.author].filter(Boolean).join(" · ")}</Text> : null}
    </View> : null}
  </Pressable>;
});

export type FlipRailHandle = { show: (index: number) => void };

/** 右侧跳转条。滚动位置只更新它自己，不带着整面封面墙重渲染 */
export const FlipRail = forwardRef<FlipRailHandle, {
  columns: number; sections: FlipSection[]; records: PersonalVideoRecord[]; dated: boolean; onJump: (index: number) => void;
}>(function FlipRail({ columns, sections, records, dated, onJump }, ref) {
  const [top, setTop] = useState(0);
  useImperativeHandle(ref, () => ({ show: setTop }), []);
  // 一段的开头多半在一行中间，跳过去时首行还夹着上一段的几张，所以按首行最后一张算
  const rowEnd = Math.min(top + columns, records.length) - 1;
  const current = activeSection(sections, rowEnd);
  const at = dated ? rowEnd : Math.min(top, records.length - 1);
  if (sections.length < 2) return null;
  return <View pointerEvents="box-none" style={styles.rail}>
    <View accessibilityLabel={dated ? "按年月跳转" : "按位置跳转"} style={styles.railCard}>
      <Text style={styles.railNow}>{dated ? formatShortDate(records[at]?.occurredAt ?? null) : `${(at + 1).toLocaleString("zh-CN")} / ${records.length.toLocaleString("zh-CN")}`}</Text>
      <ScrollView showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
        {sections.map((section) => {
          const on = section.key === current?.key;
          return <Pressable key={section.key} testID="flip-jump" accessibilityRole="button" accessibilityLabel={`跳到 ${section.label}`} aria-current={on ? "true" : undefined}
            onPress={() => onJump(section.index)} style={({ pressed }) => [styles.jump, on && styles.jumpOn, pressed && { opacity: 0.7 }]}>
            <Text numberOfLines={1} style={[styles.jumpText, on && styles.jumpTextOn]}>{section.label}</Text>
          </Pressable>;
        })}
      </ScrollView>
    </View>
  </View>;
});

const styles = StyleSheet.create({
  tile: { flex: 1, minWidth: 0, aspectRatio: 0.75, overflow: "hidden", borderRadius: radius.small, marginBottom: FLIP_GAP },
  fallback: { padding: 8 },
  fallbackSelecting: { paddingTop: 38 },
  fallbackText: { color: color.textSecondary, fontSize: 11, lineHeight: 16 },
  mark: { position: "absolute", top: 6, left: 6 },
  caption: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 7, backgroundColor: "rgba(0,0,0,0.72)" },
  captionText: { color: "#fff", fontSize: 11, lineHeight: 15, fontWeight: "600" },
  captionMeta: { color: "rgba(255,255,255,0.78)", fontSize: 10, marginTop: 2 },
  rail: { position: "absolute", top: 76, right: 18, bottom: 24, width: FLIP_RAIL_WIDTH - 10, justifyContent: "center" },
  railCard: { maxHeight: "100%", padding: 5, borderRadius: radius.medium, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  railNow: { paddingVertical: 6, textAlign: "center", color: color.text, fontSize: 11, fontWeight: "700" },
  jump: { minHeight: 28, alignItems: "center", justifyContent: "center", borderRadius: radius.small },
  jumpOn: { backgroundColor: color.surfaceMuted },
  jumpText: { color: color.textMuted, fontSize: 11 },
  jumpTextOn: { color: color.text, fontWeight: "700" },
});
