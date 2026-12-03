// 账号自己收藏的表情包：抖音网页私信表情面板「收藏」那一页用的同一个接口（2026-12 从网页私信脚本核对）。
// 只读；图片地址是 im-emoticon-sign 的签名地址，一年有效，不带 Referer 也能加载。
export const STICKER_LIST_PATH = "/aweme/v1/web/im/resource/list/aggregation/";
const SCENE = "CUSTOM_STICKER_PAGE";
const MAX_PAGES = 10;

const https = (value) => typeof value === "string" && /^https:\/\/[^\s]+$/u.test(value) ? value : null;
const firstUrl = (image) => (Array.isArray(image?.url_list) ? image.url_list : []).map(https).find(Boolean) ?? null;

/** 一页原始返回 → [{ id, url, width, height }]；animate 优先（动图），没有才用静态图。 */
export function parseStickerPage(payload) {
  const page = payload?.custom_sticker_page_list;
  const stickers = Array.isArray(page?.resources?.[0]?.stickers) ? page.resources[0].stickers : [];
  const items = [];
  for (const sticker of stickers) {
    const id = typeof sticker?.id_str === "string" && /^\d{1,24}$/u.test(sticker.id_str) ? sticker.id_str : null;
    const url = firstUrl(sticker?.animate_url) ?? firstUrl(sticker?.static_url);
    if (!id || !url) continue;
    const size = (value) => Number.isSafeInteger(value) && value > 0 && value < 10_000 ? value : null;
    items.push({ id, url, width: size(sticker.width), height: size(sticker.height) });
  }
  const next = Number(page?.next_cursor);
  return { items, done: page?.is_completed !== false || !Number.isSafeInteger(next) || next <= 0, cursor: next };
}

/** 一页页翻完（最多 MAX_PAGES 页、每页 50）；按网页面板的顺序，最近收藏的在前。 */
export async function fetchCustomStickers(api, { signal } = {}) {
  const seen = new Set(), stickers = [];
  let cursor = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const payload = await api.request(STICKER_LIST_PATH, { signal, referer: "https://www.douyin.com/chat",
      query: { aid: "1128", app_id: "1128", scenes: SCENE, source: SCENE, custom_cursor: String(cursor), custom_limit: "50" } });
    if (payload?.status_code !== 0) throw new Error("抖音没有返回收藏的表情。");
    const { items, done, cursor: next } = parseStickerPage(payload);
    for (const item of items) if (!seen.has(item.id)) { seen.add(item.id); stickers.push(item); }
    if (done || next === cursor) break;
    cursor = next;
  }
  return stickers;
}
