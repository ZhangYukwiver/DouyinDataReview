import type { FeedbackReport } from "./feedbackSchema";

// 这些文案描述可验证的触发条件。排查建议不作为诊断事实。
const reasons: Record<string, [string, string]> = {
  invalid_json: ["JSON 记录无法解析", "核对文件是否完整，区分 JSON 语法问题和备份字段缺失。"],
  invalid_zip: ["ZIP 目录或内容无法读取", "检查压缩包是否完整、是否包含可读的记录文件。"],
  zip_empty: ["压缩包中没有可读记录", "分卷导出时，核对是否选择了含记录 JSON 的分卷。"],
  unsafe_zip: ["压缩包触发安全限制", "查看压缩包检查项，核对格式、加密方式和解压后大小。"],
  unsupported_format: ["不支持的文件格式", "确认选择的是记录 JSON 或 ZIP，HTML 报告不能作为备份导入。"],
  too_complex: ["文件结构过于复杂", "核对记录数量和嵌套层数，尝试按类别分批导出。"],
  too_large: ["导入文件超过大小上限", "核对本次触发的大小限制和档案类型，尝试分批导出。"],
  empty_archive: ["没有识别到可导入的记录", "核对文件类型、解析文件数和跳过的文件数。"],
  read_failed: ["本机文件读取失败", "检查文件是否已完整下载到本机，以及应用是否有读取权限。"],
  media_too_large: ["媒体文件超过大小上限", "核对本次上限、声明大小和实际接收量。视频可尝试较低清晰度。"],
  media_incomplete_response: ["媒体只返回了部分内容", "核对响应状态和实际接收量，检查媒体来源能否完整返回文件。"],
  media_http_error: ["媒体请求被拒绝或失败", "查看 HTTP 状态，检查下载地址是否失效。"],
  save_failed: ["无法写入下载目录", "检查保存位置是否可用、可写，以及剩余磁盘空间。"],
  invalid_pairing_code: ["采集器配对码无效", "重新获取本机配对码，并确认连接的是当前采集器。"],
  account_mismatch: ["当前账号与登录账号不一致", "确认切换账号后是否重新扫码。"],
  login_required: ["需要重新登录", "检查登录状态和安全验证步骤，重新登录后再试。"],
  browser_login_timeout: ["扫码登录超时", "重新获取二维码，并检查是否需要在应用内完成安全验证。"],
  vision_unsupported: ["当前模型不支持画面识别", "检查模型能力，或仅根据口播内容生成笔记。"],
  invalid_model_output: ["模型返回的内容无法解析", "核对所选输出类型和模型的结构化输出能力。"],
  qwen_quota: ["转写服务额度不足", "检查转写服务额度和本机转写选项。"],
  no_speech: ["没有识别到语音", "确认原片有可辨认的语音，并核对转写引擎。"],
  tool_failed: ["本地媒体工具执行失败", "检查媒体工具、源文件格式和剩余磁盘空间。"],
  ENOSPC: ["存储空间不足", "检查临时目录与保存目录的可用空间。"],
  EACCES: ["文件访问被拒绝", "检查文件所在目录的读写权限。"],
  ENOENT: ["文件或目录不存在", "检查文件是否被移动，或外接磁盘是否断开。"],
};
const categories: Partial<Record<FeedbackReport["symptom"], [string, string]>> = {
  network: ["连接中断或超时", "结合耗时、失败阶段和重试记录，检查服务是否可达。"],
  unavailable: ["服务暂时不可用", "检查 HTTP 状态和对应服务的运行情况。"],
  access: ["登录或权限异常", "检查登录状态、操作权限和安全验证步骤。"],
  rate: ["触发访问频率限制", "检查请求间隔和退避策略，避免连续重试。"],
  space: reasons.ENOSPC, repeated: ["分页数据重复", "检查翻页进度是否停滞。"],
  incomplete: ["返回信息不完整", "检查异常发生在哪个列表，是否还有下一页。"],
  invalid: ["数据格式不符", "对照版本和操作阶段检查数据格式。"],
  config: ["配置不可用", "核对本机配置以及相关服务是否可用。"],
  partial: ["部分任务未完成", "对照完成数与失败数，优先复查未完成的步骤。"],
};

export function diagnose(r: FeedbackReport) {
  if (r.code === "unsafe_zip" && r.diagnostics?.facts.zipGuard === "encrypted") {
    return { reason: "不支持加密 ZIP", suggestion: "请在本机解密压缩包后再导入，无需提供压缩包或密码。" };
  }
  const fallback = r.operation === "import"
    ? "核对文件格式、大小和读取阶段。旧版可能没有保留具体解析错误。"
    : "核对出错前的步骤、应用版本和用户补充说明。";
  const [reason, suggestion] = reasons[r.code] ?? categories[r.symptom] ?? [
    r.code === "unknown" ? "具体原因未识别" : "操作未完成", fallback,
  ];
  return { reason, suggestion };
}
