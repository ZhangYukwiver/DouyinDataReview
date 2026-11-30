import { EventEmitter } from "node:events";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodeProto, encodeProto, protoBytes, protoMessage, protoNumber, protoString, protoText } from "./directProto.mjs";
import {
  KS_PAYLOAD_TYPE,
  KuaishouLiveRooms,
  decodeKuaishouSocketMessage,
  encodeKuaishouEnterRoom,
  encodeKuaishouHeartbeat,
  kuaishouLiveRoomIdFrom,
  parseKuaishouMobileHtml,
} from "./kuaishouLive.mjs";

class FakeSocket extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 1;
    this.sent = [];
  }
  send(data, _opts, cb) {
    this.sent.push(Buffer.from(data));
    cb?.();
  }
  close() {
    this.readyState = 3;
    this.emit("close");
  }
  terminate() {
    this.readyState = 3;
  }
}

describe("kuaishouLive protobuf & room lifecycle", () => {
  it("extracts Kuaishou live room keys and rejects unrelated domains", () => {
    expect(kuaishouLiveRoomIdFrom("https://live.kuaishou.com/u/KPL704668133")).toBe("KPL704668133");
    expect(kuaishouLiveRoomIdFrom("https://m.gifshow.com/fw/live/3xstreamer")).toBe("3xstreamer");
    expect(kuaishouLiveRoomIdFrom("KPL704668133")).toBe("KPL704668133");
    expect(kuaishouLiveRoomIdFrom("https://live.douyin.com/123456")).toBeNull();
  });

  it("encodes enter-room and heartbeat protobuf frames and decodes plain & gzipped SCWebFeedPush", () => {
    const enter = encodeKuaishouEnterRoom({ token: "tok_1", liveStreamId: "ls_99", pageId: "pg_1" });
    const outer = decodeProto(enter);
    expect(Number(outer.find(([f]) => f === 1)?.[1].value)).toBe(KS_PAYLOAD_TYPE.CS_ENTER_ROOM);
    const inner = decodeProto(outer.find(([f]) => f === 3)?.[1].value);
    expect(protoText(inner, 1)).toBe("tok_1");
    expect(protoText(inner, 2)).toBe("ls_99");
    expect(protoText(inner, 7)).toBe("pg_1");

    const hb = encodeKuaishouHeartbeat(1_760_000_000_000);
    expect(Number(decodeProto(hb).find(([f]) => f === 1)?.[1].value)).toBe(KS_PAYLOAD_TYPE.CS_HEARTBEAT);

    const feedPush = encodeProto([
      protoString(1, "1.5万"),
      protoString(2, "2300"),
      protoMessage(5, [
        protoString(1, "c1"),
        protoMessage(2, [protoString(1, "u1"), protoString(2, "观众A")]),
        protoString(3, "主播好棒"),
      ]),
      protoMessage(9, [
        protoString(1, "g1"),
        protoMessage(2, [protoString(1, "u2"), protoString(2, "土豪B")]),
        protoNumber(4, 113),
        protoNumber(8, 3),
      ]),
    ]);
    const gzippedSocketMsg = encodeProto([
      protoNumber(1, KS_PAYLOAD_TYPE.SC_FEED_PUSH),
      protoNumber(2, 2),
      protoBytes(3, gzipSync(feedPush)),
    ]);

    const decoded = decodeKuaishouSocketMessage(gzippedSocketMsg);
    expect(decoded.events).toEqual([
      { type: "online", value: 15_000, text: "1.5万" },
      { type: "likes", value: 2_300, text: "2300" },
      { type: "chat", id: "c1", user: "观众A", text: "主播好棒" },
      { type: "gift", id: "g1", user: "土豪B", text: "送出礼物 #113 ×3" },
    ]);

    const pauseFrame = encodeProto([protoNumber(1, KS_PAYLOAD_TYPE.SC_AUTHOR_PAUSE), protoNumber(2, 1)]);
    expect(decodeKuaishouSocketMessage(pauseFrame).events).toEqual([{ type: "ended" }]);
  });

  it("parses mobile HTML fallback and runs KuaishouLiveRooms end-to-end", async () => {
    const html = `<script>window.INIT={"author":{"id":"KPL1","name":"王者官方"},"liveStream":{"id":"stream_77","caption":"春季赛","multiResolutionHlsPlayUrls":[{"type":"HD","name":"高清","urls":[{"url":"https://ali-hls.kwaicdn.com/live/stream_77.m3u8"}]}]},"wsFeedInfo":{"liveStreamId":"stream_77","webSocketUrls":["wss://live-ws-pg.kuaishou.com/websocket"],"token":"ws_tok_1"},"liveExist":true}</script>`;
    const parsed = parseKuaishouMobileHtml(html, "KPL1");
    expect(parsed?.room.live).toBe(true);
    expect(parsed?.room.qualities[0]?.url).toBe("https://ali-hls.kwaicdn.com/live/stream_77.m3u8");
    expect(parsed?.token).toBe("ws_tok_1");

    let createdSocket = null;
    const api = {
      session: { userAgent: "Mozilla/5.0 Test" },
      cookieHeader: () => "did=web_1",
      raw: async (url) => {
        if (url.includes("/live_api/liveroom/livedetail")) return { status: 404, text: "" };
        return { status: 200, text: html };
      },
    };
    const rooms = new KuaishouLiveRooms({
      getApi: async () => api,
      socketFactory: (url) => {
        createdSocket = new FakeSocket(url);
        setTimeout(() => createdSocket.emit("open"), 5);
        return createdSocket;
      },
    });

    const initial = await rooms.open("https://live.kuaishou.com/u/KPL1");
    expect(initial.room.live).toBe(true);
    expect(createdSocket?.sent).toHaveLength(1);

    const push = encodeProto([
      protoNumber(1, KS_PAYLOAD_TYPE.SC_FEED_PUSH),
      protoNumber(2, 1),
      protoBytes(3, encodeProto([
        protoString(1, "888"),
        protoMessage(5, [
          protoString(1, "m1"),
          protoMessage(2, [protoString(2, "小快")]),
          protoString(3, "666"),
        ]),
      ])),
    ]);
    createdSocket.emit("message", push, true);

    const next = rooms.read(initial.id, initial.cursor);
    expect(next.online).toBe(888);
    expect(next.messages).toEqual([{ seq: 1, user: "小快", text: "666", kind: "chat" }]);

    expect(await rooms.close(initial.id)).toBe(true);
  });
});
