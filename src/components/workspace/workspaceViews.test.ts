import { describe, expect, it } from "vitest";

import { isBilibiliSpace, isDouyinSpace, isKuaishouSpace, isReportSide, isReportView, reportChipViews, sideOf } from "./workspaceViews";

describe("workspace views", () => {
  it("puts 全部 under 报告 in the sidebar without making it a douyin page", () => {
    expect(sideOf("reportAll")).toBe("report");
    expect(isReportSide("reportAll")).toBe(true);
    // 不是抖音报告：不出抖音凭据横幅、换号条、持续报告页签、重读内容年志
    expect(isReportView("reportAll")).toBe(false);
    expect(isDouyinSpace("reportAll")).toBe(false);
    expect(isBilibiliSpace("reportAll")).toBe(false);
    expect(isKuaishouSpace("reportAll")).toBe(false);
  });

  it("keeps the douyin report pages and platform views mapped correctly", () => {
    for (const view of ["summary", "highlights"] as const) {
      expect(sideOf(view)).toBe("report");
      expect(isReportView(view)).toBe(true);
      expect(isReportSide(view)).toBe(true);
      expect(isDouyinSpace(view)).toBe(true);
    }
    expect(sideOf("watch_history")).toBe("catalog");
    expect(sideOf("bilibiliFeed")).toBe("feed");
    expect(sideOf("kuaishouCreator")).toBe("creator");
    expect(sideOf("heybox")).toBe("catalog");
    expect(sideOf("allFeed")).toBe("feed");
    expect(sideOf("studio")).toBe("chat");
    expect(sideOf("home")).toBe("report");
    expect(sideOf("me")).toBe("sources");
    expect(sideOf("search")).toBe("explore");
    expect(sideOf("douyinKnowledge")).toBe("knowledge");
    expect(isKuaishouSpace("kuaishouFeed")).toBe(true);
    expect(isReportSide("catalog")).toBe(false);
  });

  it("offers 全部 / 抖音 on the report page, and only 抖音 off the web", () => {
    expect(reportChipViews("reportAll", "highlights", true)).toEqual([
      { key: "all", label: "全部", view: "reportAll", on: true },
      { key: "douyin", label: "抖音", view: "highlights", on: false },
    ]);
    expect(reportChipViews("summary", "summary", true).map((chip) => [chip.key, chip.on])).toEqual([["all", false], ["douyin", true]]);
    // 「抖音」只回到抖音的报告页
    expect(reportChipViews("reportAll", "reportAll", true)[1]!.view).toBe("summary");
    expect(reportChipViews("summary", "summary", false)).toEqual([{ key: "douyin", label: "抖音", view: "summary", on: true }]);
  });
});
