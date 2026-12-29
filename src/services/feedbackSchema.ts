// 客户端、收件服务和查询页共用。新增字段必须同时改变预览和服务端校验。
// 仅接受枚举值和受限数字，不序列化异常对象、用户输入、原始日志、URL 或堆栈。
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
  return typeof value === "string" && (codes.has(value) || /^http_[45]\d\d$/u.test(value)) ? value : "unknown";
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
}

export const validVersion = (s: unknown): s is string => typeof s === "string" && /^(?:\d{1,3}\.\d{1,3}\.\d{1,4}|unknown)$/u.test(s);
export { validTicket } from "../../desktop/feedbackEndpoint.mjs";
export const validKey = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{32}$/u.test(s);
export const member = <T extends object>(list: T, value: unknown): value is Extract<keyof T, string> =>
  typeof value === "string" && Object.hasOwn(list, value);

export function validReport(input: unknown): input is FeedbackReport {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const r = input as FeedbackReport;
  return Object.keys(r).length === 11 && validVersion(r.version)
    && ["Windows", "macOS", "Linux", "Android", "iOS", "其他"].includes(r.os)
    && ["桌面端", "网页端"].includes(r.client) && member(platforms, r.platform)
    && member(operations, r.operation) && member(stages, r.stage) && member(modes, r.mode)
    && r.code === safeCode(r.code) && member(symptoms, r.symptom)
    && Number.isSafeInteger(r.occurred) && r.occurred >= 1577836800000 && r.occurred < 4102444800000
    && Number.isInteger(r.occurrences) && r.occurrences >= 1 && r.occurrences <= 999;
}

export function reportRows(r: FeedbackReport): [string, string][] {
  return [
    ["发生时间", new Date(r.occurred).toLocaleString("zh-CN")],
    ["应用环境", [r.version, r.os, r.client].join(" · ")],
    ["功能", platforms[r.platform] + " · " + operations[r.operation]],
    ["阶段", stages[r.stage] + " · " + modes[r.mode]],
    ["现象", symptoms[r.symptom]], ["错误码", r.code], ["近 5 分钟同类失败", String(r.occurrences) + " 次"],
  ];
}
