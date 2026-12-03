import douyinEmoji from "../domain/douyinEmoji.json";
import { selectStudioEmojiUrls } from "../../collector/douyinEmoji.mjs";
import type { StudioConversation } from "./chatStudio";

type ActionBarConversation = Pick<StudioConversation, "type" | "referenceTime" | "sparkDays">;
type EmojiUrls = Readonly<Record<string, string>>;
export type StudioActionBarItem =
  | { id: string; label: string; kind: "image"; iconUrl: string }
  | { id: "群聊AI"; label: "群聊AI"; kind: "group-ai"; iconUrl: null };

const bundledEmoji: EmojiUrls = douyinEmoji;
// 官方 btn_conf[].hit[].resource。保留动作图原址，表情库中有同名但不同画面的图。
const actionImages = {
  早上好: "https://p26.douyinpic.com/obj/im-resource/1683877575806-ts-e697a9e4b88ae5a5bd2e706e67?from=1983113181",
  晚上好: "https://p26.douyinpic.com/obj/im-resource/1683877588839-ts-e6999ae4b88ae5a5bd2e706e67?from=1983113181",
  早点睡: "https://p26.douyinpic.com/obj/im-resource/1683877596311-ts-e697a9e782b9e79da12e706e67?from=1983113181",
  打招呼: "https://p6.douyinpic.com/obj/im-resource/1654613626570-ts-e68993e68b9be591bc4033782e706e67?from=1983113181",
  比心: "https://p6.douyinpic.com/obj/im-resource/1700709711831-ts-e6af94e5bf832e706e67?from=1983113181",
  续火花: "https://p6.douyinpic.com/obj/im-resource/1676894377905-ts-e7bbade781abe88ab169636f6e44e79a84e589afe69cac2e706e67?from=1983113181",
};

// 特殊时间异化基础配置，按 emoji-1 至 emoji-8 的优先级；源数据中的第三槽拼作 emoiji-3。
const slotIds = ["emoji-1", "emoji-2", "emoiji-3", "emoji-4", "emoji-5", "emoji-6", "emoji-7", "emoji-8"];
const morning = ["困", "咖啡", "太阳", "强壮", "奋斗", "晕"] as const;
const daytime = ["赞", "捂脸", "玫瑰", "鼓掌", "呲牙", "流泪", "感谢", "抱抱你"] as const;
const lateNight = ["哈欠", "躺平", "打脸", "困", "月亮"] as const;

function scheduledItems(seconds: number): {
  greeting: keyof typeof actionImages; emoji: typeof morning | typeof daytime | typeof lateNight;
} {
  // 相邻窗口按左闭右开衔接；77400 → 5400 是同一段，经过午夜。
  if (seconds >= 77400 || seconds < 5400) return { greeting: "早点睡", emoji: lateNight };
  if (seconds >= 19800 && seconds < 43200) return { greeting: "早上好", emoji: morning };
  if (seconds >= 64800) return { greeting: "晚上好", emoji: daytime };
  return { greeting: "打招呼", emoji: daytime };
}

/** 本地演绎采用截图中的单聊个性化、群聊基础表情排列。referenceTime 留空时随系统本地时间变化。 */
export function getStudioActionBarItems(
  { type, referenceTime, sparkDays }: ActionBarConversation,
  emojiUrls?: EmojiUrls,
): StudioActionBarItem[] {
  const now = referenceTime ? new Date(referenceTime) : new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("快捷条的显示基准时间无效。");
  const { greeting, emoji } = scheduledItems(now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds());
  // 原策略判断 flame_level 和实验开关；草稿只有单聊火花天数，取正数作为替换比心的近似。
  const renew = type === "direct" && sparkDays > 0;
  const relation = renew ? "续火花" : "比心";
  const refreshed = emojiUrls ? selectStudioEmojiUrls(emojiUrls) : {};
  const items: StudioActionBarItem[] = [
    { id: greeting === "打招呼" ? "嗨" : "场景化打招呼", label: greeting, kind: "image", iconUrl: actionImages[greeting] },
    { id: renew ? "续火花" : "比个心", label: relation, kind: "image", iconUrl: actionImages[relation] },
  ];
  function addEmoji(id: string, name: string) {
    const code = `[${name}]`;
    const iconUrl = refreshed[code] ?? bundledEmoji[code];
    if (!iconUrl) return;
    const expires = new URL(iconUrl).searchParams.get("x-expires");
    if (expires && Number(expires) * 1000 <= Date.now()) return;
    items.push({ id, label: name === "感谢" ? "双手合十" : name, kind: "image", iconUrl });
  }
  if (type === "group") {
    // 配置只有群 AI 关闭时的移除规则，图 7 提供了启用时的蓝色 @ 和位置。
    items.push({ id: "群聊AI", label: "群聊AI", kind: "group-ai", iconUrl: null });
    emoji.forEach((name, index) => addEmoji(slotIds[index]!, name));
  } else {
    // 个性化 diff 保留 emoji-1，在其后插入客户端常用槽。图 2 仅能还原其中两张图。
    addEmoji("emoji-1", emoji[0]);
    for (const name of ["赞", "捂脸"]) {
      if (name !== emoji[0]) addEmoji(`client_dynamic_emoji:[${name}]`, name);
    }
  }
  return items;
}
