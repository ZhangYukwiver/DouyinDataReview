import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { Search, type LucideIcon } from "lucide-react-native";
import { ws } from "./motion";
import { SmallButton, kit } from "./CreatorKit";
import { workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";
import type { ExploreConnection } from "../../services/explorer";
import { withPlatform, workspaceRequest, type LoginPlatform } from "../../services/contentWorkspace";

/** Only display a response for the connection and filters that requested it. */
export function useWorkspaceRead<T>(connection: ExploreConnection | null, path: string | null, revision = 0) {
  const [result, setResult] = useState<{ key: string; value?: T; error?: string }>();
  const key = JSON.stringify([connection?.baseUrl, connection?.token, path]);
  useEffect(() => {
    if (!connection || !path) return;
    const controller = new AbortController();
    workspaceRequest<T>(connection, path, { signal: controller.signal }).then(
      value => { if (!controller.signal.aborted) setResult({ key, value }); },
      error => { if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : "读取失败。" }); },
    );
    return () => controller.abort();
  }, [key, revision]);
  return result?.key === key ? result : undefined;
}

export function SearchField({ label, placeholder, value, onChange, onSubmit }: {
  label: string; placeholder?: string; value: string; onChange: (text: string) => void; onSubmit?: () => void;
}) {
  return <TextInput accessibilityLabel={label} placeholder={placeholder ?? label} placeholderTextColor={color.textMuted}
    style={contentStyles.input} value={value} onChangeText={onChange} onSubmitEditing={onSubmit} />;
}

export function GallerySearch({ label, placeholder, value, onChange }: {
  label: string; placeholder: string; value: string; onChange: (text: string) => void;
}) {
  const narrow = useWindowDimensions().width < 720;
  return <View {...ws("c-search")} style={[contentStyles.searchBox, narrow && { width: 180 }]}><Search size={14} color={color.textMuted} />
    <TextInput accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={color.textMuted}
      style={contentStyles.searchInput} value={value} onChangeText={onChange} />
  </View>;
}

export function GalleryTabs<T extends string>({ options, value, onChange }: {
  options: { value: T; label: string; icon: LucideIcon }[]; value: T; onChange: (value: T) => void;
}) {
  const narrow = useWindowDimensions().width < 720;
  return <View {...ws("w-libtabs")} accessibilityRole="tablist" style={[contentStyles.galleryTabs, narrow && { gap: 2 }]}>
    {options.map(({ value: id, label, icon: Icon }) => {
      const selected = id === value;
      return <Pressable key={id} {...ws("c-filter", selected && "on")} accessibilityRole="tab"
        accessibilityState={{ selected }} onPress={() => onChange(id)} style={[contentStyles.galleryTab, narrow && { paddingHorizontal: 5 }, selected && { backgroundColor: color.cyanSoft }]}>
        <Icon size={15} color={selected ? color.text : color.textMuted} /><Text numberOfLines={1} style={selected ? kit.strong : kit.muted}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

export function ConnectLibrary({ onConnect }: { onConnect: () => void }) {
  return <View style={contentStyles.page}><Text style={kit.subhead}>连接本机采集器</Text>
    <Text style={kit.body}>连接后即可查看这台电脑保存的账号、内容和专题。</Text>
    <View style={kit.row}><SmallButton label="账号与采集" onPress={onConnect} /></View></View>;
}

/** 内容页没登录时：登录都在「账号与采集」，这里只给个去那边的按钮 */
export function LoginGate({ platform, onLogin }: { platform: LoginPlatform; onLogin: () => void }) {
  return <View style={contentStyles.gate}><Text style={kit.subhead}>{withPlatform("还没登录", platform)}</Text>
    <Text style={kit.body}>各平台的登录都在「账号与采集」，登录后再回到这里。</Text>
    <SmallButton label={withPlatform("去登录", platform)} onPress={onLogin} /></View>;
}

export const contentStyles = StyleSheet.create({
  gate: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 28 },
  searchBox: { width: 240, maxWidth: "100%", flexShrink: 1, height: 38, flexDirection: "row", alignItems: "center", gap: 7, paddingLeft: 11, borderWidth: 1, borderColor: color.border, borderRadius: radius.medium, backgroundColor: color.surface },
  searchInput: { flex: 1, minWidth: 0, height: 36, color: color.text, fontSize: 12, paddingRight: 11 },
  galleryTabs: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  galleryTab: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, height: 32, borderRadius: radius.small },
  galleryPage: { width: "100%", paddingHorizontal: 24, paddingTop: 12, paddingBottom: 84, gap: 16 },
  page: { padding: 20, paddingBottom: 84, gap: 16, maxWidth: 1100, width: "100%", alignSelf: "center" },
  input: { flexGrow: 1, minWidth: 120, paddingHorizontal: 12, paddingVertical: 10, color: color.text, fontFamily: font.body, fontSize: 14,
    backgroundColor: color.surfaceRaised, borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.small },
  entry: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.border },
  title: { color: color.text, fontFamily: font.body, fontWeight: "600", fontSize: 15, lineHeight: 23 },
  label: { fontFamily: font.body, fontSize: 12, color: color.textSecondary, fontWeight: "600" },
  switcher: { paddingHorizontal: 16, paddingVertical: 8, gap: 10, flexDirection: "row", alignItems: "center", flexWrap: "wrap",
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.borderSoft },
});
