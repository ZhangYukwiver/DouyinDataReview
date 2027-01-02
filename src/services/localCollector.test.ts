import { afterEach, describe, expect, it, vi } from "vitest";

import {
  activateCollectorAccount,
  addCollectorAccount,
  clearCollectorRecords,
  canReadCollector,
  collectorFetch,
  confirmBrowserLogin,
  findTwinAccount,
  formatAccountAddedDay,
  getCollectorAccounts,
  removeCollectorAccount,
  fetchCollectorVideoFile,
  getCollectorPairingCode,
  getCollectorRecords,
  importCollectorRecords,
  LocalCollectorError,
  loadCollectorVideo,
  getCollectorStatus,
  getCollectorNewRecords,
  getCollectorVideoDownload,
  isChatReceiving,
  normalizeCollectorBaseUrl,
  parseExportedSnapshot,
  parseLaunchPairingCode,
  pairCollector,
  setCollectorTokenRenewal,
  startCollectorSync,
  startDirectRecordsSync,
  startCollectorChatObservation,
  startCollectorVideoDownload,
  stopCollectorSync,
  stopCollectorChatObservation,
} from "./localCollector";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setCollectorTokenRenewal(null);
});

describe("video playback loading", () => {
  const baseUrl = "http://127.0.0.1:4765";
  const job = {
    id: "12345678-1234-1234-1234-123456789abc",
    sourceUrl: "https://www.douyin.com/video/1234567890",
    status: "queued",
    createdAt: "2026-09-06T00:00:00.000Z",
  };
  const jobResponse = (status: string, extra = {}) => new Response(JSON.stringify({ job: { ...job, status, ...extra } }));

  it("单条直存请求带账号，只有采集器确认完成后才认作已保存", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(jobResponse("queued", { savedOnDesktop: true }))
      .mockResolvedValueOnce(jobResponse("complete", { savedOnDesktop: true, fileName: "测试.mp4" }))
      .mockResolvedValueOnce(jobResponse("complete"));
    vi.stubGlobal("fetch", fetch);
    const pending = await startCollectorVideoDownload(baseUrl, "test", job.sourceUrl, undefined, false, false, "combined", "auto", "default", true);
    expect(fetch.mock.calls[0]![0]).toBe(baseUrl + "/v1/downloads?account=default");
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ url: job.sourceUrl, saveOnDesktop: true });
    expect(pending.savedOnDesktop).toBeUndefined();
    expect((await getCollectorVideoDownload(baseUrl, "test", job.id)).savedOnDesktop).toBe(true);
    expect((await getCollectorVideoDownload(baseUrl, "test", job.id)).savedOnDesktop).toBeUndefined();
  });

  it("plays a short link by its saved video ID without resolving the redirect", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jobResponse("complete", { streamKey: "key" }));
    vi.stubGlobal("fetch", fetchMock);
    const record = { videoId: "1234567890", url: "https://v.douyin.com/short/" };
    await loadCollectorVideo(baseUrl, "test", record, new AbortController().signal);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ url: job.sourceUrl, playback: true });
  });

  it("returns a keyed stream URL and keeps the job until the player closes", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jobResponse("queued", { streamKey: "k" }))
      .mockResolvedValueOnce(jobResponse("running", { streamKey: "k" }))
      .mockResolvedValueOnce(jobResponse("complete", { streamKey: "stream key" }))
      .mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);
    const progress = vi.fn();
    const controller = new AbortController();
    const pending = loadCollectorVideo(baseUrl, "session-secret", { url: job.sourceUrl }, controller.signal, progress);
    await vi.advanceTimersByTimeAsync(1_600);
    await expect(pending).resolves.toBe(`${baseUrl}/v1/downloads/${job.id}/stream?key=stream%20key`);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ playback: true });
    expect(progress.mock.calls.map(([message]) => message)).toEqual(["正在等待视频准备…", "正在读取视频资源…"]);
    expect(fetchMock.mock.calls.every(([, init]) => init.headers.Authorization === "Bearer session-secret")).toBe(true);
    controller.abort();
    expect(fetchMock.mock.lastCall?.[0]).toBe(`${baseUrl}/v1/downloads/${job.id}`);
    expect(fetchMock.mock.lastCall?.[1].method).toBe("DELETE");
  });

  it("stops polling immediately when the player closes", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValueOnce(jobResponse("queued")).mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);
    const pending = loadCollectorVideo(baseUrl, "session-secret", { url: job.sourceUrl }, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await rejected;
    await vi.advanceTimersByTimeAsync(2_400);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.lastCall?.[1].method).toBe("DELETE");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not start a request for an already closed player", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadCollectorVideo(baseUrl, "session-secret", { url: job.sourceUrl }, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("releases a late-created job after switching without polling or downloading it", async () => {
    let resolve!: (response: Response) => void;
    const controller = new AbortController();
    const fetchMock = vi.fn().mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }))
      .mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);
    const pending = loadCollectorVideo(baseUrl, "session-secret", { url: job.sourceUrl }, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    resolve(jobResponse("running"));
    await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.lastCall?.[1].method).toBe("DELETE");
    expect(fetchMock.mock.lastCall?.[1].signal.aborted).toBe(false);
  });

  it("bounds preparation and releases a job that remains queued", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url, init) => Promise.resolve(init.method === "DELETE" ? new Response('{"ok":true}') : jobResponse("queued")));
    vi.stubGlobal("fetch", fetchMock);
    const pending = loadCollectorVideo(baseUrl, "session-secret", { url: job.sourceUrl }, new AbortController().signal);
    const rejected = expect(pending).rejects.toMatchObject({ code: "timeout" });
    await vi.advanceTimersByTimeAsync(91_000);
    await rejected;
    expect(fetchMock.mock.lastCall?.[1].method).toBe("DELETE");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels an in-flight media fetch when the player closes", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);
    const pending = fetchCollectorVideoFile(baseUrl, "session-secret", job.id, undefined, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    expect(fetchMock.mock.calls[0]?.[1].signal.aborted).toBe(true);
  });

  it("surfaces a failed job without fetching a video file", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jobResponse("failed", { errorCode: "media_not_found", error: "没有可播放的视频" })).mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadCollectorVideo(baseUrl, "session-secret", { url: job.sourceUrl }, new AbortController().signal))
      .rejects.toMatchObject({ code: "media_not_found", message: "没有可播放的视频" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.lastCall?.[1].method).toBe("DELETE");
  });

  it("shows the collector's busy reason so the user can retry later", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: "download_start_failed", message: "采集器正在执行其他任务，请稍后再试。",
    }), { status: 409 })));
    await expect(loadCollectorVideo(baseUrl, "session-secret", { url: job.sourceUrl }, new AbortController().signal))
      .rejects.toMatchObject({ code: "download_start_failed", message: "采集器正在执行其他任务，请稍后再试。" });
  });
});

describe("normalizeCollectorBaseUrl", () => {
  it("allows loopback and private LAN HTTP addresses", () => {
    expect(normalizeCollectorBaseUrl("http://127.0.0.1:4765/")).toBe("http://127.0.0.1:4765");
    expect(normalizeCollectorBaseUrl("http://192.168.10.5:4765")).toBe("http://192.168.10.5:4765");
  });

  it("rejects public HTTP addresses and URLs containing credentials", () => {
    expect(() => normalizeCollectorBaseUrl("http://example.com:4765")).toThrowError(LocalCollectorError);
    expect(() => normalizeCollectorBaseUrl("https://example.com:4765")).toThrowError(LocalCollectorError);
    expect(() => normalizeCollectorBaseUrl("https://user:pass@example.com")).toThrowError(LocalCollectorError);
  });
});

describe("parseExportedSnapshot", () => {
  it("reads an exported data file back without merging repeat views or dropping chat", () => {
    const view = (id: string, occurredAt: string) => ({ id, videoId: "7000000000000000001", title: "同一个视频", occurredAt, occurredAtSource: "platform_action" });
    const snapshot = parseExportedSnapshot({
      exportedAt: "2026-09-24T07:35:43.741Z",
      source: "collector",
      updatedAt: "2026-09-24T07:34:25.120Z",
      warnings: [],
      records: { watch_history: [view("w1", "2026-09-01T00:00:00.000Z"), view("w2", "2026-09-02T00:00:00.000Z")], liked_videos: [], favorite_videos: [] },
      chatConversations: [],
      chatMessages: [{ id: "m1", conversationId: "c1", senderId: "u1", sentAt: "2026-09-02T00:00:00.000Z", type: "text", text: "你好" }],
    });
    expect(snapshot?.records.watch_history.map((record) => record.id)).toEqual(["w1", "w2"]);
    expect(snapshot?.chatMessages.map((message) => message.text)).toEqual(["你好"]);
    expect(snapshot?.updatedAt).toBe("2026-09-24T07:34:25.120Z");
    expect(parseExportedSnapshot({ watch_history: [] })).toBeNull();
  });
});

describe("parseLaunchPairingCode", () => {
  it("only accepts one exact 8-digit launch code", () => {
    expect(parseLaunchPairingCode("#pair=12345678")).toBe("12345678");
    expect(parseLaunchPairingCode("#pair=1234567")).toBeNull();
    expect(parseLaunchPairingCode("#pair=12345678&token=secret")).toBeNull();
  });
});

describe("local collector client", () => {
  it("parses separate read permissions and sends the selected scopes during credential import", async () => {
    const readPermissions = { videos: false, chat: true };
    const statusPayload = { state: "idle", message: "状态", counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0 }, readPermissions };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ activeId: "default", accounts: [{ id: "default", nickname: null, avatar: null, uid: "123", createdAt: null }], status: statusPayload })));
    vi.stubGlobal("fetch", fetchMock);
    const result = await confirmBrowserLogin("http://127.0.0.1:4765", "synthetic-token", "synthetic-candidate", readPermissions, "default");
    expect(result.status.readPermissions).toEqual(readPermissions);
    expect(canReadCollector(result.status, "videos")).toBe(false);
    expect(canReadCollector(result.status, "chat")).toBe(true);
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ id: "synthetic-candidate", readPermissions });
  });
  it.each(["ready", "exporting", "reconnect_required"])("keeps imported-credential state %s separate from a disconnected CDP transport", async credentials => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      state: "idle", message: "状态", counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0 }, updatedAt: null,
      browserSource: { mode: "cdp", browser: "chrome", connected: false, credentials },
    }))));
    const status = await getCollectorStatus("http://127.0.0.1:4765", "synthetic-token");
    expect(status.browserSource).toEqual({ mode: "cdp", browser: "chrome", connected: false, credentials });
  });
  it("uses the nested chat state even while the shared collector is idle", () => {
    expect(isChatReceiving({
      state: "idle",
      phase: null,
      message: "等待同步",
      counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0, chat_messages: 0 },
      progress: null,
      updatedAt: null,
      browserOpen: true,
      syncMode: null,
      chatConnection: "connecting",
      chat: { state: "launching_browser", connection: "connecting", message: "正在连接", progress: null },
    })).toBe(true);
  });

  it("accepts the legacy chat phase when a collector has no nested state", () => {
    expect(isChatReceiving({
      state: "observing",
      phase: "chat_messages",
      message: "聊天监听中",
      counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0, chat_messages: 2 },
      progress: null,
      updatedAt: null,
      browserOpen: true,
      syncMode: null,
      chatConnection: "connected",
      chat: { state: "idle", connection: null, message: null, progress: null },
    })).toBe(true);
  });

  it("does not let a nested chat error look active through the legacy phase", () => {
    expect(isChatReceiving({
      state: "observing",
      phase: "chat_messages",
      message: "记录监听中",
      counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0, chat_messages: 2 },
      progress: null,
      updatedAt: null,
      browserOpen: true,
      syncMode: null,
      chatConnection: null,
      chat: { state: "error", connection: null, message: "登录超时", progress: null },
    })).toBe(false);
  });

  it("waits on revisions with header-only authentication and decodes the live connection state", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      state: "observing", phase: "chat_messages", revision: 8, chatConnection: "reconnecting", message: "正在重连",
      counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0, chat_messages: 2 },
    })));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getCollectorStatus("http://127.0.0.1:4765", "session-secret", 7))
      .resolves.toMatchObject({ revision: 8, chatConnection: "reconnecting", phase: "chat_messages" });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:4765/v1/status?afterRevision=7", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer session-secret" }),
    }));
  });

  it("treats a response cut off mid-body as a retryable connection error, not an invalid status", async () => {
    const failBody = (error: unknown) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"state":')); controller.error(error); },
    }))));
    failBody(new TypeError("terminated"));
    await expect(getCollectorStatus("http://127.0.0.1:4765", "token")).rejects.toMatchObject({ code: "unreachable" });
    failBody(new DOMException("aborted", "AbortError"));
    await expect(getCollectorStatus("http://127.0.0.1:4765", "token")).rejects.toMatchObject({ code: "timeout" });
    // 完整收到但不是 JSON，仍然算服务不兼容
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>")));
    await expect(getCollectorStatus("http://127.0.0.1:4765", "token")).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("reads and validates the loopback pairing code", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: "12345678" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getCollectorPairingCode("http://127.0.0.1:4765")).resolves.toBe("12345678");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:4765/v1/pairing-code",
      expect.objectContaining({ headers: expect.objectContaining({ Accept: "application/json" }) }),
    );
  });

  it("rejects malformed pairing-code responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: "123" }), { status: 200 })));
    await expect(getCollectorPairingCode("http://127.0.0.1:4765"))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it("validates pairing codes before sending a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(pairCollector("http://127.0.0.1:4765", "123"))
      .rejects.toMatchObject({ code: "invalid_code" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("re-pairs once on an expired session, retries, and moves old-token callers to the new token", async () => {
    const status = { state: "idle", message: "状态", counts: { watch_history: 120_000, liked_videos: 0, favorite_videos: 0 }, updatedAt: null };
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => (init.headers as Record<string, string>).Authorization === "Bearer fresh-token"
      ? new Response(JSON.stringify(status))
      : new Response(JSON.stringify({ error: "not_paired" }), { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const renew = vi.fn(async (expired: string) => expired === "stale-token" ? "fresh-token" : null);
    setCollectorTokenRenewal(renew);

    const [first, second] = await Promise.all([
      getCollectorStatus("http://127.0.0.1:4765", "stale-token"),
      getCollectorStatus("http://127.0.0.1:4765", "stale-token"),
    ]);
    expect(first.counts.watch_history).toBe(120_000);
    expect(second.counts.watch_history).toBe(120_000);
    await getCollectorStatus("http://127.0.0.1:4765", "stale-token");
    expect(renew).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(5);

    await expect(getCollectorStatus("http://127.0.0.1:4765", "other-token")).rejects.toMatchObject({ code: "not_paired" });
    // 探索这类自己解析响应的服务走 collectorFetch，同样换成新令牌
    expect((await collectorFetch({ baseUrl: "http://127.0.0.1:4765", token: "stale-token" }, "/v1/status")).status).toBe(200);
    expect(renew.mock.calls.map(([expired]) => expired)).toEqual(["stale-token", "other-token"]);
    setCollectorTokenRenewal(null);
    await expect(getCollectorStatus("http://127.0.0.1:4765", "stale-token")).rejects.toMatchObject({ code: "not_paired" });
  });

  it("re-pairs from a service's own request too, and leaves other 401s alone", async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      if (url.endsWith("/v1/explore/read")) return auth === "Bearer fresh-token" ? new Response("{}") : new Response(JSON.stringify({ error: "not_paired" }), { status: 401 });
      return new Response(JSON.stringify({ error: "forbidden" }), { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const renew = vi.fn(async () => "fresh-token");
    setCollectorTokenRenewal(renew);
    const connection = { baseUrl: "http://127.0.0.1:4765", token: "stale-token" };
    expect((await collectorFetch(connection, "/v1/explore/read", { method: "POST", body: "{}" })).status).toBe(200);
    expect(fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>).Authorization)).toEqual(["Bearer stale-token", "Bearer fresh-token"]);
    expect((await collectorFetch({ ...connection, token: "fresh-token" }, "/v1/creator/read")).status).toBe(401);
    expect(renew).toHaveBeenCalledOnce();
  });

  it("sends the session token only in the Authorization header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      state: "complete",
      phase: null,
      message: "完成",
      counts: { watch_history: 1, liked_videos: 2, favorite_videos: 3 },
      progress: { current: 2, total: 5 },
      updatedAt: "2026-08-08T00:00:00.000Z",
      browserOpen: true,
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const status = await getCollectorStatus("http://127.0.0.1:4765", "session-secret");
    expect(status.counts.favorite_videos).toBe(3);
    expect(status.progress).toEqual({ current: 2, total: 5 });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:4765/v1/status",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer session-secret" }) }),
    );
    expect(fetchMock.mock.calls[0]?.[0]).not.toContain("session-secret");
  });

  it("clears the local record cache through the authenticated endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      updatedAt: "2026-08-14T00:00:00.000Z",
      records: { watch_history: [], liked_videos: [], favorite_videos: [] },
      warnings: [],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const snapshot = await clearCollectorRecords("http://127.0.0.1:4765", "session-secret");

    expect(snapshot.records).toEqual({ watch_history: [], liked_videos: [], favorite_videos: [] });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:4765/v1/records",
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ Authorization: "Bearer session-secret" }),
      }),
    );
  });

  it("names the account it means to clear or merge into, and surfaces a stale-account refusal", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "account_changed", message: "采集器已经换到另一个账号了，这次没有改动记录。" }), { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "account_changed", message: "采集器已经换到另一个账号了，这次没有改动记录。" }), { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(clearCollectorRecords("http://127.0.0.1:4765", "session-secret", "a1b2c3d4e5f6"))
      .rejects.toMatchObject({ code: "account_changed", message: expect.stringContaining("另一个账号") });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://127.0.0.1:4765/v1/records?account=a1b2c3d4e5f6");
    await expect(importCollectorRecords("http://127.0.0.1:4765", "session-secret", {
      records: { watch_history: [], liked_videos: [], favorite_videos: [] }, chatMessages: [], chatConversations: [],
    }, "default")).rejects.toMatchObject({ code: "account_changed" });
    expect(fetchMock.mock.calls[1]?.[0]).toBe("http://127.0.0.1:4765/v1/records/import?account=default");
    await expect(clearCollectorRecords("http://127.0.0.1:4765", "session-secret", "../x")).rejects.toMatchObject({ code: "invalid_account" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("starts and stops chat observation through dedicated endpoints", async () => {
    const statusPayload = {
      state: "observing",
      phase: "chat_messages",
      message: "聊天监听中",
      counts: { watch_history: 0, liked_videos: 0, favorite_videos: 2 },
      updatedAt: null,
      browserOpen: true,
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ started: true, status: statusPayload }), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ stopped: true, status: { ...statusPayload, state: "idle", phase: null } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(startCollectorChatObservation("http://127.0.0.1:4765", "session-secret"))
      .resolves.toMatchObject({ state: "observing", phase: "chat_messages" });
    await expect(stopCollectorChatObservation("http://127.0.0.1:4765", "session-secret"))
      .resolves.toMatchObject({ state: "idle" });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "http://127.0.0.1:4765/v1/chat/observe",
      "http://127.0.0.1:4765/v1/chat/observe/stop",
    ]);
  });

  it("starts and stops record sync through local authenticated endpoints", async () => {
    const statusPayload = {
      state: "collecting",
      phase: "liked_videos",
      message: "正在读取点赞列表",
      counts: { watch_history: 12, liked_videos: 0, favorite_videos: 0 },
      updatedAt: null,
      browserOpen: true,
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ started: true, status: statusPayload }), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        stopped: true,
        status: { ...statusPayload, phase: null, message: "正在停止读取" },
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(startCollectorSync("http://127.0.0.1:4765", "session-secret"))
      .resolves.toMatchObject({ state: "collecting", phase: "liked_videos" });
    await expect(stopCollectorSync("http://127.0.0.1:4765", "session-secret"))
      .resolves.toMatchObject({ state: "collecting", phase: null, message: "正在停止读取" });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "http://127.0.0.1:4765/v1/sync",
      "http://127.0.0.1:4765/v1/sync/stop",
    ]);
  });

  it("starts the loopback-only direct history experiment through its fixed endpoint", async () => {
    const statusPayload = {
      state: "collecting",
      phase: "watch_history",
      message: "正在直接读取全部可见观看历史",
      counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0 },
      updatedAt: null,
      browserOpen: false,
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      started: true,
      status: statusPayload,
    }), { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(startDirectRecordsSync("http://127.0.0.1:4765", "session-secret"))
      .resolves.toMatchObject({ phase: "watch_history" });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:4765/v1/experimental/records-direct",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("rejects invalid count values from the service", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      state: "complete",
      phase: null,
      message: "完成",
      counts: { watch_history: -1, liked_videos: 0, favorite_videos: 0 },
      updatedAt: null,
      browserOpen: false,
    }), { status: 200 })));

    await expect(getCollectorStatus("http://127.0.0.1:4765", "session-secret"))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it("keeps HTTPS video links from legitimate Douyin subdomains", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 1,
      updatedAt: "2026-08-09T00:00:00.000Z",
      records: {
        watch_history: [{
          id: "watch_history:1",
          title: "测试视频",
          author: null,
          occurredAt: "2025-01-01T00:00:00.000Z",
          url: "https://v.douyin.com/example/",
        }],
        liked_videos: [],
        favorite_videos: [],
      },
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    expect(snapshot.schemaVersion).toBe(2);
    expect(snapshot.records.watch_history[0]?.url).toBe("https://v.douyin.com/example/");
    expect(snapshot.records.watch_history[0]?.videoId).toBe("1");
    expect(snapshot.records.watch_history[0]?.occurredAtSource).toBe("platform_action");
  });

  it("accepts and sanitizes schema v2 optional metadata", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      updatedAt: "2026-08-09T00:00:00.000Z",
      records: {
        watch_history: [{
          id: "watch_history:rich",
          title: "rich record",
          author: "Creator",
          occurredAt: "2025-01-02T03:04:05.000Z",
          url: "https://www.douyin.com/video/rich",
          videoId: "rich",
          authorId: "creator-1",
          authorAvatarUrl: "https://p3.douyinpic.com/avatar",
          occurredAtSource: "platform_action",
          publishedAt: "2024-12-01T00:00:00.000Z",
          coverUrl: "https://p3.douyinpic.com/cover",
          mediaType: "video",
          durationSeconds: 42,
          music: { id: "music-1", title: "Track", author: "Artist" },
          topics: ["travel", "#city", "travel"],
          stats: { playCount: 100, diggCount: 10, ignored: "raw" },
          watchProgress: { watchedSeconds: 21, percent: 50 },
        }, {
          id: "watch_history:unsafe",
          title: "unsafe images",
          authorAvatarUrl: "https://evil.example/avatar",
          coverUrl: "https://evil.example/cover",
          watchProgress: { watchedSeconds: 0, percent: 0 },
        }],
        liked_videos: [],
        favorite_videos: [],
      },
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    expect(snapshot.records.watch_history[0]).toMatchObject({
      videoId: "rich",
      authorId: "creator-1",
      authorAvatarUrl: "https://p3.douyinpic.com/avatar",
      occurredAtSource: "platform_action",
      publishedAt: "2024-12-01T00:00:00.000Z",
      coverUrl: "https://p3.douyinpic.com/cover",
      mediaType: "video",
      durationSeconds: 42,
      topics: ["travel", "city"],
      stats: { playCount: 100, diggCount: 10 },
      watchProgress: { watchedSeconds: 21, percent: 50 },
    });
    expect(snapshot.records.watch_history[1]).not.toHaveProperty("authorAvatarUrl");
    expect(snapshot.records.watch_history[1]).not.toHaveProperty("coverUrl");
    expect(snapshot.records.watch_history[1]).not.toHaveProperty("watchProgress");
  });

  it("estimates watch progress from the time until the next watch", async () => {
    const at = (seconds: number) => new Date(Date.UTC(2026, 8, 1) + seconds * 1_000).toISOString();
    const watch = (videoId: string, seconds: number, durationSeconds: number, extra = {}) => ({
      id: `watch_history:${videoId}`, title: videoId, videoId, occurredAt: at(seconds), occurredAtSource: "platform_action", mediaType: "video", durationSeconds, ...extra,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      updatedAt: at(1_000),
      records: {
        // newest first, like the history list
        watch_history: [
          watch("last", 800, 20),
          watch("left-app", 200, 20),
          // scrolled one video too far and came straight back
          watch("flicked-past", 60.2, 40),
          watch("came-back-to", 60, 40),
          watch("resume-point", 45, 60, { watchProgress: { watchedSeconds: 12, percent: 20 } }),
          watch("partial", 30, 60),
          watch("looped", 0, 10),
        ],
        liked_videos: [],
        favorite_videos: [],
      },
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    const progress = Object.fromEntries(snapshot.records.watch_history.map((record) => [record.videoId, record.watchProgress]));
    expect(progress).toEqual({
      looped: { watchedSeconds: 10, percent: 100 },
      partial: { watchedSeconds: 15, percent: 25 },
      "resume-point": { watchedSeconds: 12, percent: 20 },
      "came-back-to": { watchedSeconds: 40, percent: 100 },
      "flicked-past": { watchedSeconds: 0.2, percent: 0.5 },
      "left-app": undefined,
      last: undefined,
    });
  });

  it("reads a millisecond pair as a finished video left for the next one when there is no label", async () => {
    const at = (seconds: number) => new Date(Date.UTC(2026, 8, 1) + seconds * 1_000).toISOString();
    const watch = (videoId: string, seconds: number, durationSeconds: number) => ({
      id: `watch_history:${videoId}`, title: videoId, videoId, occurredAt: at(seconds), occurredAtSource: "platform_action", mediaType: "video", durationSeconds,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      updatedAt: at(1_000),
      records: {
        watch_history: [watch("end", 400, 10), watch("after", 80, 10), watch("entered", 50.001, 60), watch("left", 50, 20), watch("before", 0, 100)],
        liked_videos: [],
        favorite_videos: [],
      },
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    const progress = Object.fromEntries(snapshot.records.watch_history.map((record) => [record.videoId, record.watchProgress]));
    expect(progress).toEqual({
      before: { watchedSeconds: 32, percent: 32 },
      left: { watchedSeconds: 20, percent: 100 },
      entered: { watchedSeconds: 30, percent: 50 },
      after: undefined,
      end: undefined,
    });
  });

  it("leaves the newest burst unknown and keeps timing sane when labels and pairs disagree", async () => {
    const at = (seconds: number) => new Date(Date.UTC(2026, 8, 1) + seconds * 1_000).toISOString();
    const watch = (videoId: string, seconds: number, durationSeconds: number, extra = {}) => ({
      id: `watch_history:${videoId}`, title: videoId, videoId, occurredAt: at(seconds), occurredAtSource: "platform_action", mediaType: "video", durationSeconds, ...extra,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      updatedAt: at(1_000),
      records: {
        watch_history: [
          // still scrolling: nothing after this burst yet
          watch("flicked", 250.3, 60),
          watch("watching", 250, 60),
          // finished and then the app went to the background, so no record follows within 3 ms
          watch("done", 200, 20, { watchCompleted: true }),
          watch("before-done", 100.001, 100),
          // an old "unfinished" label on the video that was left: the next one still counts as entered
          watch("stale", 100, 30, { watchCompleted: false }),
          watch("first", 0, 400),
        ],
        liked_videos: [],
        favorite_videos: [],
      },
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    const progress = Object.fromEntries(snapshot.records.watch_history.map((record) => [record.videoId, record.watchProgress]));
    expect(progress).toEqual({
      first: { watchedSeconds: 100, percent: 25 },
      stale: undefined,
      "before-done": { watchedSeconds: 82, percent: 82 },
      done: { watchedSeconds: 20, percent: 100 },
      watching: undefined,
      flicked: undefined,
    });
  });

  it("trusts Douyin's watched-to-the-end label over timing", async () => {
    const at = (seconds: number) => new Date(Date.UTC(2026, 8, 1) + seconds * 1_000).toISOString();
    const watch = (videoId: string, seconds: number, durationSeconds: number, extra = {}) => ({
      id: `watch_history:${videoId}`, title: videoId, videoId, occurredAt: at(seconds), occurredAtSource: "platform_action", mediaType: "video", durationSeconds, ...extra,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      updatedAt: at(1_000),
      records: {
        watch_history: [
          watch("last", 170, 30),
          // stayed 40s on a 20s video yet Douyin says unfinished: paused, so no more than 90%
          watch("paused", 130, 20, { watchCompleted: false }),
          // entered the moment "finished" was left
          watch("after-finish", 100.001, 50),
          // its time is when it was left, after playing at least 90% of its 30s
          watch("finished", 100, 30, { watchCompleted: true }),
          watch("before-finish", 20, 60, { watchCompleted: false }),
          // dragged to 97% then back to the start: the resume point is stale
          watch("seeked", 0, 100, { watchCompleted: true, watchProgress: { watchedSeconds: 97, percent: 97 } }),
        ],
        liked_videos: [],
        favorite_videos: [],
      },
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    const progress = Object.fromEntries(snapshot.records.watch_history.map((record) => [record.videoId, record.watchProgress]));
    expect(progress).toEqual({
      seeked: { watchedSeconds: 100, percent: 100 },
      "before-finish": { watchedSeconds: 53, percent: 88.33 },
      finished: { watchedSeconds: 30, percent: 100 },
      "after-finish": { watchedSeconds: 30, percent: 60 },
      paused: { watchedSeconds: 18, percent: 90 },
      last: undefined,
    });
  });

  it("accepts chat messages and preserves call duration/share metadata", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      updatedAt: "2026-08-20T00:00:00.000Z",
      records: { watch_history: [], liked_videos: [], favorite_videos: [] },
      chatMessages: [{
        id: "chat-1",
        conversationId: "conv-1",
        conversationName: "会话",
        senderId: "user-1",
        senderName: "联系人",
        sentAt: "2026-08-20T00:00:00.000Z",
        type: "call",
        text: "通话",
        mediaUrl: "https://evil.example/image.jpg",
        share: {
          title: "标题",
          author: "作者",
          coverUrl: "https://p3.douyinpic.com/cover.jpg",
          url: "https://www.douyin.com/video/123?token=secret",
        },
        callDurationSeconds: 208,
      }, {
        id: "7678560234599844388",
        conversationId: "conv-1",
        conversationName: "会话",
        senderId: "user-1",
        senderName: null,
        sentAt: "2026-08-27T04:15:21.000Z",
        type: "unknown",
        text: null,
        mediaUrl: null,
        share: null,
        callDurationSeconds: null,
      }],
      chatConversations: [{
        id: "conv-1",
        kind: "friend",
        nickname: "联系人",
        avatar: { url_list: ["https://p3.douyinpic.com/contact-avatar.jpg"] },
        messageCount: 1,
        ownMessageCount: 0,
      }],
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    expect(snapshot.chatMessages[0]).toMatchObject({
      id: "chat-1",
      type: "call",
      callDurationSeconds: 208,
      mediaUrl: null,
      share: { coverUrl: "https://p3.douyinpic.com/cover.jpg", url: "https://www.douyin.com/video/123" },
    });
    expect(snapshot.chatMessages).toHaveLength(1);
    expect(snapshot.chatConversations[0]).toMatchObject({
      id: "conv-1",
      name: "联系人",
      avatarUrl: "https://p3.douyinpic.com/contact-avatar.jpg",
    });
  });

  it("normalizes title-only legacy shares to ordinary text on the client boundary", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      updatedAt: "2026-08-20T00:00:00.000Z",
      records: { watch_history: [], liked_videos: [], favorite_videos: [] },
      chatMessages: [{
        id: "plain-share-1",
        conversationId: "conv-1",
        conversationType: "friend",
        conversationName: "会话",
        senderId: "user-1",
        senderName: "联系人",
        sentAt: "2026-08-20T00:00:00.000Z",
        type: "share",
        text: "普通消息",
        mediaUrl: null,
        share: { title: "普通消息", author: null, coverUrl: null, url: null },
        callDurationSeconds: null,
      }],
      chatConversations: [{ id: "conv-1", kind: "friend", name: "会话", messageCount: 1, ownMessageCount: 0 }],
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    expect(snapshot.chatMessages[0]).toMatchObject({ type: "text", text: "普通消息", share: null });
  });

  it("drops lookalike and non-HTTPS video links", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 1,
      updatedAt: null,
      records: {
        watch_history: [
          { id: "watch_history:1", title: "仿冒域名", url: "https://evildouyin.com/video/1" },
          { id: "watch_history:2", title: "非 HTTPS", url: "http://www.douyin.com/video/2" },
        ],
        liked_videos: [],
        favorite_videos: [],
      },
      warnings: [],
    }), { status: 200 })));

    const snapshot = await getCollectorRecords("http://127.0.0.1:4765", "session-secret");
    expect(snapshot.records.watch_history.map((record) => record.url)).toEqual([null, null]);
  });

  it("starts, polls, and fetches an authenticated video download", async () => {
    const jobId = "12345678-1234-1234-1234-123456789abc";
    const queuedJob = {
      id: jobId,
      sourceUrl: "https://v.douyin.com/example/",
      status: "queued",
      fileName: null,
      bytes: null,
      errorCode: null,
      error: null,
      createdAt: "2026-08-31T00:00:00.000Z",
      updatedAt: "2026-08-31T00:00:00.000Z",
      startedAt: null,
      completedAt: null,
    };
    const completeJob = {
      ...queuedJob,
      status: "complete",
      fileName: "测试视频-123.mp4",
      bytes: 4,
      updatedAt: "2026-08-31T00:00:02.000Z",
      startedAt: "2026-08-31T00:00:00.100Z",
      completedAt: "2026-08-31T00:00:02.000Z",
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ job: queuedJob }), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ job: completeJob }), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([0, 1, 2, 3]), {
        status: 200,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Disposition": "attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95%E8%A7%86%E9%A2%91-123.mp4",
        },
      }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(startCollectorVideoDownload("http://127.0.0.1:4765", "session-secret", queuedJob.sourceUrl))
      .resolves.toMatchObject({ id: jobId, status: "queued" });
    await expect(getCollectorVideoDownload("http://127.0.0.1:4765", "session-secret", jobId))
      .resolves.toMatchObject({ id: jobId, status: "complete", fileName: "测试视频-123.mp4" });
    await expect(fetchCollectorVideoFile("http://127.0.0.1:4765", "session-secret", jobId))
      .resolves.toMatchObject({ fileName: "测试视频-123.mp4" });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "http://127.0.0.1:4765/v1/downloads",
      `http://127.0.0.1:4765/v1/downloads/${jobId}`,
      `http://127.0.0.1:4765/v1/downloads/${jobId}/file`,
    ]);
    expect(fetchMock.mock.calls.every(([, init]) => init?.headers?.Authorization === "Bearer session-secret")).toBe(true);
    expect(fetchMock.mock.calls.every(([url]) => !url.includes("session-secret"))).toBe(true);
  });
});

describe("Douyin notices stored by older collectors", () => {
  it("reads a templated notice as a system line instead of a message you sent", async () => {
    const { parseExportedSnapshot } = await import("./localCollector");
    const snapshot = parseExportedSnapshot({ exportedAt: "2026-09-26T13:00:00Z", records: { watch_history: [], liked_videos: [], favorite_videos: [] }, chatConversations: [], chatMessages: [{
      id: "7689823287246178873", conversationId: "0:1:70433296616:607350412292247", conversationType: "friend", conversationName: null, senderId: "607350412292247", senderName: null,
      sentAt: "2026-09-26T12:41:49.792Z", type: "text", text: "对方回复或关注你之前，只能发送一条文字消息。请礼貌发言，自觉遵守{{0}}", mediaUrl: null, share: null, callDurationSeconds: null,
    }] });
    expect(snapshot?.chatMessages[0]).toMatchObject({ type: "system", text: "对方回复或关注你之前，只能发送一条文字消息。请礼貌发言，自觉遵守" });
  });
});

describe("saved Douyin accounts", () => {
  const baseUrl = "http://127.0.0.1:4765";
  const idle = {
    state: "idle", phase: null, message: "就绪", counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0 }, updatedAt: null, browserOpen: false,
  };
  const list = {
    activeId: "default",
    accounts: [
      { id: "a1b2c3d4e5f6", nickname: "  小号  ", avatar: "http://p3.douyinpic.com/a.jpeg", uid: "2", createdAt: "2026-10-05T02:00:00.000Z" },
      { id: "default", nickname: null, avatar: "https://p3.douyinpic.com/me.jpeg", uid: "1", createdAt: "2026-10-01T00:00:00.000Z" },
      { id: "../browser-profile", nickname: "坏的", avatar: null, uid: null, createdAt: "2026-10-02T00:00:00.000Z" },
      { id: "0123456789ab", nickname: "图床不对", avatar: "https://evil.example.com/x.png", uid: null, createdAt: "2026-10-03T00:00:00.000Z" },
    ],
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("lists accounts oldest first and drops ids and avatars it cannot trust", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(list));
    vi.stubGlobal("fetch", fetchMock);
    const accounts = await getCollectorAccounts(baseUrl, "session-secret");
    expect(accounts.activeId).toBe("default");
    expect(accounts.accounts).toEqual([
      { id: "default", nickname: null, avatar: "https://p3.douyinpic.com/me.jpeg", uid: "1", createdAt: "2026-10-01T00:00:00.000Z" },
      { id: "0123456789ab", nickname: "图床不对", avatar: null, uid: null, createdAt: "2026-10-03T00:00:00.000Z" },
      { id: "a1b2c3d4e5f6", nickname: "小号", avatar: null, uid: "2", createdAt: "2026-10-05T02:00:00.000Z" },
    ]);
    expect(fetchMock).toHaveBeenCalledWith(`${baseUrl}/v1/accounts`, expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer session-secret" }) }));
  });

  it("adds, switches and removes accounts through their own endpoints", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ ...list, activeId: "a1b2c3d4e5f6", status: { ...idle, account: { id: "a1b2c3d4e5f6", nickname: null, avatar: null } } }, 201))
      .mockResolvedValueOnce(json({ ...list, status: { ...idle, account: { id: "default", nickname: "我", avatar: "https://p3.douyinpic.com/me.jpeg" } } }))
      .mockResolvedValueOnce(json({ activeId: "default", accounts: [list.accounts[1]] }));
    vi.stubGlobal("fetch", fetchMock);

    const added = await addCollectorAccount(baseUrl, "session-secret");
    expect(added.accounts.activeId).toBe("a1b2c3d4e5f6");
    expect(added.status.account).toEqual({ id: "a1b2c3d4e5f6", uid: null, nickname: null, avatar: null });
    const switched = await activateCollectorAccount(baseUrl, "session-secret", "default");
    expect(switched.status.account).toEqual({ id: "default", uid: null, nickname: "我", avatar: "https://p3.douyinpic.com/me.jpeg" });
    await expect(removeCollectorAccount(baseUrl, "session-secret", "a1b2c3d4e5f6")).resolves.toMatchObject({ activeId: "default", accounts: [{ id: "default" }] });

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      [`${baseUrl}/v1/accounts`, "POST"],
      [`${baseUrl}/v1/accounts/default/activate`, "POST"],
      [`${baseUrl}/v1/accounts/a1b2c3d4e5f6`, "DELETE"],
    ]);
    expect(fetchMock.mock.calls[0]![1].body).toBe("{}");
  });

  it("refuses an account id that is not one of the collector's own before sending anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(activateCollectorAccount(baseUrl, "session-secret", "../default")).rejects.toMatchObject({ code: "invalid_account" });
    await expect(removeCollectorAccount(baseUrl, "session-secret", "A1B2C3D4E5F6")).rejects.toMatchObject({ code: "invalid_account" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes on why the collector refused, so the user knows what to stop first", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(json({ error: "collector_busy", message: "正在读取记录，先停下再切换账号。" }, 409))
      .mockResolvedValueOnce(json({ error: "account_active" }, 409))
      .mockResolvedValueOnce(json({ error: "account_not_found" }, 404))
      .mockResolvedValueOnce(json({ error: "account_switch_failed", message: "没能添加账号，请稍后再试。" }, 500)));
    await expect(activateCollectorAccount(baseUrl, "session-secret", "a1b2c3d4e5f6"))
      .rejects.toMatchObject({ code: "collector_busy", message: "正在读取记录，先停下再切换账号。" });
    await expect(removeCollectorAccount(baseUrl, "session-secret", "default")).rejects.toMatchObject({ code: "account_active" });
    await expect(removeCollectorAccount(baseUrl, "session-secret", "a1b2c3d4e5f6")).rejects.toMatchObject({ code: "account_not_found", message: "找不到这个账号，可能已经删掉了。" });
    await expect(addCollectorAccount(baseUrl, "session-secret")).rejects.toMatchObject({ code: "account_switch_failed", message: "没能添加账号，请稍后再试。" });
  });

  it("tells apart the same Douyin account added twice by the day it was added", () => {
    const now = new Date(2026, 9, 5);
    const older = { id: "default", nickname: "我", avatar: null, uid: "1", createdAt: new Date(2026, 9, 1, 9).toISOString() };
    const newer = { id: "a1b2c3d4e5f6", nickname: "我", avatar: null, uid: "1", createdAt: new Date(2026, 9, 3, 9).toISOString() };
    const other = { id: "0123456789ab", nickname: "小号", avatar: null, uid: "2", createdAt: null };
    expect(formatAccountAddedDay(older.createdAt, now)).toBe("10 月 1 日");
    expect(formatAccountAddedDay(new Date(2025, 11, 31, 9).toISOString(), now)).toBe("2025 年 12 月 31 日");
    expect(formatAccountAddedDay(null, now)).toBeNull();
    expect(formatAccountAddedDay("not a date", now)).toBeNull();
    const accounts = [older, newer, other];
    expect(findTwinAccount(accounts, newer)).toBe(older);
    expect(findTwinAccount(accounts, other)).toBeNull();
    expect(findTwinAccount(accounts, { ...other, uid: null })).toBeNull();
  });

  it("reads a status without an account from older collectors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(idle)));
    await expect(getCollectorStatus(baseUrl, "session-secret")).resolves.toMatchObject({ state: "idle", account: null });
  });
});

describe("records read during a sync", () => {
  const baseUrl = "http://127.0.0.1:4765";
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it("reads the new-record count from the status and parses only usable records of known kinds", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({
      state: "collecting", phase: "liked_videos", message: "正在读取", counts: { watch_history: 0, liked_videos: 0, favorite_videos: 0 },
      updatedAt: null, browserOpen: false, newRecords: { run: 3, count: 2 },
    })));
    await expect(getCollectorStatus(baseUrl, "session-secret")).resolves.toMatchObject({ newRecords: { run: 3, count: 2 } });

    const fetchMock = vi.fn().mockResolvedValue(json({ run: 3, after: 1, records: [
      { type: "liked_videos", record: { id: "liked_videos:a", videoId: "a", title: "新点赞", url: "https://www.douyin.com/video/a" } },
      { type: "constructor", record: { id: "x", title: "不认识的分类" } },
      { type: "favorite_videos", record: "坏的" },
    ] }));
    vi.stubGlobal("fetch", fetchMock);
    const batch = await getCollectorNewRecords(baseUrl, "session-secret", 3, 1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/v1/records?part=new&run=3&after=1");
    // 跳过的也算给过了，下一次从 1 + 3 接着取
    expect(batch).toMatchObject({ run: 3, after: 1, received: 3 });
    expect(batch.records.liked_videos.map((record) => record.title)).toEqual(["新点赞"]);
    expect(batch.records.favorite_videos).toEqual([]);
    expect(batch.records.watch_history).toEqual([]);
  });
});
