import { feedPlatformNames, type PlatformFeed, type PlatformFeedRecord } from "./platformFeed";

/** Each platform retains its own cursor and any unused videos from a longer page. */
export function createMixedFeed(sources: PlatformFeed[], onWarning: (message: string) => void) {
  const streams = sources.map(source => ({
    source, buffer: [] as PlatformFeedRecord[], cursor: null as string | null,
    ended: false, failure: "", reading: null as Promise<void> | null, emptyPages: 0, served: 0, cursors: new Set<string>(), ids: new Set<string>(),
  }));
  let page = 0;
  const pending = () => streams.some(s => s.buffer.length || (!s.ended && !s.failure));
  return {
    retry() { for (const stream of streams) { stream.failure = ""; stream.emptyPages = 0; } onWarning(""); },
    async read(_cursor: string, signal: AbortSignal) {
      for (const s of streams) {
        if (s.buffer.length || s.ended || s.failure || s.reading) continue;
        s.reading = (async () => {
          try {
            const batch = await s.source.read(s.cursor, signal);
            signal.throwIfAborted();
            for (const record of batch.items) {
              if (!record.url || record.mediaType === "live" || s.ids.has(record.id)) continue;
              s.ids.add(record.id); s.buffer.push(record);
            }
            s.ended = batch.next === null || s.cursors.has(batch.next);
            s.cursor = batch.next;
            if (batch.next !== null) s.cursors.add(batch.next);
            s.emptyPages = s.buffer.length ? 0 : s.emptyPages + 1;
            if (!s.ended && s.emptyPages >= 3) s.failure = feedPlatformNames[s.source.platform] + "暂时没有更多作品";
          } catch (error) {
            if (signal.aborted) return;
            s.failure = feedPlatformNames[s.source.platform] + "：" + (error instanceof Error ? error.message : "读取推荐失败");
          }
        })().finally(() => { s.reading = null; });
      }
      // Give nearby results a chance to interleave, without holding a playable
      // platform behind a slow login or a long-running recommendation request.
      while (!streams.some(s => s.buffer.length)) {
        const reads = streams.flatMap(s => s.reading ? [s.reading] : []);
        if (!reads.length) break;
        await Promise.race(reads);
        signal.throwIfAborted();
      }
      const rest = streams.flatMap(s => s.reading ? [s.reading] : []);
      if (rest.length && streams.some(s => s.buffer.length)) {
        // A platform that is still loading and already behind (e.g. Douyin's first
        // page vs. an instant Bilibili page) gets a longer wait, otherwise the
        // player's prefetch drains the fast platform one item at a time.
        const ahead = Math.max(...streams.map(s => s.served));
        const lagging = streams.some(s => s.reading && !s.buffer.length && s.served < ahead);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([Promise.all(rest), new Promise<void>(resolve => { timer = setTimeout(resolve, lagging ? 5000 : 180); })]); }
        finally { clearTimeout(timer); }
      }
      signal.throwIfAborted();
      const items: PlatformFeedRecord[] = [];
      // Yield a complete round before refilling the first exhausted source.
      while (streams.some(s => s.buffer.length)) {
        for (const stream of streams) if (stream.buffer.length) { items.push(stream.buffer.shift()!); stream.served++; }
        if (streams.some(s => !s.buffer.length && !s.ended && !s.failure)) break;
      }
      const failures = streams.map(s => s.failure).filter(Boolean).join("；");
      if (failures && !items.length && !pending()) throw new Error(failures);
      onWarning(failures);
      return { items, next: pending() || failures ? String(++page) : null };
    },
  };
}
