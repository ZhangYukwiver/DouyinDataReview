import { randomUUID } from "node:crypto";
import { copyFile, open, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { renameRetrying } from "./renameRetrying.mjs";

const SCHEMA_VERSION = 1;
const LIST_NAMES = ["watch_history", "liked_videos", "favorite_videos"];
const FOLDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/u;
const MAX_NAME_CHARACTERS = 40;
export const MAX_FOLDERS = 200;
export const MAX_ITEMS = 200_000;
const MAX_KEY_LENGTH = 300;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeList(value) {
  const list = isPlainObject(value) ? value : {};
  const folders = [];
  const ids = new Set();
  for (const folder of Array.isArray(list.folders) ? list.folders : []) {
    if (folders.length >= MAX_FOLDERS) break;
    const id = folder?.id;
    if (typeof id !== "string" || !FOLDER_ID_PATTERN.test(id) || ids.has(id)) continue;
    const name = typeof folder.name === "string" ? folder.name.trim() : "";
    // 按字符数算，一个 emoji 算一个
    const length = Array.from(name).length;
    if (length < 1 || length > MAX_NAME_CHARACTERS) continue;
    ids.add(id);
    // 收藏栏的文件夹可以对上一个抖音收藏夹；这个字段只有采集器自己写（见 douyinFolders.mjs）
    folders.push(/^\d{1,30}$/u.test(folder.douyinId ?? "") ? { id, name, douyinId: folder.douyinId } : { id, name });
  }
  const items = [];
  for (const [key, folderId] of isPlainObject(list.items) ? Object.entries(list.items) : []) {
    if (items.length >= MAX_ITEMS) break;
    // 指向已删文件夹的条目丢掉，不然视频会挂在一个看不见的文件夹里
    if (key.length < 1 || key.length > MAX_KEY_LENGTH || !ids.has(folderId)) continue;
    items.push([key, folderId]);
  }
  // fromEntries 才能原样留下 "__proto__" 这种键，直接赋值会被吞掉
  return { folders, items: Object.fromEntries(items) };
}

// 请求体和磁盘上的文件都不可信：只留三个栏目，名字、id、条目逐个过一遍
export function sanitizeRecordFolders(value) {
  const lists = isPlainObject(value?.lists) ? value.lists : {};
  return { lists: Object.fromEntries(LIST_NAMES.map((name) => [name, sanitizeList(lists[name])])) };
}

export class RecordFolderStore {
  constructor(directory) {
    this.filePath = path.join(directory, "folders.json");
    this.cached = null;
    // 读和写走同一条队列：读到一半来了写，旧内容不会回头盖掉缓存
    this.queue = Promise.resolve();
  }

  enqueue(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  async load() {
    let text;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return { ...sanitizeRecordFolders(null), revision: "0" };
      throw error;
    }
    try {
      const doc = JSON.parse(text);
      return { ...sanitizeRecordFolders(doc), revision: typeof doc?.revision === "string" ? doc.revision : "0" };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // 半截文件先留底再当空的用；留不了底就报错，免得下次存盘把它盖掉
      const broken = `${this.filePath}.broken-${Date.now()}`;
      await rename(this.filePath, broken).catch(() => copyFile(this.filePath, broken)).catch(() => { throw error; });
      return { ...sanitizeRecordFolders(null), revision: "0" };
    }
  }

  // 只在队列里调用
  async ensureLoaded() {
    this.cached ??= await this.load();
    return this.cached;
  }

  async read() {
    return this.cached ?? this.enqueue(() => this.ensureLoaded());
  }

  // transform(新的, 旧的) 在队列里跑，可以先去抖音改完再落盘；它抛错就什么都不存
  write(value, transform = (lists) => lists) {
    const { lists } = sanitizeRecordFolders(value);
    return this.update(async (current) => {
      // AI 和页面都整份写回。旧客户端可以照旧保存，新客户端只能改自己读过的版本。
      if (value?.revision !== undefined && current.revision !== value.revision) {
        throw Object.assign(new Error("文件夹已有新改动，请重新读取后再整理。"), { code: "folders_changed" });
      }
      return transform(lists, current.lists);
    });
  }

  update(change) {
    return this.enqueue(async () => {
      // 没读过就先读一次：坏文件得先留了底，不能直接被这次写盖掉
      const current = await this.ensureLoaded();
      const changed = await change(current);
      // 原样返回旧的就是没改，不写盘也不换版本号
      if (changed === current.lists) return current;
      const { lists } = sanitizeRecordFolders({ lists: changed });
      const next = { lists, revision: randomUUID() };
      const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
      const file = await open(temporaryPath, "w", 0o600);
      try {
        await file.writeFile(`${JSON.stringify({ schemaVersion: SCHEMA_VERSION, updatedAt: new Date().toISOString(), ...next })}\n`);
        // 先落盘再改名，断电也不会留下改名成功、内容却是半截的文件
        await file.sync();
      } finally {
        await file.close();
      }
      await renameRetrying(temporaryPath, this.filePath);
      this.cached = next;
      return this.cached;
    });
  }
}
