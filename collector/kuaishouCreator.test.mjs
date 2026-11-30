import { describe, expect, it } from "vitest";
import {
  KuaishouCreatorCenter,
  kuaishouCreatorRequest,
  parseKuaishouCreatorJson,
} from "./kuaishouCreator.mjs";

describe("kuaishouCreator", () => {
  it("enforces read-only allowlist, validates params, and injects kuaishou.web.cp.api_ph", () => {
    expect(kuaishouCreatorRequest("delete_work", {})).toBeNull();
    expect(kuaishouCreatorRequest("work_stats", {})).toBeNull(); // missing required photoId
    expect(kuaishouCreatorRequest("work_list", { unauthorized: "1" })).toBeNull();

    const req = kuaishouCreatorRequest("work_list", { page: 1, limit: 20 }, { apiPh: "cp_token_123" });
    expect(req).toMatchObject({
      method: "POST",
      pathname: "/rest/cp/works/v2/video/pc/photo/list",
      body: { page: 1, limit: 20, "kuaishou.web.cp.api_ph": "cp_token_123" },
    });
  });

  it("quotes 16+ digit integers to prevent precision loss", () => {
    const parsed = parseKuaishouCreatorJson('{"photoId":7654321098765432109,"count":42,"desc":"id 7654321098765432109"}');
    expect(parsed).toEqual({
      photoId: "7654321098765432109",
      count: 42,
      desc: "id 7654321098765432109",
    });
  });

  it("reads batch creator queries and detects login_required or signature_required", async () => {
    const api = {
      session: { cookies: [] },
      signer: null,
      cookie: (name) => (name === "kuaishou.web.cp.api_ph" ? "ph_ok" : ""),
      raw: async (url) => {
        if (url.includes("/account/current")) {
          return { status: 200, text: '{"result":1,"data":{"name":"创作者A"}}' };
        }
        if (url.includes("/comment/list")) {
          return { status: 200, text: '{"result":50}' };
        }
        return { status: 200, text: '{"result":1,"data":{"playCount":12000}}' };
      },
    };
    const center = new KuaishouCreatorCenter({ getApi: async () => api });
    const results = await center.read([
      { key: "user_info" },
      { key: "overview", params: { dayType: 7 } },
      { key: "comment_list", params: { page: 1 } },
    ]);
    expect(results[0]).toMatchObject({ ok: true, data: { result: 1, data: { name: "创作者A" } } });
    expect(results[1]).toMatchObject({ ok: true, data: { result: 1, data: { playCount: 12000 } } });
    expect(results[2]).toMatchObject({ ok: false, reason: "signature_required" });

    const expiredCenter = new KuaishouCreatorCenter({
      getApi: async () => ({
        ...api,
        raw: async () => ({ status: 200, text: '{"result":109}' }),
      }),
    });
    await expect(expiredCenter.read([{ key: "user_info" }])).rejects.toMatchObject({
      code: "kuaishou_login_required",
    });
  });
});
