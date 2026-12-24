import { describe, expect, it } from "vitest";
import type { PersonalVideoRecord } from "../domain/personalRecords";
import { repeatedWorks, workKey } from "./recordDuplicates";

const record = (id: string, video: string | null, title = ""): PersonalVideoRecord => ({ id, title, author: null, occurredAt: null, url: video && `https://www.douyin.com/video/${video}` });
const seen = (id: string, video: string, minute: number) => ({ ...record(id, video), occurredAt: new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString() });
const ids = (list: PersonalVideoRecord[]) => list.map((item) => item.id);

describe("repeatedWorks", () => {
  it("finds works present in both lists, keeping the current list's order", () => {
    const liked = [record("l1", "101"), record("l2", "102"), record("l3", "103")];
    const saved = [record("s3", "103"), { ...record("s1", null), videoId: "101" }, record("s9", "109")];
    expect(ids(repeatedWorks(liked, saved).records)).toEqual(["l1", "l3"]);
    expect(repeatedWorks(liked, []).records).toEqual([]);
  });

  it("collapses repeated watches to the first row, most watched first", () => {
    const { records, times } = repeatedWorks([seen("a", "1", 0), seen("b", "2", 60), seen("c", "2", 0), seen("d", "3", 90), seen("e", "3", 45), seen("f", "3", 0), seen("g", "4", 0)]);
    expect(ids(records)).toEqual(["d", "b"]);
    expect(records.map((item) => times.get(workKey(item)))).toEqual([3, 2]);
  });

  it("counts rows a few minutes apart as one watch and ignores rows without a time", () => {
    const { records, times } = repeatedWorks([seen("a", "1", 8), seen("b", "1", 4), seen("c", "1", 0), seen("d", "2", 100), seen("e", "2", 95), seen("f", "2", 0), record("g", "3"), record("h", "3")]);
    expect(ids(records)).toEqual(["d"]);
    expect(times.get("2")).toBe(2);
  });

  it("does not guess from titles or merge records that carry no work id", () => {
    expect(repeatedWorks([record("a", "1", "同一句文案"), record("b", "2", "同一句文案"), record("c", null, "同一句文案"), record("d", null, "同一句文案")]).records).toEqual([]);
  });
});
