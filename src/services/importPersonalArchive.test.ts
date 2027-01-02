import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { createEmptyPersonalRecords } from "../domain/personalRecords";
import { zipVideoFiles } from "./batchVideoDownload";
import { buildDataExport } from "./exportData";
import { importPersonalArchive } from "./importPersonalArchive";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

const watch = { id: "watch1", title: "看过两次", videoId: "7000000000000000001", author: null, occurredAt: null, url: null };
const backup = buildDataExport({
  schemaVersion: 2, updatedAt: null, warnings: [],
  records: { ...createEmptyPersonalRecords(), watch_history: [watch, { ...watch, id: "watch2" }] },
  chatConversations: [],
  chatMessages: [{ id: "123", conversationId: "friend", conversationName: "好友", senderName: null, senderId: "1",
    sentAt: null, type: "image", mediaUrl: null, text: "[图片]", share: null, callDurationSeconds: null }],
}, { watch_history: true, chat: true });
const json = JSON.stringify(backup);
const record = { fileName: "抖音数据_2027-01-01_10-00-00.json", blob: new Blob([json]) };

function read(file: File) {
  return importPersonalArchive({ file, size: file.size, lastModified: file.lastModified, name: file.name, uri: "blob:fixture" });
}

describe("本机备份导入", () => {
  it("识别带 UTF-8 BOM 和前导空白的备份，不丢聊天、不合并重复观看", async () => {
    const data = await read(new File(["\uFEFF \r\n", json], "backup.json"));
    expect(data.fromCollector).toBe(true);
    expect(data.chatMessages?.[0]?.text).toBe("[图片]");
    expect(data.records.watch_history.map(item => item.id)).toEqual(["watch1", "watch2"]);
  });

  it("读回应用自己生成的媒体 ZIP，保持每一条记录", async () => {
    const zip = await zipVideoFiles([{ fileName: "原图_00001.png", blob: new Blob(["png"]) }, record]);
    const data = await read(new File([zip], "备份.zip"));
    expect(data).toMatchObject({ format: "zip", fromCollector: true, parsedFileCount: 1, ignoredFileCount: 1 });
    expect(data.chatMessages?.map(item => item.id)).toEqual(["123"]);
    expect(data.records.watch_history).toHaveLength(2);
  });

  it("带大媒体的备份只读目录和记录文件，不将整个 ZIP 加载到内存", async () => {
    const zip = await zipVideoFiles([{ fileName: "视频_00001.mp4", blob: new Blob([new Uint8Array(33 * 1024 * 1024)]) }, record]);
    const file = new File([zip], "抖音数据.zip");
    const whole = vi.spyOn(file, "arrayBuffer");
    const data = await read(file);
    expect(whole).not.toHaveBeenCalled();
    expect(data.chatMessages).toHaveLength(1);
    expect(data.fromCollector).toBe(true);
  });

  it("压缩过的记录仍能读回，普通官方包继续走原有的解析器", async () => {
    const compressed = zipSync({ "备份.json": strToU8(json) });
    expect((await read(new File([new Uint8Array(compressed)], "备份.zip"))).chatMessages).toHaveLength(1);
    const official = zipSync({ "观看历史.json": strToU8('[{"标题":"一条记录"}]') });
    const data = await read(new File([new Uint8Array(official)], "官方.zip"));
    expect(data.fromCollector).toBeUndefined();
    expect(data.records.watch_history[0]?.title).toBe("一条记录");
  });

  it("有备份 JSON 也不接受路径越界的 ZIP", async () => {
    const unsafe = zipSync({ "../其他.txt": strToU8("x"), [record.fileName]: strToU8(json) }, { level: 0 });
    await expect(read(new File([new Uint8Array(unsafe)], "备份.zip"))).rejects.toMatchObject({ code: "unsafe_zip" });
  });

  it("包内记录发生损坏，即使内容仍是合法 JSON 也不能作为备份导入", async () => {
    const zip = new Uint8Array(zipSync({ [record.fileName]: strToU8(json) }, { level: 0 }));
    const index = Buffer.from(zip).indexOf("watch1");
    expect(index).toBeGreaterThan(0);
    zip[index + 5] = "9".charCodeAt(0);
    await expect(read(new File([zip], "损坏.zip"))).rejects.toMatchObject({ code: "invalid_zip" });
  });

  it("普通 ZIP 保留 250 个条目的限制，媒体分包提示选择含记录的最后一包", async () => {
    const files = Object.fromEntries(Array.from({ length: 251 }, (_, i) => [`${i}.png`, strToU8("png")]));
    const crowded = zipSync({ ...files, "记录.json": strToU8('{"观看历史":["作品"]}') }, { level: 0 });
    await expect(read(new File([new Uint8Array(crowded)], "官方.zip"))).rejects.toMatchObject({ code: "unsafe_zip" });
    const mediaOnly = await zipVideoFiles([{ fileName: "原图_00001.png", blob: new Blob(["png"]) }]);
    await expect(read(new File([mediaOnly], "数据_1.zip"))).rejects.toThrow("最后一个 ZIP");
  });

  it("损坏、格式不符和文件读取失败能分开诊断，失败也释放临时地址", async () => {
    const release = vi.spyOn(URL, "revokeObjectURL");
    try {
      await expect(read(new File(["{broken"], "备份.json"))).rejects.toMatchObject({ code: "invalid_json" });
      await expect(read(new File(["PK\u0003\u0004"], "备份.zip"))).rejects.toMatchObject({ code: "invalid_zip" });
      await expect(read(new File(["<html>"], "报告.html"))).rejects.toMatchObject({ code: "unsupported_format" });
      const file = new File([json], "备份.json");
      vi.spyOn(file, "arrayBuffer").mockRejectedValue(new Error("文件不可读"));
      await expect(read(file)).rejects.toMatchObject({ code: "read_failed" });
      expect(release).toHaveBeenCalledTimes(4);
    } finally { release.mockRestore(); }
  });
});
