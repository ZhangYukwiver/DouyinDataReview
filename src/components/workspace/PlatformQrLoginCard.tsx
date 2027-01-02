import React, { useCallback, useEffect, useRef, useState } from "react";
import { FeedbackLink } from "./Feedback";
import { FeedbackTrace } from "../../services/feedbackTrace";
import { failureCode } from "../../services/feedback";
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { CircleCheck, ExternalLink, LockKeyhole, QrCode, X } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import type { BilibiliJob } from "../../services/bilibili";
import type { KuaishouLoginJob } from "../../services/kuaishou";
import type { HeyboxJob } from "../../services/heybox";
import { workspacePacks } from "../../platforms/workspacePacks";
import type { CollectPlatform } from "../../services/platformCollect";
import { BrowserConnectionPanel, type BrowserConnectionPanelProps } from "./BrowserConnectionPanel";
import { SmallButton } from "./CreatorKit";
import { ease } from "./motion";
import { alpha, solidSurface, workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";

const pointer = Platform.OS === "web" ? ({ cursor: "pointer" } as object) : null;
const noOutline = Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null;
type PressState = { pressed: boolean; hovered?: boolean };
const hovered = (state: unknown) => Boolean((state as PressState).hovered);

const PLATFORM_COPY: Record<CollectPlatform, {
  title: string;
  appName: string;
  idleDetail: string;
  scanDetail: string;
  qrLabel: string;
}> = {
  bilibili: {
    title: "扫码登录 B 站",
    appName: "哔哩哔哩 App",
    idleDetail: "用哔哩哔哩 App 扫一扫，同步收藏夹、观看历史并浏览推荐与私信。",
    scanDetail: "打开哔哩哔哩 App，点扫一扫并在手机上确认。",
    qrLabel: "B 站登录二维码",
  },
  kuaishou: {
    title: "扫码登录快手",
    appName: "快手 App",
    idleDetail: "用快手 App 扫一扫，拿完 Cookie 即关闭后台浏览器，后续纯直连。",
    scanDetail: "打开快手 App，点左上角扫一扫并在手机上确认。",
    qrLabel: "快手登录二维码",
  },
  heybox: {
    title: "扫码登录小黑盒",
    appName: "小黑盒 App",
    idleDetail: "用小黑盒 App 扫一扫，登录后接着读取浏览历史和收藏。",
    scanDetail: "打开小黑盒 App 扫码，并在手机上确认。",
    qrLabel: "小黑盒登录二维码",
  },
};

type UnifiedQrJob = {
  id: string;
  state: BilibiliJob["state"];
  qr: string | null;
  qrHint: string;
  interactive: boolean;
  message: string;
  error: string | null;
};

function normalizeBiliJob(job: BilibiliJob | null | undefined): UnifiedQrJob | null {
  if (!job || job.type !== "login") return null;
  return {
    id: job.id,
    state: job.state,
    qr: job.qr ?? null,
    qrHint: job.qrHint ?? "",
    interactive: Boolean(job.interactive),
    message: job.message ?? "",
    error: job.error ?? null,
  };
}

function normalizeKsJob(job: KuaishouLoginJob | null | undefined): UnifiedQrJob | null {
  if (!job) return null;
  return {
    id: job.id,
    state: job.state,
    qr: job.qr ?? null,
    qrHint: job.qrHint ?? "",
    interactive: Boolean(job.interactive),
    message: job.message ?? "",
    error: job.error ?? null,
  };
}

// 登录核验通过后交给采集面板跟踪同一个任务，首次读取可能已经结束。
function normalizeHeyboxJob(job: HeyboxJob | null | undefined, qrDataUrl: (text: string) => string): UnifiedQrJob | null {
  if (!job || job.type !== "login") return null;
  return {
    id: job.id,
    state: job.verified ? "done" : job.state === "syncing" ? "login" : job.state,
    qr: job.qr ? qrDataUrl(job.qr) : null,
    qrHint: "",
    interactive: false,
    message: job.message ?? "",
    error: job.error ?? null,
  };
}

const isJobActive = (job: UnifiedQrJob | null) => Boolean(job && (job.state === "starting" || job.state === "login"));

export interface PlatformQrLoginPanelProps {
  platform: CollectPlatform;
  lists: readonly string[];
  connection: ExploreConnection;
  accountId: string;
  loggedIn?: boolean;
  accountName?: string | null;
  onClose: () => void;
  onSuccess?: (jobId?: string) => void | Promise<void>;
}

/**
 * B 站 / 快手 / 小黑盒的扫码登录浮窗：视觉、尺寸、交互与抖音的扫码弹窗一致，打开就出码。
 * B 站和快手由后台无头浏览器把实时二维码透传到应用内，保留「在窗口里登录」兜底与快手 Cookie 导入；小黑盒直接走接口。
 */
export function PlatformQrLoginPanel({
  platform,
  lists,
  connection,
  accountId,
  loggedIn = false,
  accountName = null,
  onClose,
  onSuccess,
}: PlatformQrLoginPanelProps) {
  const copy = PLATFORM_COPY[platform];
  const [job, setJob] = useState<UnifiedQrJob | null>(null);
  const [remoteLoggedIn, setRemoteLoggedIn] = useState(loggedIn);
  const [remoteName, setRemoteName] = useState<string | null>(accountName);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loginTrace = useRef<FeedbackTrace | undefined>(undefined);
  const failure = useRef<string | null>(null);
  const [done, setDone] = useState(false);

  // 快手可选的 Cookie 导入折叠区
  const [cookieOpen, setCookieOpen] = useState(false);
  const [cookieInput, setCookieInput] = useState("");
  const [cookieVerify, setCookieVerify] = useState(true);
  const [importingCookie, setImportingCookie] = useState(false);

  const mountedRef = useRef(true);
  const notifiedSuccessRef = useRef(false);
  const autoStartedRef = useRef(false);
  // 采集器会留着上一次登录的任务（状态是「完成」）：只认这次打开后在跑的，不然一打开就当成登录成功关掉了
  const ownJobRef = useRef<string | null>(null);
  const activeJobRef = useRef<UnifiedQrJob | null>(null);
  activeJobRef.current = job;

  useEffect(() => {
    mountedRef.current = true;
    notifiedSuccessRef.current = false;
    autoStartedRef.current = false;
    ownJobRef.current = null;
    return () => { mountedRef.current = false; };
  }, [platform, accountId, connection.baseUrl, connection.token]);

  const notifySuccessOnce = useCallback((jobId?: string) => {
    if (notifiedSuccessRef.current) return;
    notifiedSuccessRef.current = true;
    setDone(true);
    void onSuccess?.(jobId);
  }, [onSuccess]);

  const pollOnce = useCallback(async () => {
    const pollingId = ownJobRef.current;
    let nextJob: UnifiedQrJob | null;
    let isNowLoggedIn: boolean;
    let name: string | null = null;
    if (platform === "bilibili") {
      const { api } = await workspacePacks.bilibili();
      const status = await api.getBilibiliStatus(connection, accountId);
      nextJob = normalizeBiliJob(status.job);
      isNowLoggedIn = status.account?.isLogin === true;
      name = status.account?.uname ?? null;
    } else if (platform === "kuaishou") {
      const { api } = await workspacePacks.kuaishou();
      const status = await api.getKuaishouStatus(connection, accountId);
      nextJob = normalizeKsJob(status.job);
      isNowLoggedIn = status.loggedIn === true;
      name = status.nickname ?? status.uid ?? null;
    } else {
      const { api } = await workspacePacks.heybox();
      nextJob = normalizeHeyboxJob((await api.getHeyboxJob(connection)).job, api.qrDataUrl);
      isNowLoggedIn = nextJob?.state === "done" || loggedIn;
      name = accountName;
    }
    if (!mountedRef.current || pollingId !== ownJobRef.current) return null;
    setRemoteLoggedIn(isNowLoggedIn);
    setRemoteName(name);
    if (!ownJobRef.current && nextJob && isJobActive(nextJob)) ownJobRef.current = nextJob.id;
    if (!ownJobRef.current) return null;
    if (nextJob?.id !== ownJobRef.current) {
      setError("登录任务已结束或被替换，请重新扫码。");
      setJob(null);
      return null;
    }
    setJob(nextJob);
    if (nextJob.state === "done" && isNowLoggedIn) notifySuccessOnce(platform === "heybox" ? nextJob.id : undefined);
    else if (nextJob?.state === "failed" && nextJob.message) setError(nextJob.message);
    return nextJob;
  }, [accountId, accountName, connection, loggedIn, notifySuccessOnce, platform]);

  const startLogin = useCallback(async ({ interactive = false, replace = false } = {}) => {
    loginTrace.current = new FeedbackTrace("qr").set({ login: "qr" });
    failure.current = null;
    setStarting(true);
    setError(null);
    setDone(false);
    notifiedSuccessRef.current = false;
    try {
      if (platform === "bilibili") {
        const { api } = await workspacePacks.bilibili();
        const res = await api.startBilibiliLogin(connection, accountId, { interactive, replace });
        if (!mountedRef.current) {
          if (!interactive) await api.cancelBilibiliJob(connection, accountId, res.job.id);
          return;
        }
        ownJobRef.current = res.job.id;
        setJob(normalizeBiliJob(res.job));
      } else if (platform === "heybox") {
        const { api } = await workspacePacks.heybox();
        if (replace && ownJobRef.current) await api.postHeybox(connection, "cancel", { jobId: ownJobRef.current, loginOnly: true });
        const res = await api.postHeybox(connection, "login", { lists, full: false });
        if (!res.job?.id) throw new Error("没有取得小黑盒登录任务，请重试。");
        if (!mountedRef.current) {
          await api.postHeybox(connection, "cancel", { jobId: res.job.id, loginOnly: true });
          return;
        }
        ownJobRef.current = res.job.id;
        setJob(normalizeHeyboxJob(res.job, api.qrDataUrl));
      } else {
        const { api } = await workspacePacks.kuaishou();
        const res = await api.startKuaishouLogin(connection, accountId, {
          interactive,
          replace,
          fresh: remoteLoggedIn || replace,
        });
        if (!mountedRef.current) {
          if (!interactive) await api.cancelKuaishouLogin(connection, accountId, res.job.id);
          return;
        }
        ownJobRef.current = res.job.id;
        setJob(normalizeKsJob(res.job));
      }
    } catch (reason) {
      if (!mountedRef.current) return;
      failure.current = failureCode(reason);
      setError(reason instanceof Error ? reason.message : "启动登录失败，请重试。");
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  }, [accountId, connection, platform, lists, remoteLoggedIn]);

  const cancelLogin = useCallback(async () => {
    const current = activeJobRef.current;
    if (!current) return;
    try {
      if (platform === "bilibili") {
        const { api } = await workspacePacks.bilibili();
        await api.cancelBilibiliJob(connection, accountId, current?.id);
      } else if (platform === "heybox") {
        const { api } = await workspacePacks.heybox();
        const result = await api.postHeybox(connection, "cancel", { jobId: current.id, loginOnly: true });
        if (!result.ok) return;
      } else {
        const { api } = await workspacePacks.kuaishou();
        await api.cancelKuaishouLogin(connection, accountId, current?.id);
      }
    } catch {
      // 取消时忽略瞬时错误
    }
    if (!mountedRef.current) return;
    ownJobRef.current = null;
    setJob(null);
    setError(null);
  }, [accountId, connection, platform]);

  // 打开就出码；后台已经有登录在跑就接着那一轮
  useEffect(() => {
    if (autoStartedRef.current) return;
    let cancelled = false;
    void pollOnce().catch(() => null).then((current) => {
      if (cancelled || !mountedRef.current || autoStartedRef.current) return;
      autoStartedRef.current = true;
      if (!isJobActive(current) && !notifiedSuccessRef.current) void startLogin();
    });
    return () => { cancelled = true; };
  }, [pollOnce, startLogin]);

  // 登录进行中时每 900ms 拉取一次最新二维码与扫码状态
  const active = isJobActive(job) || starting;
  useEffect(() => {
    if (!isJobActive(job)) return undefined;
    const timer = setInterval(() => {
      void pollOnce().catch(() => undefined);
    }, 900);
    return () => clearInterval(timer);
  }, [job?.id, job?.state, pollOnce]);

  const handleClose = () => {
    const current = activeJobRef.current;
    if (isJobActive(current) && !current?.interactive) {
      void cancelLogin();
    }
    onClose();
  };

  const handleImportCookie = async () => {
    if (!cookieInput.trim() || importingCookie) return;
    loginTrace.current = new FeedbackTrace("credentials").set({ login: "cookie" });
    failure.current = null;
    setImportingCookie(true);
    setError(null);
    try {
      if (isJobActive(activeJobRef.current)) {
        await cancelLogin();
      }
      const { api } = await workspacePacks.kuaishou();
      const account = await api.importKuaishouSession(connection, accountId, cookieInput.trim(), cookieVerify);
      if (!mountedRef.current) return;
      setCookieInput("");
      setCookieOpen(false);
      setRemoteLoggedIn(true);
      setRemoteName(account.nickname ?? account.uid ?? null);
      notifySuccessOnce();
    } catch (reason) {
      if (!mountedRef.current) return;
      failure.current = failureCode(reason);
      setError(reason instanceof Error ? reason.message : "Cookie 导入失败，请检查格式后重试。");
    } finally {
      if (mountedRef.current) setImportingCookie(false);
    }
  };

  const detailText = done
    ? `已登录${remoteName ? `「${remoteName}」` : ""}，本地凭据已更新。`
    : active
      ? job?.interactive
        ? "已在浏览器窗口中打开登录页，完成登录后这里会自动更新。"
        : job?.qr
          ? job.qrHint || job.message || copy.scanDetail
          : job?.message || "正在后台加载登录页并获取二维码，请稍等…"
      : remoteLoggedIn
        ? `已登录${remoteName ? `「${remoteName}」` : ""}。凭据失效或要换号时，再扫一次就行。`
        : copy.idleDetail;

  const boxLabel = done
    ? "登录成功"
    : starting
      ? "正在启动…"
      : remoteLoggedIn
        ? "点击重新扫码登录"
        : "点击显示二维码";

  const cardBody = (
    <View style={[styles.card, styles.modalCard]} testID={`${platform}-qr-login-card`}>
        <Pressable
          accessibilityLabel="关闭登录窗口"
          accessibilityRole="button"
          onPress={handleClose}
          style={(state) => [styles.closeBtn, hovered(state) && styles.closeBtnHover, pointer, ease("background-color", 140)]}
          testID={`${platform}-qr-close`}
        >
          <X color={color.textMuted} size={16} strokeWidth={1.75} />
        </Pressable>

      <View style={styles.head}>
        <Text style={[styles.title, styles.titleModal]}>{copy.title}</Text>
        <Text numberOfLines={3} style={styles.meta} accessibilityLiveRegion="polite">{detailText}</Text>
      </View>

      <View style={styles.qrPad}>
        <Pressable
          accessibilityLabel={active && job?.qr ? copy.qrLabel : boxLabel}
          accessibilityRole={active && job?.qr ? "image" : "button"}
          disabled={active}
          onPress={() => void startLogin({ interactive: false, replace: true })}
          style={(state) => [
            styles.qrBox,
            !active && hovered(state) && styles.qrBoxHover,
            !active && pointer,
            ease("border-color", 140),
          ]}
          testID={`${platform}-qr-box`}
        >
          {active && job?.interactive ? (
            <View style={styles.qrStateCenter}>
              <ExternalLink color={color.accentAction} size={24} strokeWidth={1.75} />
              <Text style={styles.qrStateTitle}>请在打开的窗口登录</Text>
              <ActivityIndicator color={color.textMuted} size="small" />
            </View>
          ) : active && job?.qr ? (
            <Image
              accessibilityLabel={copy.qrLabel}
              resizeMode="contain"
              source={{ uri: job.qr }}
              style={styles.qrImage}
              testID={`${platform}-login-qrcode`}
            />
          ) : active ? (
            <View style={styles.qrStateCenter}>
              <ActivityIndicator color={color.textMuted} size="small" />
              <Text style={styles.qrStateHint}>{job?.state === "login" ? job.message : "正在获取二维码…"}</Text>
            </View>
          ) : (
            <View style={styles.qrMask}>
              {done
                ? <CircleCheck color={color.green} size={28} strokeWidth={1.75} />
                : <QrCode color={color.text} size={26} strokeWidth={1.75} />}
              <Text style={styles.qrMaskText}>{boxLabel}</Text>
            </View>
          )}
        </Pressable>
      </View>

      {error ? (
        <Text accessibilityLiveRegion="polite" style={styles.errorText} testID={`${platform}-qr-error`}>
          {error}
        </Text>
      ) : null}

      {error && <FeedbackLink operation="login" platform={platform} trace={loginTrace.current} code={failure.current ?? job?.error} cause={error} />}
      <View style={styles.linksRow}>
        {active && !job?.interactive ? (
          <>
            <QrLink
              label="刷新二维码"
              onPress={() => void startLogin({ interactive: false, replace: true })}
              testID={`${platform}-qr-refresh`}
            />
            {platform === "heybox" ? null : <QrLink
              label="在窗口里登录"
              onPress={() => void startLogin({ interactive: true, replace: true })}
              testID={`${platform}-qr-open-window`}
            />}
            <QrLink
              label="取消"
              onPress={() => void cancelLogin()}
              testID={`${platform}-qr-cancel`}
            />
          </>
        ) : active && job?.interactive ? (
          <>
            <QrLink
              label="切回应用内扫码"
              onPress={() => void startLogin({ interactive: false, replace: true })}
              testID={`${platform}-qr-back-inline`}
            />
            <QrLink
              label="取消"
              onPress={() => void cancelLogin()}
              testID={`${platform}-qr-cancel`}
            />
          </>
        ) : (
          <>
            {platform === "heybox" ? null : <QrLink
              label={done ? "重新扫码" : "在窗口里登录"}
              onPress={() => void startLogin({ interactive: !done, replace: true })}
              testID={`${platform}-qr-open-window`}
            />}
          </>
        )}
        {platform === "kuaishou" ? (
          <QrLink
            label={cookieOpen ? "收起 Cookie 导入" : "改为导入 Cookie"}
            onPress={() => setCookieOpen((prev) => !prev)}
            testID="kuaishou-qr-toggle-cookie"
          />
        ) : null}
      </View>

      {platform === "kuaishou" && cookieOpen ? (
        <View style={styles.cookieBox}>
          <Text style={styles.fine}>粘贴快手 Cookie（支持同时包含主站 kuaishou.server.web_st 与创作者中心 kuaishou.web.cp.api_ph）：</Text>
          <TextInput
            accessibilityLabel="快手 Cookie 输入"
            multiline
            onChangeText={setCookieInput}
            placeholder="userId=...; kuaishou.server.web_st=...; kuaishou.web.cp.api_ph=..."
            placeholderTextColor={color.textMuted}
            style={[styles.cookieInput, noOutline]}
            value={cookieInput}
          />
          <View style={styles.cookieActions}>
            <SmallButton
              label={cookieVerify ? "导入前校验：开" : "导入前校验：关"}
              onPress={() => setCookieVerify((v) => !v)}
            />
            <SmallButton
              disabled={!cookieInput.trim() || importingCookie}
              label={importingCookie ? "正在导入…" : "确认导入"}
              onPress={() => void handleImportCookie()}
            />
          </View>
        </View>
      ) : null}

      <View style={[styles.foot, styles.modalFoot]}>
        <LockKeyhole color={color.textMuted} size={13} strokeWidth={1.75} />
        <Text numberOfLines={1} style={styles.fine}>登录凭据只存在这台电脑上，不上传</Text>
      </View>
    </View>
  );

  return (
    <Modal animationType="fade" onRequestClose={handleClose} transparent visible>
      <View style={styles.modalOverlay} testID={`${platform}-login-modal`}>{cardBody}</View>
    </Modal>
  );
}

/** 网页版登录抖音：连本机浏览器或扫码、核对账号、选读取范围，都在这个浮窗里（桌面版是采集器页上的扫码窗口） */
export function DouyinLoginModal({ onClose, onChange, ...panel }: Omit<BrowserConnectionPanelProps, "visible"> & { onClose: () => void }) {
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible>
      <View style={styles.modalOverlay} testID="douyin-login-modal">
        <ScrollView style={[styles.card, styles.douyinCard]} contentContainerStyle={styles.douyinContent}>
          <Pressable
            accessibilityLabel="关闭登录窗口"
            accessibilityRole="button"
            onPress={onClose}
            style={(state) => [styles.closeBtn, hovered(state) && styles.closeBtnHover, pointer, ease("background-color", 140)]}
            testID="douyin-qr-close"
          >
            <X color={color.textMuted} size={16} strokeWidth={1.75} />
          </Pressable>
          <BrowserConnectionPanel {...panel} onChange={async (change) => { await onChange(change); onClose(); }} visible />
        </ScrollView>
      </View>
    </Modal>
  );
}

function QrLink({ disabled, label, onPress, testID }: { disabled?: boolean; label: string; onPress: () => void; testID?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={(state) => [styles.linkBtn, !disabled && pointer, hovered(state) && styles.linkHover, disabled && styles.disabled]}
      testID={testID}
    >
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    backgroundColor: alpha(color.text, 0.16),
  },
  card: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 16,
    ...solidSurface,
    gap: 14,
  },
  modalCard: {
    width: 380,
    maxWidth: "100%",
    paddingTop: 24,
    paddingHorizontal: 24,
    boxShadow: "0 0 48px rgba(0,0,0,0.08), 0 0 12px rgba(0,0,0,0.06)",
  },
  douyinCard: { flexGrow: 0, width: 560, maxWidth: "100%", maxHeight: "100%" },
  douyinContent: { paddingHorizontal: 24, paddingVertical: 6 },
  closeBtn: {
    position: "absolute",
    top: 14,
    right: 14,
    zIndex: 1,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  closeBtnHover: { backgroundColor: color.surfaceMuted },
  head: { gap: 4 },
  title: {
    fontFamily: font.sans,
    color: color.text,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "500",
  },
  titleModal: { paddingRight: 32 },
  meta: {
    fontFamily: font.sans,
    color: color.textSecondary,
    fontSize: 13,
    lineHeight: 20,
  },
  qrPad: { alignItems: "center", paddingVertical: 6 },
  qrBox: {
    width: 200,
    height: 200,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  qrBoxHover: { borderColor: color.textMuted },
  qrImage: { width: "100%", height: "100%" },
  qrStateCenter: { alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 12 },
  qrStateTitle: { fontFamily: font.sans, color: color.text, fontSize: 13, lineHeight: 18, fontWeight: "500", textAlign: "center" },
  qrStateHint: { fontFamily: font.sans, color: color.textMuted, fontSize: 12, lineHeight: 18, textAlign: "center" },
  qrMask: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: alpha(color.surfaceMuted, 0.97),
  },
  qrMaskText: { fontFamily: font.sans, color: color.text, fontSize: 13, lineHeight: 20, fontWeight: "500" },
  linksRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    columnGap: 18,
    rowGap: 6,
  },
  linkBtn: { paddingHorizontal: 4, paddingVertical: 2, borderRadius: 6 },
  link: { fontFamily: font.sans, color: color.accentAction, fontSize: 13, lineHeight: 20 },
  linkHover: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
  errorText: { fontFamily: font.sans, color: color.danger, fontSize: 12, lineHeight: 18, textAlign: "center" },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: color.borderSoft,
  },
  modalFoot: { marginTop: 4, marginHorizontal: -24, paddingHorizontal: 24 },
  fine: { fontFamily: font.sans, color: color.textMuted, fontSize: 12, lineHeight: 18, flex: 1 },
  cookieBox: {
    gap: 8,
    padding: 12,
    borderRadius: radius.small,
    borderWidth: 1,
    borderColor: color.borderSoft,
    backgroundColor: color.surfaceMuted,
  },
  cookieInput: {
    minHeight: 68,
    maxHeight: 120,
    padding: 9,
    borderRadius: radius.small,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.surface,
    color: color.text,
    fontFamily: font.sans,
    fontSize: 12,
  },
  cookieActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
});
