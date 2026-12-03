import { createServer } from "node:http";
import { once } from "node:events";

export const fixtureCloudResults = {
  async transcribeAudio({ durationSeconds }) {
    return [{ startMs: 0, endMs: Math.min(durationSeconds * 1_000, 8_000), text: "测试逐字稿" }];
  },
  async analyze(template, input) {
    if (template === "visual-storyboard") return { frames: input.frames.map(({ timeMs }) => ({ timeMs, scene: "已接收本地关键帧", screenText: "" })) };
    if (template === "image-grid-ocr") return { images: input.images.map((_, index) => ({ index, text: `图片 ${index + 1}` })) };
    const title = input.title || "测试摘要";
    const text = template === "favorite-summary" ? input.items[0].text : input.transcript[0].text;
    return { title, overview: text, chapters: [{ title, text, source: 0 }], summary: text };
  },
};

const rates = { transcript: 0.5, "spoken-notes": 1, "visual-storyboard": 2 };

// 只记录用例需要的协议回执。账本持久化、卡密规则和固定模板校验由私有服务测试覆盖。
export async function openCloudGatewayFixture({ redeemCodes = {}, handlers = fixtureCloudResults } = {}) {
  const requests = [];
  const stages = new Map();
  const tasks = new Map();
  const summaries = new Set();
  const redeemed = new Set();
  let granted = false;
  let credits = 0;
  let membership = null;

  const reserved = rows => rows.filter(row => ["reserved", "prepared"].includes(row.status)).reduce((total, row) => total + row.points, 0);
  const taskStages = taskId => [...stages.values()].filter(stage => stage.taskId === taskId);
  function account() {
    const rows = [...stages.values()];
    const reservedPoints = reserved(rows);
    const charged = rows.filter(row => row.status === "settled").reduce((total, row) => total + row.points, 0);
    return { balance: credits - charged - reservedPoints, reservedPoints, membership, trialGranted: false, trialCredits: 0 };
  }
  function quote(template, body) {
    if (template === "image-grid-ocr") return { points: body.articleCount ?? 1 };
    if (template === "favorite-summary") return { points: membership || summaries.has(body.summaryId) ? 0 : 2 };
    const price = seconds => Math.round(seconds / 60 * rates[template] * 2) / 2;
    const items = (body.items ?? [body]).map((item, index) => ({ index, points: item.ranges
      ? item.ranges.reduce((total, range) => total + price(range.endMs / 1_000) - price(range.startMs / 1_000), 0)
      : price(item.durationSeconds) }));
    return { points: items.reduce((total, row) => total + row.points, 0), ...(body.breakdown && { items }) };
  }
  function finish(taskId, action) {
    if (tasks.has(taskId)) return tasks.get(taskId);
    const rows = taskStages(taskId);
    const status = action === "settle" ? "settled" : "refunded";
    const points = reserved(rows);
    for (const row of rows) {
      row.status = status;
      if (status === "settled" && row.summaryId) summaries.add(row.summaryId);
    }
    const receipt = { status, chargedPoints: status === "settled" ? points : 0, refundedPoints: status === "refunded" ? points : 0 };
    tasks.set(taskId, receipt);
    return receipt;
  }
  const fail = (code, status) => Object.assign(new Error(`Fixture: ${code}`), { code, status });

  async function handle(route, body, authorization, signal) {
    if (route === "/v1/auth/trial") {
      const trialCredits = granted ? 0 : 20;
      granted = true;
      credits += trialCredits;
      return { ...account(), token: "http-test-session", trialGranted: trialCredits > 0, trialCredits };
    }
    if (authorization !== "Bearer http-test-session") throw fail("unauthorized", 401);
    if (route === "/v1/credits/account") return account();
    if (route === "/v1/credits/estimate") return quote(body.template, body);
    if (route === "/v1/credits/redeem") {
      const product = redeemCodes[body.code];
      if (!product) throw fail("invalid_code", 400);
      const alreadyRedeemed = redeemed.has(body.code);
      const creditsAdded = alreadyRedeemed ? 0 : product.credits;
      credits += creditsAdded;
      membership = product.membership ?? membership;
      redeemed.add(body.code);
      return { ...account(), creditsAdded, alreadyRedeemed };
    }
    if (route === "/v1/credits/task") {
      const { taskId, action } = body;
      if (action !== "status") return finish(taskId, action);
      const rows = taskStages(taskId);
      return { ...(tasks.get(taskId) ?? { status: rows.length ? "active" : "missing" }),
        inFlight: rows.some(row => row.status === "reserved"), reservedPoints: reserved(rows) };
    }
    if (route === "/v1/credits/stage") return { status: stages.get(body.idempotencyKey)?.status ?? "missing" };
    if (route !== "/v1/cloud/asr" && route !== "/v1/cloud/analyze") throw fail("not_found", 404);

    const { taskId, idempotencyKey, summaryId, range } = body;
    const previous = stages.get(idempotencyKey);
    if (previous?.status === "reserved") throw fail("operation_in_progress", 409);
    if (previous?.status === "refunded" || tasks.get(taskId)?.status === "refunded") throw fail("task_refunded", 409);
    if (previous) return { result: previous.result, replayed: true };
    const asr = route === "/v1/cloud/asr";
    const { points } = quote(asr ? "transcript" : body.template, range ? { ...body, ranges: [range] } : body);
    if (points > account().balance) throw fail("insufficient_credits", 402);
    const stage = { taskId, summaryId, points, status: "reserved" };
    stages.set(idempotencyKey, stage);
    try {
      stage.result = asr ? { segments: await handlers.transcribeAudio(body, signal) } : await handlers.analyze(body.template, body, signal);
      signal.throwIfAborted();
      if (stage.status === "refunded") throw fail("task_refunded", 409);
      stage.status = taskId ? "prepared" : "settled";
      return { result: stage.result };
    } catch (error) {
      if (taskId) finish(taskId, "refund");
      else stage.status = "refunded";
      throw error;
    }
  }

  const server = createServer(async (request, response) => {
    const controller = new AbortController();
    response.on("close", () => { if (!response.writableEnded) controller.abort(); });
    const route = request.url;
    requests.push(route);
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      const result = await handle(route, body, request.headers.authorization, controller.signal);
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    } catch (error) {
      if (response.destroyed) return;
      response.writeHead(error.status ?? 502, { "Content-Type": "application/json" }).end(JSON.stringify({
        error: { code: error.code ?? "upstream_failed", message: error.message },
      }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, requests,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }) };
}
