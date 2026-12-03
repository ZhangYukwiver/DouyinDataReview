import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const gatewayError = (code, message, status = 503) => Object.assign(new Error(message), { code, status });

function audioMimeType(fileName) {
  const extension = path.extname(fileName).toLocaleLowerCase();
  return { ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg", ".webm": "audio/webm" }[extension]
    ?? "application/octet-stream";
}

export class CloudGatewayClient {
  constructor({ dataDirectory, baseUrl = process.env.DY_CLOUD_GATEWAY_URL ?? "", fetchImpl = fetch } = {}) {
    this.sessionFile = path.join(dataDirectory, "cloud-gateway-session.json");
    this.baseUrl = String(baseUrl).replace(/\/+$/u, "");
    this.fetch = fetchImpl;
    this.cachedSession = null;
    this.connecting = null;
  }

  assertConfigured() {
    if (!this.baseUrl) throw gatewayError("cloud_gateway_unconfigured", "云端精析服务地址尚未配置。", 503);
  }

  connect(expiredToken, signal) {
    if (expiredToken && this.cachedSession?.token === expiredToken) this.cachedSession = null;
    if (this.cachedSession) return Promise.resolve({ session: this.cachedSession });
    this.connecting ??= this.openSession(expiredToken, signal).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async openSession(expiredToken, signal) {
    const saved = await readFile(this.sessionFile, "utf8").then(JSON.parse).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    const session = saved ?? { deviceId: randomUUID(), token: "" };
    if (!saved) await this.saveSession(session);
    let account;
    if (!session.token || session.token === expiredToken) {
      account = await this.send("/v1/auth/trial", { deviceId: session.deviceId }, "", signal);
      session.token = account.token;
      await this.saveSession(session);
    }
    this.cachedSession = session;
    return { session, account };
  }

  async saveSession(session) {
    await mkdir(path.dirname(this.sessionFile), { recursive: true, mode: 0o700 });
    await chmod(path.dirname(this.sessionFile), 0o700).catch(() => undefined);
    const temporary = `${this.sessionFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(session), { flag: "wx", mode: 0o600 });
      await rename(temporary, this.sessionFile);
      await chmod(this.sessionFile, 0o600).catch(() => undefined);
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }

  async send(route, body, token = "", signal) {
    this.assertConfigured();
    let response;
    try {
      response = await this.fetch(`${this.baseUrl}${route}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
      });
    } catch (error) {
      if (signal?.aborted && signal.reason?.name !== "TimeoutError") throw signal.reason ?? error;
      throw gatewayError("cloud_gateway_unreachable", "云端精析服务暂时无法连接。", 502);
    }
    const value = await response.json().catch(() => null);
    if (!response.ok) throw gatewayError(value?.error?.code ?? `http_${response.status}`, value?.error?.message ?? "云端精析请求失败。", response.status);
    if (!value) throw gatewayError("cloud_gateway_unreachable", "云端未返回完整响应，稍后可核对原请求。", 502);
    return value;
  }

  async peekAccount() {
    this.assertConfigured();
    const saved = this.cachedSession ?? await readFile(this.sessionFile, "utf8").then(JSON.parse).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (saved?.token || this.connecting) return this.refreshAccount();
    return { balance: 0, trialGranted: false, trialCredits: 0, trialAvailable: true, membership: null };
  }

  async refreshAccount(signal) {
    const result = await this.authenticated("/v1/credits/account", undefined, signal);
    return { balance: result.balance, trialGranted: result.trialGranted, trialCredits: result.trialCredits,
      trialAvailable: false, membership: result.membership, membershipUntil: result.membershipUntil, reservedPoints: result.reservedPoints };
  }

  async token() {
    return (await this.connect()).session.token;
  }

  async authenticated(route, body, signal) {
    const { session, account } = await this.connect(undefined, signal);
    if (account && route === "/v1/credits/account") return account;
    try { return await this.send(route, body, session.token, signal); }
    catch (error) {
      if (error.code !== "unauthorized") throw error;
      const renewed = await this.connect(session.token, signal);
      return this.send(route, body, renewed.session.token, signal);
    }
  }

  async task(taskId, action = "status", signal) {
    const timeout = AbortSignal.timeout(15_000);
    return this.authenticated("/v1/credits/task", { taskId, action }, signal ? AbortSignal.any([signal, timeout]) : timeout);
  }

  async stageStatus(idempotencyKey, signal) {
    const timeout = AbortSignal.timeout(15_000);
    return this.authenticated("/v1/credits/stage", { idempotencyKey }, signal ? AbortSignal.any([signal, timeout]) : timeout);
  }

  async estimate(request) {
    return this.authenticated("/v1/credits/estimate", request);
  }

  async redeem(code, idempotencyKey = randomUUID()) {
    return this.authenticated("/v1/credits/redeem", { code, idempotencyKey });
  }

  async transcribeAudio({ audioPath, durationSeconds, idempotencyKey = randomUUID(), taskId, signal }) {
    const audio = await readFile(audioPath, { signal });
    const body = await this.authenticated("/v1/cloud/asr", {
      idempotencyKey, taskId, filename: path.basename(audioPath), mimeType: audioMimeType(audioPath),
      audioBase64: audio.toString("base64"), durationSeconds,
    }, signal);
    return body.result.segments;
  }

  async analyze(request, signal) {
    const body = await this.authenticated("/v1/cloud/analyze", { ...request, idempotencyKey: request.idempotencyKey ?? randomUUID() }, signal);
    return body.result;
  }
}
