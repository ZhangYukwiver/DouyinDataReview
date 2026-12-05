// Post-processes the static web demo built into docs/app/ by `npm run build:demo`.
// Keeps docs/app/index.html in zh-CN with noindex, follow and Chinese description/noscript,
// and removes the unused knowledge runtime bundle from the static demo output.
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROBOTS_TAG = '<meta name="robots" content="noindex, follow" />';
const DESCRIPTION_CONTENT =
  "DouyinDataReview 在线体验版，使用合成演示数据在浏览器中预览工作台界面，不连接真实抖音账号。";
const DESCRIPTION_TAG = `<meta name="description" content="${DESCRIPTION_CONTENT}" />`;
const TITLE_TAG = "<title>DouyinDataReview 在线体验版</title>";
const NOSCRIPT_BLOCK =
  '<noscript>\n      请启用 JavaScript 以预览 DouyinDataReview 在线体验版，或返回<a href="../">项目介绍与下载页</a>。\n    </noscript>';

export function patchDemoAppHtml(html) {
  let out = String(html).replace(/\r\n/g, "\n");

  if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/<html\b[^>]*>/i, (tag) =>
      /\blang=/i.test(tag) ? tag.replace(/\blang=(["'])[^"']*\1/i, 'lang="zh-CN"') : tag.replace(/<html\b/i, '<html lang="zh-CN"'),
    );
  } else {
    throw new Error("docs/app/index.html is missing <html> tag");
  }

  if (/<meta\s+name="robots"[^>]*>/i.test(out)) {
    out = out.replace(/<meta\s+name="robots"[^>]*>/i, ROBOTS_TAG);
  } else if (/<meta\s+name="viewport"[^>]*>/i.test(out)) {
    out = out.replace(/(<meta\s+name="viewport"[^>]*>)/i, `$1\n    ${ROBOTS_TAG}`);
  } else {
    out = out.replace(/<head\b[^>]*>/i, (tag) => `${tag}\n    ${ROBOTS_TAG}`);
  }

  if (/<meta\s+name="description"[^>]*>/i.test(out)) {
    out = out.replace(/<meta\s+name="description"[^>]*>/i, DESCRIPTION_TAG);
  } else {
    out = out.replace(ROBOTS_TAG, `${ROBOTS_TAG}\n    ${DESCRIPTION_TAG}`);
  }

  if (/<title>[\s\S]*?<\/title>/i.test(out)) {
    out = out.replace(/<title>[\s\S]*?<\/title>/i, TITLE_TAG);
  } else {
    out = out.replace(DESCRIPTION_TAG, `${DESCRIPTION_TAG}\n    ${TITLE_TAG}`);
  }

  if (/<noscript>[\s\S]*?<\/noscript>/i.test(out)) {
    out = out.replace(/<noscript>[\s\S]*?<\/noscript>/i, NOSCRIPT_BLOCK);
  } else if (/<body\b[^>]*>/i.test(out)) {
    out = out.replace(/<body\b[^>]*>/i, (tag) => `${tag}\n    ${NOSCRIPT_BLOCK}`);
  }

  return out;
}

export async function runPatchDemoApp({ root = DEFAULT_ROOT } = {}) {
  const appDir = path.join(root, "docs", "app");
  await rm(path.join(appDir, "knowledge"), { recursive: true, force: true });
  const indexPath = path.join(appDir, "index.html");
  const original = await readFile(indexPath, "utf8");
  const patched = patchDemoAppHtml(original);
  if (patched !== original.replace(/\r\n/g, "\n")) {
    await writeFile(indexPath, patched, "utf8");
  }
  console.log("patched docs/app/index.html (lang=zh-CN, noindex, follow, zh description & noscript)");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runPatchDemoApp();
}
