import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { PersonalRecordType } from "../../domain/personalRecords";
import type { ExploreConnection } from "../../services/explorer";
import { workspaceRequest } from "../../services/contentWorkspace";
import { ws } from "./motion";
import { workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";

/** 筛选值，带冒号，不会撞上文件夹 id */
export const REMOVED = ":removed";
export type CheckedType = Exclude<PersonalRecordType, "watch_history">;
export interface RecordChecksState {
  running: boolean;
  type: CheckedType | null;
  message: string;
  lists: Record<CheckedType, { total: number; done: number; unknown: number }>;
  removed: Record<string, "deleted" | "hidden">;
}
export const REMOVED_LABEL = { deleted: "已删除", hidden: "已不可见" };
const NONE: RecordChecksState["removed"] = {};
const SECONDS_EACH = 2.5;

export function useRecordChecks(connection: ExploreConnection | null | undefined, accountId: string | null | undefined) {
  const [value, setValue] = useState<RecordChecksState | null>(null);
  const [error, setError] = useState("");
  const baseUrl = connection?.baseUrl, token = connection?.token;
  const path = `/v1/record-checks${accountId ? `?account=${encodeURIComponent(accountId)}` : ""}`;
  const running = value?.running ?? false;
  useEffect(() => { setValue(null); setError(""); }, [baseUrl, token, path]);
  useEffect(() => {
    if (Platform.OS !== "web" || !baseUrl || !token) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      // 老采集器没有这个接口：value 留空，入口就不出现
      try {
        const next = await workspaceRequest<RecordChecksState>({ baseUrl, token }, path, { signal: controller.signal });
        if (!controller.signal.aborted) setValue(next);
      } catch { /* 下一轮再读 */ }
      if (running && !controller.signal.aborted) timer = setTimeout(poll, 2_000);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [baseUrl, token, path, running]);
  const act = useCallback(async (action: "start" | "recheck" | "pause", type: CheckedType) => {
    if (!baseUrl || !token) return;
    setError("");
    try { setValue(await workspaceRequest<RecordChecksState>({ baseUrl, token }, path, { body: { action, type } })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "操作没成功，请重试。"); }
  }, [baseUrl, token, path]);
  // 轮询每次都是新对象，内容没变就给同一份，免得整页卡片跟着重算
  const key = JSON.stringify(value?.removed ?? NONE);
  const removed = useMemo<RecordChecksState["removed"]>(() => JSON.parse(key), [key]);
  return { value, removed, error, act };
}

const duration = (count: number) => {
  const minutes = Math.ceil(count * SECONDS_EACH / 60);
  return minutes < 60 ? `${minutes} 分钟` : `${(minutes / 60).toFixed(1)} 小时`;
};

export function RecordChecksDialog({ checks, type, label, removedCount, onShow, onClose }: {
  checks: ReturnType<typeof useRecordChecks>; type: CheckedType; label: string; removedCount: number; onShow: () => void; onClose: () => void;
}) {
  const { value, error, act } = checks;
  if (!value) return null;
  const { total, done, unknown } = value.lists[type];
  const left = total - done;
  const here = value.running && value.type === type;
  const elsewhere = value.running && !here;
  const problem = error || (value.type === type || !value.type ? value.message : "");
  const button = (text: string, onPress: () => void, solid = false) => <Pressable {...ws(solid ? "btn-solid" : "btn")} accessibilityRole="button" onPress={onPress}
    style={({ pressed }) => [styles.button, solid && styles.solid, pressed && { opacity: 0.74 }]}><Text style={[styles.buttonText, solid && styles.solidText]}>{text}</Text></Pressable>;
  return <Modal animationType="fade" onRequestClose={onClose} transparent visible>
    <View style={styles.backdrop}>
      <View {...ws("w-dialog")} accessibilityViewIsModal style={styles.dialog} testID="record-checks-dialog">
        <Text accessibilityRole="header" style={styles.title}>检查{label}里失效的作品</Text>
        <Text style={styles.text}>逐条问抖音作品还在不在，只标出抖音明确说已删除或不可见的，不会动你抖音上的{label}。为了不触发限流，大约两三秒一条；你在刷视频或读取记录时会先让路。</Text>
        <View style={styles.track}><View style={[styles.fill, { width: `${total ? done / total * 100 : 0}%` }]} /></View>
        <Text accessibilityLiveRegion="polite" style={styles.strong}>
          已查 {done.toLocaleString("zh-CN")} / {total.toLocaleString("zh-CN")}，失效 {removedCount.toLocaleString("zh-CN")} 个{left ? `，剩下约 ${duration(left)}` : ""}
        </Text>
        {unknown ? <Text style={styles.text}>有 {unknown} 个抖音没说明状态，没有标成失效。</Text> : null}
        {elsewhere ? <Text style={styles.text}>正在检查另一栏，等它查完或先暂停，再查这一栏。</Text> : null}
        {problem ? <Text accessibilityRole="alert" style={styles.error}>{problem}</Text> : null}
        {here ? <Text style={styles.text}>关掉这个窗口也会接着查；退出应用会停下，下次点「继续检查」从这里接着来。</Text> : null}
        <View style={styles.actions}>
          {button("关闭", onClose)}
          {removedCount ? button("看失效的", onShow) : null}
          {value.running ? button("暂停", () => void act("pause", type), true)
            : left ? button(done ? "继续检查" : "开始检查", () => void act("start", type), true)
            : total ? button("重新检查", () => void act("recheck", type), true) : null}
        </View>
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, backgroundColor: color.scrim },
  dialog: { width: "100%", maxWidth: 460, gap: 12, padding: 22, borderRadius: radius.medium, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  title: { color: color.text, fontFamily: font.body, fontSize: 17, fontWeight: "700" },
  text: { color: color.textSecondary, fontFamily: font.body, fontSize: 13, lineHeight: 20 },
  strong: { color: color.text, fontFamily: font.body, fontSize: 13, fontWeight: "600" },
  error: { color: color.danger, fontFamily: font.body, fontSize: 13, lineHeight: 20 },
  track: { height: 6, overflow: "hidden", borderRadius: 3, backgroundColor: color.surfaceMuted },
  fill: { height: 6, borderRadius: 3, backgroundColor: color.cyan },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 4 },
  button: { minHeight: 36, justifyContent: "center", paddingHorizontal: 14, borderRadius: radius.small, borderWidth: 1, borderColor: color.border },
  buttonText: { color: color.textSecondary, fontSize: 13, fontWeight: "600" },
  solid: { backgroundColor: color.cyan, borderColor: color.cyan },
  solidText: { color: color.buttonText },
});
