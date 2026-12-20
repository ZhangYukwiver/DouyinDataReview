import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BorrowedContext } from "../../../collector/browserConnection.mjs";
import { waitForBrowserLogin } from "../../../collector/browserLogin.mjs";
import { DouyinCollector } from "../../../collector/douyinCollector.mjs";
import { CollectorStore } from "../../../collector/store.mjs";

export async function collect(browser) {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), "douyin-annual-"));
  // 使用独立账号槽，采集器在导入时绑定本次扫码确认的 uid，后续每批都校验同一个号。
  const collector = new DouyinCollector({ dataDirectory, store: new CollectorStore(dataDirectory), account: { id: "annual" } });
  const cancel = () => {
    collector.stopSync();
    void browser.close();
  };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    await collector.initialize();
    const context = new BorrowedContext(await browser.newContext({ viewport: null, locale: "zh-CN" }));
    const connection = {
      browser: "app", context,
      get connected() { return browser.isConnected(); },
      disconnect: () => browser.close(),
    };
    const page = await context.newPage();
    console.log("请用抖音 App 在新窗口扫码，核对本人账号并确认登录。");
    await page.goto("https://www.douyin.com/user/self", { waitUntil: "domcontentloaded", timeout: 45000 });
    const identity = await waitForBrowserLogin(connection, page, (ctx, tab) => collector.hasLoginSession(ctx, tab));
    console.log("已登录，正在核对本次会话。请保持登录窗口打开直至自动关闭。");
    await collector.attachExternalBrowser(connection, identity, page, { videos: true, chat: false });
    // 三类一起同步还会读评论回复。分两批调用，沿用采集器的翻页、重试和完成标记。
    for (const types of [["watch_history"], ["liked_videos", "favorite_videos"]]) {
      console.log(types.length === 1 ? "正在读取观看历史…" : "正在读取喜欢和收藏…");
      if (!collector.startSync({ mode: "full_records", types })) throw new Error("collector_busy");
      await collector.syncPromise;
      const status = collector.getStatus();
      if (status.state !== "complete") throw new Error(status.code || "collection_incomplete");
    }
    return collector.getSnapshot();
  } finally {
    try {
      await collector.shutdown();
    } finally {
      await rm(dataDirectory, { recursive: true, force: true });
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
    }
  }
}
