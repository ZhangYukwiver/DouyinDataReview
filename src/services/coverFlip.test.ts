import { describe, expect, it } from "vitest";
import type { PersonalVideoRecord } from "../domain/personalRecords";
import { activeSection, flipSections, flipTopIndex } from "./coverFlip";

const record = (id: number, occurredAt: string | null): PersonalVideoRecord => ({ id: String(id), title: "", author: null, occurredAt, url: null });

describe("flipSections", () => {
  it("marks where each month starts, telling years apart and skipping undated records", () => {
    const sections = flipSections([
      record(0, null), record(1, "2027-01-15T04:00:00Z"), record(2, "2026-12-15T04:00:00Z"),
      record(3, "2026-12-10T04:00:00Z"), record(4, "2026-01-10T04:00:00Z"),
    ], true);
    expect(sections.map(({ label, index }) => [label, index])).toEqual([["2027.01", 1], ["2026.12", 2], ["2026.01", 4]]);
  });

  it("splits liked and favorite lists by position and never by their playback dates", () => {
    const list = Array.from({ length: 142 }, (_, index) => record(index, "2026-12-15T04:00:00Z"));
    expect(flipSections(list, false).map((section) => section.label)).toEqual(["第 1 条", "第 51 条", "第 101 条"]);
    expect(flipSections(Array.from({ length: 70_000 }, (_, index) => record(index, null)), false).length).toBeLessThanOrEqual(12);
    expect(flipSections([], false)).toEqual([]);
  });

  it("keeps the landing row when the browser nudges the scroll position by a few pixels", () => {
    const row = { start: 68, length: 140 };
    expect(flipTopIndex(68 + 36 * 140 - 2, row, 11)).toBe(396);
    expect(flipTopIndex(68 + 36 * 140 + 60, row, 11)).toBe(396);
    expect(flipTopIndex(0, row, 11)).toBe(0);
  });

  it("finds the section holding the top row", () => {
    const sections = flipSections(Array.from({ length: 142 }, (_, index) => record(index, null)), false);
    expect(activeSection(sections, 0)?.index).toBe(0);
    expect(activeSection(sections, 50)?.index).toBe(50);
    expect(activeSection(sections, 99)?.index).toBe(50);
    expect(activeSection([], 5)).toBeNull();
  });
});
