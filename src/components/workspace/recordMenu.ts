import { Platform } from "react-native";

export type MenuPoint = { x: number; y: number };

// RN 的类型里没有右键；网页上 View/Pressable 会把 onContextMenu 原样交给 DOM
export function contextMenuProps(open: ((at: MenuPoint) => void) | undefined): object {
  if (Platform.OS !== "web" || !open) return {};
  return { onContextMenu: (event: { preventDefault: () => void; clientX: number; clientY: number }) => { event.preventDefault(); open({ x: event.clientX, y: event.clientY }); } };
}
