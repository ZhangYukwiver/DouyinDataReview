// 拉取抖音内置小表情字典（文字代码 → 图片地址），写进 src/domain/douyinEmoji.json。
// 私信里这类表情以 [宕机] 这样的文字代码传输，客户端靠这张表画成小图。
// 用法：node scripts/fetch-douyin-emoji.mjs
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDouyinEmojiUrls } from "../collector/douyinEmoji.mjs";

const target = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/domain/douyinEmoji.json");
const map = await readDouyinEmojiUrls();
const count = Object.keys(map).length;
if (count < 100) throw new Error(`只拿到 ${count} 个表情，接口可能变了`);
await writeFile(target, `${JSON.stringify(map, null, 2)}\n`);
console.log(`写入 ${count} 个表情 → ${path.relative(process.cwd(), target)}`);
