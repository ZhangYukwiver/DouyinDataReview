import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Coins, X } from "lucide-react-native";
import { claimCloudTrial, peekCloudCreditAccount, redeemCloudCode, type CloudCreditAccount } from "../../services/cloudGateway";
import type { ExploreConnection } from "../../services/explorer";
import { LocalCollectorError } from "../../services/localCollector";
import { kit, SmallButton } from "./CreatorKit";
import { workspaceColors as color, workspaceFonts as font } from "./workspaceTheme";

const plans = {
  trial: { title: "首用免费体验", price: "¥0", detail: "20 点", credits: 20 },
  starter: { title: "体验卡", price: "¥4.9", detail: "30 点 · 不过期", credits: 30 },
  pack120: { title: "120 点积分包", price: "¥19.9", detail: "120 点 · 不过期", credits: 120 },
  pack350: { title: "350 点积分包", price: "¥49", detail: "350 点 · 不过期", credits: 350 },
  monthly: { title: "月卡", price: "¥19.9 / 月", detail: "220 点 · 批量提速 · 收藏夹主题综述", credits: 220 },
  annual: { title: "年卡", price: "¥169 / 年", detail: "批量提速 · 收藏夹主题综述", credits: 0 },
};
type Plan = keyof typeof plans;
type Entry = { needed?: number; balance?: number; returnLabel?: string };
type Feedback = { tone: "success" | "notice" | "error"; text: string };
type QuotedAccount = Pick<CloudCreditAccount, "balance" | "membership" | "trialAvailable">;
const points = (value: number) => `${value.toFixed(1)} 点`;
const identity = (membership: CloudCreditAccount["membership"]) => membership === "monthly" ? "月卡会员" : membership === "annual" ? "年卡会员" : "标准额度";

function recommendedPlan(shortfall: number, trialAvailable: boolean): Plan {
  if (shortfall <= 20 && trialAvailable) return "trial";
  if (shortfall <= 30) return "starter";
  if (shortfall <= 120) return "pack120";
  if (shortfall <= 220) return "monthly";
  return "pack350";
}

const configuredMianbaoduo = process.env.EXPO_PUBLIC_CLOUD_MIANBAODUO_URL?.trim();
const configuredAfdian = process.env.EXPO_PUBLIC_CLOUD_AFDIAN_URL?.trim();
const sellers = [
  { name: "面包多", url: configuredMianbaoduo || "https://mbd.pub/", configured: Boolean(configuredMianbaoduo) },
  { name: "爱发电", url: configuredAfdian || "https://afdian.com/", configured: Boolean(configuredAfdian) },
];

const Credits = createContext<{
  account: CloudCreditAccount | null; revision: number; open: (entry?: Entry) => void; refresh: () => Promise<void>;
  acceptQuote: (account: QuotedAccount) => void;
}>({ account: null, revision: 0, open: () => undefined, refresh: async () => undefined, acceptQuote: () => undefined });

export const useCloudCredits = () => useContext(Credits);

export function CloudCreditsProvider({ connection, children }: { connection: ExploreConnection | null; children: React.ReactNode }) {
  const [entry, setEntry] = useState<Entry | null>(null);
  const [account, setAccount] = useState<CloudCreditAccount | null>(null);
  const [accountError, setAccountError] = useState("");
  const [revision, setRevision] = useState(0);
  const readId = useRef(0);

  const refresh = useCallback(async () => {
    if (!connection) return;
    const id = ++readId.current;
    try {
      const next = await peekCloudCreditAccount(connection);
      if (readId.current === id) { setAccount(next); setAccountError(""); }
    } catch (cause) {
      if (readId.current === id) setAccountError(cause instanceof Error ? cause.message : "暂时无法读取云端余额。");
    }
  }, [connection]);
  const acceptQuote = useCallback((next: QuotedAccount) => {
    readId.current += 1;
    setAccount(current => ({ trialGranted: false, trialCredits: 0, ...current, ...next }));
    setAccountError("");
  }, []);
  useEffect(() => {
    setAccount(null); setAccountError(""); setEntry(null);
    void refresh();
    return () => { readId.current += 1; };
  }, [refresh]);

  function update(next: CloudCreditAccount) {
    readId.current += 1;
    setAccount(next); setAccountError(""); setRevision(value => value + 1);
  }

  function open(params: Entry = {}) {
    setEntry(params);
    void refresh();
  }

  return <Credits.Provider value={{ account, revision, refresh, acceptQuote, open }}>
    {children}
    {entry && connection ? <CloudCreditsDialog connection={connection} account={account} accountError={accountError} entry={entry}
      onClose={() => setEntry(null)} onChanged={update} onRefresh={refresh} /> : null}
  </Credits.Provider>;
}

export function CloudCreditsButton({ variant = "inline", compact = false }: { variant?: "inline" | "sidebar" | "topbar" | "trial"; compact?: boolean }) {
  const { account, open } = useCloudCredits();
  if (variant === "trial" && !account?.trialAvailable) return null;
  const sidebar = variant === "sidebar";
  const trial = variant === "trial" || account?.trialAvailable;
  const title = variant === "inline" ? "套餐与卡密兑换" : trial ? "立即领取 20 点" : account ? points(account.balance) : "云端额度";
  if (variant === "inline") return <SmallButton label={title} onPress={() => open()} />;
  return <Pressable accessibilityRole="button" accessibilityLabel={trial ? "立即领取 20 点" : `${title}，套餐与卡密兑换`}
    onPress={() => open()} style={({ pressed }) => [styles.entry, sidebar && styles.sidebar, pressed && { backgroundColor: color.surfaceMuted }]}>
    <Coins size={16} color={color.accentAction} />
    {(!compact || variant === "trial") && <View style={sidebar ? { flex: 1, gap: 2 } : undefined}>
      <Text style={[styles.entryTitle, !trial && account && account.balance < 10 && { color: color.amber }]} numberOfLines={1}>{title}</Text>
      {sidebar && account && !trial && <Text style={kit.muted} numberOfLines={1}>{identity(account.membership)} · 充值</Text>}
    </View>}
  </Pressable>;
}

function CloudCreditsDialog({ connection, account, accountError, entry, onChanged, onClose, onRefresh }: {
  connection: ExploreConnection; account: CloudCreditAccount | null; accountError: string; entry: Entry;
  onChanged: (account: CloudCreditAccount) => void; onClose: () => void; onRefresh: () => Promise<void>;
}) {
  const balance = !account || account.trialAvailable ? entry.balance ?? 0 : account.balance;
  const shortfall = Math.max(0, (entry.needed ?? 0) - balance);
  const [choice, select] = useState<Plan | null>(null);
  const suggestion = recommendedPlan(shortfall, Boolean(account?.trialAvailable));
  const selected = choice ?? (shortfall ? suggestion : account?.trialAvailable ? "trial" : "starter");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  async function submit(action: "trial" | "redeem") {
    if (busy) return;
    if (action === "redeem" && !code.trim()) {
      setFeedback({ tone: "notice", text: "请粘贴完整卡密。" });
      return;
    }
    setBusy(true); setFeedback(null);
    try {
      if (action === "trial") {
        const next = await claimCloudTrial(connection);
        onChanged(next);
        setFeedback(next.trialGranted ? { tone: "success", text: "已领取 20 点。" } : { tone: "notice", text: "首用额度已领取。" });
      } else {
        const result = await redeemCloudCode(connection, code.trim());
        onChanged({ ...result, trialAvailable: false, trialGranted: false, trialCredits: 0 });
        setCode("");
        setFeedback(result.alreadyRedeemed ? { tone: "notice", text: "这张卡密已经兑换过。" } : {
          tone: "success", text: `兑换成功，到账 ${points(result.creditsAdded)}${result.membership ? `，当前为${identity(result.membership)}` : ""}。`,
        });
      }
    } catch (cause) {
      const duplicate = cause instanceof LocalCollectorError && cause.code === "code_redeemed";
      const invalid = cause instanceof LocalCollectorError && cause.code === "invalid_code";
      setFeedback({ tone: duplicate ? "notice" : "error", text: invalid ? "卡密无效，请核对字符后重试。" : cause instanceof Error ? cause.message : "兑换暂时失败，请重试。" });
    } finally { setBusy(false); }
  }

  function planCard(title: string, options: Plan[]) {
    return <View key={title} style={styles.card}>
      <Text style={kit.subhead}>{title}</Text>
      {options.map(id => <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: id === selected }}
        accessibilityLabel={`${plans[id].title}，${plans[id].price}，${plans[id].detail}${id === "trial" && account && !account.trialAvailable ? "，已领取" : ""}`} onPress={() => select(id)}
        style={[styles.plan, id === selected && styles.selected]}>
        <Text style={styles.price}>{plans[id].price}</Text><Text style={kit.muted}>{plans[id].detail}{id === "trial" && account && !account.trialAvailable ? " · 已领取" : ""}</Text>
      </Pressable>)}
    </View>;
  }

  return <Modal transparent animationType="none" visible onRequestClose={onClose}>
    <View style={styles.backdrop}>
      <Pressable accessibilityElementsHidden importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={onClose} />
      <View role="dialog" aria-modal aria-label="套餐与卡密兑换" testID="cloud-credits-dialog" style={styles.dialog}>
        <View style={kit.between}>
          <Text accessibilityRole="header" style={styles.title}>套餐与卡密兑换</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭额度弹窗" onPress={onClose} style={styles.close}><X size={18} color={color.textSecondary} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <View style={kit.between}>
            <Text style={styles.entryTitle}>{account || entry.balance != null ? `余额 ${points(balance)}${account && !account.trialAvailable ? ` · ${identity(account.membership)}` : ""}` : "读取云端余额…"}</Text>
            <SmallButton label="刷新余额" onPress={() => void onRefresh()} />
          </View>
          {accountError ? <Text style={styles.error}>{accountError}</Text> : null}
          {entry.needed !== undefined && <Text accessibilityLiveRegion="polite" style={[styles.callout, !shortfall && styles.success]}>
            {shortfall ? `当前任务还差 ${points(shortfall)} · 推荐 ${plans[suggestion].title}（${plans[suggestion].price}）${shortfall > plans[suggestion].credits
              ? "，可补充多张卡密" : ` · 按推荐补充后预计剩余 ${points(plans[suggestion].credits - shortfall)}`}`
              : `额度已足够 · 完成后预计剩余 ${points(balance - entry.needed)}`}
          </Text>}
          <View style={styles.plans}>
            {planCard("首用免费体验", ["trial"])}{planCard("体验卡", ["starter"])}
            {planCard("不过期积分包", ["pack120", "pack350"])}{planCard("月卡 / 年卡", ["monthly", "annual"])}
          </View>
          {selected === "trial" ? <View style={kit.row}>
            <SmallButton label={account?.trialAvailable ? "免费领取 20 点" : account ? "已领取" : "读取领取状态…"} primary
              disabled={busy || !account?.trialAvailable} onPress={() => void submit("trial")} />
          </View> : <View style={styles.checkout}>
            <Text style={kit.body}>{plans[selected].title} · {plans[selected].price}</Text>
            <Text style={kit.muted}>{sellers.some(seller => seller.configured) ? "下单后，将收到的完整卡密粘贴到下方。" : "商家商品入口尚未配置。已有卡密可直接兑换。"}</Text>
            <View style={kit.row}>{sellers.map(seller => <SmallButton key={seller.name} label={`前往${seller.name}${seller.configured ? "获取卡密" : "平台"}`}
              onPress={() => void Linking.openURL(seller.url).catch(() => setFeedback({ tone: "error", text: `无法打开${seller.name}，请稍后重试。` }))} />)}</View>
          </View>}
          <View style={styles.redeem}>
            <TextInput accessibilityLabel="额度卡密" placeholder="粘贴完整卡密" placeholderTextColor={color.textMuted} value={code}
              autoCapitalize="none" autoCorrect={false} editable={!busy} onChangeText={setCode} onSubmitEditing={() => void submit("redeem")} style={styles.input} />
            <SmallButton label={busy ? "处理中…" : "兑换卡密"} primary disabled={busy} onPress={() => void submit("redeem")} />
          </View>
          {feedback && <Text accessibilityLiveRegion="polite" style={[styles.callout, feedback.tone === "success" && styles.success, feedback.tone === "error" && styles.error]}>{feedback.text}</Text>}
          {entry.returnLabel && <View style={kit.row}><SmallButton label={entry.returnLabel} onPress={onClose} /></View>}
        </ScrollView>
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  entry: { flexDirection: "row", alignItems: "center", justifyContent: "center", alignSelf: "flex-start", gap: 7, paddingHorizontal: 10,
    minHeight: 34, borderRadius: 999, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  sidebar: { alignSelf: "stretch", borderRadius: 12, minHeight: 40, paddingVertical: 5 },
  entryTitle: { color: color.accentAction, fontFamily: font.body, fontSize: 13, fontWeight: "500", fontVariant: ["tabular-nums"] },
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 16, backgroundColor: "rgba(20, 30, 25, .36)" },
  dialog: { width: "100%", maxWidth: 620, maxHeight: "94%", paddingHorizontal: 18, paddingTop: 10, borderRadius: 12,
    borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  title: { color: color.text, fontFamily: font.body, fontSize: 18, fontWeight: "500" },
  close: { width: 34, height: 34, justifyContent: "center", alignItems: "center" },
  body: { gap: 12, paddingVertical: 10, paddingBottom: 18 },
  plans: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  card: { flexBasis: 220, flexGrow: 1, gap: 6, borderWidth: 1, borderColor: color.border, borderRadius: 10, padding: 9 },
  plan: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, padding: 6, borderRadius: 7, borderWidth: 1, borderColor: "transparent" },
  selected: { backgroundColor: color.greenSoft, borderColor: color.accentAction },
  price: { color: color.text, fontFamily: font.body, fontSize: 13, fontWeight: "500", fontVariant: ["tabular-nums"] },
  checkout: { gap: 7 },
  redeem: { flexDirection: "row", gap: 8, alignItems: "center" },
  input: { flex: 1, minWidth: 90, height: 34, paddingHorizontal: 10, borderWidth: 1, borderColor: color.border, borderRadius: 8, color: color.text },
  callout: { padding: 8, borderRadius: 7, backgroundColor: color.amberSoft, color: color.amber, fontSize: 13, fontVariant: ["tabular-nums"] },
  success: { backgroundColor: color.greenSoft, color: color.green },
  error: { backgroundColor: color.dangerSoft, color: color.danger, padding: 8, borderRadius: 7 },
});
