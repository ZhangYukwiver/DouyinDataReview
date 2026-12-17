import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { request as playwrightRequest } from "playwright-core";
import { saveVideoCopies } from "../desktop/videoDownloads.mjs";
import {
  KuaishouApiClient,
  KuaishouError,
  assertKuaishouIdentity,
  clearKuaishouSession,
  importKuaishouCookieSession,
  loadKuaishouSession,
  loadOptionalKuaishouSigner,
  loginKuaishouWithBrowser,
  readKuaishouStatus,
  resolveKuaishouDirectory,
  saveKuaishouSession,
} from "./kuaishouApi.mjs";
import {
  exportKuaishouRecords,
  readKuaishouComments,
  readKuaishouDetail,
  readKuaishouFeed,
  readKuaishouProfile,
  readKuaishouSnapshot,
  saveManualKuaishouItem,
  searchKuaishou,
} from "./kuaishouContent.mjs";
import { KuaishouDownloader } from "./kuaishouDownloader.mjs";
import { KuaishouLiveRooms } from "./kuaishouLive.mjs";
import { KuaishouCreatorCenter } from "./kuaishouCreator.mjs";

export { KuaishouError };

/** 采完说一句：增量说新读到几条，完整说一共几条；没读全的另附提醒 */
export function syncSummary({ added, lists, warnings }, full) {
  const labels = { likes: "喜欢", favorites: "收藏" };
  const counts = Object.keys(added).map((key) => `${labels[key]}${full ? ` ${lists[key].count}` : `新增 ${added[key]}`} 条`);
  const summary = warnings.length ? "只读到部分记录" : full ? "读完了" : "增量读完";
  return [`${summary}：${counts.join("、")}`, ...warnings].join("。");
}

export class KuaishouRuntime {
  constructor({
    dataDirectory,
    accountDirectory = null,
    accountId = "default",
    getAccount = () => null,
    requestFactory = playwrightRequest,
    openLoginContext,
    signer = undefined,
    fetchImpl = fetch,
    socketFactory,
    launchRecordsBrowser = undefined,
    recordsPace = 1,
    saveDownloadCopy = (files) => saveVideoCopies(path.join(homedir(), "Downloads", "快手视频"), files),
  } = {}) {
    this.dataDirectory = dataDirectory;
    this.accountDirectory = resolveKuaishouDirectory(dataDirectory, accountDirectory);
    this.accountId = accountId;
    this.getAccount = () => getAccount(accountId);
    this.changingSession = false;
    this.requestFactory = requestFactory;
    this.openLoginContext = openLoginContext;
    this.configuredSigner = signer;
    this.signerLoaded = signer !== undefined;
    this.signer = signer ?? null;
    this.api = null;
    this.loginController = null;
    this.loginJob = null;
    this.loginPromise = null;
    this.exportController = null;
    this.launchRecordsBrowser = launchRecordsBrowser;
    this.recordsPace = recordsPace;
    this.syncJob = null;
    this.syncPromise = null;
    this.syncController = null;
    this.downloader = new KuaishouDownloader({
      dataDirectory,
      accountDirectory: this.accountDirectory,
      getApi: (opts) => this.getApi(opts),
      fetchImpl,
      saveCopy: saveDownloadCopy,
    });
    this.liveRooms = new KuaishouLiveRooms({
      getApi: (opts) => this.getApi(opts),
      socketFactory,
    });
    this.creatorCenter = new KuaishouCreatorCenter({
      getApi: (opts) => this.getApi(opts),
    });
  }

  isBusy() {
    return Boolean(this.changingSession || this.loginController || this.exportController || this.syncJob?.state === "syncing" || this.downloader.hasActive());
  }

  requireIdle() {
    if (this.isBusy()) throw new KuaishouError("kuaishou_busy", "快手任务正在进行，请先完成或停止当前任务。");
  }

  async checkIdentity(session) {
    const snapshot = await readKuaishouSnapshot(this.accountDirectory);
    assertKuaishouIdentity(session, this.getAccount(), snapshot?.account);
  }

  async resolveSigner() {
    if (!this.signerLoaded) {
      this.signerLoaded = true;
      this.signer = await loadOptionalKuaishouSigner().catch(() => null);
    }
    return this.signer;
  }

  async getApi() {
    if (this.changingSession || this.loginController) throw new KuaishouError("kuaishou_busy", "正在更新快手登录状态，请稍候。");
    if (!this.api) {
      const pending = this.openApi();
      this.api = pending;
      pending.catch(() => { if (this.api === pending) this.api = null; });
    }
    return this.api;
  }

  async openApi() {
    const session = await loadKuaishouSession(this.dataDirectory, { accountDirectory: this.accountDirectory });
    if (session.expiredAt) throw Object.assign(new KuaishouError("kuaishou_login_required", "快手登录已失效，请重新登录。"), { sessionExpired: true });
    assertKuaishouIdentity(session, this.getAccount());
    const signer = await this.resolveSigner();
    return new KuaishouApiClient(session, {
      dataDirectory: this.dataDirectory,
      accountDirectory: this.accountDirectory,
      requestFactory: this.requestFactory,
      signer,
    });
  }

  async resetApi() {
    const current = this.api;
    this.api = null;
    await current?.then(api => api.close()).catch(() => {});
  }

  async status() {
    const [account, snapshot] = await Promise.all([
      readKuaishouStatus(this.dataDirectory, { accountDirectory: this.accountDirectory }),
      readKuaishouSnapshot(this.accountDirectory),
    ]);
    return {
      ...account,
      accountId: this.accountId,
      account: { ...account, accountId: this.accountId },
      snapshot,
      job: this.loginJob ? { ...this.loginJob } : null,
      syncJob: this.readSyncJob(),
      busy: this.isBusy(),
      downloads: this.downloader.list(),
    };
  }

  async login({ signal, interactive = false, fresh = false, onQr = null, onComplete } = {}) {
    this.requireIdle();
    signal?.throwIfAborted();
    const controller = new AbortController();
    this.loginController = controller;
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await this.resetApi();
      const account = await loginKuaishouWithBrowser({
        dataDirectory: this.dataDirectory,
        accountDirectory: this.accountDirectory,
        signal: controller.signal,
        openContext: this.openLoginContext,
        requestFactory: this.requestFactory,
        interactive,
        fresh,
        onQr,
        checkIdentity: session => this.checkIdentity(session),
        onCommit: () => { this.committingLogin = true; },
      });
      await onComplete?.(account);
      return account;
    } finally {
      this.committingLogin = false;
      signal?.removeEventListener("abort", abort);
      if (this.loginController === controller) this.loginController = null;
    }
  }

  startLoginJob({ interactive = false, fresh = false, onComplete = null } = {}) {
    this.requireIdle();
    const controller = new AbortController();
    this.loginController = controller;
    const job = {
      id: randomUUID(),
      accountId: this.accountId,
      type: "login",
      state: interactive ? "login" : "starting",
      qr: null,
      qrHint: "",
      interactive: Boolean(interactive),
      message: interactive ? "已在窗口中打开快手登录页，完成登录后这里会自动更新。" : "正在获取快手登录二维码…",
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.loginJob = job;

    const run = (async () => {
      try {
        await this.resetApi();
        const account = await loginKuaishouWithBrowser({
          dataDirectory: this.dataDirectory,
          accountDirectory: this.accountDirectory,
          signal: controller.signal,
          openContext: this.openLoginContext,
          requestFactory: this.requestFactory,
          interactive,
          fresh,
          checkIdentity: session => this.checkIdentity(session),
          onCommit: () => { this.committingLogin = true; },
          onQr: (qrState) => {
            if (!qrState || controller.signal.aborted) return;
            job.state = "login";
            if (qrState.qr) job.qr = qrState.qr;
            else if (qrState.expired) job.qr = null;
            if (qrState.hint) {
              job.qrHint = qrState.hint;
              job.message = qrState.hint;
            }
          },
        });
        job.qr = null;
        job.qrHint = "";
        await onComplete?.(account);
        job.state = "done";
        job.message = account?.nickname ? `已登录快手：${account.nickname}` : "快手登录成功。";
      } catch (error) {
        job.qr = null;
        job.qrHint = "";
        const aborted = controller.signal.aborted;
        job.state = aborted ? "cancelled" : "failed";
        job.error = aborted ? "kuaishou_login_cancelled" : (error?.code ?? "kuaishou_login_failed");
        job.message = aborted ? "已取消快手登录。" : (error instanceof Error ? error.message : "快手登录失败，请重试。");
      } finally {
        job.finishedAt = new Date().toISOString();
        this.committingLogin = false;
        if (this.loginController === controller) this.loginController = null;
        if (this.loginPromise === run) this.loginPromise = null;
      }
    })();
    this.loginPromise = run;
    void run;
    return { ...job };
  }

  async cancelLogin(jobId = null) {
    if (jobId && this.loginJob && this.loginJob.id !== jobId) return false;
    if (!this.loginController || this.committingLogin) return false;
    const pending = this.loginPromise;
    this.loginController.abort();
    if (pending) await pending.catch(() => {});
    return true;
  }

  async changeSession(work, onComplete) {
    this.requireIdle();
    this.changingSession = true;
    try {
      await this.resetApi();
      const result = await work();
      await onComplete?.(result);
      return result;
    } finally {
      this.changingSession = false;
    }
  }

  async importSession({ cookie, userAgent, verify = true } = {}, { signal, onComplete } = {}) {
    return this.changeSession(() => importKuaishouCookieSession({
      dataDirectory: this.dataDirectory,
      accountDirectory: this.accountDirectory,
      cookie,
      userAgent,
      verify,
      checkIdentity: session => this.checkIdentity(session),
      requestFactory: this.requestFactory,
      signal,
    }), onComplete);
  }

  async logout(onComplete) {
    return this.changeSession(async () => {
      await this.liveRooms.closeAll();
      await clearKuaishouSession(this.dataDirectory, { accountDirectory: this.accountDirectory });
      return { loggedIn: false, accountId: this.accountId };
    }, onComplete);
  }

  async feed(options = {}, { signal } = {}) {
    const api = await this.getApi();
    return readKuaishouFeed(api, options, { signal });
  }

  async search(options = {}, { signal } = {}) {
    const api = await this.getApi();
    return searchKuaishou(api, options, { signal });
  }

  async detail(options = {}, { signal } = {}) {
    const api = await this.getApi();
    return readKuaishouDetail(api, options, { signal });
  }

  async comments(options = {}, { signal } = {}) {
    const api = await this.getApi();
    return readKuaishouComments(api, options, { signal });
  }

  async profile(options = {}, { signal } = {}) {
    const api = await this.getApi();
    return readKuaishouProfile(api, options, { signal });
  }

  async syncRecords(options = {}, { signal, onComplete, onExpired } = {}) {
    if (this.exportController || this.loginController || this.changingSession || (this.syncJob?.state === "syncing" && signal !== this.syncController.signal)) {
      throw new KuaishouError("kuaishou_busy", "正在采集快手记录，请稍候。", 409);
    }
    signal?.throwIfAborted();
    const controller = new AbortController();
    this.exportController = controller;
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const api = await this.getApi();
      const result = await exportKuaishouRecords(api, {
        boundAccount: this.getAccount(),
        dataDirectory: this.dataDirectory,
        accountDirectory: this.accountDirectory,
        accountId: this.accountId,
        lists: options.lists,
        maxPages: options.maxPages,
        incremental: options.full === false,
        writeExportFile: options.exportFile === true,
        writeSnapshot: true,
        onProgress: options.onProgress,
        launchBrowser: this.launchRecordsBrowser,
        pace: this.recordsPace,
        signal: controller.signal,
      });
      await onComplete?.(result);
      return result;
    } catch (error) {
      if (error?.sessionExpired) {
        await this.markSessionExpired().catch(() => {});
        await onExpired?.();
      }
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      this.exportController = null;
    }
  }

  // 登录资料留着（主页编号等还要用），只记下它已经失效；重新扫码会写一份新的
  async markSessionExpired() {
    this.changingSession = true;
    try {
      await this.resetApi();
      const session = await loadKuaishouSession(this.dataDirectory, { accountDirectory: this.accountDirectory });
      if (!session.expiredAt) await saveKuaishouSession(this.dataDirectory, { ...session, expiredAt: new Date().toISOString() }, { accountDirectory: this.accountDirectory });
    } finally {
      this.changingSession = false;
    }
  }

  readSyncJob() {
    return this.syncJob ? { ...this.syncJob } : null;
  }

  /** 后台采集：run 是真正去读的那一步（service 传进来，读完还要更新账号和内容库） */
  startSyncJob(full, run) {
    this.requireIdle();
    const controller = new AbortController();
    const job = {
      id: randomUUID(), accountId: this.accountId, type: "sync", full, state: "syncing",
      message: "正在打开快手…", error: null, startedAt: new Date().toISOString(), finishedAt: null,
    };
    this.syncJob = job;
    this.syncController = controller;
    this.syncPromise = (async () => {
      try {
        const result = await run({ signal: controller.signal, onProgress: (message) => { if (job.state === "syncing") job.message = message; } });
        job.message = result.aborted ? "已停止，读到的已存好。" : syncSummary(result, full);
        job.state = result.aborted ? "cancelled" : "done";
      } catch (error) {
        job.state = controller.signal.aborted ? "cancelled" : "failed";
        job.error = controller.signal.aborted ? "kuaishou_sync_cancelled" : error?.code ?? "kuaishou_sync_failed";
        job.message = controller.signal.aborted ? "已停止采集。" : error instanceof KuaishouError ? error.message : "快手采集中断，请稍后重试。";
      } finally {
        job.finishedAt = new Date().toISOString();
      }
    })();
    return { ...job };
  }

  async cancelSync(jobId) {
    if (this.syncJob?.state !== "syncing" || (jobId && jobId !== this.syncJob.id)) return false;
    this.syncController.abort();
    await this.syncPromise;
    return true;
  }

  async exportRecords(options = {}, { signal } = {}) {
    return this.syncRecords({ ...options, exportFile: true }, { signal });
  }

  async saveItem(input = {}, { signal } = {}) {
    let video = input?.item ?? input;
    if (!video || typeof video !== "object") {
      throw new KuaishouError("invalid_request", "请提供要保存的快手作品或链接。", 400);
    }
    if (!video.photo_id && !video.photoId && !video.id && (video.url || input.url || input.photoId)) {
      video = await this.detail({ url: video.url ?? input.url ?? input.photoId }, { signal });
    } else if ((video.url || video.photoId) && !video.title && !video.author) {
      try {
        video = await this.detail({ url: video.url ?? video.photoId }, { signal });
      } catch { /* fall back to saving the supplied metadata */ }
    }
    const account = await readKuaishouStatus(this.dataDirectory, { accountDirectory: this.accountDirectory });
    if (account.uid) assertKuaishouIdentity(account, this.getAccount());
    return saveManualKuaishouItem(this.accountDirectory, {
      accountId: this.accountId,
      account,
      video,
    });
  }

  startDownload(options = {}) {
    return this.downloader.start(options.url ?? options.photoId, {
      quality: options.quality ?? "auto",
    });
  }

  listDownloads() {
    return this.downloader.list();
  }

  getDownload(id) {
    return this.downloader.get(id);
  }

  getDownloadFile(id) {
    return this.downloader.getFile(id);
  }

  openLiveRoom(room) {
    return this.liveRooms.open(room);
  }

  readLiveRoom(id, after) {
    return this.liveRooms.read(id, after);
  }

  closeLiveRoom(id) {
    return this.liveRooms.close(id);
  }

  readCreator(requests, { signal } = {}) {
    return this.creatorCenter.read(requests, { signal });
  }

  async close() {
    this.loginController?.abort();
    this.syncController?.abort();
    this.exportController?.abort();
    await Promise.all([this.loginPromise, this.syncPromise]);
    await this.liveRooms.closeAll().catch(() => {});
    await this.downloader.close().catch(() => {});
    await this.resetApi();
  }
}

export function createKuaishou({
  dataDirectory,
  resolveAccountDirectory = (accountId) => (
    accountId === "default" ? dataDirectory : path.join(dataDirectory, "accounts", accountId)
  ),
  onAccountIdentity = async () => undefined,
  onSnapshot = async () => undefined,
  ...runtimeOptions
} = {}) {
  const runtimes = new Map();

  const runtimeFor = (accountId = "default") => {
    const directory = path.resolve(resolveAccountDirectory(accountId));
    let entry = runtimes.get(accountId);
    if (!entry || entry.directory !== directory) {
      if (entry) void entry.runtime.close().catch(() => {});
      const runtime = new KuaishouRuntime({
        ...runtimeOptions,
        dataDirectory,
        accountDirectory: directory,
        accountId,
      });
      entry = { directory, runtime };
      runtimes.set(accountId, entry);
    }
    return entry;
  };

  return {
    busy(accountId = "default") {
      return runtimes.get(accountId)?.runtime.isBusy() ?? false;
    },

    async status(accountId = "default") {
      return runtimeFor(accountId).runtime.status();
    },

    async login(accountId = "default", options = {}) {
      const { runtime } = runtimeFor(accountId);
      const account = await runtime.login({ ...options, onComplete: account => onAccountIdentity({ accountId, account, loggedIn: true }) });
      return { ...account, accountId };
    },

    async startLogin(accountId = "default", { interactive = false, fresh = false, replace = false } = {}) {
      const { runtime } = runtimeFor(accountId);
      if (replace || interactive) {
        await runtime.cancelLogin();
      }
      return runtime.startLoginJob({
        interactive,
        fresh,
        onComplete: async (account) => {
          await onAccountIdentity({ accountId, account, loggedIn: true });
        },
      });
    },

    async cancelLogin(accountId = "default", jobId = null) {
      const { runtime } = runtimeFor(accountId);
      return runtime.cancelLogin(jobId);
    },

    async importSession(accountId = "default", payload = {}, options = {}) {
      const { runtime } = runtimeFor(accountId);
      const account = await runtime.importSession(payload, { ...options, onComplete: account => onAccountIdentity({ accountId, account, loggedIn: true }) });
      return { ...account, accountId };
    },

    async logout(accountId = "default") {
      const { runtime } = runtimeFor(accountId);
      return runtime.logout(() => onAccountIdentity({ accountId, loggedIn: false }));
    },

    async sync(accountId = "default", payload = {}, options = {}) {
      const { runtime, directory } = runtimeFor(accountId);
      return runtime.syncRecords(payload, {
        ...options,
        onExpired: () => onAccountIdentity({ accountId, loggedIn: false }),
        onComplete: async (result) => {
          await onAccountIdentity({ accountId, account: result.account, loggedIn: true,
            ...(result.aborted || result.warnings.length ? {} : { lastSyncedAt: result.exported_at }) });
          if (result.snapshot) await onSnapshot({ accountId, account: result.account, snapshot: result.snapshot, directory, reason: "sync" });
        },
      });
    },

    startSync(accountId = "default", { lists, full } = {}) {
      return runtimeFor(accountId).runtime.startSyncJob(full !== false,
        ({ signal, onProgress }) => this.sync(accountId, { lists, full, onProgress }, { signal }));
    },

    syncJob(accountId = "default") {
      return runtimeFor(accountId).runtime.readSyncJob();
    },

    async cancelSync(accountId = "default", jobId) {
      return runtimeFor(accountId).runtime.cancelSync(jobId);
    },

    async exportRecords(accountId = "default", payload = {}, options = {}) {
      return this.sync(accountId, { ...payload, exportFile: true }, options);
    },

    async save(accountId = "default", payload = {}, options = {}) {
      const { runtime, directory } = runtimeFor(accountId);
      const result = await runtime.saveItem(payload, options);
      await onSnapshot({
        accountId,
        account: result.snapshot?.account ?? null,
        snapshot: result.snapshot,
        directory,
        reason: "manual",
        manualItem: result.item,
      });
      return result;
    },

    feed(accountId = "default", payload = {}, options = {}) {
      return runtimeFor(accountId).runtime.feed(payload, options);
    },

    search(accountId = "default", payload = {}, options = {}) {
      return runtimeFor(accountId).runtime.search(payload, options);
    },

    detail(accountId = "default", payload = {}, options = {}) {
      return runtimeFor(accountId).runtime.detail(payload, options);
    },

    comments(accountId = "default", payload = {}, options = {}) {
      return runtimeFor(accountId).runtime.comments(payload, options);
    },

    profile(accountId = "default", payload = {}, options = {}) {
      return runtimeFor(accountId).runtime.profile(payload, options);
    },

    startDownload(accountId = "default", payload = {}) {
      return runtimeFor(accountId).runtime.startDownload(payload);
    },

    listDownloads(accountId = "default") {
      return runtimeFor(accountId).runtime.listDownloads();
    },

    getDownload(accountId = "default", id) {
      return runtimeFor(accountId).runtime.getDownload(id);
    },

    getDownloadFile(accountId = "default", id) {
      return runtimeFor(accountId).runtime.getDownloadFile(id);
    },

    openLiveRoom(accountId = "default", room) {
      return runtimeFor(accountId).runtime.openLiveRoom(room);
    },

    readLiveRoom(accountId = "default", id, after) {
      return runtimeFor(accountId).runtime.readLiveRoom(id, after);
    },

    closeLiveRoom(accountId = "default", id) {
      return runtimeFor(accountId).runtime.closeLiveRoom(id);
    },

    readCreator(accountId = "default", requests, options = {}) {
      return runtimeFor(accountId).runtime.readCreator(requests, options);
    },

    async closeAccount(accountId) {
      const entry = runtimes.get(accountId);
      if (!entry) return;
      runtimes.delete(accountId);
      await entry.runtime.close().catch(() => {});
    },

    async close() {
      const entries = [...runtimes.values()];
      runtimes.clear();
      await Promise.allSettled(entries.map((entry) => entry.runtime.close()));
    },
  };
}
