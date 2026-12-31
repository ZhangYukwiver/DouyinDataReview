import { isReportImageUrl, readReportImage, REPORT_IMAGE_PATH } from "../../collector/chatReportImage.mjs";
import { compressImage } from "./compressImage";

/** Counts distinct nonempty sources selected for embedding; empty references render as placeholders. */
export interface ReportMediaProgress { total: number; completed: number; embedded: number; missing: number }
type Source = { id: string; max: number };

export class ReportMedia {
  private sources = new Map<string, Source>();
  constructor(private enabled: boolean) {}

  ref(url: string | null | undefined, max = 600): string | null {
    if (!this.enabled || !url?.trim()) return null;
    const key = url.trim();
    const source = this.sources.get(key);
    if (source) {
      source.max = Math.max(source.max, max);
      return source.id;
    }
    const id = "asset-" + (this.sources.size + 1);
    this.sources.set(key, { id, max });
    return id;
  }

  async embed(onProgress?: (progress: ReportMediaProgress) => void) {
    const assets: Record<string, string> = {};
    const progress = { total: this.sources.size, completed: 0, embedded: 0, missing: 0 };
    const queue = this.sources.entries();
    const worker = async () => {
      for (const [url, { id, max }] of queue) {
        try {
          assets[id] = await compressImage(await readImage(url), max);
          progress.embedded++;
        } catch { progress.missing++; }
        progress.completed++;
        onProgress?.({ ...progress });
      }
    };
    onProgress?.({ ...progress });
    await Promise.all(Array.from({ length: Math.min(4, progress.total) }, worker));
    return { assets, media: progress };
  }
}

async function readImage(url: string): Promise<Blob> {
  const data = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,([A-Za-z0-9+/=]+)$/iu.exec(url);
  if (data) return new Blob([Uint8Array.from(atob(data[2]!), ch => ch.charCodeAt(0))], { type: data[1] });
  if (!isReportImageUrl(url)) throw new Error("图片来源无效");
  if (typeof location !== "undefined" && ["127.0.0.1", "localhost"].includes(location.hostname)) {
    // The desktop/source static server can read CDN bytes even when browser CORS disallows it.
    const result = await fetch(REPORT_IMAGE_PATH, { headers: { "X-Chat-Report-Image": url, Accept: "image/*" },
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(10000) });
    if (result.ok && result.headers.get("content-type")?.startsWith("image/")) return result.blob();
    if (result.status !== 404 && !result.ok) throw new Error("图片暂不可用");
  }
  return readReportImage(url);
}
