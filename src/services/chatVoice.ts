import type { ChatMessage } from "../domain/chatRecords";
import type { ChatSendConnection } from "./chatSend";
import { LocalCollectorError, collectorFetch } from "./localCollector";

// 聊天页的语音：点了才向采集器要音频（采集器去抖音 CDN 取、解好密），转文字也走采集器，跟抖音网页同一个接口。
export interface VoiceTarget { connection: ChatSendConnection; accountId: string | null }

const accountQuery = (accountId: string | null) => accountId ? `?account=${encodeURIComponent(accountId)}` : "";

async function post(target: VoiceTarget, path: string, message: ChatMessage, signal?: AbortSignal, original?: boolean): Promise<Response> {
  let response: Response;
  try {
    response = await collectorFetch(target.connection, `${path}${accountQuery(target.accountId)}`, {
      method: "POST", signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId: message.id, conversationId: message.conversationId, sentAt: message.sentAt, original }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new LocalCollectorError("unreachable", "暂时连不上采集器，请稍后再试。");
  }
  if (response.ok) return response;
  const value = await response.json().catch(() => null) as { error?: string; message?: string } | null;
  throw new LocalCollectorError(value?.error ?? `http_${response.status}`, value?.message
    ?? (response.status === 404 ? "当前采集器还不支持，请重启应用。" : "消息资源暂时取不到，请稍后再试。"));
}

/** 文件导出走原图专用接口。预览接口允许回退到大图。 */
export async function loadChatMediaFile(target: VoiceTarget, message: ChatMessage, signal: AbortSignal): Promise<Blob> {
  const image = message.type === "image";
  const response = await post(target, image ? "/v1/chat/image/original" : "/v1/chat/video", message, signal, image);
  return response.blob();
}

// 桌面图片策略允许 data:，不允许本地采集器地址。解码后的图片仅由当前消息组件持有。
export async function loadChatImage(target: VoiceTarget, message: ChatMessage, original: boolean, signal: AbortSignal): Promise<string> {
  const response = await post(target, "/v1/chat/image", message, signal, original);
  const blob = await response.blob();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// 同一条语音只取一次：再点直接从头放
const audioUrls = new Map<string, Promise<string>>();

export function loadVoiceAudio(target: VoiceTarget, message: ChatMessage): Promise<string> {
  const key = `${target.accountId ?? ""}:${message.id}`;
  let url = audioUrls.get(key);
  if (!url) {
    url = post(target, "/v1/chat/voice/audio", message).then(async response => URL.createObjectURL(await response.blob()));
    url.catch(() => audioUrls.delete(key));
    audioUrls.set(key, url);
  }
  return url;
}

export async function transcribeVoice(target: VoiceTarget, message: ChatMessage): Promise<string> {
  const value = await (await post(target, "/v1/chat/voice/transcribe", message)).json().catch(() => null) as { text?: unknown } | null;
  if (typeof value?.text !== "string" || !value.text.trim()) throw new LocalCollectorError("voice_text_unavailable", "抖音暂未返回这条语音的文字。");
  return value.text.trim();
}

// 别人发来、还没听过的语音右上角有个橙点（抖音网页同样只记在本机）。只记 ID，最多留 2000 条
const HEARD_KEY = "content-insights.chat-voice-heard";
let heard: Set<string> | null = null;
function heardSet(): Set<string> {
  if (heard) return heard;
  try { heard = new Set(JSON.parse(globalThis.localStorage?.getItem(HEARD_KEY) ?? "[]") as string[]); }
  catch { heard = new Set(); }
  return heard;
}
export const voiceHeard = (id: string) => heardSet().has(id);
export function markVoiceHeard(id: string) {
  const set = heardSet();
  if (set.has(id)) return;
  set.add(id);
  try { globalThis.localStorage?.setItem(HEARD_KEY, JSON.stringify([...set].slice(-2_000))); } catch { /* 存不下就只在这次打开里记着 */ }
}

// 同一时间只放一条，跟抖音一样：点另一条，前一条停
let playing: { id: string; audio: HTMLAudioElement } | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

export const voicePlayer = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  playingId: () => playing?.id ?? null,
  stop() {
    if (!playing) return;
    playing.audio.pause();
    playing = null;
    notify();
  },
  /** onDuration：音频读到真实长度时回调（旧快照里语音没存时长，放一次就知道了） */
  async toggle(id: string, source: () => Promise<string>, onDuration?: (seconds: number) => void) {
    if (playing?.id === id) { voicePlayer.stop(); return; }
    voicePlayer.stop();
    const audio = new Audio();
    playing = { id, audio };
    notify();
    audio.onloadedmetadata = () => { if (Number.isFinite(audio.duration) && audio.duration > 0) onDuration?.(audio.duration); };
    try {
      audio.src = await source();
      if (playing?.audio !== audio) return;
      audio.onended = () => { if (playing?.audio === audio) voicePlayer.stop(); };
      await audio.play();
    } catch (error) {
      if (playing?.audio === audio) voicePlayer.stop();
      throw error;
    }
  },
};
