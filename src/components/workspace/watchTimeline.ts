import type { GalleryItem } from "./LibraryMediaGallery";

export type TimelineCard = GalleryItem & { onlineVideo?: { accountId: string; bvid: string }; matchesSearch?: boolean };
type Batch<C> = { items: TimelineCard[]; next: C | null };

/** Hold one page from each source so a busy platform cannot hide an older, sparsely populated one. */
export function historySource<C>(first: C, read: (cursor: C) => Promise<Batch<C>>) {
  let cursor: C | null = first;
  const seen = new Set<string>();
  const source = {
    items: [] as TimelineCard[],
    get done() { return !source.items.length && cursor === null; },
    async fill() {
      while (!source.items.length && cursor !== null) {
        const page = await read(cursor);
        seen.add(JSON.stringify(cursor));
        cursor = page.next !== null && !seen.has(JSON.stringify(page.next)) ? page.next : null;
        source.items = page.items;
      }
    },
  };
  return source;
}

export function watchTimeline(sources: ReturnType<typeof historySource>[], pageSize: number) {
  // Keep a partially assembled page when a source fails so retry resumes without skipping those records.
  let pending: TimelineCard[] = [];
  let inspected = 0;
  const seen = new Set<string>();
  return async (offset: number) => {
    while (inspected < pageSize) {
      const fills = await Promise.allSettled(sources.filter(source => !source.done && !source.items.length).map(source => source.fill()));
      for (const result of fills) if (result.status === "rejected") throw result.reason;
      let newest: (typeof sources)[number] | undefined;
      for (const source of sources) {
        if (source.items.length && (!newest || (source.items[0]!.occurredAt ?? "") > (newest.items[0]!.occurredAt ?? ""))) newest = source;
      }
      if (!newest) break;
      const record = newest.items.shift()!;
      inspected++;
      const key = record.occurrenceKey ?? record.id;
      if (record.matchesSearch === false || seen.has(key)) continue;
      seen.add(key);
      pending.push(record);
    }
    const items = pending;
    const next = sources.every(source => source.done) ? null : offset + inspected;
    pending = [];
    inspected = 0;
    return { items, next };
  };
}
