import { videoDescription, videoSegments } from "../../collector/videoIndexText";
export { videoDescription };
import type { VideoTrack } from "./knowledge";
import type { buildVideoLibrary, VideoMatch, VideoType } from "./videoSearch";

type Library = ReturnType<typeof buildVideoLibrary>;
export type VideoVectors = Map<string, Float32Array>;
type Clip = { kind: VideoTrack["kind"]; startMs: number | null; text: string; vector?: Float32Array };
export type VideoClips = Map<string, Clip[]>;

// 按原文顺序合并相邻短句，不能把不同来源、无时间码的句子或相隔很远的台词串在一起。
export function videoClips(library: Library, tracks: VideoTrack[]): VideoClips {
  const clips: VideoClips = new Map();
  for (const { videoId, kind, lines } of tracks) {
    if (!library.has(videoId) || library.get(videoId)?.record.mediaType === "image") continue;
    const parts = clips.get(videoId) ?? [];
    for (const part of videoSegments(kind, lines)) parts.push(part);
    if (parts.length) clips.set(videoId, parts);
  }
  return clips;
}

export function semanticQuery(terms: string[]) {
  const query = terms.join(" ");
  if (query.length < 2 || /https?:\/\//iu.test(query) || !/\p{L}/u.test(query)) return "";
  if (/^(?=.*\d)[a-z\d_-]+$/iu.test(query) || /^(.)\1{5,}$/u.test(query)) return "";
  return query.slice(0, 256);
}

// 一个描述可以对应多个作品。缓存只按当前库内容的摘要取用，不从缓存枚举作品。
export function videoDescriptions(library: Library) {
  const groups = new Map<string, string[]>();
  for (const [key, { record }] of library) {
    const text = videoDescription(record);
    if (!text) continue;
    const keys = groups.get(text);
    if (keys) keys.push(key);
    else groups.set(text, [key]);
  }
  return groups;
}

export async function descriptionHash(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

type CachedVector = { hash: string; vector: Float32Array };

export async function indexVideos(library: Library, cache: {
  read: (hashes: string[]) => Promise<(Float32Array | null)[]>;
  save: (items: CachedVector[]) => Promise<unknown>;
  embed: (text: string) => Promise<Float32Array>;
}, vectors: VideoVectors, signal: AbortSignal, progress: (done: number, total: number) => void, clips: VideoClips = new Map()) {
  const descriptions = videoDescriptions(library);
  const segments = new Map<string, Clip[]>();
  for (const parts of clips.values()) for (const clip of parts) {
    const group = segments.get(clip.text);
    if (group) group.push(clip);
    else segments.set(clip.text, [clip]);
  }
  const texts = [...new Set([...segments.keys(), ...descriptions.keys()])];
  const missing: { text: string; hash: string }[] = [];
  let done = 0;
  const add = (text: string, value: Float32Array) => {
    for (const key of descriptions.get(text) ?? []) vectors.set(key, value);
    for (const clip of segments.get(text) ?? []) clip.vector = value;
    done++;
  };
  // 先恢复所有已保存的进度，新同步的作品排在开头也不会挡住旧记录。
  for (let i = 0; i < texts.length; i += 256) {
    signal.throwIfAborted();
    const batch = texts.slice(i, i + 256);
    const hashes = await Promise.all(batch.map(descriptionHash));
    const saved = await cache.read(hashes);
    signal.throwIfAborted();
    batch.forEach((text, j) => {
      const value = saved[j];
      if (value) add(text, value);
      else missing.push({ text, hash: hashes[j]! });
    });
  }
  progress(done, texts.length);
  for (let i = 0; i < missing.length; i += 32) {
    const items: CachedVector[] = [];
    for (const { text, hash } of missing.slice(i, i + 32)) {
      signal.throwIfAborted();
      const vector = await cache.embed(text);
      signal.throwIfAborted();
      add(text, vector);
      items.push({ hash, vector });
    }
    await cache.save(items);
    progress(done, texts.length);
  }
}

function similarity(value: Float32Array, query: Float32Array) {
  let score = 0;
  for (let i = 0; i < query.length; i++) score += value[i]! * query[i]!;
  return score;
}

// 给候选里较少见的共同字词更高权重。只重排有语义依据的作品，避免长文靠重复刷高分。
function clues(text: string) {
  return new Set(text.toLowerCase().match(/\p{Script=Han}|[a-z0-9]+/gu)?.filter(word => !/^[的了是和有在一我他你个就也不来这那都很着把]$/u.test(word)));
}

type Candidate = { key: string; score: number; evidence: Clip[] };
function bestClips(parts: Clip[], query: Float32Array) {
  const matches = new Map<Clip["kind"], { clip: Clip; value: number }>();
  for (const clip of parts) {
    if (!clip.vector) continue;
    const value = similarity(clip.vector, query);
    if (value > (matches.get(clip.kind)?.value ?? 0)) matches.set(clip.kind, { clip, value });
  }
  return [...matches.values()].sort((a, b) => b.value - a.value);
}

export function scoreVideos(library: Library, vectors: VideoVectors, query: Float32Array, text = "", clips?: VideoClips) {
  const ranked: Candidate[] = [];
  for (const key of library.keys()) {
    const title = vectors.get(key);
    const description = title ? similarity(title, query) : 0;
    // 最佳片段参与打分，保留其他来源同样接近的原文供筛选。相同台词重复出现不叠加分数。
    const parts = clips?.get(key);
    const best = parts ? bestClips(parts, query) : [];
    const content = best[0]?.value ?? 0;
    const score = Math.max(description, content) + Math.max(0, Math.min(description, content) - 0.45) * 0.25;
    if (score < 0.47) continue;
    const threshold = Math.max(0.47, Math.max(description, content) - 0.045);
    ranked.push({ key, score, evidence: best.filter(hit => hit.value >= threshold).map(hit => hit.clip) });
  }
  const words = clues(text);
  if (words.size > 1 && ranked.length) {
    const counts = new Map<string, number>();
    const matches = ranked.map(candidate => {
      const title = videoDescription(library.get(candidate.key)!.record);
      const tokens = clues(`${title} ${candidate.evidence[0]?.text ?? ""}`);
      const common = [...words].filter(word => tokens.has(word));
      for (const word of common) counts.set(word, (counts.get(word) ?? 0) + 1);
      // 标题和话题堆得越长，偶然撞字越容易。短标题留出十个字的余量。
      const factor = candidate.evidence.length ? 0.06 : 0.035 * Math.sqrt(Math.min(1, (words.size + 10) / tokens.size));
      return { common, factor };
    });
    const weight = (word: string) => Math.log(1 + ranked.length / (counts.get(word) ?? 1));
    const total = [...words].reduce((sum, word) => sum + weight(word), 0);
    ranked.forEach((candidate, i) => {
      const { common, factor } = matches[i]!;
      candidate.score += factor * common.reduce((sum, word) => sum + weight(word), 0) / total;
    });
  }
  return ranked.filter(row => row.score >= 0.5).sort((a, b) => b.score - a.score);
}

// 先在选定的月份和类型中比较，再限制候选数量。不生成原文、时间点或新来源。
export function similarVideos(library: Library, scores: ReturnType<typeof scoreVideos>, month = "", type: VideoType = "all"): VideoMatch[] {
  const ranked = scores.filter(({ key }) => {
    const item = library.get(key);
    return item && (!month || item.watches.has(month)) && (type === "all" || item.record.mediaType === type);
  });
  const best = ranked[0]?.score ?? 0;
  // 最相近的作品也偏弱时，只给少量线索，避免泛泛一句话列出上百条结果。
  const crowded = ranked[99] && best - ranked[99].score < 0.08;
  const limit = best < 0.54 || crowded || (best < 0.61 && ranked.length >= 200) ? 5 : best < 0.61 ? 20 : 100;
  const result: VideoMatch[] = [];
  for (const { key, score, evidence } of ranked) {
    if (score < best - 0.15 || result.length >= limit) break;
    const { record, watchedAt, sources } = library.get(key)!;
    const passages = evidence.map(clip => ({ kind: clip.kind, videoId: key, title: record.title, semantic: true, count: 1,
      matches: [{ quote: clip.text, startMs: clip.startMs }] }));
    result.push({ key, record, watchedAt, sources: [...sources, ...evidence.map(clip => clip.kind)], details: [], passages, semantic: true });
  }
  return result;
}

// 字面命中保留原文和时间。相同作品另有语义片段时补上，不覆盖同来源的精确命中。
export function mergeVideoMatches(keyword: VideoMatch[], semantic: VideoMatch[]) {
  if (!semantic.length) return keyword;
  const unseen = new Map(semantic.map(row => [row.key, row]));
  const rows = keyword.map(row => {
    const other = unseen.get(row.key);
    unseen.delete(row.key);
    const extra = other?.passages.filter(passage => !row.passages.some(hit => hit.kind === passage.kind));
    if (!extra?.length) return row;
    return { ...row, sources: [...new Set([...row.sources, ...extra.map(hit => hit.kind)])], passages: [...row.passages, ...extra] };
  });
  return [...rows, ...unseen.values()];
}
