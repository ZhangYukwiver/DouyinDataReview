import type { PersonalVideoRecord } from "../domain/personalRecords";
import { closeExplore, interactExplore, reactExplore, readExplore, type ExploreConnection, type ExploreOutcome, type ExplorePage } from "./explorer";
import { LocalCollectorError } from "./localCollector";

export function buildVideoFeed(records: PersonalVideoRecord[], initial: PersonalVideoRecord): PersonalVideoRecord[] {
  const videos = records.filter((item) => item.url && item.mediaType !== "live");
  return videos.some((item) => item.id === initial.id) ? videos : [initial, ...videos];
}

/** 随机回看：能播的打乱排好，看过多次的作品只留一条，免得反复抽到同一个 */
export function shuffleVideoFeed(records: PersonalVideoRecord[], random: () => number = Math.random): PersonalVideoRecord[] {
  const works = new Map<string, PersonalVideoRecord>();
  for (const item of records) {
    if (!item.url || item.mediaType === "live") continue;
    const key = videoIdOf(item) ?? item.url;
    if (!works.has(key)) works.set(key, item);
  }
  const feed = [...works.values()];
  for (let last = feed.length - 1; last > 0; last -= 1) {
    const pick = Math.floor(random() * (last + 1));
    [feed[last], feed[pick]] = [feed[pick]!, feed[last]!];
  }
  return feed;
}

/** Bound the wheel lock even when trackpad momentum never becomes fully idle. */
export function createVideoWheelGesture() {
  let last = -Infinity, switched = -Infinity, delta = 0, consumed = false;
  return (amount: number, now: number): number => {
    if (now - last > 180 || (consumed && (now - switched >= 650 ||
      (Math.sign(amount) !== Math.sign(delta) && Math.abs(amount) >= 8 && now - switched >= 220)))) {
      delta = 0; consumed = false;
    }
    last = now;
    if (consumed) return 0;
    delta += amount;
    if (Math.abs(delta) < 65) return 0;
    consumed = true;
    switched = now;
    return Math.sign(delta);
  };
}

/** A previous media/comment request can still be finishing in the shared collector. */
export async function waitForCollector<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  const deadline = Date.now() + 60_000;
  while (true) {
    signal.throwIfAborted();
    try { return await operation(); } catch (error) {
      if (!(error instanceof LocalCollectorError) || error.code !== "collector_busy" || Date.now() >= deadline) throw error;
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 1000);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
    }
  }
}

export const videoIdOf = (record: PersonalVideoRecord) => record.videoId || /\/(?:video|note)\/(\d+)/u.exec(record.url ?? "")?.[1];

export function analysisVideoIdOf(record: PersonalVideoRecord) {
  const id = videoIdOf(record);
  return record.mediaType !== "image" && record.mediaType !== "live" && id && /^\d{1,24}$/u.test(id) ? id : null;
}

/** Own only this player's comment tab; never close search/profile sessions. */
export function createVideoCommentsSession(connection: ExploreConnection, record: PersonalVideoRecord) {
  const id = videoIdOf(record);
  let sessionId: string | undefined;
  let disposed = false;
  let pending: Promise<ExplorePage> | null = null;
  let pendingKey: string | undefined;
  const controller = new AbortController();
  const release = () => {
    if (!sessionId) return;
    const current = sessionId;
    sessionId = undefined;
    void closeExplore(connection, [current]).catch(() => {});
  };
  const read = (commentId?: string): Promise<ExplorePage> => {
    if (disposed) return Promise.reject(new DOMException("评论已关闭", "AbortError"));
    if (!id) return Promise.reject(new Error("这条记录缺少作品 ID，请在抖音原页查看评论。"));
    // A reply read must wait for the shared tab, never reuse another thread's result.
    if (pending) return pendingKey === commentId ? pending : pending.catch(() => {}).then(() => read(commentId));
    if (commentId && !sessionId) return Promise.reject(new Error("请先加载评论，再展开回复。"));
    pendingKey = commentId;
    pending = waitForCollector(async () => {
      let result: ExplorePage;
      try { result = await readExplore(connection, commentId ? { kind: "replies", id, sessionId, commentId } : { kind: "comments", id, sessionId }); }
      catch (error) {
        if (commentId || !(error instanceof LocalCollectorError) || error.code !== "session_expired") throw error;
        sessionId = undefined;
        controller.signal.throwIfAborted();
        result = await readExplore(connection, { kind: "comments", id });
      }
      sessionId = result.sessionId;
      // Keep the bounded request alive on close so even a late-created tab is released.
      if (disposed) { release(); controller.signal.throwIfAborted(); }
      return result;
    }, controller.signal).finally(() => { pending = null; if (disposed) release(); });
    return pending;
  };
  return {
    read: () => read(),
    readReplies: (commentId: string) => read(commentId),
    /** Posts through the same tab the comments were read from, so a reply target is on that page. */
    async comment(text: string, replyTo?: string): Promise<ExploreOutcome> {
      await pending?.catch(() => {});
      if (disposed) throw new DOMException("评论已关闭", "AbortError");
      const current = sessionId;
      if (!current) throw new Error("评论还没加载好，请稍后再发。");
      const requestId = crypto.randomUUID();
      return waitForCollector(() => interactExplore(connection, { sessionId: current, requestId, action: "comment", text, ...(replyTo ? { replyTo } : {}) }), controller.signal);
    },
    close() { disposed = true; controller.abort(); if (!pending) release(); },
  };
}

/** 播放器里的点赞 / 收藏：只发一个请求、带上想要的状态（点两次也不会重复）；没开「允许在抖音上操作」时采集器拦下并说明，抖音拒了就抛错让界面退回 */
export async function reactVideo(connection: ExploreConnection, record: PersonalVideoRecord, action: "like" | "collect", desired: boolean, signal: AbortSignal): Promise<ExploreOutcome> {
  const id = videoIdOf(record);
  if (!id) throw new Error("这条记录缺少作品 ID，请在抖音原页操作。");
  const outcome = await waitForCollector(() => reactExplore(connection, { awemeId: id, action, desired }), signal);
  if (outcome.outcome === "rejected") throw new Error(outcome.message);
  return outcome;
}

/** The "分享给朋友" list lives in its own tab of the video page, released when the panel closes. */
export function createVideoShareSession(connection: ExploreConnection, record: PersonalVideoRecord) {
  const id = videoIdOf(record);
  let sessionId: string | undefined;
  let closed = false;
  const controller = new AbortController();
  return {
    async read(): Promise<ExplorePage> {
      if (!id) throw new Error("这条记录缺少作品 ID，请在抖音原页分享。");
      const page = await waitForCollector(() => readExplore(connection, { kind: "sharees", id }), controller.signal);
      // A result that lands after close still owns a tab; release it rather than keep it.
      if (closed) { void closeExplore(connection, [page.sessionId]).catch(() => {}); throw new DOMException("分享已关闭", "AbortError"); }
      sessionId = page.sessionId;
      return page;
    },
    share(targetId: string): Promise<ExploreOutcome> {
      const current = sessionId;
      if (!current) return Promise.reject(new Error("朋友列表还没准备好，请稍后再试。"));
      const requestId = crypto.randomUUID();
      return waitForCollector(() => interactExplore(connection, { sessionId: current, requestId, action: "share", targetId }), controller.signal);
    },
    close() {
      closed = true; controller.abort();
      if (sessionId) void closeExplore(connection, [sessionId]).catch(() => {});
      sessionId = undefined;
    },
  };
}

export interface PlayerVolumeState {
  volume: number;
  muted: boolean;
  lastVolume: number;
}

interface VolumeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const PLAYER_VOLUME_KEY = "content-insights.player-volume";
export const DEFAULT_PLAYER_VOLUME: PlayerVolumeState = { volume: 1, muted: false, lastVolume: 1 };
export const PLAYER_VOLUME_STEP = 0.05;

export function clampPlayerVolume(value: number, fallback = 1): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
}

export function effectivePlayerVolume(state: PlayerVolumeState): number {
  return state.muted ? 0 : clampPlayerVolume(state.volume);
}

export function setPlayerVolume(state: PlayerVolumeState, next: number, options?: { keepLast?: boolean }): PlayerVolumeState {
  const volume = clampPlayerVolume(next, state.volume);
  const clampedLast = state.lastVolume > 0 ? clampPlayerVolume(state.lastVolume) : 0;
  const previousLast = clampedLast > 0 ? clampedLast : 1;
  if (volume <= 0) return { volume: 0, muted: true, lastVolume: previousLast };
  return { volume, muted: false, lastVolume: options?.keepLast ? previousLast : volume };
}

export function commitPlayerVolume(state: PlayerVolumeState): PlayerVolumeState {
  const volume = clampPlayerVolume(state.volume);
  if (state.muted || volume <= 0) return state;
  return { ...state, volume, lastVolume: volume };
}

export function togglePlayerMute(state: PlayerVolumeState): PlayerVolumeState {
  if (effectivePlayerVolume(state) <= 0) {
    const clampedLast = state.lastVolume > 0 ? clampPlayerVolume(state.lastVolume) : 0;
    const restored = clampedLast > 0 ? clampedLast : 1;
    return { volume: restored, muted: false, lastVolume: restored };
  }
  const current = clampPlayerVolume(state.volume);
  return { volume: current, muted: true, lastVolume: current > 0 ? current : 1 };
}

export function stepPlayerVolume(state: PlayerVolumeState, delta: number): PlayerVolumeState {
  return setPlayerVolume(state, effectivePlayerVolume(state) + delta);
}

export function loadPlayerVolume(storage: VolumeStorage | undefined = globalThis.localStorage): PlayerVolumeState {
  try {
    const raw = storage?.getItem(PLAYER_VOLUME_KEY);
    if (!raw) return { ...DEFAULT_PLAYER_VOLUME };
    const parsed = JSON.parse(raw) as Partial<PlayerVolumeState> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ...DEFAULT_PLAYER_VOLUME };
    const rawVolume = typeof parsed.volume === "number" ? clampPlayerVolume(parsed.volume, 1) : 1;
    const candidateLast = typeof parsed.lastVolume === "number" && parsed.lastVolume > 0 ? clampPlayerVolume(parsed.lastVolume, 1) : 0;
    const rawLast = candidateLast > 0 ? candidateLast : (rawVolume > 0 ? rawVolume : 1);
    const muted = Boolean(parsed.muted) || rawVolume <= 0;
    return { volume: muted && rawVolume <= 0 ? 0 : rawVolume, muted, lastVolume: rawLast };
  } catch {
    return { ...DEFAULT_PLAYER_VOLUME };
  }
}

export function savePlayerVolume(state: PlayerVolumeState, storage: VolumeStorage | undefined = globalThis.localStorage): void {
  try {
    const clampedLast = state.lastVolume > 0 ? clampPlayerVolume(state.lastVolume) : 0;
    storage?.setItem(PLAYER_VOLUME_KEY, JSON.stringify({
      volume: clampPlayerVolume(state.volume),
      muted: state.muted,
      lastVolume: clampedLast > 0 ? clampedLast : 1,
    }));
  } catch {
    // Nothing to persist to; the in-memory volume still applies for this session.
  }
}
