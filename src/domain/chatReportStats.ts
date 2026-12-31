import { topWords } from "./chatMemorial";
import { splitChatEmoji } from "./chatEmoji";
import type { ChatComment, ChatMessage, ChatShare } from "./chatRecords";
import { SPARK_LIT_DAYS, type Spark } from "./chatSparks";

export type ReportRole = "self" | "peer" | "unknown" | "system";
export interface ReportMessage {
  id: string;
  senderId: string | null;
  senderName: string | null;
  role: ReportRole;
  type: ChatMessage["type"];
  sentAt: string | null;
  /** Exporter's local civil time, including historical DST. */
  localTime: string | null;
  text: string | null;
  image: string | null;
  poster: string | null;
  durationSeconds: number | null;
  transcription: NonNullable<ChatMessage["voiceTranscription"]>["status"] | null;
  share: (Pick<ChatShare, "kind" | "multiImage" | "location" | "buttonText" | "subtitle" | "title" | "author" | "url"> &
    { cover: string | null; work: boolean }) | null;
  comment: (Pick<ChatComment, "id" | "author" | "text" | "mediaType" | "sourceType"> & { image: string | null }) | null;
}

export interface ReportDateGroup { date: string | null; start: number; end: number }
export interface ReportChapter { kind: "first" | "busiest" | "call" | "latest" | "share" | "recent" | "conversation"; messageId: string; start: number; end: number }
const ratio = (count: number, total: number) => total ? count / total : null;
const counts = () => ({ self: 0, peer: 0, unknown: 0 });
function proportions(parties: ReturnType<typeof counts>) {
  const known = parties.self + parties.peer;
  return { ...parties, known, selfRatio: ratio(parties.self, known), peerRatio: ratio(parties.peer, known) };
}
function median(values: number[]) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return (values[mid]! + values[Math.floor((values.length - 1) / 2)]!) / 2;
}
function increment(map: Map<string, number>, key: string) { map.set(key, (map.get(key) ?? 0) + 1); }
function ranked(map: Map<string, number>, limit: number) {
  return [...map].sort(([a, n], [b, m]) => m - n || a.localeCompare(b, "zh-CN")).slice(0, limit);
}
function anchor(m: ReportMessage) {
  return { messageId: m.id, sentAt: m.sentAt, localTime: m.localTime, role: m.role, senderId: m.senderId, senderName: m.senderName,
    text: m.type === "share" ? m.share?.title || m.text : m.text };
}

/** Sorted by instant then ID, followed by undated records. Group/fragment ranges are [start, end). */
export function summarizeChatReport(messages: readonly ReportMessage[], spark: Spark | null, anonymized: boolean) {
  const days = new Map<string, { count: number; index: number }>();
  const dateIndex: ReportDateGroup[] = [];
  const bySender = counts(), openers = counts(), shareSenders = counts();
  const openingDays = new Set<number>();
  const replies = { self: [] as number[], peer: [] as number[] };
  const authors = new Map<string, number>(), emoji = new Map<string, number>();
  const hours = Array<number>(24).fill(0);
  let first = -1, latest = -1, recent = -1, latestClock = "", longestCall = -1, firstShare = -1;
  let firstCallId: string | null = null;
  let firstCandidates = 0, onlyCandidate = -1;
  let system = 0, timed = 0, night = 0, shares = 0, calls = 0, knownCalls = 0, seconds = 0;
  let stickers = 0, images = 0, voices = 0;
  for (const [i, m] of messages.entries()) {
    const day = m.localTime?.slice(0, 10) ?? null;
    const last = dateIndex.at(-1);
    if (last && last.date === day) last.end++;
    else dateIndex.push({ date: day, start: i, end: i + 1 });
    if (m.role === "system") { system++; continue; }
    bySender[m.role]++;
    if (m.type === "image") images++;
    if (m.type === "sticker") stickers++;
    if (m.type === "voice") voices++;
    for (const p of splitChatEmoji(m.text ?? "")) if ("emoji" in p) increment(emoji, p.emoji);
    if (m.type === "share" && m.share?.work) {
      shares++;
      shareSenders[m.role]++;
      if (m.share.author) increment(authors, m.share.author);
      if (firstShare < 0) firstShare = i;
    }
    if (m.type === "call") {
      firstCallId ??= m.id;
      calls++;
      if (m.durationSeconds !== null) {
        knownCalls++;
        seconds += m.durationSeconds;
        if (longestCall < 0 || m.durationSeconds > messages[longestCall]!.durationSeconds!) longestCall = i;
      }
    }
    if ((m.type === "text" && m.text?.trim()) || (m.type === "share" && m.share?.title?.trim())) {
      firstCandidates++;
      onlyCandidate = i;
      if (m.localTime && first < 0) first = i;
    }
    if (!m.localTime || !day) continue;
    recent = i;
    const hour = Number(m.localTime.slice(11, 13));
    timed++;
    hours[hour] = hours[hour]! + 1;
    if (hour >= 21 || hour < 5) night++;
    const clock = (hour < 5 ? "1" : "0") + m.localTime.slice(11);
    if (clock > latestClock) { latest = i; latestClock = clock; }
    const daily = days.get(day);
    if (daily) daily.count++;
    else days.set(day, { count: 1, index: i });
    const openingDay = Date.parse(day) - (hour < 5 ? 86_400_000 : 0);
    if (!openingDays.has(openingDay)) { openingDays.add(openingDay); openers[m.role]++; }
    const prev = messages[i - 1];
    if ((m.role === "self" || m.role === "peer") && prev?.sentAt &&
      (prev.role === "self" || prev.role === "peer") && m.role !== prev.role) {
      replies[m.role].push((Date.parse(m.sentAt!) - Date.parse(prev.sentAt)) / 1000);
    }
  }
  let busiest: { date: string; count: number; index: number } | null = null;
  let longestRun: { start: string; end: string; days: number } | null = null;
  let previousDay = "", runStart = "", run = 0;
  for (const [date, day] of days) {
    if (!busiest || day.count > busiest.count) busiest = { date, ...day };
    if (Date.parse(date) - Date.parse(previousDay) === 86_400_000) run++;
    else { run = 1; runStart = date; }
    if (!longestRun || run > longestRun.days) longestRun = { start: runStart, end: date, days: run };
    previousDay = date;
  }
  // A sole undated utterance is identifiable. Several undated utterances have no reliable first.
  if (first < 0 && firstCandidates === 1) first = onlyCandidate;
  const peakCount = Math.max(...hours);
  const wordCloud = anonymized ? [] : topWords(messages, 60);
  const stats = {
    total: messages.length, system, bySender: proportions(bySender), timed, hours,
    peakHour: timed ? hours.indexOf(peakCount) : null, peakCount, night, nightRatio: ratio(night, timed),
    latest: latest < 0 ? null : anchor(messages[latest]!), firstLine: first < 0 ? null : anchor(messages[first]!),
    topWords: wordCloud.slice(0, 8), wordCloud,
    firstMessageIds: { call: firstCallId, sharedWork: messages[firstShare]?.id ?? null },
    topEmoji: ranked(emoji, 6).map(([code, count]) => ({ code, count })), stickers, images, voices,
    shares: { count: shares, bySender: proportions(shareSenders), authors: ranked(authors, 5).map(([name, count]) => ({ name, count })) },
    calls: { count: calls, known: knownCalls, knownSeconds: knownCalls || !calls ? seconds : null,
      longest: longestCall < 0 ? null : { ...anchor(messages[longestCall]!), seconds: messages[longestCall]!.durationSeconds! } },
    longestRun, spark: spark ? { days: spark.state === "broken" || (spark.official === undefined && spark.days < SPARK_LIT_DAYS) ? 0 : spark.days,
      runDays: spark.days, state: spark.state,
      source: spark.official !== undefined ? "official" as const : "local" as const } : null,
    busiestDay: busiest && { date: busiest.date, count: busiest.count, messageId: messages[busiest.index]!.id },
    openers: proportions(openers), replies: {
      self: { samples: replies.self.length, medianSeconds: median(replies.self) },
      peer: { samples: replies.peer.length, medianSeconds: median(replies.peer) },
    },
  };
  const chapters: ReportChapter[] = [];
  const candidates: [ReportChapter["kind"], number][] = [["first", first], ["call", longestCall], ["busiest", busiest?.index ?? -1],
    ["latest", latest], ["share", firstShare]];
  function addChapter(kind: ReportChapter["kind"], index: number) {
    if (index < 0) return;
    const m = messages[index]!;
    const near = (other?: ReportMessage) => other?.sentAt && m.sentAt &&
      other.localTime?.slice(0, 10) === m.localTime?.slice(0, 10) && Math.abs(Date.parse(other.sentAt) - Date.parse(m.sentAt)) <= 600_000;
    const start = near(messages[index - 1]) ? index - 1 : index;
    const end = near(messages[index + 1]) ? index + 2 : index + 1;
    if (!chapters.some(c => (c.start < end && start < c.end) || near(messages[c.start]) || near(messages[c.end - 1]))) {
      chapters.push({ kind, messageId: m.id, start, end });
    }
  }
  for (const [kind, index] of candidates) addChapter(kind, index);
  if (chapters.length < 3) addChapter("recent", recent);
  for (const day of days.values()) {
    if (chapters.length >= 3) break;
    addChapter("conversation", day.index);
  }
  chapters.sort((a, b) => a.start - b.start);
  return { stats, dateIndex, chapters, activeDays: days.size };
}
