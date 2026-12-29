import { lstat, mkdir, readdir, readFile, rm, stat, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { renameRetrying } from "./renameRetrying.mjs";
import { ANALYSIS_DOWNLOAD_TIMEOUT_MS, ANALYSIS_MAX_MEDIA_BYTES, downloadDouyinVideo, VideoDownloadError } from "./videoDownloader.mjs";

export const BACKUP_FOLDER = "原片备份";
/** 剩余空间低于这么多就停，给系统和单个大文件留余地 */
export const MIN_FREE_BYTES = 5 * 1024 ** 3;
const INTERVAL_MS = 2_000;
const MAX_ERRORS = 3;
const MAX_BATCH = 50_000;
const validId = id => typeof id === "string" && /^\d{5,30}$/u.test(id);
const PART_FILE = /^\.backup-(\d+)-[a-f0-9-]{36}\.part$/u;

function onFailure(error) {
  switch (error.code) {
    case "content_removed": case "not_video": case "media_too_large": return "skip";
    case "request_failed": case "http_error": case "invalid_json": return "retry";
    case "verification_required": case "browser_unavailable": case "invalid_output":
    case "login_required": case "rate_limited": return "stop";
    default: return error instanceof VideoDownloadError ? "retry" : "stop";
  }
}

const failure = (code, message, status) => Object.assign(new Error(message), { code, status });

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) { return error.code !== "ESRCH"; }
}

async function freeBytes(directory) {
  for (let at = directory; ; at = path.dirname(at)) {
    try {
      const { bavail, bsize } = await statfs(at);
      return bavail * bsize;
    } catch (error) {
      if (error.code !== "ENOENT" || path.dirname(at) === at) return null;
    }
  }
}

// 账号各自保存队列和文件清单，只管理本账号实际写入的文件。
export class OriginalBackup {
  constructor(collector, { directory, interval = INTERVAL_MS, download = downloadDouyinVideo, free = freeBytes }) {
    this.collector = collector;
    this.directory = directory;
    this.interval = interval;
    this.download = download;
    this.free = free;
    this.file = path.join(collector.dataDirectory, "original-backups.json");
    this.queue = new Set();
    this.failed = new Map();
    this.files = new Map();
    this.current = null;
    this.paused = false;
    this.message = "";
    this.task = null;
    this.writes = Promise.resolve();
    this.actions = Promise.resolve();
  }

  async restore() {
    try {
      const saved = JSON.parse(await readFile(this.file, "utf8"));
      const files = new Map(saved.files);
      const failed = new Map(saved.failed);
      if (!saved.queue.every(validId) || ![...failed].every(([id, item]) => validId(id) && typeof item?.reason === "string")
        || ![...files].every(([id, item]) => validId(id) && path.isAbsolute(item.file) && item.file.endsWith(".mp4") && item.bytes > 0))
        throw new Error("invalid_backup_state");
      this.files = files;
      this.failed = failed;
      this.queue = new Set(saved.queue);
      this.paused = saved.paused === true;
      this.message = typeof saved.message === "string" ? saved.message : "";
    } catch (error) {
      // 不从旧共享目录猜文件归属。进度损坏时保留磁盘上的原件。
      if (error.code !== "ENOENT") this.message = "上次的备份进度读不出来，已经存下的视频还在，重新选要备份的就行。";
    }
    this.wake();
  }

  save() {
    const json = JSON.stringify({ files: [...this.files], queue: [...this.queue], failed: [...this.failed], paused: this.paused, message: this.message });
    this.writes = this.writes.catch(() => {}).then(async () => {
      await writeFile(`${this.file}.tmp`, json, { mode: 0o600 });
      await renameRetrying(`${this.file}.tmp`, this.file);
    });
    return this.writes;
  }

  // 播放、删除前只核对这一条。同名替换、链接和被改写的文件都不再当作原备份。
  async source(id) {
    const entry = this.files.get(id);
    if (!entry) return null;
    try {
      const info = await lstat(entry.file);
      entry.missing = !info.isFile() || info.ino !== entry.ino || info.size !== entry.bytes || info.mtimeMs !== entry.mtimeMs;
    } catch (error) {
      entry.missing = true;
      if (error.code !== "ENOENT") throw failure("backup_unreadable", "无法读取原片备份，请检查磁盘连接和文件权限。", 409);
    }
    return entry.missing ? null : entry.file;
  }

  async view(refresh = true) {
    if (refresh) {
      this.warning = "";
      const missingFolders = new Set();
      await Promise.all([...this.files].map(async ([id, entry]) => {
        try {
          if (!await this.source(id)) missingFolders.add(path.dirname(entry.file));
        } catch (error) { this.warning = error.message; }
      }));
      for (const folder of missingFolders) {
        // Windows 上父目录变成普通文件时，查子文件也可能只返回 ENOENT。
        const info = await stat(folder).catch(() => null);
        if (!info?.isDirectory()) this.warning = "无法读取部分备份目录，请检查磁盘连接和文件权限。";
      }
    }
    const directory = this.directory();
    const files = {};
    for (const [id, entry] of this.files) if (!entry.missing) files[id] = entry.bytes;
    return {
      running: this.task !== null, paused: this.paused, message: this.message || this.warning || "", current: this.current, queue: [...this.queue],
      failed: Object.fromEntries(this.failed), files,
      directory, freeBytes: await this.free(directory), minFreeBytes: MIN_FREE_BYTES,
    };
  }

  // 多个窗口的指令按到达顺序执行。暂停或取消收尾时，后续的新增和继续先等它结束。
  action(input) {
    const next = this.actions.then(() => this.apply(input));
    this.actions = next.catch(() => {});
    return next;
  }

  async apply({ action, ids } = {}) {
    if (action === "add" || action === "remove") {
      if (!Array.isArray(ids) || !ids.length || !ids.every(validId))
        throw failure("invalid_request", "请选择要备份的视频。", 400);
      if (ids.length > MAX_BATCH) throw failure("invalid_request", "每次最多处理 50,000 个视频，请分批操作。", 400);
    }
    if (action === "add") {
      this.collector.assertReadPermission("videos");
      for (const id of ids) {
        this.failed.delete(id);
        this.queue.add(id);
      }
      this.wake();
    } else if (action === "resume" || action === "retry") {
      this.collector.assertReadPermission("videos");
      if (action === "retry") {
        for (const [id, { settled }] of this.failed) if (!settled) {
          this.queue.add(id);
          this.failed.delete(id);
        }
      }
      this.paused = false;
      this.message = "";
      this.wake();
    } else if (action === "pause" || action === "cancel") {
      this.paused = action === "pause";
      this.message = "";
      await this.stop();
      if (action === "cancel") {
        this.queue.clear();
        this.failed.clear();
      }
    } else if (action === "remove") {
      let kept = 0;
      for (const id of new Set(ids)) {
        try {
          const file = await this.source(id);
          if (!file) continue;
          await rm(file, { force: true });
          this.files.delete(id);
        } catch { kept++; }
      }
      await this.save();
      if (kept) throw failure("remove_failed", `有 ${kept} 个备份删不掉，可能正在播放或被别的程序占用，请稍后再试。`, 409);
      return this.view(false);
    } else throw failure("invalid_request", "不认识的备份操作。", 400);
    await this.save();
    return this.view(false);
  }

  async suspend() {
    await this.actions;
    await this.stop();
  }

  async stop() {
    this.controller?.abort();
    await this.task;
    await this.writes.catch(() => {});
  }

  wake() {
    if (this.task || this.paused || !this.queue.size) return;
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.task = this.run(signal)
      .catch((error) => {
        if (signal.aborted) return;
        this.paused = true;
        this.message = error.code && !/^E[A-Z]+$/u.test(error.code) ? error.message : "备份文件夹写不进去，请检查下载位置和磁盘空间，再点继续。";
      })
      .then(() => this.save())
      .catch(() => { this.paused = true; this.message = "备份进度没存下来，请检查磁盘空间。"; })
      .finally(() => {
        this.task = null;
        // 收尾那一下又加进来的
        if (!signal.aborted) this.wake();
      });
  }

  async run(signal) {
    const { collector } = this;
    let prepared;
    let errors = 0, count = 0;
    while (this.queue.size) {
      const [id] = this.queue;
      if (await this.source(id)) { this.queue.delete(id); continue; }
      if (count++) await delay(this.interval, undefined, { signal });
      await collector.yieldToForeground(() => signal.aborted);
      while (collector.syncPromise || collector.visibleBrowserWorkRunning()) await delay(1_000, undefined, { signal });
      signal.throwIfAborted();
      collector.assertReadPermission("videos");
      const directory = this.directory();
      if (prepared !== directory) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        for (const name of await readdir(directory)) {
          const pid = PART_FILE.exec(name)?.[1];
          if (pid && !alive(Number(pid))) await rm(path.join(directory, name), { force: true });
        }
        prepared = directory;
      }
      const free = await this.free(directory);
      if (free !== null && free < MIN_FREE_BYTES) throw failure("disk_low", `磁盘只剩 ${(free / 1024 ** 3).toFixed(1)} GB，先停下了。腾出空间后点继续。`);
      const current = this.current = { id, bytes: 0, totalBytes: null };
      try {
        const context = await collector.ensureDirectApi({ recent: true, signal });
        const result = await this.download({ context, sourceUrl: `https://www.douyin.com/video/${id}`, outputDirectory: directory, signal, backup: true,
          maxBytes: ANALYSIS_MAX_MEDIA_BYTES, timeoutMs: ANALYSIS_DOWNLOAD_TIMEOUT_MS,
          onProgress: (bytes, totalBytes = null) => Object.assign(current, { bytes, totalBytes }) });
        const { ino, mtimeMs, size } = await lstat(result.filePath);
        this.files.set(id, { file: result.filePath, bytes: size, ino, mtimeMs });
        errors = 0;
      } catch (error) {
        signal.throwIfAborted();
        const outcome = onFailure(error);
        if (outcome === "stop") throw error;
        const settled = outcome === "skip";
        this.failed.set(id, { reason: error.message, settled });
        errors = settled ? 0 : errors + 1;
        // 出错的已经移出队列，点继续会从下一条开始，不会每次都卡在同一处
        if (errors >= MAX_ERRORS) {
          this.queue.delete(id);
          throw failure("too_many_errors", `连续 ${MAX_ERRORS} 个没存成，先停下了：${error.message}`);
        }
      } finally { this.current = null; }
      this.queue.delete(id);
      // 文件归属随下载完成落盘，异常退出后不用重新猜测。
      await this.save();
    }
  }
}
