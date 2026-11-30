import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  CircleCheck,
  ExternalLink,
  LockKeyhole,
  MessageSquareText,
  QrCode,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import {
  bilibiliJobActive,
  cancelBilibiliJob,
  getBilibiliStatus,
  startBilibiliLogin,
  type BilibiliJob,
} from "../../services/bilibili";
import {
  cancelKuaishouLogin,
  getKuaishouStatus,
  importKuaishouSession,
  kuaishouJobActive,
  startKuaishouLogin,
  type KuaishouLoginJob,
} from "../../services/kuaishou";
import type { CollectorAccountChange, CollectorStatus } from "../../services/localCollector";
import { BrowserConnectionPanel, type LoginStartProps } from "./BrowserConnectionPanel";
import { SmallButton } from "./CreatorKit";
import { ease } from "./motion";
import { alpha, workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";

const pointer = Platform.OS === "web" ? ({ cursor: "pointer" } as object) : null;
const noOutline = Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null;
type PressState = { pressed: boolean; hovered?: boolean };
const hovered = (state: unknown) => Boolean((state as PressState).hovered);

export type QrLoginPlatform = "bilibili" | "kuaishou";

const PLATFORM_COPY: Record<QrLoginPlatform, {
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
};

type UnifiedQrJob = {
  id: string;
  state: "starting" | "login" | "syncing" | "done" | "failed" | "cancelled";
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

const isJobActive = (job: UnifiedQrJob | null) => Boolean(job && (job.state === "starting" || job.state === "login"));

export interface PlatformQrLoginPanelProps {
  platform: QrLoginPlatform;
  connection: ExploreConnection;
  accountId: string;
  loggedIn?: boolean;
  accountName?: string | null;
  /** 挂载后立即在后台获取二维码（用于账号管理点击「登录账号」打开弹窗时） */
  autoStart?: boolean;
  /** modal：和抖音一致的居中白卡浮窗；inline：嵌在页面里 */
  variant?: "modal" | "inline";
  onClose?: () => void;
  onSuccess?: () => void | Promise<void>;
}

/**
 * 统一的 B 站 / 快手应用内扫码登录组件：视觉、尺寸、交互与抖音的扫码弹窗保持一致。
 * 默认在后台无头浏览器拉取实时二维码透传到应用内，同时保留「在窗口里登录」兜底与快手 Cookie 导入。
 */
export function PlatformQrLoginPanel({
  platform,
  connection,
  accountId,
  loggedIn = false,
  accountName = null,
  autoStart = false,
  variant = "inline",
  onClose,
  onSuccess,
}: PlatformQrLoginPanelProps) {
  const copy = PLATFORM_COPY[platform];
  const [job, setJob] = useState<UnifiedQrJob | null>(null);
  const [remoteLoggedIn, setRemoteLoggedIn] = useState(loggedIn);
  const [remoteName, setRemoteName] = useState<string | null>(accountName);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // 快手可选的 Cookie 导入折叠区
  const [cookieOpen, setCookieOpen] = useState(false);
  const [cookieInput, setCookieInput] = useState("");
  const [cookieVerify, setCookieVerify] = useState(true);
  const [importingCookie, setImportingCookie] = useState(false);

  const mountedRef = useRef(true);
  const notifiedSuccessRef = useRef(false);
  const autoStartedRef = useRef(false);
  const activeJobRef = useRef<UnifiedQrJob | null>(null);
  activeJobRef.current = job;

  useEffect(() => {
    mountedRef.current = true;
    notifiedSuccessRef.current = false;
    autoStartedRef.current = false;
    return () => { mountedRef.current = false; };
  }, [platform, accountId, connection.baseUrl, connection.token]);

  const notifySuccessOnce = useCallback(() => {
    if (notifiedSuccessRef.current) return;
    notifiedSuccessRef.current = true;
    setDone(true);
    void onSuccess?.();
  }, [onSuccess]);

  const pollOnce = useCallback(async () => {
    if (platform === "bilibili") {
      const status = await getBilibiliStatus(connection, accountId);
      if (!mountedRef.current) return null;
      const nextJob = normalizeBiliJob(status.job);
      const isNowLoggedIn = status.account?.isLogin === true;
      setRemoteLoggedIn(isNowLoggedIn);
      setRemoteName(status.account?.uname ?? null);
      setJob(nextJob);
      if (nextJob?.state === "done" && isNowLoggedIn) {
        notifySuccessOnce();
      } else if (nextJob?.state === "failed" && nextJob.message) {
        setError(nextJob.message);
      }
      return { nextJob, isNowLoggedIn };
    }
    const status = await getKuaishouStatus(connection, accountId);
    if (!mountedRef.current) return null;
    const nextJob = normalizeKsJob(status.job);
    const isNowLoggedIn = status.loggedIn === true;
    setRemoteLoggedIn(isNowLoggedIn);
    setRemoteName(status.nickname ?? status.uid ?? null);
    setJob(nextJob);
    if (nextJob?.state === "done" && isNowLoggedIn) {
      notifySuccessOnce();
    } else if (nextJob?.state === "failed" && nextJob.message) {
      setError(nextJob.message);
    }
    return { nextJob, isNowLoggedIn };
  }, [accountId, connection, notifySuccessOnce, platform]);

  const startLogin = useCallback(async ({ interactive = false, replace = false } = {}) => {
    setStarting(true);
    setError(null);
    setDone(false);
    notifiedSuccessRef.current = false;
    try {
      if (platform === "bilibili") {
        const res = await startBilibiliLogin(connection, accountId, { interactive, replace });
        if (!mountedRef.current) return;
        setJob(normalizeBiliJob(res.job));
      } else {
        const res = await startKuaishouLogin(connection, accountId, {
          interactive,
          replace,
          fresh: remoteLoggedIn || replace,
        });
        if (!mountedRef.current) return;
        setJob(normalizeKsJob(res.job));
      }
    } catch (reason) {
      if (!mountedRef.current) return;
      setError(reason instanceof Error ? reason.message : "启动登录失败，请重试。");
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  }, [accountId, connection, platform, remoteLoggedIn]);

  const cancelLogin = useCallback(async () => {
    const current = activeJobRef.current;
    try {
      if (platform === "bilibili") {
        await cancelBilibiliJob(connection, accountId, current?.id);
      } else {
        await cancelKuaishouLogin(connection, accountId, current?.id);
      }
    } catch {
      // 取消时忽略瞬时错误
    }
    if (!mountedRef.current) return;
    setJob(null);
    setError(null);
  }, [accountId, connection, platform]);

  // 初次加载读取后端任务状态；若配置了 autoStart 且没有进行中的登录任务，则自动出码
  useEffect(() => {
    let cancelled = false;
    void pollOnce().then((result) => {
      if (cancelled || !mountedRef.current) return;
      const alreadyActive = isJobActive(result?.nextJob ?? null);
      if (autoStart && !autoStartedRef.current && !alreadyActive) {
        autoStartedRef.current = true;
        void startLogin({ interactive: false, replace: false });
      }
    }).catch(() => {
      if (!cancelled && autoStart && !autoStartedRef.current) {
        autoStartedRef.current = true;
        void startLogin({ interactive: false, replace: false });
      }
    });
    return () => { cancelled = true; };
  }, [autoStart, pollOnce, startLogin]);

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
    onClose?.();
  };

  const handleImportCookie = async () => {
    if (!cookieInput.trim() || importingCookie) return;
    setImportingCookie(true);
    setError(null);
    try {
      if (isJobActive(activeJobRef.current)) {
        await cancelLogin();
      }
      const account = await importKuaishouSession(connection, accountId, cookieInput.trim(), cookieVerify);
      if (!mountedRef.current) return;
      setCookieInput("");
      setCookieOpen(false);
      setRemoteLoggedIn(true);
      setRemoteName(account.nickname ?? account.uid ?? null);
      notifySuccessOnce();
    } catch (reason) {
      if (!mountedRef.current) return;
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
    <View
      style={[styles.card, variant === "modal" ? styles.modalCard : styles.inlineCard]}
      testID={`${platform}-qr-login-card`}
    >
      {variant === "modal" && onClose ? (
        <Pressable
          accessibilityLabel="关闭登录窗口"
          accessibilityRole="button"
          onPress={handleClose}
          style={(state) => [styles.closeBtn, hovered(state) && styles.closeBtnHover, pointer, ease("background-color", 140)]}
          testID={`${platform}-qr-close`}
        >
          <X color={color.textMuted} size={16} strokeWidth={1.75} />
        </Pressable>
      ) : null}

      <View style={styles.head}>
        <Text style={[styles.title, variant === "modal" && styles.titleModal]}>{copy.title}</Text>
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
              <Text style={styles.qrStateHint}>正在获取二维码…</Text>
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

      <View style={styles.linksRow}>
        {active && !job?.interactive ? (
          <>
            <QrLink
              label="刷新二维码"
              onPress={() => void startLogin({ interactive: false, replace: true })}
              testID={`${platform}-qr-refresh`}
            />
            <QrLink
              label="在窗口里登录"
              onPress={() => void startLogin({ interactive: true, replace: true })}
              testID={`${platform}-qr-open-window`}
            />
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
            <QrLink
              label={done ? "重新扫码" : "在窗口里登录"}
              onPress={() => void startLogin({ interactive: !done, replace: true })}
              testID={`${platform}-qr-open-window`}
            />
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

      <View style={[styles.foot, variant === "modal" ? styles.modalFoot : styles.inlineFoot]}>
        <LockKeyhole color={color.textMuted} size={13} strokeWidth={1.75} />
        <Text numberOfLines={1} style={styles.fine}>登录凭据只存在这台电脑上，不上传</Text>
      </View>
    </View>
  );

  if (variant === "modal") {
    return (
      <Modal animationType="fade" onRequestClose={handleClose} transparent visible>
        <View style={styles.modalOverlay} testID={`${platform}-login-modal`}>
          {cardBody}
        </View>
      </Modal>
    );
  }
  return cardBody;
}

/**
 * 桌面版账号管理里的抖音扫码弹窗：和 MinimalSetupWorkspace 使用同一套白卡外观和 BrowserConnectionPanel 内核，
 * 让抖音、B 站、快手在账号管理页点击「登录账号」时拥有 100% 一致的弹窗扫码体验。
 */
export function DouyinQrLoginModal({
  baseUrl,
  token,
  status,
  blocked,
  onBusyChange,
  onChange,
  onClose,
}: {
  baseUrl: string;
  token: string;
  status: CollectorStatus | null;
  blocked: boolean;
  onBusyChange: (busy: boolean) => void;
  onChange: (change: CollectorAccountChange) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible>
      <View style={styles.modalOverlay} testID="douyin-login-modal">
        <View style={[styles.card, styles.modalCard]}>
          <Pressable
            accessibilityLabel="关闭登录窗口"
            accessibilityRole="button"
            onPress={onClose}
            style={(state) => [styles.closeBtn, hovered(state) && styles.closeBtnHover, pointer, ease("background-color", 140)]}
            testID="douyin-qr-close"
          >
            <X color={color.textMuted} size={16} strokeWidth={1.75} />
          </Pressable>
          <BrowserConnectionPanel
            baseUrl={baseUrl}
            blocked={blocked}
            compact
            onBusyChange={onBusyChange}
            onChange={async (change) => {
              await onChange(change);
              onClose();
            }}
            preload={false}
            renderStart={(start) => <DouyinAutoStart {...start} />}
            status={status}
            token={token}
            visible
          />
          <View style={[styles.foot, styles.modalFoot]}>
            <LockKeyhole color={color.textMuted} size={13} strokeWidth={1.75} />
            <Text numberOfLines={1} style={styles.fine}>登录凭据只存在这台电脑上，不上传</Text>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function DouyinAutoStart({ title, detail, label, busy, disabled, done, revealed, image, verify, sms, onSms, onStart, actions }: LoginStartProps) {
  const [code, setCode] = useState("");
  const startedRef = useRef(false);
  useEffect(() => {
    if (revealed) { startedRef.current = true; return; }
    if (startedRef.current || disabled || busy || verify) return;
    startedRef.current = true;
    onStart();
  }, [revealed, disabled, busy, verify]);

  return (
    <View style={styles.douyinWrap}>
      <View style={styles.head}>
        <Text style={[styles.title, styles.titleModal]}>{title}</Text>
        <Text numberOfLines={3} style={styles.meta}>{detail}</Text>
      </View>
      {verify && sms ? (
        <View style={styles.smsBox}>
          {sms.stage === "choose" ? (
            <Pressable onPress={() => onSms("choose")} style={[styles.smsPrimary, pointer]}>
              <MessageSquareText color={color.buttonText} size={15} />
              <Text style={styles.smsPrimaryText}>用短信验证码验证</Text>
            </Pressable>
          ) : (
            <>
              <Text style={styles.meta}>验证码会发到{sms.phone ? ` ${sms.phone}` : "你绑定的手机"}</Text>
              <TextInput
                accessibilityLabel="短信验证码"
                keyboardType="number-pad"
                maxLength={8}
                onChangeText={(value) => setCode(value.replace(/\D/gu, "").slice(0, 8))}
                placeholder="收到后填在这里"
                placeholderTextColor={color.textMuted}
                style={[styles.smsInput, noOutline]}
                value={code}
              />
              <View style={styles.cookieActions}>
                <SmallButton disabled={!sms.canSend} label={sms.sendLabel ?? "获取验证码"} onPress={() => onSms("send")}><Send size={13} color={color.text} /></SmallButton>
                <SmallButton disabled={code.length < 4} label="提交验证码" onPress={() => onSms("submit", code)}><ShieldCheck size={13} color={color.text} /></SmallButton>
              </View>
              {sms.error ? <Text style={styles.errorText}>{sms.error}</Text> : null}
            </>
          )}
        </View>
      ) : (
        <View style={styles.qrPad}>
          <Pressable
            accessibilityLabel={revealed ? "抖音登录二维码" : label}
            accessibilityRole={revealed ? "image" : "button"}
            disabled={disabled || revealed}
            onPress={onStart}
            style={(state) => [styles.qrBox, !revealed && hovered(state) && styles.qrBoxHover, !revealed && pointer, ease("border-color", 140)]}
          >
            {image ? <Image resizeMode="contain" source={{ uri: image }} style={styles.qrImage} testID={revealed ? "browser-login-qrcode" : undefined} /> : null}
            {revealed ? (image ? null : (
              <View style={styles.qrStateCenter}>
                <ActivityIndicator color={color.textMuted} size="small" />
                <Text style={styles.qrStateHint}>正在获取二维码…</Text>
              </View>
            )) : (
              <View style={styles.qrMask}>
                {busy ? <ActivityIndicator color={color.textMuted} size="small" />
                  : verify ? <ShieldAlert color={color.text} size={26} />
                  : done ? <CircleCheck color={color.green} size={26} />
                  : <QrCode color={color.text} size={26} />}
                <Text style={styles.qrMaskText}>{label}</Text>
              </View>
            )}
          </Pressable>
        </View>
      )}
      {actions.length ? (
        <View style={styles.linksRow}>
          {actions.filter((action) => action.kind !== "cancel").map((action) => (
            <QrLink key={action.testID} label={action.label} onPress={action.onPress} testID={action.testID} />
          ))}
        </View>
      ) : null}
    </View>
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

export function isPlatformQrBusy(platform: QrLoginPlatform, job: BilibiliJob | KuaishouLoginJob | null | undefined) {
  return platform === "bilibili"
    ? bilibiliJobActive(job as BilibiliJob | null | undefined)
    : kuaishouJobActive(job as KuaishouLoginJob | null | undefined);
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
    backgroundColor: color.surface,
    gap: 14,
  },
  modalCard: {
    width: 380,
    maxWidth: "100%",
    paddingTop: 24,
    paddingHorizontal: 24,
    boxShadow: "0 0 48px rgba(0,0,0,0.08), 0 0 12px rgba(0,0,0,0.06)",
  },
  inlineCard: {
    width: "100%",
    maxWidth: 420,
    paddingTop: 20,
    paddingHorizontal: 22,
  },
  douyinWrap: { gap: 14 },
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
  inlineFoot: { marginTop: 2, marginHorizontal: -22, paddingHorizontal: 22 },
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
  smsBox: { gap: 10, padding: 14, borderRadius: 10, borderWidth: 1, borderColor: color.border, backgroundColor: color.surfaceMuted },
  smsPrimary: { height: 36, borderRadius: 999, backgroundColor: color.button, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 14 },
  smsPrimaryText: { fontFamily: font.sans, color: color.buttonText, fontSize: 13, fontWeight: "500" },
  smsInput: { height: 36, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface, color: color.text, fontSize: 13 },
});
