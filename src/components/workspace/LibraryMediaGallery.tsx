import React, { useEffect, useRef, useState } from "react";
import { FlatList, Platform, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import type { PersonalVideoRecord } from "../../domain/personalRecords";
import type { ExploreConnection } from "../../services/explorer";
import { useRecordCover } from "../../services/recordCovers";
import { libraryColumns, MediaTileContent, type LibraryLayout } from "./LibraryMediaTile";
import { fx, useInView } from "./motion";
import { workspaceColors as color } from "./workspaceTheme";
import { contentStyles } from "./ContentWorkspaceControls";

export type GalleryItem = PersonalVideoRecord & {
  info?: string;
  dateLabel?: string;
  occurrenceKey?: string;
  accessibilityLabel?: string;
  coverOwner?: string;
};

type Props = {
  items: GalleryItem[]; layout: LibraryLayout; onSelect: (id: string) => void;
  connection?: ExploreConnection | null;
  header?: React.ReactElement; footer?: React.ReactElement; empty?: React.ReactElement;
  onLoadMore?: () => void; resetKey?: string; testID?: string;
  listRef?: React.RefObject<FlatList<GalleryItem> | null>;
};

export function LibraryMediaGallery({ items, layout, connection, onSelect, header, footer, empty, onLoadMore, resetKey, testID, listRef }: Props) {
  const [width, setWidth] = useState(0);
  const internalRef = useRef<FlatList<GalleryItem>>(null);
  const ref = listRef ?? internalRef;
  useEffect(() => { ref.current?.scrollToOffset({ offset: 0, animated: false }); }, [ref, resetKey]);
  const mobile = useWindowDimensions().width < 720;
  const compact = layout === "list";
  const columns = compact ? 1 : libraryColumns(width, mobile);
  const cellWidth = compact ? "100%" as const : Math.max(1, Math.floor((width - (columns - 1) * 12) / columns));
  const loadAtEnd = () => {
    if (!onLoadMore || !width || !items.length) return;
    if (Platform.OS === "web") {
      // FlatList can report the end using the previous page's height during layout.
      const node = ref.current?.getScrollableNode() as HTMLElement | null;
      if (!node?.clientHeight || !node.querySelector('[data-ws~="w-tile"], [data-ws~="w-row"]')) return;
      const remaining = node.scrollHeight - node.clientHeight - node.scrollTop;
      if (remaining > node.clientHeight * 0.65 || (node.scrollTop <= 0 && remaining > 2)) return;
    }
    onLoadMore();
  };
  return <View testID={testID} style={{ flex: 1, minHeight: 0 }}>
    <FlatList ref={ref} key={columns} numColumns={columns} data={width > 0 ? items : []}
      contentContainerStyle={[contentStyles.galleryPage, { gap: 0 }]} keyboardShouldPersistTaps="handled"
      keyExtractor={item => item.occurrenceKey ?? item.id} columnWrapperStyle={columns > 1 ? styles.grid : undefined}
      initialNumToRender={compact ? 12 : 4} windowSize={7} onEndReached={loadAtEnd} onEndReachedThreshold={0.65}
      onScroll={onLoadMore ? event => {
        const { contentSize, contentOffset, layoutMeasurement } = event.nativeEvent;
        if (contentOffset.y > 0 && contentSize.height - layoutMeasurement.height - contentOffset.y <= layoutMeasurement.height * 0.65) loadAtEnd();
      } : undefined}
      ListHeaderComponent={<View onLayout={event => { const measured = event.nativeEvent.layout.width; if (measured > 0) setWidth(measured); }} style={{ gap: 16, marginBottom: 16 }}>{header}</View>}
      ListFooterComponent={footer} ListEmptyComponent={empty}
      renderItem={({ item }) => <GalleryCard item={item} compact={compact} width={cellWidth}
        connection={item.coverOwner ? connection : null} onSelect={onSelect} />} />
  </View>;
}

/** Keep the feed and its scroll position mounted while inspecting a record. */
export function GalleryWithDetail({ children, detail }: React.PropsWithChildren<{ detail: React.ReactNode }>) {
  return <View style={{ flex: 1 }}>
    <View style={{ flex: 1, display: detail ? "none" : "flex" }}>{children}</View>
    {detail}
  </View>;
}

function GalleryCard({ item, compact, width, connection, onSelect }: {
  item: GalleryItem; compact: boolean; width: number | "100%"; connection: Props["connection"]; onSelect: Props["onSelect"];
}) {
  const [ref, visible] = useInView<View>();
  const [hovered, setHovered] = useState(false);
  const { coverUrl, onError } = useRecordCover(item, connection, item.coverOwner, visible);
  return <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={item.accessibilityLabel ?? item.title}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)} onPress={() => onSelect(item.id)}
    {...fx({ ws: compact ? "w-row" : "w-tile", hover: compact ? "tint" : "card" })}
    style={({ pressed }) => [{ width }, compact ? styles.row : styles.tile, pressed && { opacity: 0.74 }]}>
    <MediaTileContent record={item} coverUrl={coverUrl} onCoverError={onError} info={item.info} compact={compact} hovered={hovered}
      dateLabel={item.dateLabel} />
  </Pressable>;
}

const styles = StyleSheet.create({
  grid: { columnGap: 12, alignItems: "flex-start" },
  tile: { minWidth: 0, marginBottom: 22 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.borderSoft },
});
