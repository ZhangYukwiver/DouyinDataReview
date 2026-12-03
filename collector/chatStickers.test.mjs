import { describe, expect, it } from "vitest";
import { fetchCustomStickers, parseStickerPage, STICKER_LIST_PATH } from "./chatStickers.mjs";

// 字段形状照 2026-12-02 本机账号的真实返回，地址和编号是构造的。
const sticker = (id, extra = {}) => ({
  id: Number(id), id_str: id, width: 240, height: 200, display_name: "",
  animate_url: { uri: `tos/${id}`, url_list: [`https://p26-im-emoticon-sign.byteimg.com/tos/${id}~webp`] },
  static_url: { uri: `tos/${id}`, url_list: [`https://p26-im-emoticon-sign.byteimg.com/tos/${id}~png`] }, ...extra,
});
const page = (stickers, more, next) => ({ status_code: 0,
  custom_sticker_page_list: { resources: [{ stickers }], is_completed: !more, next_cursor: next, sticker_enabled_status: 0 } });

describe("收藏的表情包", () => {
  it("取动图地址，缺了用静态图；编号不对、没有 https 地址的跳过", () => {
    const { items, done } = parseStickerPage(page([
      sticker("101"),
      sticker("102", { animate_url: { url_list: [] } }),
      sticker("x"),
      sticker("103", { animate_url: { url_list: ["http://a"] }, static_url: { url_list: ["javascript:1"] } }),
    ], false, 0));
    expect(items).toEqual([
      { id: "101", url: "https://p26-im-emoticon-sign.byteimg.com/tos/101~webp", width: 240, height: 200 },
      { id: "102", url: "https://p26-im-emoticon-sign.byteimg.com/tos/102~png", width: 240, height: 200 },
    ]);
    expect(done).toBe(true);
  });

  it("按游标翻到头，重复的只留一次；请求走白名单里的那个接口", async () => {
    const calls = [];
    const pages = [page([sticker("1"), sticker("2")], true, 50), page([sticker("2"), sticker("3")], false, 100)];
    const api = { request: async (path, { query }) => { calls.push([path, query.custom_cursor, query.scenes]); return pages.shift(); } };
    expect((await fetchCustomStickers(api)).map(s => s.id)).toEqual(["1", "2", "3"]);
    expect(calls).toEqual([[STICKER_LIST_PATH, "0", "CUSTOM_STICKER_PAGE"], [STICKER_LIST_PATH, "50", "CUSTOM_STICKER_PAGE"]]);
  });

  it("抖音回错误码时报错，不当成空列表", async () => {
    await expect(fetchCustomStickers({ request: async () => ({ status_code: 8 }) })).rejects.toThrow("收藏的表情");
  });
});
