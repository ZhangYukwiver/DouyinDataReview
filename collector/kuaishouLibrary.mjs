import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { isPlatformAccountId } from "./platformAccounts.mjs";

async function json(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

export async function kuaishouAccountDirectory(root) {
  const registry = await json(path.join(root, "accounts.json"));
  const accounts = (registry?.accounts ?? [{ id: "default" }]).filter(a => isPlatformAccountId(a.id)).map(a => ({
    id: a.id, uid: a.uid ?? null, nickname: a.nickname ?? null, avatar: a.avatar ?? null, note: a.note ?? null,
    loggedIn: a.loggedIn === true, lastSyncedAt: a.lastSyncedAt ?? null,
  }));
  return { activeId: accounts.some(a => a.id === registry?.activeId) ? registry.activeId : accounts[0]?.id ?? null, accounts };
}

export async function kuaishouSources(root) {
  return (await kuaishouAccountDirectory(root)).accounts.map(a => ({
    platform: "kuaishou", accountId: a.id, accountName: a.nickname ?? null,
    file: path.join(root, ...(a.id === "default" ? [] : ["accounts", a.id]), "snapshot.json"),
  }));
}

function mediaUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      ["kwaicdn.com", "kwimgs.com", "yximgs.com", "gifshow.com", "kuaishou.com", "ksapisrv.com", "kwai.net"]
        .some(domain => u.hostname === domain || u.hostname.endsWith("." + domain));
  } catch { return false; }
}

async function itemsOf(source) {
  const snapshot = await json(source.file);
  if (snapshot?.platform !== "kuaishou" || (snapshot.account?.accountId && snapshot.account.accountId !== source.accountId)) return [];
  return Array.isArray(snapshot.items) ? snapshot.items : [];
}

/** 快手记录进内容库前统一成卡片要用的字段；同步回调和整库重建都走这里。 */
export function kuaishouLists(items) {
  const lists = { history: [], likes: [], favorites: [], saved: [] };
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.photo_id || !Array.isArray(item.sources)) continue;
    const record = {
      contentId: item.photo_id, title: item.title, author: item.author, authorId: item.author_id, url: item.url,
      mediaType: item.is_atlas ? "image" : "video", coverUrl: item.cover_url, durationSeconds: item.duration_ms / 1000,
      publishedAt: item.published_at, stats: { playCount: item.view_count, likeCount: item.like_count, commentCount: item.comment_count },
    };
    for (const key of Object.keys(lists)) {
      if (key === "saved" ? item.sources.includes("manual") || item.savedAt : item.sources.includes(key)) {
        const time = { history: item.watchedAt, likes: item.likedAt, favorites: item.favoritedAt, saved: item.savedAt }[key];
        lists[key].push({ ...record, likedAt: key === "likes" ? time : null, occurredAt: time || "1970-01-01T00:00:00.000Z" });
      }
    }
  }
  return lists;
}

// The CDN addresses in a saved record expire. Read the current source from the
// official work page, using only the session belonging to this record's account.
async function currentVideo(source, photoId, signal) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/u.test(photoId)) return null;
  const session = await json(path.join(path.dirname(source.file), "session.json"));
  const cookies = (session?.cookies ?? []).filter(cookie => /^(?:\.?kuaishou\.com|www\.kuaishou\.com)$/iu.test(cookie.domain));
  const browser = await chromium.launch({ channel: "chrome", headless: true, timeout: 10000 })
    .catch(() => chromium.launch({ channel: "msedge", headless: true, timeout: 10000 }));
  const close = () => void browser.close().catch(() => {});
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(25000)]);
  deadline.addEventListener("abort", close, { once: true });
  try {
    deadline.throwIfAborted();
    const context = await browser.newContext({ userAgent: session?.userAgent, storageState: { cookies, origins: [] } });
    const page = await context.newPage();
    await page.goto("https://www.kuaishou.com/", { waitUntil: "domcontentloaded", timeout: 12000 });
    await page.goto("https://www.kuaishou.com/short-video/" + photoId, { waitUntil: "domcontentloaded", timeout: 12000 });
    const video = page.locator('video[src^="https://"]').first();
    const src = await video.getAttribute("src", { timeout: 10000 });
    const final = new URL(page.url());
    return final.origin === "https://www.kuaishou.com" && final.pathname === "/short-video/" + photoId && mediaUrl(src) ? src : null;
  } finally {
    deadline.removeEventListener("abort", close);
    await browser.close().catch(() => {});
  }
}

export async function kuaishouMedia(root, item, reload, signal) {
  if (item.platform !== "kuaishou") return null;
  for (const source of await kuaishouSources(root)) {
    if (!item.sourceAccounts.some(a => a.accountId === source.accountId)) continue;
    const record = (await itemsOf(source)).find(row => row.photo_id === item.contentId);
    if (!record) continue;
    if (reload && !record.is_atlas) {
      const url = await currentVideo(source, item.contentId, signal).catch(() => null);
      return { videoUrls: url ? [url] : [], images: [] };
    }
    const urls = [record.play_url, ...(record.qualities ?? []).flatMap(q => [q.url, ...(q.backupUrls ?? [])])];
    return { videoUrls: [...new Set(urls.filter(mediaUrl))], images: (record.images ?? []).filter(mediaUrl) };
  }
  return null;
}
