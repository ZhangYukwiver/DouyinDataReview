import douyinEmoji from "./douyinEmoji.json";
import { selectStudioEmojiUrls, STUDIO_EMOJI_PATH } from "../../collector/douyinEmoji.mjs";

export type ChatTextPart = { text: string } | { emoji: string; url: string };

const EMOJI_URLS: Record<string, string> = douyinEmoji;
export const CHAT_EMOJI: ReadonlyArray<readonly [code: string, url: string]> = Object.entries(EMOJI_URLS);

/** 网页常规表情按官方代码取图。快捷条的动作标题与这些代码单独对照。 */
export async function loadStudioEmojiUrls(): Promise<Record<string, string>> {
  const bundled = selectStudioEmojiUrls(EMOJI_URLS);
  try {
    const response = await fetch(STUDIO_EMOJI_PATH, {
      credentials: "omit", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(6500),
    });
    if (response.ok) return { ...bundled, ...selectStudioEmojiUrls(await response.json()) };
  } catch {
    // 纯静态预览或离线时，使用随包清单中仍在有效期内的官方地址。
  }
  return bundled;
}

// 抖音内置小表情在私信里以文字代码传输（如 [宕机]），这里按字典切成文字段和表情段；没收录的代码保留原文。
export function splitChatEmoji(text: string): ChatTextPart[] {
  const parts: ChatTextPart[] = [];
  for (const piece of text.split(/(\[[^[\]]{1,8}\])/u)) {
    if (!piece) continue;
    const url = Object.hasOwn(EMOJI_URLS, piece) ? EMOJI_URLS[piece] : undefined;
    parts.push(url ? { emoji: piece, url } : { text: piece });
  }
  return parts;
}
