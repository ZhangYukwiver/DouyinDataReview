import { describe, expect, it } from "vitest";
import { formatKuaishouCount, formatKuaishouDuration, KUAISHOU_HOT_CHANNELS, KUAISHOU_QUALITIES } from "./kuaishou";

describe("kuaishou frontend service helpers", () => {
  it("formats numeric counts and fallback strings cleanly", () => {
    expect(formatKuaishouCount(512)).toBe("512");
    expect(formatKuaishouCount(12_500)).toBe("1.3万");
    expect(formatKuaishouCount(250_000_000)).toBe("2.5亿");
    expect(formatKuaishouCount(null, "3.2w")).toBe("3.2w");
    expect(formatKuaishouCount(null, null)).toBe("—");
  });

  it("formats video durations in milliseconds", () => {
    expect(formatKuaishouDuration(65_000)).toBe("1:05");
    expect(formatKuaishouDuration(9_000)).toBe("0:09");
    expect(formatKuaishouDuration(null)).toBe("");
    expect(formatKuaishouDuration(0)).toBe("");
  });

  it("exposes supported qualities and hot channels", () => {
    expect(KUAISHOU_QUALITIES.map((q) => q.value)).toEqual(["auto", "highest", "1080p", "720p", "smallest"]);
    expect(KUAISHOU_HOT_CHANNELS[0]).toEqual({ id: "00", label: "热推" });
  });
});
