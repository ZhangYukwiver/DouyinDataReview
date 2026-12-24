import React from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Grid3x3, Heart, Images, LayoutGrid, List, Music2, Play, Radio } from "lucide-react-native";
import type { PersonalVideoRecord } from "../../domain/personalRecords";
import { ws } from "./motion";
import { workspaceColors as color, workspaceRadii as radius } from "./workspaceTheme";

export type LibraryLayout = "grid" | "list";
export const libraryColumns = (width: number, mobile: boolean) => mobile ? 2 : width < 760 ? 3 : width < 1120 ? 4 : 5;

const LAYOUT_LABELS = { grid: "网格视图", list: "列表视图", flip: "封面快翻" };

export function LibraryLayoutSwitch<T extends keyof typeof LAYOUT_LABELS = LibraryLayout>({ layout, options, onChange }: {
  layout: T; options?: readonly T[]; onChange: (next: T) => void;
}) {
  return <View {...ws("w-switch")} accessibilityRole="tablist" style={styles.layoutSwitch}>
    {(options ?? ["grid", "list"] as T[]).map(value => {
      const selected = layout === value;
      const Icon = value === "grid" ? LayoutGrid : value === "list" ? List : Grid3x3;
      return <Pressable key={value} {...ws("w-lay", selected && "on")} accessibilityLabel={LAYOUT_LABELS[value]}
        accessibilityRole="tab" accessibilityState={{ selected }} onPress={() => onChange(value)}
        style={({ pressed }) => [styles.layoutButton, selected && styles.layoutButtonSelected, pressed && { opacity: 0.74 }]}>
        <Icon color={selected ? color.text : color.textMuted} size={18} />
      </Pressable>;
    })}
  </View>;
}

type TileProps = {
  record: PersonalVideoRecord; coverUrl: string | null | undefined; onCoverError: () => void;
  accent?: string; hovered?: boolean; privacy?: boolean; selectionMark?: React.ReactNode;
  folderName?: string; filterLabel?: string; info?: string; compact?: boolean;
  dateLabel?: string;
};

export function MediaTileContent({ record, coverUrl, onCoverError, accent = color.cyan, hovered, privacy, selectionMark,
  folderName, filterLabel, info, compact, dateLabel }: TileProps) {
  const isImage = record.mediaType === "image";
  const isLive = record.mediaType === "live";
  const kind = isImage ? "图文" : isLive ? "直播" : "视频";
  const KindIcon = isImage ? Images : isLive ? Radio : Play;
  const CoverIcon = isImage || isLive ? KindIcon : Music2;
  const imageLabel = privacy ? "已隐藏的封面" : record.title + "的" + kind + "封面";
  const badge = isImage || isLive ? kind : record.durationSeconds ? formatDuration(record.durationSeconds) : null;
  const title = privacy ? "内容标题已隐藏" : record.title;
  const author = privacy ? "创作者已隐藏" : record.author || "未知创作者";
  const playCount = record.stats?.playCount;
  const diggCount = record.stats?.diggCount;
  const showPlay = typeof playCount === "number" && playCount > 0;
  const showDigg = !showPlay && typeof diggCount === "number";
  return <>
    <View {...ws(compact ? "w-thumb" : "w-cover")} style={[styles.tileVisual, compact && styles.thumb, { backgroundColor: fallbackColor(record.id) }]}>
      {selectionMark}
      {coverUrl ? Platform.OS === "web"
        ? <img src={coverUrl} alt={imageLabel} referrerPolicy="no-referrer" loading="lazy" onError={onCoverError}
            style={{ width: "100%", height: "100%", objectFit: "cover", transitionProperty: "transform", transitionDuration: "900ms", transform: hovered ? "scale(1.06)" : undefined }} />
        : <Image accessibilityLabel={imageLabel} source={{ uri: coverUrl }} onError={onCoverError} resizeMode="cover" style={styles.tileImage} />
        : <View style={styles.fallbackVisual}><View {...ws("w-disc")} style={[styles.fallbackDisc, { borderColor: accent }]}>
          <CoverIcon color={accent} size={26} strokeWidth={1.8} /></View>
          {!compact && <Text {...ws("w-bignum")} style={styles.fallbackIndex}>{String(hashString(record.id) % 99 + 1).padStart(2, "0")}</Text>}
        </View>}
      {!compact && <>
        <View style={styles.tileTopMeta}>
          <View style={[styles.tileTopLeft, !!selectionMark && styles.tileTopLeftSelecting]}>
            <View {...ws("w-type")} style={[styles.typeBadge, { backgroundColor: accent }]} />
            {folderName ? <Text {...ws("stamp w-folder")} numberOfLines={1} style={[styles.durationBadge, styles.folderBadge]}>{folderName}</Text> : null}
            {filterLabel ? <Text {...ws("stamp")} numberOfLines={1} style={[styles.durationBadge, styles.folderBadge]}>{filterLabel}</Text> : null}
          </View>
          {badge ? <Text {...ws("stamp")} style={styles.durationBadge}>{badge}</Text> : null}
        </View>
        <View {...ws("w-tilebar")} style={styles.tileBottomMeta}>
          {record.watchProgress?.percent != null && <View style={styles.progressTrack}><View style={[styles.progressFill,
            { width: `${Math.min(100, Math.max(2, record.watchProgress.percent))}%`, backgroundColor: accent }]} /></View>}
          <View style={styles.tilePlayMeta}>
            {showDigg
              ? <Heart color={color.white} size={12} strokeWidth={2} />
              : <KindIcon color={color.white} fill={!isImage && !isLive ? color.white : "none"} size={12} />}
            <Text {...ws("mono")} style={styles.tilePlayText}>
              {showPlay ? formatCompactNumber(playCount) : showDigg ? formatCompactNumber(diggCount) : "记录"}
            </Text>
          </View>
        </View>
      </>}
    </View>
    <View style={compact && styles.compactCopy}>
      <Text {...ws(compact ? "w-rowtitle" : "w-tiletitle")} numberOfLines={2} style={styles.tileTitle}>{title}</Text>
      <View style={styles.tileMetaRow}>
        <Text numberOfLines={1} style={styles.tileAuthor}>{author}</Text>
        <Text {...ws("mono")} style={styles.tileDate}>{dateLabel ?? formatShortDate(record.occurredAt)}</Text>
      </View>
      {(info || (compact && badge)) ? <Text numberOfLines={1} style={styles.info}>{[compact && badge, info].filter(Boolean).join(" · ")}</Text> : null}
    </View>
  </>;
}

export function formatCompactNumber(value: number): string {
  if (value >= 10_000) return `${(value / 10_000).toFixed(value >= 100_000 ? 0 : 1)}万`;
  return value.toLocaleString("zh-CN");
}

export function formatShortDate(value: string | null): string {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "时间未知";
  return SHORT_DATE.format(date);
}

// 每张卡片都要格式化日期，toLocaleDateString 带参数每次新建格式器，建一次复用
const SHORT_DATE = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" });

export function formatDuration(seconds: number): string {
  const rounded = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(rounded / 60);
  return `${minutes}:${String(rounded % 60).padStart(2, "0")}`;
}

function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  return Math.abs(hash);
}

export function fallbackColor(value: string): string {
  return color.tints[hashString(value) % color.tints.length]!;
}

const styles = StyleSheet.create({
  layoutSwitch: { height: 42, flexDirection: "row", padding: 3, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.sidebar },
  layoutButton: { width: 40, height: 34, alignItems: "center", justifyContent: "center", borderRadius: radius.small },
  layoutButtonSelected: { backgroundColor: color.surfaceMuted },
  tileVisual: { position: "relative", width: "100%", aspectRatio: 0.76, overflow: "hidden", borderRadius: radius.small, backgroundColor: color.surface },
  tileImage: { width: "100%", height: "100%" },
  fallbackVisual: { flex: 1, alignItems: "center", justifyContent: "center" },
  fallbackDisc: { width: 62, height: 62, alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: 31, backgroundColor: color.scrim },
  fallbackIndex: { position: "absolute", right: 10, bottom: 8, color: color.text, opacity: 0.2, fontSize: 30, fontWeight: "900" },
  tileTopMeta: { position: "absolute", top: 9, right: 9, left: 9, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  typeBadge: { width: 8, height: 8, borderRadius: 4 },
  durationBadge: { color: color.white, fontSize: 10, fontWeight: "800", paddingHorizontal: 6, paddingVertical: 3, borderRadius: radius.small, backgroundColor: color.scrim },
  tileBottomMeta: { position: "absolute", right: 0, bottom: 0, left: 0, padding: 9, backgroundColor: color.scrim },
  progressTrack: { height: 2, overflow: "hidden", marginBottom: 7, backgroundColor: "rgba(239,223,204,0.18)" },
  progressFill: { height: 2 },
  tilePlayMeta: { flexDirection: "row", alignItems: "center", gap: 5 },
  tilePlayText: { color: color.white, fontSize: 10, fontWeight: "700" },
  tileTitle: { minHeight: 39, color: color.text, fontSize: 13, lineHeight: 19, fontWeight: "700", marginTop: 9 },
  tileMetaRow: { minHeight: 20, flexDirection: "row", alignItems: "center", gap: 8, marginTop: 3 },
  tileAuthor: { flex: 1, color: color.textMuted, fontSize: 10 },
  info: { color: color.textMuted, fontSize: 11, marginTop: 2 },
  tileDate: { color: color.textMuted, fontSize: 9 },
  tileTopLeft: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, marginRight: 6 },
  // 多选时左上角是勾选框，文件夹名让到它右边
  tileTopLeftSelecting: { marginLeft: 30 },
  folderBadge: { flexShrink: 1, maxWidth: 110 },
  thumb: { width: 72, height: 92, flexShrink: 0, aspectRatio: undefined },
  compactCopy: { flex: 1, minWidth: 0 },
});
