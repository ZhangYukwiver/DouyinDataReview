import { existsSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { BorrowedContext } from "../collector/browserConnection.mjs";
import { DouyinCollector } from "../collector/douyinCollector.mjs";
import { MyCommentStore } from "../collector/myComments.mjs";
import { collect } from "../skills/douyin-annual-report/scripts/collect.mjs";

afterEach(() => vi.restoreAllMocks());

function login() {
  const page = { goto: vi.fn(), isClosed: () => false, evaluate: async () => ({ uid: "54321" }) };
  const browser = { newContext: async () => ({}), isConnected: () => true, close: vi.fn() };
  vi.spyOn(BorrowedContext.prototype, "newPage").mockResolvedValue(page);
  vi.spyOn(DouyinCollector.prototype, "hasLoginSession").mockResolvedValue(true);
  const attach = vi.spyOn(DouyinCollector.prototype, "attachExternalBrowser").mockImplementation(
    async function (connection, identity, _page, readPermissions) {
      this.externalSource = { readPermissions };
      await this.applyAccountIdentity(identity);
      await connection.disconnect();
    },
  );
  return { browser, attach };
}

it("binds a single login, collects the three lists without comments or chat and removes temporary data", async () => {
  const { browser, attach } = login();
  const comments = vi.spyOn(MyCommentStore.prototype, "update").mockResolvedValue();
  const chat = vi.spyOn(DouyinCollector.prototype, "startChatObservation").mockReturnValue(false);
  const proto = DouyinCollector.prototype;
  const api = vi.spyOn(proto, "ensureDirectApi").mockResolvedValue({ request: async () => ({ data: [], has_more: 0 }) });
  vi.spyOn(proto, "readDirectHistory").mockResolvedValue({
    status_code: 0, aweme_list: [{ aweme_id: "history" }], aweme_date: { history: 1700000000 }, has_more: 0,
  });
  vi.spyOn(proto, "collectDirectList").mockImplementation(async (_api, type, onPage) => {
    await onPage({ status_code: 0, aweme_list: [{ aweme_id: type }], has_more: 0 }, 1);
    return 1;
  });

  const snapshot = await collect(browser);
  expect(attach).toHaveBeenCalledOnce();
  expect(attach.mock.calls[0][3]).toEqual({ videos: true, chat: false });
  expect(api.mock.contexts.map(instance => instance.accountUid)).toEqual(["54321", "54321"]);
  expect(snapshot.directSync).toEqual({ watch_history: true, liked_videos: true, favorite_videos: true });
  for (const list of Object.values(snapshot.records)) expect(list).toHaveLength(1);
  expect(comments).not.toHaveBeenCalled();
  expect(chat).not.toHaveBeenCalled();
  expect(existsSync(attach.mock.contexts[0].dataDirectory)).toBe(false);
});

it("stops before reading records and cleans up when the login fails", async () => {
  const { browser, attach } = login();
  attach.mockRejectedValueOnce(new Error("account_mismatch"));
  const sync = vi.spyOn(DouyinCollector.prototype, "startSync");
  await expect(collect(browser)).rejects.toThrow("account_mismatch");
  expect(sync).not.toHaveBeenCalled();
  expect(existsSync(attach.mock.contexts[0].dataDirectory)).toBe(false);
});
