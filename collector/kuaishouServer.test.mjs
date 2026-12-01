import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startCollectorServer } from "./server.mjs";
import { installedPlatformPacks } from "./fixtures/installedPlatformPacks.mjs";

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()().catch(() => {});
  }
});

class StubSocket extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
  }
  send(_d, _o, cb) { cb?.(); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.readyState = 3; }
}

describe("collector server Kuaishou multi-platform integration", () => {
  it("handles /v1/kuaishou/*, /v1/platform-accounts/kuaishou, and /v1/library end-to-end", async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "ks-server-test-"));
    cleanups.push(() => rm(dataDirectory, { recursive: true, force: true }));

    const sampleFeed = {
      author: { id: "3xauth", name: "快手测试号", headerUrl: "https://tx2.a.kwimgs.com/u.jpg" },
      photo: { id: "3xvid99", caption: "端到端测试视频", photoUrl: "https://v2.kwaicdn.com/e2e.mp4", likeCount: "500", realLikeCount: 500 },
    };
    const manualFeed = {
      author: { id: "3xauth2", name: "快手作者二", headerUrl: "https://tx2.a.kwimgs.com/u2.jpg" },
      photo: { id: "3xvid88", caption: "手动保存的作品", photoUrl: "https://v2.kwaicdn.com/m88.mp4", likeCount: "120", realLikeCount: 120 },
    };

    const mockRequestFactory = {
      newContext: async ({ storageState }) => ({
        fetch: async (url, init) => {
          let body = {};
          let status = 200;
          if (url === "https://www.kuaishou.com/graphql") {
            const { operationName, variables } = JSON.parse(init.data);
            if (operationName === "visionProfileUserList") body = { data: { visionProfileUserList: { result: 1, fols: [] } } };
            else if (operationName === "visionProfile") {
              body = { data: { visionProfile: { result: 1, userProfile: { profile: { user_id: variables.userId || "3xself", user_name: "本人账号" }, ownerCount: { fan: 100 } } } } };
            } else if (operationName === "brilliantTypeDataQuery") body = { data: { brilliantTypeData: { pcursor: "no_more", feeds: [sampleFeed] } } };
            else if (operationName === "visionSearchPhoto") body = { data: { visionSearchPhoto: { pcursor: "no_more", searchSessionId: "s1", feeds: [sampleFeed] } } };
            else if (operationName === "visionVideoDetail") {
              body = { data: { visionVideoDetail: variables.photoId === "3xvid88" ? manualFeed : sampleFeed } };
            } else if (operationName === "visionProfileLikePhotoList") body = { data: { visionProfileLikePhotoList: { pcursor: "no_more", feeds: [sampleFeed] } } };
            else if (operationName === "visionProfileCollectPhotoList") body = { data: { visionProfileCollectPhotoList: { pcursor: "no_more", feeds: [sampleFeed] } } };
            else if (operationName === "visionWatchHistory") body = { data: { visionWatchHistory: { pcursor: "no_more", feeds: [sampleFeed] } } };
            else if (operationName === "visionProfilePhotoList") body = { data: { visionProfilePhotoList: { pcursor: "no_more", feeds: [sampleFeed] } } };
          } else if (url === "https://www.kuaishou.com/rest/v/photo/comment/list") {
            body = { result: 1, pcursorV2: "no_more", rootCommentsV2: [{ comment_id: 1, author_name: "粉丝", content: "赞" }] };
          } else if (url.startsWith("https://live.kuaishou.com/live_api/liveroom/livedetail")) {
            body = {
              data: {
                author: { id: "KPL9", name: "主播9" },
                liveStream: { id: "ls_9", caption: "测试直播", hlsPlayUrl: "https://ali-hls.kwaicdn.com/ls_9.m3u8" },
              },
            };
          } else if (url.startsWith("https://live.kuaishou.com/live_api/liveroom/websocketinfo")) {
            body = { data: { liveStreamId: "ls_9", token: "tok_9", websocketUrls: ["wss://live-ws-pg.kuaishou.com/ws"] } };
          } else if (url.startsWith("https://cp.kuaishou.com/rest/pc/authority/account/current")) {
            body = { result: 1, data: { name: "本人创作者" } };
          } else {
            status = 404;
          }
          const buf = Buffer.from(JSON.stringify(body));
          return { status: () => status, headers: () => ({}), body: async () => buf, dispose: async () => {} };
        },
        storageState: async () => storageState,
        dispose: async () => {},
      }),
    };

    const server = await startCollectorServer({
      port: 0,
      dataDirectory,
      desktopSupported: false,
      browserSources: [],
      platformPackOptions: await installedPlatformPacks(dataDirectory, "kuaishou"),
      kuaishouOptions: {
        requestFactory: mockRequestFactory,
        fetchImpl: async () => new Response(Buffer.from("fake-mp4-bytes"), { status: 200, headers: { "content-type": "video/mp4", "content-length": "14" } }),
        saveDownloadCopy: null,
        socketFactory: () => {
          const sock = new StubSocket();
          setTimeout(() => sock.emit("open"), 5);
          return sock;
        },
      },
    });
    cleanups.push(() => server.close());

    const pairRes = await fetch(`${server.baseUrl}/v1/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: server.getPairingCode() }),
    });
    const { token } = await pairRes.json();
    const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    // 1. Unified platform accounts directory includes kuaishou
    const directory = await (await fetch(`${server.baseUrl}/v1/platform-accounts`, { headers: auth })).json();
    expect(directory.kuaishouEnabled).toBe(true);
    expect(directory.platforms.heybox).toEqual({ platform: "heybox", activeId: null, accounts: [] });
    expect(directory.platforms.kuaishou.activeId).toBe("default");

    const status0 = await (await fetch(`${server.baseUrl}/v1/kuaishou?account=default`, { headers: auth })).json();
    expect(status0.loggedIn).toBe(false);

    // 2. Import session updates both status and platform-accounts registry
    const sessionRes = await fetch(`${server.baseUrl}/v1/kuaishou/session`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ accountId: "default", cookie: "userId=3xself; kuaishou.server.web_st=st1; kuaishou.web.cp.api_ph=cp1" }),
    });
    expect(sessionRes.status).toBe(200);
    expect(await sessionRes.json()).toMatchObject({ loggedIn: true, uid: "3xself", nickname: "本人账号", hasCreatorSession: true });

    const ksGroupAfterLogin = await (await fetch(`${server.baseUrl}/v1/platform-accounts/kuaishou`, { headers: auth })).json();
    expect(ksGroupAfterLogin.accounts[0]).toMatchObject({ id: "default", loggedIn: true, uid: "3xself", nickname: "本人账号" });

    // 3. Feed, search, comments, profile
    const feedRes = await (await fetch(`${server.baseUrl}/v1/kuaishou/feed`, { method: "POST", headers: auth, body: "{}" })).json();
    expect(feedRes.videos[0]?.photo_id).toBe("3xvid99");

    const searchRes = await (await fetch(`${server.baseUrl}/v1/kuaishou/search`, {
      method: "POST", headers: auth, body: JSON.stringify({ keyword: "测试" }),
    })).json();
    expect(searchRes.videos[0]?.photo_id).toBe("3xvid99");

    const commentsRes = await (await fetch(`${server.baseUrl}/v1/kuaishou/comments`, {
      method: "POST", headers: auth, body: JSON.stringify({ url: "3xvid99" }),
    })).json();
    expect(commentsRes.comments[0]?.content).toBe("赞");

    // 4. Sync records & manual save feed into cross-platform Content Library (/v1/library)
    const syncRes = await (await fetch(`${server.baseUrl}/v1/kuaishou/sync`, {
      method: "POST", headers: auth, body: JSON.stringify({ accountId: "default", lists: ["likes", "favorites", "history"] }),
    })).json();
    expect(syncRes.lists.likes.count).toBe(1);
    expect(syncRes.snapshot.items).toHaveLength(1);

    const saveRes = await (await fetch(`${server.baseUrl}/v1/kuaishou/save`, {
      method: "POST", headers: auth, body: JSON.stringify({ accountId: "default", url: "3xvid88" }),
    })).json();
    expect(saveRes.item.photo_id).toBe("3xvid88");

    const libraryRes = await (await fetch(`${server.baseUrl}/v1/library?platform=kuaishou`, { headers: auth })).json();
    expect(libraryRes.total).toBe(2);
    expect(libraryRes.items.map((item) => item.contentId).sort()).toEqual(["3xvid88", "3xvid99"]);

    // 5. Downloads & binary file download
    const dlStart = await (await fetch(`${server.baseUrl}/v1/kuaishou/downloads`, {
      method: "POST", headers: auth, body: JSON.stringify({ url: "3xvid99", quality: "auto" }),
    })).json();
    let dlJob = dlStart.job;
    for (let i = 0; i < 40 && dlJob.status !== "complete"; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      dlJob = (await (await fetch(`${server.baseUrl}/v1/kuaishou/downloads/${dlJob.id}`, { headers: auth })).json()).job;
    }
    expect(dlJob.status).toBe("complete");
    const dlFileRes = await fetch(`${server.baseUrl}/v1/kuaishou/downloads/${dlJob.id}/file`, { headers: auth });
    expect(dlFileRes.status).toBe(200);
    expect(await dlFileRes.text()).toBe("fake-mp4-bytes");

    // 6. Live room + Creator center read
    const liveOpen = await (await fetch(`${server.baseUrl}/v1/kuaishou/live/rooms`, {
      method: "POST", headers: auth, body: JSON.stringify({ room: "https://live.kuaishou.com/u/KPL9" }),
    })).json();
    expect(liveOpen.room.liveStreamId).toBe("ls_9");
    const liveClose = await (await fetch(`${server.baseUrl}/v1/kuaishou/live/rooms/${liveOpen.id}`, {
      method: "DELETE", headers: auth,
    })).json();
    expect(liveClose.closed).toBe(true);

    const creatorRes = await (await fetch(`${server.baseUrl}/v1/kuaishou/creator/read`, {
      method: "POST", headers: auth, body: JSON.stringify({ requests: [{ key: "user_info" }] }),
    })).json();
    expect(creatorRes.results[0]).toMatchObject({ ok: true, data: { result: 1, data: { name: "本人创作者" } } });

    // 7. Multi-account CRUD & impact cleanup via /v1/platform-accounts/kuaishou
    const created = await (await fetch(`${server.baseUrl}/v1/platform-accounts/kuaishou`, { method: "POST", headers: auth })).json();
    const secondId = created.account.id;
    expect(secondId).not.toBe("default");
    const patched = await (await fetch(`${server.baseUrl}/v1/platform-accounts/kuaishou/${secondId}`, {
      method: "PATCH", headers: auth, body: JSON.stringify({ note: "小号" }),
    })).json();
    expect(patched.accounts.find((a) => a.id === secondId)?.note).toBe("小号");

    const activated = await (await fetch(`${server.baseUrl}/v1/platform-accounts/kuaishou/${secondId}/activate`, {
      method: "POST", headers: auth,
    })).json();
    expect(activated.activeId).toBe(secondId);

    // Check impact of deleting default account & delete it
    const impact = await (await fetch(`${server.baseUrl}/v1/platform-accounts/kuaishou/default/impact`, { headers: auth })).json();
    expect(impact.entryCount).toBe(2);

    const removed = await fetch(`${server.baseUrl}/v1/platform-accounts/kuaishou/default`, { method: "DELETE", headers: auth });
    expect(removed.status).toBe(200);

    const libraryAfterDelete = await (await fetch(`${server.baseUrl}/v1/library?platform=kuaishou`, { headers: auth })).json();
    expect(libraryAfterDelete.total).toBe(0);

    // Logout on remaining active account
    const logoutRes = await (await fetch(`${server.baseUrl}/v1/platform-accounts/kuaishou/${secondId}/logout`, {
      method: "POST", headers: auth,
    })).json();
    expect(logoutRes.accounts.find((a) => a.id === secondId)?.loggedIn).toBe(false);
  });

  it("supports async in-app QR login (/v1/kuaishou/login -> 202 job) and cancel (/v1/kuaishou/cancel)", async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "ks-qr-server-test-"));
    cleanups.push(() => rm(dataDirectory, { recursive: true, force: true }));

    const qrDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
    const fakePage = {
      isClosed: () => false,
      goto: async () => {},
      evaluate: async () => ({ qr: qrDataUrl, hint: "打开快手 App，点左上角扫一扫并在手机上确认。", expired: false, scanned: false }),
    };
    const fakeContext = {
      pages: () => [fakePage],
      newPage: async () => fakePage,
      cookies: async () => [],
      close: async () => {},
    };
    const server = await startCollectorServer({
      port: 0,
      dataDirectory,
      desktopSupported: false,
      browserSources: [],
      platformPackOptions: await installedPlatformPacks(dataDirectory, "kuaishou"),
      kuaishouOptions: {
        openLoginContext: async () => fakeContext,
      },
    });
    cleanups.push(() => server.close());

    const pairRes = await fetch(`${server.baseUrl}/v1/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: server.getPairingCode() }),
    });
    const { token } = await pairRes.json();
    const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const loginRes = await fetch(`${server.baseUrl}/v1/kuaishou/login`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ accountId: "default" }),
    });
    expect(loginRes.status).toBe(202);
    const { job } = await loginRes.json();
    expect(job.interactive).toBe(false);

    let polled = null;
    for (let i = 0; i < 40; i += 1) {
      polled = await (await fetch(`${server.baseUrl}/v1/kuaishou?account=default`, { headers: auth })).json();
      if (polled.job?.qr) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(polled.job.qr).toBe(qrDataUrl);

    const cancelRes = await fetch(`${server.baseUrl}/v1/kuaishou/cancel`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ accountId: "default", jobId: job.id }),
    });
    expect(cancelRes.status).toBe(200);
    expect(await cancelRes.json()).toEqual({ ok: true });

    const afterCancel = await (await fetch(`${server.baseUrl}/v1/kuaishou?account=default`, { headers: auth })).json();
    expect(afterCancel.job.state).toBe("cancelled");
    expect(afterCancel.job.qr).toBeNull();
  });
});
