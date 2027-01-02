// 客户端、收件服务和查询页共用。新增字段必须同时改变预览和服务端校验。
// 自动收集仅接受枚举和有界数值。用户补充说明另行校验，不进入通知。
export const operations = {
  connect: "连接采集器", login: "登录", sync: "同步记录", chat: "读取聊天",
  download: "下载视频", batchDownload: "批量下载", export: "导出数据", import: "导入数据",
  analysis: "视频解析", batchAnalysis: "批量解析", pack: "安装平台包", update: "更新应用",
  account: "账号操作", playback: "播放视频", workspace: "工作台", startup: "应用启动",
} as const;
export const platforms = { douyin: "抖音", bilibili: "B 站", kuaishou: "快手", heybox: "小黑盒", app: "应用" } as const;
export const stages = {
  request: "发起请求", status: "读取状态", health: "检测采集器", pairing: "配对", qr: "扫码登录", verify: "身份验证", credentials: "导入登录信息",
  watch_history: "观看历史", liked_videos: "喜欢", favorite_videos: "收藏", chat_messages: "聊天记录",
  history: "观看历史", favorites: "收藏夹", likes: "点赞", lists: "读取列表", pagination: "读取分页",
  stop: "停止任务", save: "保存文件", archive: "打包文件", media: "处理媒体", prepare: "准备数据",
  download: "下载原片", audio: "提取音频", asr: "转写", frames: "提取画面", vision: "识别画面",
  notes: "生成笔记", figures: "配图", subtitle: "处理字幕", video: "读取视频", task: "执行任务",
  select_file: "选择文件", read_file: "读取文件", detect: "识别文件格式", zip_check: "检查压缩包",
  unzip: "解压档案", parse_json: "解析 JSON", validate: "校验记录", file_size: "检查文件大小",
  detail: "读取作品信息", size_check: "检查媒体大小", transfer: "接收媒体", convert: "处理音视频",
  queue: "等待任务", retry: "再次尝试", fallback: "尝试备用媒体", failed: "本次操作失败",
} as const;
export const modes = { full: "完整读取", incremental: "增量读取", transcript: "逐字稿", notes: "学习笔记", script: "分镜脚本", normal: "常规" } as const;
export const symptoms = {
  error: "操作失败", partial: "部分完成", missing: "数据缺失或不正确", stuck: "没有反应或一直加载", display: "页面显示异常",
  network: "连接中断或超时", access: "登录或权限问题", rate: "平台限制访问频率", space: "存储空间不足",
  incomplete: "返回信息不完整", repeated: "分页重复", invalid: "返回格式不符", config: "配置不可用",
  unavailable: "服务暂时不可用",
} as const;

export type Operation = keyof typeof operations;
export type ReportPlatform = keyof typeof platforms;
export type Symptom = keyof typeof symptoms;

export const archiveErrorCodes = new Set(["too_large", "unsupported_format", "invalid_json", "invalid_zip", "unsafe_zip", "too_complex"]);

// server 端也使用同一名单。看起来像错误码的字符串仍可能是账号、密钥或文件名。
const codes = new Set((
  "unknown timeout unreachable invalid_response invalid_url unsafe_url invalid_code invalid_job invalid_account not_paired invalid_request " +
  "account_changed account_mismatch collector_busy direct_session_missing login_required login_timeout login_failed " +
  "bilibili_unreachable invalid_pairing_code pairing_code_local_only download_start_failed import_busy import_failed settings_save_failed " +
  "account_not_active account_not_found account_switch_failed account_platform_mismatch account_active desktop_login_required " +
  "browser_login_not_running browser_login_required browser_login_timeout local_rate_limit provider_unreachable chat_image_unavailable " +
  "platform_rejected platform_error platform_not_installed platform_pack_failed platform_not_supported records_file_full " +
  "download_file_not_found download_job_limit download_job_not_found download_not_found download_not_ready model_download_failed " +
  "kuaishou_account_mismatch kuaishou_browser_unavailable kuaishou_graphql_error kuaishou_login_timeout kuaishou_records_unavailable " +
  "signer_failed signer_invalid signer_invalid_output signer_output_too_large signer_tampered " +
  "browser_reconnect_required browser_connection_failed browser_context_missing browser_cookie_scope browser_unavailable browser_debugging_required " +
  "browser_debugging_disabled browser_endpoint_invalid browser_page_not_owned browser_unsupported session_expired im_login_required " +
  "rate_limited forbidden page_timeout page_load_failed pagination_missing pagination_stalled record_limit request_failed " +
  "sync_failed read_failed partial content_removed content_unavailable download_failed download_timeout media_download_failed " +
  "save_failed empty_archive zip_empty media_redirect_blocked login_cancelled browser_login_failed audio_unsupported " +
  "media_http_error media_not_found media_incomplete_response invalid_media invalid_media_url media_too_large no_files missing_files " +
  "download_not_complete playback_failed invalid_video invalid_subtitles analysis_failed analysis_busy batch_busy video_analysis_unreachable " +
  "asr_failed asr_http_error asr_invalid_response asr_timeout audio_empty bcut_failed bcut_service_error bcut_timeout bcut_upload_failed " +
  "invalid_model_output vision_unsupported video_unsupported video_too_large video_rejected no_speech no_frames tool_failed " +
  "qwen_failed qwen_incomplete qwen_quota qwen_unavailable qwen_invalid_result qwen_task_invalid qwen_upload_invalid " +
  "bilibili_account_mismatch bilibili_browser_unavailable bilibili_busy bilibili_forbidden bilibili_login_required bilibili_login_timeout " +
  "bilibili_pagination_incomplete bilibili_rate_limited bilibili_timeout bilibili_upstream_failed bilibili_failed " +
  "heybox_busy heybox_captcha heybox_data_broken heybox_login_required heybox_login_timeout heybox_pagination_incomplete " +
  "heybox_rejected heybox_restricted heybox_too_many heybox_unreachable kuaishou_busy kuaishou_login_required kuaishou_failed " +
  "ENOENT EACCES ENOSPC EPERM EIO EADDRINUSE EROFS SQLITE_CANTOPEN ETIMEDOUT ECONNRESET ECONNREFUSED ENOTFOUND ERR_NETWORK_CHANGED"
).split(" "));

export function safeCode(value: unknown): string {
  return typeof value === "string" && (codes.has(value) || archiveErrorCodes.has(value) || /^http_[45]\d\d$/u.test(value)) ? value : "unknown";
}

export interface FeedbackReport {
  version: string;
  os: "Windows" | "macOS" | "Linux" | "Android" | "iOS" | "其他";
  client: "桌面端" | "网页端";
  platform: ReportPlatform;
  operation: Operation;
  stage: keyof typeof stages;
  mode: keyof typeof modes;
  code: string;
  symptom: Symptom;
  occurred: number;
  occurrences: number;
  diagnostics?: Diagnostics;
}

export const frequencies = { first: "第一次", sometimes: "偶尔出现", always: "每次都会" } as const;
export const impacts = { minor: "还能继续使用", partial: "部分功能不可用", blocked: "完全无法使用" } as const;
export type UserFeedback = { note?: string; frequency?: keyof typeof frequencies; impact?: keyof typeof impacts };
export type Step = keyof typeof stages;
export interface TimelineItem { step: Step; agoMs: number }
export type Diagnostics = UserFeedback & { schema: 2; facts: Facts; timeline: TimelineItem[] };
const numbers = {
  elapsedMs: ["任务耗时", 86400000], http: ["HTTP 状态", 599],
  fileKiB: ["文件大小", 1073741824], limitKiB: ["本次大小上限", 1073741824],
  declaredKiB: ["响应声明大小", 1073741824], receivedKiB: ["实际接收", 1073741824],
  zipEntries: ["ZIP 条目数", 65535], parsedFiles: ["已解析文件", 65535], ignoredFiles: ["已忽略文件", 65535],
  mediaRequests: ["媒体请求次数", 1000], actualHeight: ["实际清晰度", 16384],
  completed: ["已完成", 10000000], total: ["任务总量", 10000000], failedCount: ["失败数", 10000000],
  listCount: ["所选列表数", 32], durationSec: ["视频时长", 86400],
} as const;
const choices = {
  format: ["文件格式", { json: "JSON", zip: "ZIP", other: "其他格式" }],
  source: ["文件来源", { backup: "应用备份", unrecognized: "未识别为应用备份" }],
  zipGuard: ["压缩包检查", { encrypted: "加密", multipart: "多卷或 ZIP64", count: "条目过多", size: "条目过大", expanded: "解压后过大", ratio: "压缩比异常", path: "路径不安全", extension: "不支持的格式" }],
  media: ["媒体类型", { video: "视频", image: "图集", audio: "音频" }],
  quality: ["请求清晰度", { auto: "自动", "2160p": "2160p", "1440p": "1440p", "1080p": "1080p", "720p": "720p", "540p": "540p", "480p": "480p", "360p": "360p" }],
  tracks: ["下载方式", { combined: "音画合一", split: "音画分离", audio: "仅音频", video: "仅画面" }],
  trigger: ["超限依据", { declared: "响应声明大小", received: "实际接收量" }],
  login: ["登录方式", { app: "应用内扫码", chrome: "Chrome", edge: "Edge", desktop: "桌面客户端", comet: "Comet", qr: "扫码", cookie: "导入凭据" }],
  credentials: ["登录状态", { ready: "可用", reconnect_required: "需重新登录", exporting: "正在导入" }],
  verification: ["安全验证", { required: "需要验证", pending: "等待验证" }],
  engine: ["转写引擎", { qwen: "千问", bcut: "必剪", local: "本机", cloud: "云端" }],
  runtime: ["模型来源", { api: "模型接口", codex: "Codex", claude: "Claude", workbuddy: "WorkBuddy" }],
  frames: ["画面识别", { on: "启用", off: "关闭" }],
  exception: ["异常类型", { TypeError: "TypeError", RangeError: "RangeError", SyntaxError: "SyntaxError", NotAllowedError: "NotAllowedError", NotFoundError: "NotFoundError", NotReadableError: "NotReadableError" }],
} as const;
export type Facts = Partial<Record<keyof typeof numbers, number> & { [K in keyof typeof choices]: keyof typeof choices[K][1] }>;

export function validFact(key: string, value: unknown): boolean {
  if (member(numbers, key)) return typeof value === "number" && Number.isSafeInteger(value)
    && value >= (key === "http" ? 100 : 0) && value <= numbers[key][1];
  return member(choices, key) && member(choices[key][1], value);
}

export const noteLimit = 200;
// 检出常见凭据、联系方式、路径和技术日志时，先请用户编辑，不静默改写原意。
export function noteProblem(text: string): string {
  if (text.length > noteLimit) return "补充说明最多 200 个字符。";
  const s = text.normalize("NFKC");
  if (/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s) || /[\\/@<>]|(?:https?|file|data|blob):|www\.|\b[\w-]+\.[a-z]{2,}\b|\.(?:json|zip|txt|html?|mp4|mov|avi|png|jpg|jpeg|pdf|log)\b/iu.test(s)
    || /(?:cookie|token|bearer|authorization|sessionid|(?:api|secret|access)[-_ ]?key|密码|授权码|口令|密钥|验证码|身份证|私钥|账号[：:=]|抖音号|微信号|银行卡)/iu.test(s)
    || /\d{6,}|(?:\d[ -]?){9,}|[\w-]{22,}|(?:^|\s)at\s+\w+[.(]/iu.test(s)) {
    return "请删去疑似账号、联系方式、凭据、链接或文件路径，只描述遇到的现象。";
  }
  return "";
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export const MAX_TIMELINE = 100;
export const WINDOW_MS = 300000;

function validDiagnostics(d: unknown) {
  if (!object(d) || d.schema !== 2 || !object(d.facts) || !Array.isArray(d.timeline) || d.timeline.length > MAX_TIMELINE ||
      !Object.keys(d).every(k => ["schema", "facts", "timeline", "note", "frequency", "impact"].includes(k)) ||
      !Object.entries(d.facts).every(([k, v]) => validFact(k, v))) return false;
  if ("note" in d && (typeof d.note !== "string" || !d.note || d.note !== d.note.trim() || noteProblem(d.note))) return false;
  if ("frequency" in d && !member(frequencies, d.frequency)) return false;
  if ("impact" in d && !member(impacts, d.impact)) return false;
  let previous = WINDOW_MS;
  for (const event of d.timeline) {
    if (!object(event) || Object.keys(event).length !== 2 || !member(stages, event.step) ||
        typeof event.agoMs !== "number" || !Number.isInteger(event.agoMs) || event.agoMs < 0 || event.agoMs > previous) return false;
    previous = event.agoMs;
  }
  return true;
}

export const validVersion = (s: unknown): s is string => typeof s === "string" && /^(?:\d{1,3}\.\d{1,3}\.\d{1,4}|unknown)$/u.test(s);
export { validTicket } from "../../desktop/feedbackEndpoint.mjs";
export const validKey = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{32}$/u.test(s);
export const member = <T extends object>(list: T, value: unknown): value is Extract<keyof T, string> =>
  typeof value === "string" && Object.hasOwn(list, value);

export function validReport(input: unknown): input is FeedbackReport {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const r = input as FeedbackReport;
  const extended = Object.hasOwn(r, "diagnostics");
  return Object.keys(r).length === (extended ? 12 : 11) && (!extended || validDiagnostics(r.diagnostics)) && validVersion(r.version)
    && ["Windows", "macOS", "Linux", "Android", "iOS", "其他"].includes(r.os)
    && ["桌面端", "网页端"].includes(r.client) && member(platforms, r.platform)
    && member(operations, r.operation) && member(stages, r.stage) && member(modes, r.mode)
    && r.code === safeCode(r.code) && member(symptoms, r.symptom)
    && Number.isSafeInteger(r.occurred) && r.occurred >= 1577836800000 && r.occurred < 4102444800000
    && Number.isInteger(r.occurrences) && r.occurrences >= 1 && r.occurrences <= 999;
}

export function reportStage(r: FeedbackReport): string {
  if (r.operation === "download" && r.stage === "task" && r.code === "media_too_large") return "媒体大小限制";
  return r.operation === "import" && r.stage === "archive" ? "解析档案" : stages[r.stage];
}

export function factRows(r: FeedbackReport): [string, string][] {
  const rows: [string, string][] = [];
  for (const [k, value] of Object.entries(r.diagnostics?.facts ?? {})) {
    if (!validFact(k, value)) continue;
    if (member(choices, k)) {
      const [label, values] = choices[k];
      rows.push([label, (values as Record<string, string>)[String(value)]!]);
    } else if (member(numbers, k) && typeof value === "number") {
      const text = k.endsWith("KiB") ? (value >= 1024 ? Number((value / 1024).toFixed(2)) + " MiB" : value + " KiB")
        : k === "elapsedMs" ? value + " 毫秒" : k === "actualHeight" ? value + "p" : k === "durationSec" ? value + " 秒" : String(value);
      rows.push([numbers[k][0], text]);
    }
  }
  return rows;
}

export function timelineRows(r: FeedbackReport): [string, string][] {
  return (r.diagnostics?.timeline ?? []).map(({ step, agoMs }) =>
    [agoMs ? "前 " + (agoMs < 1000 ? agoMs + " 毫秒" : Number((agoMs / 1000).toFixed(2)) + " 秒") : "故障时", stages[step]]);
}

export function reportRows(r: FeedbackReport): [string, string][] {
  return [
    ["发生时间", new Date(r.occurred).toLocaleString("zh-CN")],
    ["应用环境", [r.version, r.os, r.client].join(" · ")],
    ["功能", platforms[r.platform] + " · " + operations[r.operation]],
    ["阶段", reportStage(r) + " · " + modes[r.mode]],
    ["现象", symptoms[r.symptom]], ["错误码", r.code], ["近 5 分钟同类失败", String(r.occurrences) + " 次"],
    ...factRows(r),
  ];
}
