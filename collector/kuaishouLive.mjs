import { randomBytes, randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import WebSocket from "ws";
import {
  decodeProto,
  encodeProto,
  protoBytes,
  protoChild,
  protoChildren,
  protoInteger,
  protoNumber,
  protoString,
  protoText,
} from "./directProto.mjs";
import {
  DEFAULT_KUAISHOU_USER_AGENT,
  KUAISHOU_LIVE_ORIGIN,
  KUAISHOU_MOBILE_ORIGIN,
  KuaishouError,
  isHostInSuffixes,
} from "./kuaishouApi.mjs";

// Wire protocol references (kuaishou.proto / live.kuaishou.com public WebSocket framing):
// SocketMessage: 1=payloadType, 2=compressionType (1=NONE, 2=GZIP), 3=payload
// CSWebEnterRoom (payloadType=200): 1=token, 2=liveStreamId, 3=reconnectCount, 7=pageId
// CSWebHeartbeat (payloadType=1): 1=timestamp
// SCWebFeedPush (payloadType=310): 1=displayWatchingCount, 2=displayLikeCount,
//   5=commentFeeds, 7=comboCommentFeed, 8=likeFeeds, 9=giftFeeds, 11=systemNoticeFeeds

const MAX_BYTES = 4 * 1024 * 1024;
const MESSAGE_LIMIT = 300;
const IDLE_CLOSE_MS = 30_000;
const HEARTBEAT_MS = 20_000;
const WS_HOST_SUFFIXES = ["kuaishou.com", "gifshow.com", "kwaicdn.com", "ksapisrv.com"];
const PAGE_ID_ALPHABET = "bjectSymhasOwnProp-0123456789ABCDEFGHIJKLMNQRTUVWXYZ_dfgiklquvxz";

export const KS_PAYLOAD_TYPE = {
  CS_HEARTBEAT: 1,
  SC_HEARTBEAT_ACK: 101,
  CS_ENTER_ROOM: 200,
  SC_ENTER_ROOM_ACK: 300,
  SC_AUTHOR_PAUSE: 301,
  SC_AUTHOR_RESUME: 302,
  SC_AUTHOR_PUSH_TRAFFIC_ZERO: 303,
  SC_FEED_PUSH: 310,
};

const httpsUrl = (value) => (typeof value === "string" && /^https?:\/\//iu.test(value.trim())
  ? value.trim().replace(/^http:\/\//iu, "https://")
  : null);

function parseDisplayNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = String(value ?? "").trim();
  if (!text) return null;
  const wan = /^([\d.]+)\s*[w万]\+?$/iu.exec(text);
  if (wan) return Math.round(Number(wan[1]) * 10_000);
  const plain = Number(text.replace(/[,+]/gu, ""));
  return Number.isFinite(plain) ? plain : null;
}

export function kuaishouLiveRoomIdFrom(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (/^[A-Za-z0-9_-]{3,64}$/u.test(text) && !text.includes(".")) return text;
  try {
    const url = new URL(/^https?:\/\//iu.test(text) ? text : `https://${text}`);
    if (!isHostInSuffixes(url.hostname, ["kuaishou.com", "gifshow.com"])) return null;
    const match = /^\/(?:u|fw\/live|profile)\/([A-Za-z0-9_-]{3,64})\/?$/u.exec(url.pathname);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

export function generateKuaishouPageId(now = Date.now()) {
  const bytes = randomBytes(16);
  let prefix = "";
  for (const byte of bytes) prefix += PAGE_ID_ALPHABET[byte % PAGE_ID_ALPHABET.length];
  return `${prefix}_${now}`;
}

export function encodeKuaishouEnterRoom({ token, liveStreamId, pageId = generateKuaishouPageId(), reconnectCount = 0 }) {
  if (!token || !liveStreamId) {
    throw new KuaishouError("invalid_room", "快手直播进房缺少 token 或 liveStreamId。", 400);
  }
  const inner = encodeProto([
    protoString(1, token),
    protoString(2, liveStreamId),
    ...(reconnectCount > 0 ? [protoNumber(3, reconnectCount)] : []),
    protoString(7, pageId),
  ]);
  return encodeProto([
    protoNumber(1, KS_PAYLOAD_TYPE.CS_ENTER_ROOM),
    protoNumber(2, 1),
    protoBytes(3, inner),
  ]);
}

export function encodeKuaishouHeartbeat(timestamp = Date.now()) {
  const inner = encodeProto([protoNumber(1, timestamp)]);
  return encodeProto([
    protoNumber(1, KS_PAYLOAD_TYPE.CS_HEARTBEAT),
    protoNumber(2, 1),
    protoBytes(3, inner),
  ]);
}

function decodeSimpleUser(fields) {
  const user = protoChild(fields, 2);
  return {
    principalId: protoText(user, 1),
    userName: protoText(user, 2),
    headUrl: protoText(user, 3),
  };
}

export function decodeKuaishouSocketMessage(frame) {
  const buffer = Buffer.from(frame);
  if (buffer.length > MAX_BYTES) {
    throw new KuaishouError("response_too_large", "快手直播消息帧超过允许大小。", 502);
  }
  const outer = decodeProto(buffer);
  const payloadType = Number(protoInteger(outer, 1) ?? 0);
  const compressionType = Number(protoInteger(outer, 2) ?? 1);
  const rawPayload = outer.find(([field, item]) => field === 3 && item.wire === 2)?.[1]?.value;

  if (payloadType === KS_PAYLOAD_TYPE.SC_AUTHOR_PAUSE || payloadType === KS_PAYLOAD_TYPE.SC_AUTHOR_PUSH_TRAFFIC_ZERO) {
    return { payloadType, events: [{ type: "ended" }] };
  }
  if (payloadType !== KS_PAYLOAD_TYPE.SC_FEED_PUSH || !rawPayload?.length) {
    return { payloadType, events: [] };
  }

  let payloadBytes = rawPayload;
  if (compressionType === 2 || (rawPayload[0] === 0x1f && rawPayload[1] === 0x8b)) {
    payloadBytes = gunzipSync(rawPayload, { maxOutputLength: MAX_BYTES });
  } else if (compressionType === 3) {
    return { payloadType, events: [] };
  }

  const push = decodeProto(payloadBytes);
  const events = [];
  const watchingText = protoText(push, 1);
  if (watchingText) {
    const value = parseDisplayNumber(watchingText);
    if (value !== null) events.push({ type: "online", value, text: watchingText });
  }
  const likeText = protoText(push, 2);
  if (likeText) {
    const value = parseDisplayNumber(likeText);
    if (value !== null) events.push({ type: "likes", value, text: likeText });
  }

  for (const comment of protoChildren(push, 5)) {
    const content = protoText(comment, 3).trim();
    if (!content) continue;
    const user = decodeSimpleUser(comment);
    events.push({
      type: "chat",
      id: protoText(comment, 1),
      user: user.userName || "快手观众",
      text: content,
    });
  }

  for (const combo of protoChildren(push, 7)) {
    const content = protoText(combo, 2).trim();
    const count = Number(protoInteger(combo, 3) ?? 1);
    if (!content) continue;
    events.push({
      type: "chat",
      id: protoText(combo, 1),
      user: "连击弹幕",
      text: count > 1 ? `${content} ×${count}` : content,
    });
  }

  for (const gift of protoChildren(push, 9)) {
    const user = decodeSimpleUser(gift);
    const giftId = protoInteger(gift, 4) ?? "";
    const comboCount = Number(protoInteger(gift, 8) ?? protoInteger(gift, 7) ?? 1);
    events.push({
      type: "gift",
      id: protoText(gift, 1),
      user: user.userName || "快手观众",
      text: `送出礼物 #${giftId}${comboCount > 1 ? ` ×${comboCount}` : ""}`,
    });
  }

  return { payloadType, events };
}

function validateWsUrl(urlString) {
  let url;
  try { url = new URL(urlString); } catch { /* rejected below */ }
  if (!url || !["wss:", "ws:"].includes(url.protocol) || !isHostInSuffixes(url.hostname, WS_HOST_SUFFIXES)
    || url.username || url.password || url.hash) {
    throw new KuaishouError("unsafe_url", "快手直播弹幕服务器地址不在允许域名内。", 502);
  }
  return url.href;
}

function extractQualitiesFromLiveStream(liveStream) {
  const qualities = [];
  const seen = new Set();
  const push = (key, name, url) => {
    const safe = httpsUrl(url);
    if (!safe || seen.has(safe)) return;
    seen.add(safe);
    qualities.push({ key: String(key || `q_${qualities.length}`), name: String(name || "默认"), url: safe });
  };

  const playSets = [
    liveStream?.playUrls?.h264?.adaptationSet,
    liveStream?.playUrls?.hevc?.adaptationSet,
    ...(Array.isArray(liveStream?.playUrls) ? liveStream.playUrls.map((item) => item?.adaptationSet) : []),
  ].filter(Boolean);
  for (const set of playSets) {
    const reps = Array.isArray(set?.representation) ? set.representation : [];
    for (const rep of reps) {
      push(rep.qualityType || rep.id, rep.name || rep.qualityType || "高清", rep.url);
    }
  }

  for (const group of [liveStream?.multiResolutionHlsPlayUrls, liveStream?.multiResolutionPlayUrls]) {
    if (!Array.isArray(group)) continue;
    for (const item of group) {
      const url = item?.urls?.[0]?.url ?? item?.url;
      push(item?.level || item?.type, item?.name || item?.type || "清晰", url);
    }
  }
  if (liveStream?.hlsPlayUrl) push("hls", "HLS", liveStream.hlsPlayUrl);
  return qualities;
}

export function parseKuaishouLiveDetail(detailPayload, wsPayload, roomKey) {
  const data = detailPayload?.data ?? detailPayload ?? {};
  const liveStream = data.liveStream ?? data.playList?.[0]?.liveStream ?? {};
  const author = data.author ?? data.playList?.[0]?.author ?? {};
  const liveStreamId = String(liveStream.id ?? liveStream.liveStreamId ?? wsPayload?.data?.liveStreamId ?? "").trim();
  const qualities = extractQualitiesFromLiveStream(liveStream);
  const wsData = wsPayload?.data ?? wsPayload ?? {};
  const wsUrls = (Array.isArray(wsData.websocketUrls) ? wsData.websocketUrls : Array.isArray(wsData.webSocketUrls) ? wsData.webSocketUrls : [])
    .filter((item) => typeof item === "string" && /^wss?:\/\//iu.test(item));
  const token = typeof wsData.token === "string" ? wsData.token : "";

  return {
    room: {
      roomKey,
      liveStreamId,
      live: Boolean(liveStreamId) && qualities.length > 0,
      title: String(liveStream.caption ?? data.caption ?? author.name ?? "").trim() || `${roomKey} 的直播间`,
      anchor: {
        name: String(author.name ?? author.userName ?? roomKey).trim(),
        avatar: httpsUrl(author.avatar ?? author.headUrl),
        principalId: String(author.id ?? roomKey),
      },
      cover: httpsUrl(liveStream.coverUrl ?? data.coverUrl),
      online: parseDisplayNumber(data.watchingCount ?? liveStream.watchingCount),
      likes: parseDisplayNumber(data.likeCount ?? liveStream.likeCount),
      qualities,
      defaultQuality: qualities[0]?.key ?? null,
    },
    wsUrls,
    token,
  };
}

export function parseKuaishouMobileHtml(html, roomKey) {
  const text = String(html ?? "");
  const streamMatch = /"liveStream"\s*:\s*(\{[\s\S]*?\})\s*,\s*"(?:obfuseData|wsFeedInfo|config|liveExist)"/u.exec(text);
  const wsMatch = /"wsFeedInfo"\s*:\s*(\{[\s\S]*?\})\s*,\s*"liveExist"/u.exec(text);
  const authorMatch = /"author"\s*:\s*(\{[^}]*\})/u.exec(text);
  let liveStream = null;
  let wsFeedInfo = null;
  let author = null;
  try { if (streamMatch) liveStream = JSON.parse(streamMatch[1]); } catch { /* ignore */ }
  try { if (wsMatch) wsFeedInfo = JSON.parse(wsMatch[1]); } catch { /* ignore */ }
  try { if (authorMatch) author = JSON.parse(authorMatch[1]); } catch { /* ignore */ }
  if (!liveStream && !wsFeedInfo) return null;
  return parseKuaishouLiveDetail({ liveStream: liveStream ?? {}, author: author ?? {} }, wsFeedInfo ?? {}, roomKey);
}

export class KuaishouLiveClient {
  constructor({
    wsUrls,
    token,
    liveStreamId,
    userAgent = DEFAULT_KUAISHOU_USER_AGENT,
    cookieHeader = "",
    socketFactory = (url, options) => new WebSocket(url, options),
    onEvents = () => {},
    onClose = () => {},
    reconnectDelayMs = 1_500,
    handshakeTimeoutMs = 15_000,
  }) {
    this.wsUrls = wsUrls.map(validateWsUrl);
    this.token = token;
    this.liveStreamId = liveStreamId;
    this.userAgent = userAgent;
    this.cookieHeader = cookieHeader;
    this.socketFactory = socketFactory;
    this.onEvents = onEvents;
    this.onClose = onClose;
    this.reconnectDelayMs = reconnectDelayMs;
    this.handshakeTimeoutMs = handshakeTimeoutMs;
    this.socket = null;
    this.heartbeat = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.closed = false;
    this.ended = false;
    this.metrics = { connections: 0, frames: 0, heartbeats: 0, malformedFrames: 0, reconnects: 0 };
  }

  async connect() {
    if (!this.wsUrls.length || !this.token || !this.liveStreamId) {
      throw new KuaishouError("live_connection_failed", "快手直播弹幕连接信息不完整。", 502);
    }
    const targetUrl = this.wsUrls[this.reconnectAttempts % this.wsUrls.length];
    const socket = this.socketFactory(targetUrl, {
      headers: {
        "User-Agent": this.userAgent,
        Origin: KUAISHOU_LIVE_ORIGIN,
        ...(this.cookieHeader ? { Cookie: this.cookieHeader } : {}),
      },
      handshakeTimeout: this.handshakeTimeoutMs,
      maxPayload: MAX_BYTES,
      followRedirects: false,
    });
    this.socket = socket;

    await new Promise((resolve, reject) => {
      let opened = false;
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        error ? reject(error) : resolve();
      };
      const timeout = setTimeout(() => {
        finish(new KuaishouError("live_connection_failed", "快手直播弹幕连接超时，请重试。", 504));
        socket.terminate();
      }, this.handshakeTimeoutMs);

      socket.on("open", () => {
        if (this.closed || this.socket !== socket) { socket.close(); return; }
        opened = true;
        this.metrics.connections += 1;
        this.send(encodeKuaishouEnterRoom({
          token: this.token,
          liveStreamId: this.liveStreamId,
          reconnectCount: this.reconnectAttempts,
        }));
        clearInterval(this.heartbeat);
        this.heartbeat = setInterval(() => {
          this.send(encodeKuaishouHeartbeat());
          this.metrics.heartbeats += 1;
        }, HEARTBEAT_MS);
        this.heartbeat.unref?.();
        finish();
      });

      socket.on("message", (data, binary) => {
        if (!binary || this.closed || this.socket !== socket) return;
        try {
          const decoded = decodeKuaishouSocketMessage(Buffer.from(data));
          this.metrics.frames += 1;
          this.reconnectAttempts = 0;
          if (decoded.events.length) this.onEvents(decoded.events);
        } catch {
          this.metrics.malformedFrames += 1;
        }
      });

      socket.on("error", () => {
        if (!opened) finish(new KuaishouError("live_connection_failed", "快手直播弹幕连接失败，请检查网络后重试。", 502));
      });

      socket.on("close", () => {
        if (this.socket !== socket) return;
        clearInterval(this.heartbeat);
        this.heartbeat = null;
        this.socket = null;
        if (!opened) finish(new KuaishouError("live_connection_failed", "快手直播弹幕连接已关闭。", 502));
        if (opened && !this.closed && !this.ended) this.scheduleReconnect();
      });
    });
  }

  send(bytes) {
    if (!this.closed && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(bytes, { binary: true }, (error) => {
        if (error && !this.closed) this.socket?.terminate();
      });
    }
  }

  scheduleReconnect() {
    if (this.closed || this.ended || this.reconnectTimer) return;
    if (++this.reconnectAttempts > 3) {
      this.close();
      this.onClose();
      return;
    }
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        this.metrics.reconnects += 1;
        await this.connect();
      } catch {
        if (!this.closed) this.scheduleReconnect();
      }
    }, this.reconnectDelayMs * 2 ** (this.reconnectAttempts - 1));
    this.reconnectTimer.unref?.();
  }

  end() {
    this.ended = true;
    this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeat);
    this.reconnectTimer = null;
    this.heartbeat = null;
    const socket = this.socket;
    this.socket = null;
    if (socket?.readyState === WebSocket.OPEN) { socket.close(); socket.terminate(); }
    else socket?.terminate();
  }
}

export class KuaishouLiveRooms {
  constructor({ getApi, socketFactory } = {}) {
    this.getApi = getApi;
    this.socketFactory = socketFactory;
    this.rooms = new Map();
  }

  async fetchRoomBootstrap(api, roomKey, signal) {
    try {
      const detailRes = await api.raw(
        `${KUAISHOU_LIVE_ORIGIN}/live_api/liveroom/livedetail?principalId=${encodeURIComponent(roomKey)}`,
        { referer: `${KUAISHOU_LIVE_ORIGIN}/u/${roomKey}`, origin: KUAISHOU_LIVE_ORIGIN, signal, allowErrorStatus: true },
      );
      if (detailRes.status === 200) {
        const detailJson = JSON.parse(detailRes.text);
        const liveStreamId = detailJson?.data?.liveStream?.id ?? detailJson?.data?.playList?.[0]?.liveStream?.id ?? "";
        let wsJson = {};
        if (liveStreamId) {
          const wsRes = await api.raw(
            `${KUAISHOU_LIVE_ORIGIN}/live_api/liveroom/websocketinfo?caver=2&liveStreamId=${encodeURIComponent(liveStreamId)}`,
            { referer: `${KUAISHOU_LIVE_ORIGIN}/u/${roomKey}`, origin: KUAISHOU_LIVE_ORIGIN, signal, allowErrorStatus: true },
          );
          if (wsRes.status === 200) wsJson = JSON.parse(wsRes.text);
        }
        const parsed = parseKuaishouLiveDetail(detailJson, wsJson, roomKey);
        if (parsed.room.live || parsed.room.liveStreamId) return parsed;
      }
    } catch { /* 回退到移动端 SSR 解析 */ }

    const mobileRes = await api.raw(`${KUAISHOU_MOBILE_ORIGIN}/fw/live/${encodeURIComponent(roomKey)}`, {
      referer: `${KUAISHOU_MOBILE_ORIGIN}/`,
      origin: KUAISHOU_MOBILE_ORIGIN,
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      },
      signal,
      allowErrorStatus: true,
    });
    const parsed = parseKuaishouMobileHtml(mobileRes.text, roomKey);
    if (!parsed) {
      throw new KuaishouError("room_unavailable", "未找到该快手直播间或主播当前未开播。", 404);
    }
    return parsed;
  }

  async open(input) {
    const roomKey = kuaishouLiveRoomIdFrom(input);
    if (!roomKey) {
      throw new KuaishouError("invalid_room", "认不出这个快手直播间，请粘贴 live.kuaishou.com/u/… 链接或快手主播 ID。", 400);
    }
    await this.closeAll();
    const api = await this.getApi();
    const controller = new AbortController();
    const bootstrap = await this.fetchRoomBootstrap(api, roomKey, controller.signal);
    const room = {
      id: randomUUID(),
      roomKey,
      info: bootstrap.room,
      online: bootstrap.room.online,
      likes: bootstrap.room.likes,
      ended: !bootstrap.room.live,
      messages: [],
      seen: new Set(),
      seq: 0,
      lastRead: Date.now(),
      transport: null,
      timer: null,
    };
    this.rooms.set(room.id, room);

    const pushEvents = (events) => {
      for (const event of events) {
        if (event.type === "online") { room.online = event.value; continue; }
        if (event.type === "likes") { room.likes = event.value; continue; }
        if (event.type === "ended") { room.ended = true; room.transport?.end(); continue; }
        if ((event.type === "chat" || event.type === "gift") && event.text) {
          if (event.id && room.seen.has(event.id)) continue;
          if (event.id) {
            room.seen.add(event.id);
            if (room.seen.size > MESSAGE_LIMIT * 2) room.seen.delete(room.seen.values().next().value);
          }
          room.messages.push({ seq: ++room.seq, user: event.user || "快手观众", text: event.text, kind: event.type });
          if (room.messages.length > MESSAGE_LIMIT) room.messages.splice(0, room.messages.length - MESSAGE_LIMIT);
        }
      }
    };

    if (bootstrap.room.live && bootstrap.wsUrls.length && bootstrap.token && bootstrap.room.liveStreamId) {
      const client = new KuaishouLiveClient({
        wsUrls: bootstrap.wsUrls,
        token: bootstrap.token,
        liveStreamId: bootstrap.room.liveStreamId,
        userAgent: api.session.userAgent,
        cookieHeader: api.cookieHeader(`${KUAISHOU_LIVE_ORIGIN}/u/${roomKey}`),
        socketFactory: this.socketFactory,
        onEvents: pushEvents,
        onClose: () => { if (!room.ended) room.ended = true; },
      });
      room.transport = client;
      try {
        await client.connect();
      } catch {
        client.close();
        room.transport = null;
      }
    }

    room.timer = setInterval(() => {
      if (Date.now() - room.lastRead > IDLE_CLOSE_MS) void this.close(room.id);
    }, 10_000);
    room.timer.unref?.();

    return this.read(room.id, -1);
  }

  read(id, after = -1) {
    const room = this.rooms.get(id);
    if (!room) throw new KuaishouError("session_expired", "快手直播会话已关闭，请重新进入直播间。", 410);
    room.lastRead = Date.now();
    const cursor = Number.isFinite(after) ? after : -1;
    return {
      id: room.id,
      room: room.info,
      online: room.online,
      likes: room.likes,
      ended: room.ended,
      cursor: room.seq,
      messages: room.messages.filter((item) => item.seq > cursor),
    };
  }

  async close(id) {
    const room = this.rooms.get(id);
    if (!room) return false;
    this.rooms.delete(id);
    clearInterval(room.timer);
    room.transport?.close();
    return true;
  }

  async closeAll() {
    for (const id of [...this.rooms.keys()]) await this.close(id);
  }
}
