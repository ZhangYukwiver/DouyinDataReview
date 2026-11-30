import { CHAT_SEND_UNCONFIRMED, sendChatMessage, type ChatSendConnection } from "./chatSend";
import { closeExplore, readExplore, type ExploreComment, type ExplorePage, type ExploreQuery } from "./explorer";
import { LocalCollectorError } from "./localCollector";
import type { SparkSendState, SparkSendUpdate } from "./sparkRenew";
import { waitForCollector } from "./videoFeed";

// 评论私信：读一条视频的评论，按关键词和时间挑出评论的人，一人发一条私信。

/** 粘贴的作品 ID、链接或整段分享口令 → 读作品详情。能直接看出作品 ID 的就用 ID，v.douyin.com 短链接交给采集器跟着跳转。 */
export function videoQueryFromText(value: string): ExploreQuery | null {
  const text = value.trim();
  if (/^\d{15,30}$/u.test(text)) return { kind: "detail", id: text };
  const link = /https:\/\/[^\s"'<>，。！？、；）】]+/u.exec(text)?.[0];
  if (!link) return null;
  const id = /[?&]modal_id=(\d{15,30})/u.exec(link)?.[1] ?? /\/(?:video|note|share\/(?:video|note|item))\/(\d{15,30})/u.exec(link)?.[1];
  return id ? { kind: "detail", id } : { kind: "detail", link };
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener("abort", done, { once: true });
});

/** 一页 20 条往下翻，读完、读到 500 条（采集器上限）或停下为止；每读一页都把到目前为止的全部交出去。只读一级评论。 */
export async function readVideoComments(connection: ChatSendConnection, videoId: string, { signal, onPage }: { signal: AbortSignal; onPage: (page: ExplorePage) => void }): Promise<void> {
  let page: ExplorePage | null = null;
  try {
    do {
      if (page) await pause(500, signal);
      signal.throwIfAborted();
      page = await readExplore(connection, { kind: "comments", id: videoId, ...(page ? { sessionId: page.sessionId } : {}) }, signal);
      onPage(page);
    } while (page.hasMore && !page.limited);
  } finally {
    if (page) void closeExplore(connection, [page.sessionId]).catch(() => {});
  }
}

export interface CommentDmFilter { include: string; exclude: string; days: number | null; skipSent: boolean }
export const DEFAULT_COMMENT_DM_FILTER: CommentDmFilter = { include: "", exclude: "", days: null, skipSent: true };
export interface CommentDmTarget { uid: string; name: string; avatar: string | null; comment: ExploreComment; sentAt: number | null }

const keywords = (value: string) => [...new Set(value.split(/[\s,，、|;；]+/u).map((word) => word.toLocaleLowerCase("zh-CN")).filter(Boolean))];

/**
 * 要私信的人：一人一条，同一个人评论好几次只算第一条对得上筛选的。
 * 关键词是「包含任意一个」；自己的评论、抖音没给私信账号的评论不算。
 */
export function commentDmTargets(comments: readonly ExploreComment[], filter: CommentDmFilter,
  { selfUid, sent, now = Date.now() }: { selfUid: string | null; sent: Readonly<Record<string, number>>; now?: number }): CommentDmTarget[] {
  const include = keywords(filter.include), exclude = keywords(filter.exclude);
  const since = filter.days ? now - filter.days * 86_400_000 : null;
  const picked = new Set<string>();
  const targets: CommentDmTarget[] = [];
  for (const comment of comments) {
    const uid = comment.authorUid;
    if (!uid || uid === selfUid || picked.has(uid)) continue;
    const text = comment.text.toLocaleLowerCase("zh-CN");
    if (include.length && !include.some((word) => text.includes(word))) continue;
    if (exclude.some((word) => text.includes(word))) continue;
    if (since !== null && !(comment.publishedAt && Date.parse(comment.publishedAt) >= since)) continue;
    const sentAt = sent[uid] ?? null;
    if (filter.skipSent && sentAt !== null) continue;
    picked.add(uid);
    targets.push({ uid, name: comment.name, avatar: comment.author?.avatar ?? null, comment, sentAt });
  }
  return targets;
}

export const COMMENT_DM_NAME = "{昵称}";
export const fillCommentDm = (template: string, name: string) => template.split(COMMENT_DM_NAME).join(name).trim();

/** 私信会话 ID 是 0:1:<一方>:<另一方>，数字小的在前（UID 没有前导零，先比位数再比字面） */
export const privateConversationId = (selfUid: string, uid: string) =>
  (selfUid.length !== uid.length ? selfUid.length < uid.length : selfUid <= uid) ? `0:1:${selfUid}:${uid}` : `0:1:${uid}:${selfUid}`;

// 给陌生人批量发私信最容易被抖音限制：一轮最多 20 位，一条隔 10–20 秒，像手动一条条回
export const MAX_COMMENT_DM_BATCH = 20;
// 和具体某个人无关的问题：剩下的也会同样失败，或者不该再发，直接停下
const STOP_CODES = new Set([CHAT_SEND_UNCONFIRMED, "not_receiving", "not_connected", "verification_required", "login_required",
  "browser_reconnect_required", "not_paired", "identity_token_rejected", "send_limit", "account_changed"]);
const STOPPED = "已停下，这位没发。";

// 一次只发一位；发出去以后绝不重试，结果不明就标待确认。
export async function sendCommentDms(connection: ChatSendConnection, selfUid: string, targets: ReadonlyArray<{ uid: string; name: string }>, template: string,
  { signal, onUpdate, accountId = null, gapMs = () => 10_000 + Math.random() * 10_000 }: { signal: AbortSignal; accountId?: string | null; onUpdate: (uid: string, update: SparkSendUpdate) => void; gapMs?: () => number }): Promise<void> {
  let stopped = false, failures = 0;
  for (const [index, target] of targets.slice(0, MAX_COMMENT_DM_BATCH).entries()) {
    if (index && !stopped) await pause(gapMs(), signal);
    if (stopped || signal.aborted) { onUpdate(target.uid, { state: "skipped", message: STOPPED }); continue; }
    onUpdate(target.uid, { state: "sending" });
    let state: SparkSendState;
    try {
      const outcome = await waitForCollector(() => sendChatMessage(connection, privateConversationId(selfUid, target.uid), fillCommentDm(template, target.name), accountId, target.uid), signal);
      state = outcome.outcome === "confirmed" ? "sent" : outcome.outcome === "rejected" ? "failed" : "unknown";
      onUpdate(target.uid, { state, message: outcome.message });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") { onUpdate(target.uid, { state: "skipped", message: STOPPED }); stopped = true; continue; }
      const code = error instanceof LocalCollectorError ? error.code : "";
      state = code === CHAT_SEND_UNCONFIRMED ? "unknown" : "failed";
      onUpdate(target.uid, { state, message: error instanceof Error ? error.message : "没发出去，请稍后再试。" });
      if (STOP_CODES.has(code)) stopped = true;
    }
    // 对方设了私信权限的会单个失败；连着三位都没发出去多半是账号被限制了（发太频繁、要验证）
    failures = state === "failed" ? failures + 1 : 0;
    if (failures >= 3) stopped = true;
  }
}

export interface CommentDmRun { videoId: string; targets: Array<{ uid: string; name: string }>; progress: Record<string, SparkSendUpdate>; running: boolean }

// 和续火花一样在看板外面跑：关掉看板、切到别的页面都接着发，只有点「停下」或关掉整个页面才停。同一时间只跑一轮。
let current: CommentDmRun | null = null;
let controller: AbortController | null = null;
const listeners = new Set<() => void>();
const publish = (next: CommentDmRun | null) => { current = next; for (const listener of listeners) listener(); };

export const commentDmJob = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot: () => current,
  /** onSent：发出去了或结果不明的人，记下来下次跳过 */
  start(connection: ChatSendConnection, selfUid: string, videoId: string, targets: ReadonlyArray<{ uid: string; name: string }>, template: string, onSent: (uid: string) => void, accountId: string | null = null) {
    if (current?.running || !targets.length) return;
    const run = new AbortController();
    controller = run;
    const queue = targets.slice(0, MAX_COMMENT_DM_BATCH).map(({ uid, name }) => ({ uid, name }));
    publish({ videoId, targets: queue, progress: Object.fromEntries(queue.map(({ uid }) => [uid, { state: "waiting" }])), running: true });
    void sendCommentDms(connection, selfUid, queue, template, {
      signal: run.signal, accountId,
      onUpdate: (uid, update) => {
        if (update.state === "sent" || update.state === "unknown") onSent(uid);
        // 被 reset 丢掉的那一轮还会把手上那一个发完，它的进度别写进下一轮
        if (controller === run && current) publish({ ...current, progress: { ...current.progress, [uid]: update } });
      },
    }).finally(() => {
      if (controller !== run) return;
      controller = null;
      if (current) publish({ ...current, running: false });
    });
  },
  stop() { controller?.abort(); },
  dismiss() { if (!current?.running) publish(null); },
  /** 换了抖音账号：停下这一轮，结果也不留。 */
  reset() { controller?.abort(); controller = null; publish(null); },
};

/** 顶栏里地方小（极简风格下和平台切换挤一行），只写发出去几位；完整的在看板里 */
export const commentDmBadge = (run: CommentDmRun) =>
  `评论私信 ${run.targets.filter(({ uid }) => run.progress[uid]?.state === "sent").length}/${run.targets.length}`;

export function commentDmReport(run: CommentDmRun): string {
  const states = run.targets.map(({ uid }) => run.progress[uid]?.state ?? "waiting");
  const tally = (state: SparkSendState) => states.filter((value) => value === state).length;
  const done = states.length - tally("waiting") - tally("sending");
  return run.running ? `正在发第 ${Math.min(done + 1, states.length)} 位，共 ${states.length} 位。`
    : [`这一轮 ${tally("sent")} 位已发送`, tally("failed") && `${tally("failed")} 位没发出去`, tally("unknown") && `${tally("unknown")} 位待确认`, tally("skipped") && `${tally("skipped")} 位没发`].filter(Boolean).join("，") + "。";
}

// 本机记着：草稿（链接、内容、筛选）和每条视频下已经私信过谁。读写失败就当第一次用。
const STORE_KEY = "content-insights.comment-dm";
export const commentDmStoreKey = (accountId: string | undefined) => accountId && accountId !== "default" ? `${STORE_KEY}:${accountId}` : STORE_KEY;
export interface CommentDmDraft { link: string; template: string; filter: CommentDmFilter }

function readJson(key: string): unknown {
  try { return JSON.parse(globalThis.localStorage?.getItem(key) ?? "null"); } catch { return null; }
}
function writeJson(key: string, value: unknown) {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* 存不下就算了 */ }
}
export function loadCommentDmDraft(key: string): CommentDmDraft {
  const value = readJson(key) as Partial<CommentDmDraft> | null;
  const saved: Partial<CommentDmFilter> = value?.filter && typeof value.filter === "object" ? value.filter : {};
  const text = (field: unknown) => typeof field === "string" ? field : "";
  return { link: text(value?.link), template: text(value?.template), filter: {
    include: text(saved.include), exclude: text(saved.exclude),
    days: typeof saved.days === "number" && saved.days > 0 ? saved.days : null, skipSent: saved.skipSent !== false } };
}
export const saveCommentDmDraft = (key: string, draft: CommentDmDraft) => writeJson(key, draft);
/** 这条视频下已经私信过的人：UID → 发出的时间 */
export function loadCommentDmSent(key: string, videoId: string): Record<string, number> {
  const value = readJson(`${key}:sent`) as Record<string, Record<string, number>> | null;
  const sent = value && typeof value === "object" ? value[videoId] : null;
  return sent && typeof sent === "object" ? sent : {};
}
export function markCommentDmSent(key: string, videoId: string, uid: string) {
  const value = (readJson(`${key}:sent`) ?? {}) as Record<string, Record<string, number>>;
  writeJson(`${key}:sent`, { ...value, [videoId]: { ...value[videoId], [uid]: Date.now() } });
}
