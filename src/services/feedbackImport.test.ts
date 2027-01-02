import { describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { importPersonalArchive } from "./importPersonalArchive";
import { makeReport } from "./feedback";
import { FeedbackTrace } from "./feedbackTrace";
import { MAX_ARCHIVE_BYTES } from "../domain/personalArchiveParser";
import { validReport } from "./feedbackSchema";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

async function failImport(bytes: Uint8Array, size = bytes.byteLength) {
  const trace = new FeedbackTrace("select_file");
  const name = "模拟用户的私人文件.zip";
  const file = new File([Uint8Array.from(bytes)], name);
  // 浏览器优先读取 File.size，让它和文件选择器的模拟值一致，避免分配数百 MB。
  if (size !== bytes.byteLength) Object.defineProperty(file, "size", { value: size });
  try {
    await importPersonalArchive({ file, size, name, lastModified: file.lastModified, uri: "file:///private/fixture.zip" }, trace);
  } catch (cause) {
    const report = makeReport({ operation: "import", stage: trace.stage, trace, cause }, "1.59.0", Date.now());
    expect(validReport(report)).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/模拟用户|fixture|\\.zip|\\.json|PRIVATE/);
    return report;
  }
  throw new Error("测试档案意外通过");
}

describe("导入故障的实际诊断", () => {
  it("按内容识别 JSON，去掉包含文件名的解析错误原文", async () => {
    const report = await failImport(strToU8('{"PRIVATE":'));
    expect(report).toMatchObject({ stage: "parse_json", code: "invalid_json", diagnostics: { facts: { format: "json" } } });
    expect(report.diagnostics!.timeline.map(i => i.step)).toEqual(["select_file", "read_file", "detect", "parse_json", "failed"]);
  });
  it("损坏 ZIP 和加密 ZIP 的提示可以区分，不带条目名称", async () => {
    const broken = await failImport(new Uint8Array([80, 75, 3, 4]));
    expect(broken).toMatchObject({ code: "invalid_zip", stage: "zip_check" });
    const bytes = zipSync({ "PRIVATE.json": strToU8("{}") });
    const directory = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const offset = directory.getUint32(bytes.length - 6, true);
    directory.setUint16(offset + 8, 1, true);
    const encrypted = await failImport(bytes);
    expect(encrypted).toMatchObject({ code: "unsafe_zip", diagnostics: { facts: { format: "zip", zipGuard: "encrypted", zipEntries: 1 } } });
  });
  it("大小被限制时保留触发的具体上限", async () => {
    const result = await failImport(new Uint8Array(), MAX_ARCHIVE_BYTES * 8 + 1);
    expect(result).toMatchObject({ stage: "file_size", code: "too_large", diagnostics: { facts: { limitKiB: MAX_ARCHIVE_BYTES * 8 / 1024 } } });
  });
  it("仅含媒体的分包应提示缺少记录，不误报为 ZIP 损坏", async () => {
    const result = await failImport(zipSync({ "PRIVATE.png": strToU8("png") }));
    expect(result).toMatchObject({ stage: "validate", code: "zip_empty", diagnostics: { facts: { format: "zip", parsedFiles: 0, ignoredFiles: 1 } } });
  });
});
