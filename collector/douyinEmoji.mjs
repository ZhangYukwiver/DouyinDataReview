const listUrl = "https://www.douyin.com/aweme/v1/web/emoji/list/?device_platform=webapp&aid=6383";
export const STUDIO_EMOJI_PATH = "/api/chat-studio/emoji";

// 固定为核对过的官方图稿。抖音更新同名表情的画面时，先重新对照再换 ID。
const studioObjectIds = {
  "[困]": "23cdce75a6d64bd8bb7ff87037db1be0",
  "[赞]": "1a09f79a0e7e433eb2bc143c9f026d65",
  "[笑哭]": "e4f0c86449754bab8ae2cefe6317ceee",
  "[比心]": "75b4e7e2405447959578f54d87811e35",
  "[捂脸]": "357ac72b9b6449f7bd3005ff66678822",
};

/** @returns {Promise<Record<string, string>>} */
export async function readDouyinEmojiUrls() {
  const response = await fetch(listUrl, {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { status_code, emoji_list } = await response.json();
  if (status_code !== 0 || !Array.isArray(emoji_list)) throw new Error("抖音未返回表情清单");
  const urls = {};
  for (const item of emoji_list) {
    const name = item?.display_name;
    const url = item?.emoji_url?.url_list?.[0];
    if (item?.hide === 0 && typeof name === "string" && /^\[[^[\]]{1,8}\]$/u.test(name) && typeof url === "string" && url.startsWith("https://")) urls[name] = url;
  }
  if (Object.keys(urls).length === 0) throw new Error("抖音表情清单为空");
  return urls;
}

/** @returns {Record<string, string>} */
export function selectStudioEmojiUrls(dictionary) {
  const urls = {};
  for (const [name, id] of Object.entries(studioObjectIds)) {
    const value = dictionary?.[name];
    if (typeof value !== "string") continue;
    let url;
    try { url = new URL(value); } catch { continue; }
    const expires = url.searchParams.get("x-expires");
    if (url.protocol === "https:" && url.hostname.endsWith(".douyinpic.com") &&
        !url.username && !url.password && !url.port && url.pathname === `/obj/tos-cn-i-tsj2vxp0zn/${id}` &&
        (!expires || Number(expires) * 1000 > Date.now())) urls[name] = value;
  }
  return urls;
}
