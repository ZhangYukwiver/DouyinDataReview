import { expect, it, vi } from "vitest";
import type { VideoAnalysisJob } from "../../services/videoAnalysis";
import { bcutFallbackKey, jobForOptions } from "./VideoAnalysisPanel";

vi.mock("react-native", () => ({ Modal: () => null, Platform: { OS: "web" } }));
vi.mock("lucide-react-native", () => ({ Clipboard: () => null, Download: () => null, Square: () => null, X: () => null }));
vi.mock("./AiRuntimeField", () => ({ RUNTIME_LABELS: {} }));
vi.mock("./CollectionSummaryReader", () => ({ CollectionSummaryReader: () => null }));
vi.mock("./markdownView", () => ({ Markdown: () => null }));

const running: VideoAnalysisJob = {
  id: "job-1", kind: "notes", withFrames: true, status: "running", stage: "vision",
  engine: "qwen", resultKey: "notes-qwen-frames", message: "正在识别画面",
};

it("keeps the selected history version on repeated vision notes and follows one real ASR fallback", () => {
  const visionNote = { ...running, note: "本次改为每批 3 张。" };
  const bcut = { ...visionNote, engine: "bcut" as const, resultKey: "notes-bcut-frames" };
  expect(bcutFallbackKey(running, visionNote)).toBeUndefined();
  expect(bcutFallbackKey(visionNote, bcut)).toBe(bcut.resultKey);
  expect(bcutFallbackKey(bcut, { ...bcut, message: "解析完成" })).toBeUndefined();
  expect(bcutFallbackKey(running, { ...bcut, id: "job-2" })).toBeUndefined();
  expect(bcutFallbackKey(running, { ...bcut, resultKey: running.resultKey })).toBeUndefined();
});

it("shows the frame fallback note only for the matching kind, engine and frame option", () => {
  const job = { ...running, note: "本次改为每批 1 张。" };
  expect(jobForOptions(job, "notes", "qwen", true)?.note).toBe(job.note);
  expect(jobForOptions(job, "notes", "qwen", false)).toBeNull();
  expect(jobForOptions(job, "notes", "bcut", true)).toBeNull();
  expect(jobForOptions(job, "script", "qwen", true)).toBeNull();
});
