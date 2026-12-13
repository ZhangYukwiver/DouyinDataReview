import { describe, expect, it, vi } from "vitest";
import { applyGroupProfiles, extendLiveHistory, type LivePage } from "./chatLive";
import type { ChatMessage } from "../domain/chatRecords";

const DAY = 86_400_000;
const now = Date.parse("2026-11-14T12:00:00Z");
const message = (id: number): ChatMessage => ({ id: String(id), conversationId: "g", conversationType: "group", conversationName: null,
  senderId: "a", senderName: null, sentAt: new Date(now - id * DAY).toISOString(), type: "text", text: null, mediaUrl: null, share: null, callDurationSeconds: null });

// 每页 10 条、一天一条，共 100 天
function pages() {
  return vi.fn(async (before: string | null): Promise<LivePage> => {
    const start = before ? Number(before) : 0;
    const messages = Array.from({ length: 10 }, (_, index) => message(start + index));
    const more = start + 10 < 100;
    return { messages, hasMore: more, cursor: more ? String(start + 10) : null };
  });
}

describe("extendLiveHistory", () => {
  it("updates earlier and later messages by sender ID without changing order or rewriting system rows", () => {
    const rows = [message(3), { ...message(2), senderId: "b" }, { ...message(1), type: "system" as const }, message(0)];
    const refreshed = applyGroupProfiles(rows, [{ senderId: "a", senderName: "群名片", senderAvatarUrl: "https://p3.douyinpic.com/a.jpg" }]);
    expect(refreshed.map(row => [row.id, row.senderName])).toEqual([["3", "群名片"], ["2", null], ["1", null], ["0", "群名片"]]);
    expect(refreshed[0]?.senderAvatarUrl).toBe("https://p3.douyinpic.com/a.jpg");
    expect(rows[0]?.senderName).toBeNull();
  });
  it("pages back until the range start, then continues from where it stopped", async () => {
    const load = pages();
    const month = await extendLiveHistory(load, null, now - 25 * DAY);
    expect(load).toHaveBeenCalledTimes(3);
    expect(month.messages[0]?.id).toBe("29");
    expect(month.messages.at(-1)?.id).toBe("0");
    const all = await extendLiveHistory(load, month, 0);
    expect(load.mock.calls.slice(3).map(([before]) => before)).toEqual(["30", "40", "50", "60", "70", "80", "90"]);
    expect(all).toMatchObject({ complete: true, cursor: null });
    expect(all.messages).toHaveLength(100);
    // 已经覆盖的短范围不再请求
    await extendLiveHistory(load, all, now - 7 * DAY);
    expect(load).toHaveBeenCalledTimes(10);
  });
  it("retains an inclusive date boundary, updates duplicates and keeps undated messages", async () => {
    const earlier = { ...message(20), sentAt: null };
    const boundary = { ...message(1), text: "updated" };
    const load = vi.fn()
      .mockResolvedValueOnce({ messages: [message(0), message(1)], hasMore: true, cursor: "1" })
      .mockResolvedValueOnce({ messages: [earlier, boundary, message(2), message(2)], hasMore: true, cursor: "2" });
    const partial = await extendLiveHistory(load, null, now - DAY);
    expect(partial.messages).toEqual([earlier, message(2), boundary, message(0)]);
    expect(partial.cursor).toBe("2");
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("keeps completed pages on cancellation and resumes from the last accepted cursor", async () => {
    const stop = new AbortController();
    const load = pages();
    const progress = vi.fn();
    await expect(extendLiveHistory(async before => {
      if (before === "20") stop.abort();
      return load(before);
    }, null, 0, { signal: stop.signal, onPage: progress })).rejects.toThrow();
    const saved = progress.mock.lastCall?.[0];
    expect(saved.messages).toHaveLength(20);
    expect(saved.cursor).toBe("20");
    const next = await extendLiveHistory(load, saved, now - 25 * DAY);
    expect(next.messages).toHaveLength(30);
    expect(saved.messages).toHaveLength(20);
    expect(load.mock.calls.map(([before]) => before)).toEqual([null, "10", "20", "20"]);
  });
  it("stops when cancelled", async () => {
    const stop = new AbortController();
    const load = pages();
    await expect(extendLiveHistory(load, null, 0, { signal: stop.signal, onPage: () => stop.abort() })).rejects.toThrow();
    expect(load).toHaveBeenCalledTimes(1);
  });
});
