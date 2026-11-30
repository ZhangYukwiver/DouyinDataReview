import { describe, expect, it } from "vitest";
import { historySource, watchTimeline, type TimelineCard } from "./watchTimeline";

const card = (title: string, day: string): TimelineCard => ({
  id: title, title, author: null, occurredAt: day, url: null, occurrenceKey: title + day,
});

describe("aggregate viewing history", () => {
  it("merges uneven pages, deduplicates overlapping snapshots and preserves older online watches", async () => {
    const shared = card("shared", "2026-11-01");
    const local = historySource(0, async () => ({
      items: [card("newest", "2026-11-29"), shared, card("oldest local", "2026-10-05")], next: null,
    }));
    const onlinePages = [
      [shared, card("online October", "2026-10-15")],
      [card("online September", "2026-09-02")],
    ];
    const reads: number[] = [];
    const online = historySource(0, async cursor => {
      reads.push(cursor);
      return { items: onlinePages[cursor]!, next: cursor === 0 ? 1 : null };
    });
    const load = watchTimeline([local, online], 2);
    const first = await load(0);
    expect(reads).toEqual([0]);
    let page = first;
    const result = [...first.items];
    while (page.next !== null) {
      page = await load(page.next);
      result.push(...page.items);
    }
    expect(result.map(item => item.title)).toEqual(["newest", "shared", "online October", "oldest local", "online September"]);
    expect(reads).toEqual([0, 1]);
  });

  it("retains the pending row on retry and stops on a repeated cursor", async () => {
    let failed = false;
    const remote = historySource(0, async cursor => {
      if (cursor === 1 && !failed) { failed = true; throw Error("offline"); }
      return { items: [card(String(cursor), String(2 - cursor))], next: 1 };
    });
    const load = watchTimeline([remote], 3);
    await expect(load(0)).rejects.toThrow("offline");
    const retried = await load(0);
    expect(retried.items.map(item => item.id)).toEqual(["0", "1"]);
    expect(retried.next).toBeNull();
  });
});
