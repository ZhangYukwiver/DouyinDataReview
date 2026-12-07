import { describe, expect, it } from "vitest";

import type { PlatformAccount, PlatformDirectory } from "../../services/contentWorkspace";
import {
  connectedTotalsPlatforms,
  hasMultiPlatformConnected,
  isBilibiliSpace,
  isDouyinSpace,
  isKuaishouSpace,
  isPlatformAccountConnected,
  isReportSide,
  isReportView,
  reportChipViews,
  sideOf,
} from "./workspaceViews";

function account(patch: Partial<PlatformAccount> = {}): PlatformAccount {
  return {
    id: "default",
    uid: null,
    nickname: null,
    avatar: null,
    note: null,
    loggedIn: false,
    lastSyncedAt: null,
    ...patch,
  };
}

function directoryOf(patch: {
  douyin?: PlatformAccount[];
  bilibili?: PlatformAccount[];
  kuaishou?: PlatformAccount[];
  heybox?: PlatformAccount[];
} = {}): PlatformDirectory {
  const douyin = patch.douyin ?? [account()];
  const bilibili = patch.bilibili ?? [account()];
  const kuaishou = patch.kuaishou ?? [account()];
  return {
    douyin: { activeId: douyin[0]?.id ?? null, accounts: douyin },
    bilibili: { activeId: bilibili[0]?.id ?? null, accounts: bilibili },
    kuaishou: { activeId: kuaishou[0]?.id ?? null, accounts: kuaishou },
    ...(patch.heybox ? { heybox: { activeId: patch.heybox[0]?.id ?? null, accounts: patch.heybox } } : {}),
  };
}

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

  it("offers 多平台总览看板 / 抖音单平台年度报告 on the report page, and only 抖音单平台年度报告 off the web", () => {
    expect(reportChipViews("reportAll", "highlights", true)).toEqual([
      { key: "all", label: "多平台总览看板", view: "reportAll", on: true },
      { key: "douyin", label: "抖音单平台年度报告", view: "highlights", on: false },
    ]);
    expect(reportChipViews("summary", "summary", true).map((chip) => [chip.key, chip.on])).toEqual([["all", false], ["douyin", true]]);
    // 「抖音单平台年度报告」只回到抖音的报告页
    expect(reportChipViews("reportAll", "reportAll", true)[1]!.view).toBe("summary");
    expect(reportChipViews("summary", "summary", false)).toEqual([{ key: "douyin", label: "抖音单平台年度报告", view: "summary", on: true }]);
  });

  it("hides the home multi-platform entry for single-platform users and shows it once at least two totals platforms are connected", () => {
    expect(isPlatformAccountConnected(null)).toBe(false);
    expect(isPlatformAccountConnected(account())).toBe(false);
    expect(isPlatformAccountConnected(account({ loggedIn: true }))).toBe(true);
    expect(isPlatformAccountConnected(account({ uid: "bili-1" }))).toBe(true);
    expect(isPlatformAccountConnected(account({ lastSyncedAt: "2026-06-01T00:00:00Z" }))).toBe(true);

    // 1. 仅抖音单平台，未装其他平台包 → 隐藏
    expect(hasMultiPlatformConnected({
      douyinConnected: true,
      biliEnabled: false,
      kuaishouEnabled: false,
      directory: directoryOf({ douyin: [account({ loggedIn: true })] }),
    })).toBe(false);

    // 2. 装了 B 站/快手按需包，但从未登录也未同步过快照 → 仍算单平台，隐藏
    expect(hasMultiPlatformConnected({
      douyinConnected: true,
      biliEnabled: true,
      kuaishouEnabled: true,
      directory: directoryOf({ douyin: [account({ loggedIn: true })] }),
    })).toBe(false);

    // 3. 抖音 + B 站已登录且 B 站包启用 → 多平台，展示
    expect(connectedTotalsPlatforms({
      douyinConnected: true,
      biliEnabled: true,
      kuaishouEnabled: false,
      directory: directoryOf({ bilibili: [account({ loggedIn: true, uid: "42" })] }),
    })).toEqual(["douyin", "bilibili"]);
    expect(hasMultiPlatformConnected({
      douyinConnected: true,
      biliEnabled: true,
      kuaishouEnabled: false,
      directory: directoryOf({ bilibili: [account({ loggedIn: true, uid: "42" })] }),
    })).toBe(true);

    // 4. 抖音 + 快手曾同步过快照（即使当前未在线登录）且快手包启用 → 多平台，展示
    expect(hasMultiPlatformConnected({
      douyinConnected: true,
      biliEnabled: false,
      kuaishouEnabled: true,
      directory: directoryOf({ kuaishou: [account({ lastSyncedAt: "2026-06-01T12:00:00Z" })] }),
    })).toBe(true);

    // 5. B 站有历史同步记录但按需平台包已卸载/关闭 → 不计入跨平台，隐藏
    expect(hasMultiPlatformConnected({
      douyinConnected: true,
      biliEnabled: false,
      kuaishouEnabled: false,
      directory: directoryOf({ bilibili: [account({ loggedIn: true, lastSyncedAt: "2026-06-01T12:00:00Z" })] }),
    })).toBe(false);

    // 6. 导入抖音官方档案模式：即使装了并登录了 B 站/快手，也不混入其他平台 → 隐藏
    expect(hasMultiPlatformConnected({
      archiveMode: true,
      douyinConnected: true,
      biliEnabled: true,
      kuaishouEnabled: true,
      directory: directoryOf({
        bilibili: [account({ loggedIn: true })],
        kuaishou: [account({ loggedIn: true })],
      }),
    })).toBe(false);

    // 7. 仅 B 站 + 快手均已接入（无抖音） → 已接入 2 个平台，展示
    expect(connectedTotalsPlatforms({
      douyinConnected: false,
      biliEnabled: true,
      kuaishouEnabled: true,
      directory: directoryOf({
        bilibili: [account({ loggedIn: true })],
        kuaishou: [account({ uid: "ks-9" })],
      }),
    })).toEqual(["bilibili", "kuaishou"]);
    expect(hasMultiPlatformConnected({
      douyinConnected: false,
      biliEnabled: true,
      kuaishouEnabled: true,
      directory: directoryOf({
        bilibili: [account({ loggedIn: true })],
        kuaishou: [account({ uid: "ks-9" })],
      }),
    })).toBe(true);

    // 8. 仅接入抖音 + 小黑盒（小黑盒不参与跨平台合计）→ 隐藏
    expect(hasMultiPlatformConnected({
      douyinConnected: true,
      biliEnabled: false,
      kuaishouEnabled: false,
      directory: directoryOf({
        douyin: [account({ loggedIn: true })],
        heybox: [account({ loggedIn: true })],
      }),
    })).toBe(false);
  });
});
