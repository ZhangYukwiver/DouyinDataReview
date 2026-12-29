import React, { useCallback, useEffect, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { ExploreConnection } from "../../services/explorer";
import { workspaceRequest } from "../../services/contentWorkspace";
import { isDesktopApp, openDesktopVideoDownloadDirectory } from "../../desktopRuntime";
import { ws } from "./motion";
import { workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";

/** 筛选值，带冒号，不会撞上文件夹 id */
export const BACKED_UP = ":backed-up";
export interface OriginalBackupState {
  running: boolean;
  paused: boolean;
  message: string;
  current: { id: string; bytes: number; totalBytes: number | null } | null;
  queue: string[];
  /** 没存成的作品和原因；settled 是作品自己的问题（已下架、是图文），重试也没用 */
  failed: Record<string, { reason: string; settled: boolean }>;
  /** 本机现在真有原片的作品和文件大小 */
  files: Record<string, number>;
  directory: string;
  freeBytes: number | null;
  minFreeBytes: number;
}
type Action = "add" | "remove" | "pause" | "resume" | "retry" | "cancel";
const NONE: OriginalBackupState["files"] = {};
const BATCH_SIZE = 50_000;

export function useOriginalBackup(connection: ExploreConnection | null | undefined, accountId: string | null | undefined) {
  const [value, setValue] = useState<OriginalBackupState | null>(null);
  const [error, setError] = useState("");
  const baseUrl = connection?.baseUrl, token = connection?.token;
  const path = `/v1/original-backups?account=${encodeURIComponent(accountId ?? "")}`;
  const running = value?.running ?? false;
  useEffect(() => { setValue(null); setError(""); }, [baseUrl, token, path]);
  useEffect(() => {
    if (Platform.OS !== "web" || !baseUrl || !token) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (refresh: boolean) => {
      // 老采集器没有这个接口：value 留空，入口就不出现
      try {
        const next = await workspaceRequest<OriginalBackupState>({ baseUrl, token }, refresh ? path : path + "&poll=1", { signal: controller.signal });
        if (!controller.signal.aborted) setValue(next);
      } catch { /* 下一轮再读 */ }
    };
    const poll = async (refresh = false) => {
      await read(refresh);
      if (running && !controller.signal.aborted) timer = setTimeout(poll, 2_000);
    };
    void poll(true);
    // 在访达、资源管理器里删了或挪了文件，切回来标记就跟着变
    const onFocus = () => void read(true);
    window.addEventListener("focus", onFocus);
    return () => { controller.abort(); clearTimeout(timer); window.removeEventListener("focus", onFocus); };
  }, [baseUrl, token, path, running]);
  const act = useCallback(async (action: Action, ids?: string[]) => {
    if (!baseUrl || !token) return false;
    setError("");
    try {
      // 整个收藏夹可以一次选择，按接口的单次上限分批提交。
      for (let i = 0; i < (ids?.length ?? 1); i += BATCH_SIZE) {
        const body = { action, ids: ids?.slice(i, i + BATCH_SIZE) };
        setValue(await workspaceRequest<OriginalBackupState>({ baseUrl, token }, path, { body }));
      }
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作没成功，请重试。");
      return false;
    }
  }, [baseUrl, token, path]);
  return { value, files: value?.files ?? NONE, error, act };
}

export function formatBytes(bytes: number) {
  const megabytes = bytes / 1024 ** 2;
  const [value, unit] = megabytes < 1024 ? [megabytes, "MB"] : [megabytes / 1024, "GB"];
  return `${value < 100 ? Number(value.toFixed(1)) : Math.round(value)} ${unit}`;
}

export function OriginalBackupDialog({ backup, targets, scope, onStarted, onClose }: {
  backup: ReturnType<typeof useOriginalBackup>;
  /** 眼前这份列表（或勾选的、右键的那条）里的视频编号 */
  targets: string[];
  scope: string;
  onStarted: () => void;
  onClose: () => void;
}) {
  const { value, files, error, act } = backup;
  const [removal, setRemoval] = useState<{ ids: string[]; bytes: number } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!value) return null;
  const sizes = Object.values(files);
  const total = sizes.reduce((sum, bytes) => sum + bytes, 0);
  const saved = targets.filter((id) => id in files);
  const savedBytes = saved.reduce((sum, id) => sum + files[id]!, 0);
  const queued = new Set(value.queue);
  const missing = targets.filter((id) => !(id in files) && !queued.has(id) && !value.failed[id]?.settled);
  // 排着队的和还没加进来的都要占地方
  const unsaved = missing.length + targets.filter((id) => queued.has(id)).length;
  const count = (number: number) => number.toLocaleString("zh-CN");
  const reasons = new Map<string, number>();
  for (const { reason } of Object.values(value.failed)) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const problem = error || value.message;
  const { current } = value;
  const run = async (action: Action, ids?: string[]) => {
    setBusy(true);
    const done = await act(action, ids);
    setBusy(false);
    return done;
  };
  const button = (text: string, onPress: () => void, tone: "plain" | "solid" | "danger" = "plain") => <Pressable {...ws(tone === "solid" ? "btn-solid" : "btn")} accessibilityRole="button"
    accessibilityState={{ disabled: busy }} disabled={busy} onPress={onPress}
    style={({ pressed }) => [styles.button, tone === "solid" && styles.solid, tone === "danger" && styles.danger, (pressed || busy) && { opacity: 0.6 }]}>
    <Text style={[styles.buttonText, tone === "solid" && styles.solidText, tone === "danger" && styles.dangerText]}>{text}</Text></Pressable>;
  return <Modal animationType="fade" onRequestClose={onClose} transparent visible>
    <View style={styles.backdrop}>
      <View {...ws("w-dialog")} accessibilityViewIsModal style={styles.dialog} testID="original-backup-dialog">
        {removal ? <>
          <Text accessibilityRole="header" style={styles.title}>删除 {count(removal.ids.length)} 个原片备份？</Text>
          <Text style={styles.text}>会从本机删掉这些视频文件，腾出 {formatBytes(removal.bytes)}。已经下架或设成私密的作品，删了就找不回来了。记录和抖音上的喜欢、收藏不受影响。</Text>
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
          <View style={styles.actions}>
            {button("不删", () => setRemoval(null))}
            {button("删除备份", () => void run("remove", removal.ids).then((done) => { if (done) setRemoval(null); }), "danger")}
          </View>
        </> : <>
          <Text accessibilityRole="header" style={styles.title}>原片备份</Text>
          <Text style={styles.text}>把视频文件存到本机，标着「已备份」的断网也能播，作品下架或设成私密后也还在。目前只能备份视频，图文不行。</Text>
          <Text accessibilityLiveRegion="polite" style={styles.strong}>
            已备份 {count(sizes.length)} 个，占 {formatBytes(total)}{value.freeBytes === null ? "" : `，磁盘还剩 ${formatBytes(value.freeBytes)}`}
          </Text>
          <Text selectable style={styles.path}>{value.directory}</Text>
          {value.running ? <>
            <View style={styles.track}><View style={[styles.fill, { width: `${current?.totalBytes ? Math.min(100, current.bytes / current.totalBytes * 100) : 0}%` }]} /></View>
            <Text style={styles.text}>正在备份，还剩 {count(queued.size)} 个{current?.bytes ? `；这一个 ${formatBytes(current.bytes)}${current.totalBytes ? ` / ${formatBytes(current.totalBytes)}` : ""}` : ""}。关掉窗口也会接着存，重开应用会自动继续；你在刷视频或读取记录时先让路。</Text>
          </> : queued.size ? <Text style={styles.text}>已停下，还有 {count(queued.size)} 个没备份。</Text> : null}
          {problem ? <Text accessibilityRole="alert" style={styles.error}>{problem}</Text> : null}
          {reasons.size ? <Text style={styles.text}>有 {count(Object.keys(value.failed).length)} 个没存成：{[...reasons].map(([reason, times]) => `${reason.replace(/。$/u, "")}（${count(times)} 个）`).join("；")}。</Text> : null}
          {targets.length ? <View style={styles.scope}>
            <Text style={styles.strong}>{scope}：{count(targets.length)} 个视频，已备份 {count(saved.length)} 个</Text>
            {unsaved ? <Text style={styles.text}>
              {sizes.length ? `按已备份的平均大小算，没备份的大约要 ${formatBytes(total / sizes.length * unsaved)}。` : ""}磁盘剩不到 {formatBytes(value.minFreeBytes)} 会自动停下。
            </Text> : null}
          </View> : null}
          <View style={styles.actions}>
            {button("关闭", onClose)}
            {isDesktopApp() ? button("打开下载位置", openDesktopVideoDownloadDirectory) : null}
            {saved.length ? button(`删除这 ${count(saved.length)} 个备份`, () => setRemoval({ ids: saved, bytes: savedBytes })) : null}
            {!value.running && Object.values(value.failed).some(({ settled }) => !settled) ? button("重试没存成的", () => void run("retry")) : null}
            {queued.size ? button("取消剩下的", () => void run("cancel")) : null}
            {value.running ? button("暂停", () => void run("pause")) : queued.size ? button("继续", () => void run("resume"), "solid") : null}
            {missing.length ? button(queued.size ? `再加 ${count(missing.length)} 个` : missing.length === targets.length ? `备份这 ${count(missing.length)} 个` : `备份剩下 ${count(missing.length)} 个`, () => void run("add", missing).then((done) => { if (done) onStarted(); }), queued.size ? "plain" : "solid") : null}
          </View>
        </>}
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, backgroundColor: color.scrim },
  dialog: { width: "100%", maxWidth: 520, gap: 12, padding: 22, borderRadius: radius.medium, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  title: { color: color.text, fontFamily: font.body, fontSize: 17, fontWeight: "700" },
  text: { color: color.textSecondary, fontFamily: font.body, fontSize: 13, lineHeight: 20 },
  strong: { color: color.text, fontFamily: font.body, fontSize: 13, fontWeight: "600" },
  path: { color: color.textMuted, fontFamily: font.body, fontSize: 12, lineHeight: 18, marginTop: -6 },
  error: { color: color.danger, fontFamily: font.body, fontSize: 13, lineHeight: 20 },
  scope: { gap: 4, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.border },
  track: { height: 6, overflow: "hidden", borderRadius: 3, backgroundColor: color.surfaceMuted },
  fill: { height: 6, borderRadius: 3, backgroundColor: color.cyan },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 4 },
  button: { minHeight: 36, justifyContent: "center", paddingHorizontal: 14, borderRadius: radius.small, borderWidth: 1, borderColor: color.border },
  buttonText: { color: color.textSecondary, fontSize: 13, fontWeight: "600" },
  solid: { backgroundColor: color.cyan, borderColor: color.cyan },
  solidText: { color: color.buttonText },
  danger: { borderColor: color.danger },
  dangerText: { color: color.danger },
});
