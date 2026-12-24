import { rename } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const TRANSIENT = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * 「写临时文件再改名替换」用这个。Windows 不让替换正被打开的文件：界面查进度时在读、杀毒软件在扫，
 * 改名都会报 EPERM/EACCES/EBUSY，等一下就好。最多重试约 3 秒，其他系统和其他错误照常抛出。
 */
export async function renameRetrying(from, to, { platform = process.platform, renameImpl = rename, attempts = 20 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await renameImpl(from, to);
    } catch (error) {
      if (platform !== "win32" || attempt >= attempts || !TRANSIENT.has(error?.code)) throw error;
      await delay(Math.min(25 * (attempt + 1), 200));
    }
  }
}
