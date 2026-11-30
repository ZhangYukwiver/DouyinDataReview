// 快手创作者服务平台（cp.kuaishou.com）只读查询模块。
// 对齐 collector/creatorCenter.mjs：仅允许白名单内的只读查询接口，绝不暴露投稿、删除、回复等写入口。

import { KUAISHOU_CREATOR_ORIGIN, KuaishouError } from "./kuaishouApi.mjs";

const MAX_BATCH = 16;
const PARAM_VALUE = /^[\w,.:@/+=-]{0,120}$/u;

export const KUAISHOU_CREATOR_ENDPOINTS = {
  user_info: {
    method: "POST",
    path: "/rest/pc/authority/account/current",
    params: [],
    body: true,
    sign: false,
  },
  overview: {
    method: "POST",
    path: "/rest/cp/creator/data/overview",
    params: ["dayType", "startTime", "endTime"],
    body: true,
    sign: false,
  },
  work_list: {
    method: "POST",
    path: "/rest/cp/works/v2/video/pc/photo/list",
    params: ["page", "limit", "status", "orderBy", "queryType"],
    body: true,
    sign: false,
  },
  work_stats: {
    method: "POST",
    path: "/rest/cp/creator/data/work/detail",
    params: ["photoId", "dayType"],
    require: ["photoId"],
    body: true,
    sign: false,
  },
  fans_overview: {
    method: "POST",
    path: "/rest/cp/creator/data/fans/overview",
    params: ["dayType"],
    body: true,
    sign: false,
  },
  fans_portrait: {
    method: "POST",
    path: "/rest/cp/creator/data/fans/portrait",
    params: ["dayType"],
    body: true,
    sign: false,
  },
  comment_list: {
    method: "POST",
    path: "/rest/cp/creator/comment/list",
    params: ["photoId", "page", "limit", "pcursor"],
    body: true,
    sign: true,
  },
};

function quoteLongNumbers(text) {
  let out = "";
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\"") {
      for (index += 1; index < text.length && text[index] !== "\""; index += 1) {
        if (text[index] === "\\") index += 1;
      }
    } else if (char === "-" || (char >= "0" && char <= "9")) {
      let end = index + 1;
      while (end < text.length && /[\d.eE+-]/u.test(text[end])) end += 1;
      const token = text.slice(index, end);
      if (/^-?\d{16,}$/u.test(token)) {
        out += `${text.slice(start, index)}"${token}"`;
        start = end;
      }
      index = end - 1;
    }
  }
  return out + text.slice(start);
}

export function parseKuaishouCreatorJson(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  try {
    return JSON.parse(quoteLongNumbers(text));
  } catch {
    return null;
  }
}

export function kuaishouCreatorRequest(key, params = {}, { apiPh = "" } = {}) {
  const endpoint = Object.hasOwn(KUAISHOU_CREATOR_ENDPOINTS, key) ? KUAISHOU_CREATOR_ENDPOINTS[key] : null;
  if (!endpoint || !params || typeof params !== "object" || Array.isArray(params)) return null;
  const picked = {};
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (!endpoint.params.includes(name)) return null;
    const text = String(value);
    if (!PARAM_VALUE.test(text)) return null;
    picked[name] = /^\d+$/u.test(text) && text.length < 16 ? Number(text) : text;
  }
  if (endpoint.require?.some((name) => picked[name] === undefined || String(picked[name]).trim() === "")) {
    return null;
  }
  const method = endpoint.method ?? "POST";
  const bodyObj = endpoint.body
    ? { ...picked, ...(apiPh ? { "kuaishou.web.cp.api_ph": apiPh } : {}) }
    : null;
  const url = new URL(endpoint.path, KUAISHOU_CREATOR_ORIGIN);
  if (!endpoint.body) {
    for (const [name, value] of Object.entries(picked)) url.searchParams.set(name, String(value));
  }
  return {
    key,
    method,
    pathname: endpoint.path,
    url: url.href,
    body: bodyObj,
    sign: Boolean(endpoint.sign),
  };
}

function needsCreatorLogin(status, payload) {
  if (status === 401 || status === 403) return true;
  const result = Number(payload?.result ?? payload?.code ?? 1);
  return result === 109 || result === 401 || result === 100001 || result === 100002;
}

export class KuaishouCreatorCenter {
  constructor({ getApi }) {
    this.getApi = getApi;
  }

  async read(requests, { signal } = {}) {
    if (!Array.isArray(requests) || !requests.length || requests.length > MAX_BATCH) {
      throw new KuaishouError("invalid_request", "创作者中心批量查询参数无效。", 400);
    }
    const api = await this.getApi({ signal });
    const apiPh = api.cookie("kuaishou.web.cp.api_ph", "cp.kuaishou.com");
    const prepared = requests.map((item) => kuaishouCreatorRequest(item?.key, item?.params ?? {}, { apiPh }));
    if (prepared.some((item) => !item)) {
      throw new KuaishouError("invalid_request", "包含不在快手创作者中心只读白名单内的请求。", 400);
    }

    const raw = await Promise.all(prepared.map(async (item) => {
      try {
        let targetUrl = item.url;
        if (item.sign && api.signer) {
          const signed = await api.signer({
            origin: KUAISHOU_CREATOR_ORIGIN,
            pathname: item.pathname,
            query: {},
            body: item.body ?? {},
            method: item.method,
            session: api.session,
          });
          const checked = new URL(signed);
          if (checked.origin !== KUAISHOU_CREATOR_ORIGIN || checked.pathname !== item.pathname) {
            throw new KuaishouError("unsafe_url", "创作者中心签名结果超出允许路径。", 400);
          }
          targetUrl = checked.href;
        }
        const response = await api.raw(targetUrl, {
          method: item.method,
          body: item.body ? JSON.stringify(item.body) : null,
          contentType: "application/json",
          referer: `${KUAISHOU_CREATOR_ORIGIN}/`,
          origin: KUAISHOU_CREATOR_ORIGIN,
          allowErrorStatus: true,
          signal,
        });
        return { status: response.status, data: parseKuaishouCreatorJson(response.text) };
      } catch (error) {
        if (signal?.aborted) throw error;
        return { status: 0, data: null };
      }
    }));

    if (raw.some(({ status, data }) => needsCreatorLogin(status, data))) {
      throw new KuaishouError("kuaishou_login_required", "需要登录快手创作者服务平台（cp.kuaishou.com），请重新扫码登录或导入创作者平台 Cookie。");
    }
    if (raw.every(({ status }) => status === 0)) {
      throw new KuaishouError("creator_unavailable", "暂时无法连接快手创作者服务平台，请检查网络后重试。", 502);
    }
    return raw.map(({ status, data }) => {
      if (status >= 200 && status < 300 && data && (data.result === undefined || Number(data.result) === 1)) {
        return { ok: true, data };
      }
      const resultCode = Number(data?.result);
      return {
        ok: false,
        status,
        reason: resultCode === 50 ? "signature_required" : "failed",
        data: data ?? null,
      };
    });
  }
}
