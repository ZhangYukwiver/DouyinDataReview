import { useCallback, useEffect, useRef, useState } from "react";

type Page<T, C> = { items: T[]; next: C | null; total?: number };
type Feed<T> = { scope: string; items: T[]; total?: number; hasMore?: boolean; loading: boolean; error?: string };

/** Append pages within one filter/account, cancelling reads when that scope changes. */
export function useGalleryPages<T, C>(scope: string | null, first: C,
  read: (cursor: C, signal: AbortSignal) => Promise<Page<T, C>>, itemKey: (item: T) => string) {
  const config = useRef({ first, read, itemKey });
  config.current = { first, read, itemKey };
  const active = useRef<{
    scope: string; controller: AbortController; cursor: C | null; pending: boolean; failed: boolean;
    seenCursors: Set<string>; seenItems: Set<string>;
  } | null>(null);
  const [feed, setFeed] = useState<Feed<T>>();

  const load = useCallback(async (retry = false) => {
    const run = active.current;
    if (!run || run.scope !== scope || run.pending || run.cursor === null || (run.failed && !retry)) return;
    run.pending = true;
    run.failed = false;
    setFeed(previous => previous?.scope === run.scope ? { ...previous, error: undefined, loading: true }
      : { scope: run.scope, items: [], loading: true });
    const { read, itemKey } = config.current;
    try {
      while (run.cursor !== null) {
        const cursor = run.cursor;
        const page = await read(cursor, run.controller.signal);
        if (run.controller.signal.aborted) return;
        run.seenCursors.add(JSON.stringify(cursor));
        run.cursor = page.next !== null && !run.seenCursors.has(JSON.stringify(page.next)) ? page.next : null;
        const fresh = page.items.filter(item => {
          const id = itemKey(item);
          if (run.seenItems.has(id)) return false;
          run.seenItems.add(id);
          return true;
        });
        if (fresh.length || run.cursor === null) {
          setFeed(previous => ({ scope: run.scope, items: [...(previous?.scope === run.scope ? previous.items : []), ...fresh],
            total: page.total, hasMore: run.cursor !== null, loading: false }));
          break;
        }
      }
    } catch (cause) {
      if (run.controller.signal.aborted) return;
      run.failed = true;
      setFeed(previous => ({ scope: run.scope, items: previous?.items ?? [], total: previous?.total, loading: false,
        error: cause instanceof Error ? cause.message : "读取失败，请重试。" }));
    } finally { run.pending = false; }
  }, [scope]);

  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    active.current = { scope, controller, cursor: config.current.first, pending: false, failed: false,
      seenCursors: new Set(), seenItems: new Set() };
    void load();
    return () => { controller.abort(); active.current = null; };
  }, [scope, load]);

  return { feed: feed?.scope === scope ? feed : undefined, loadMore: () => void load(), retry: () => void load(true) };
}
