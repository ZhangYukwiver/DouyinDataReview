import type { DocumentPickerAsset } from "expo-document-picker";
import { strFromU8 } from "fflate";
import { Platform } from "react-native";

import { detectPersonalArchiveFormat } from "../domain/fileFormat";
import {
  MAX_ARCHIVE_BYTES,
  parsePersonalArchiveBytes,
  PersonalArchiveError,
  readZippedRecord,
} from "../domain/personalArchiveParser";
import type { PersonalArchiveData } from "../domain/personalRecords";
import { LocalCollectorError, parseExportedSnapshot } from "./localCollector";
import { kibibytes, type FeedbackTrace } from "./feedbackTrace";

async function readWebFile(asset: DocumentPickerAsset): Promise<Uint8Array> {
  if (!asset.file) {
    throw new PersonalArchiveError("unsupported_format", "浏览器没有提供可读取的文件。");
  }

  return new Uint8Array(await asset.file.arrayBuffer());
}

async function readNativeFile(asset: DocumentPickerAsset): Promise<Uint8Array> {
  const { File } = await import("expo-file-system");
  return new File(asset.uri).bytes();
}

async function releaseTemporaryFile(asset: DocumentPickerAsset): Promise<void> {
  if (Platform.OS === "web") {
    if (asset.uri.startsWith("blob:")) URL.revokeObjectURL(asset.uri);
    return;
  }

  try {
    const { File } = await import("expo-file-system");
    new File(asset.uri).delete();
  } catch {
    // The picker cache may already have released the temporary copy.
  }
}

// 本应用自己的导出文件记录一多就几十上百 MB；官方档案在 parsePersonalArchiveBytes 里仍按 32 MB 拦
const MAX_EXPORT_FILE_BYTES = 8 * MAX_ARCHIVE_BYTES;

export async function importPersonalArchive(asset: DocumentPickerAsset, trace?: FeedbackTrace): Promise<PersonalArchiveData> {
  trace?.set({ fileKiB: kibibytes(asset.size ?? asset.file?.size) });
  try {
    const file = Platform.OS === "web" ? asset.file : undefined;
    trace?.mark("read_file");
    if (file && detectPersonalArchiveFormat(new Uint8Array(await file.slice(0, 4).arrayBuffer())) === "zip") {
      trace?.set({ format: "zip" }).mark("detect");
      trace?.mark("zip_check");
      const record = await readZippedRecord(file, MAX_EXPORT_FILE_BYTES, count => trace?.set({ zipEntries: count }));
      if (record) trace?.mark("parse_json");
      const backup = record && parseExportedFile(record.bytes);
      if (backup && record) {
        trace?.set({ source: "backup", parsedFiles: backup.parsedFileCount, ignoredFiles: record.ignoredFileCount }).mark("validate");
        return { ...backup, format: "zip", ignoredFileCount: record.ignoredFileCount };
      }
      trace?.set({ source: "unrecognized" });
      if (file.size > MAX_ARCHIVE_BYTES) {
        trace?.set({ limitKiB: kibibytes(MAX_ARCHIVE_BYTES) }).mark("file_size");
        throw new PersonalArchiveError("too_large", "此 ZIP 超过 32 MB 且未识别到应用备份。请先解压，再选择记录 JSON。分批导出的记录在最后一个 ZIP 中。");
      }
    }
    if ((file?.size ?? asset.size ?? 0) > MAX_EXPORT_FILE_BYTES) {
      trace?.set({ limitKiB: kibibytes(MAX_EXPORT_FILE_BYTES) }).mark("file_size");
      throw new PersonalArchiveError("too_large", "文件超过 256 MB。可以导出时只勾一部分类别，分几次导出再分别导入。");
    }
    const bytes = Platform.OS === "web" ? await readWebFile(asset) : await readNativeFile(asset);
    trace?.mark("detect");
    const format = detectPersonalArchiveFormat(bytes);
    trace?.set({ format: format === "unknown" ? "other" : format, fileKiB: kibibytes(bytes.byteLength) });
    if (format === "json") trace?.mark("parse_json");
    const backup = parseExportedFile(bytes);
    trace?.set({ source: backup ? "backup" : "unrecognized" });
    const data = backup ?? parsePersonalArchiveBytes(bytes, asset.name, (step, count) => {
      trace?.mark(step);
      if (step === "file_size") trace?.set({ limitKiB: kibibytes(MAX_ARCHIVE_BYTES) });
      if (count !== undefined) trace?.set({ zipEntries: count });
    });
    trace?.set({ parsedFiles: data.parsedFileCount, ignoredFiles: data.ignoredFileCount }).mark("validate");
    if (data.format === "zip" && !data.parsedFileCount) {
      throw new PersonalArchiveError("zip_empty", "压缩包里没有可读的 JSON 记录。分批导出时请选择最后一个 ZIP，也可以解压后选择其中的记录 JSON。");
    }
    return data;
  } catch (error) {
    if (error instanceof PersonalArchiveError) {
      if (error.code === "too_large" && trace?.stage === "zip_check") {
        trace.set({ limitKiB: kibibytes(MAX_EXPORT_FILE_BYTES) }).mark("file_size");
      }
      if (error.zipGuard) trace?.set({ zipGuard: error.zipGuard });
      throw error;
    }
    if (error instanceof LocalCollectorError && error.code === "invalid_response") {
      throw new PersonalArchiveError("invalid_json", "文件缺少备份所需的记录。请选择「导出数据」生成的 JSON 或 ZIP。");
    }
    throw new PersonalArchiveError("read_failed", "无法读取文件。请确认文件已完整下载到本机，且应用有权读取，再重新选择。");
  } finally {
    await releaseTemporaryFile(asset);
  }
}

// 本应用导出的文件原样读回：重复观看不合并，聊天也一起带上；其他文件交给官方档案解析器
export function parseExportedFile(bytes: Uint8Array): PersonalArchiveData | null {
  if (detectPersonalArchiveFormat(bytes) !== "json") return null;
  let value: unknown;
  try {
    value = JSON.parse(strFromU8(bytes).replace(/^\uFEFF/u, ""));
  } catch {
    return null;
  }
  const snapshot = parseExportedSnapshot(value);
  if (!snapshot) return null;
  const { records, chatMessages, chatConversations, warnings, updatedAt } = snapshot;
  const fromCollector = (value as { source?: unknown }).source === "collector";
  return { format: "json", records, chatMessages, chatConversations, warnings, updatedAt, fromCollector, parsedFileCount: 1, ignoredFileCount: 0 };
}

export function describePersonalArchiveError(error: unknown): string {
  if (error instanceof PersonalArchiveError) return error.message;
  return "文件读取失败，请选择抖音个人信息文件或本应用导出的备份。";
}
