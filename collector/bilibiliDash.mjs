import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { BilibiliError, fetchBilibiliMediaStream, isBilibiliMediaUrl } from "./bilibiliProtocol.mjs";
import { muxVideoTracks } from "./videoAnalysisMedia.mjs";

export const BILIBILI_DASH_MAX_BYTES = 2 * 1024 * 1024 * 1024;

function chooseSorted(rows, codec) {
  return (Array.isArray(rows) ? rows : [])
    .filter(track => codec.test(track?.codecs || "") && isBilibiliMediaUrl(track?.baseUrl || track?.base_url))
    .sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
}

function bestAudioTrack(dash) {
  return chooseSorted(dash?.audio, /^mp4a/i)[0] || chooseSorted(dash?.audio, /./)[0] || null;
}

export function dashTrackCandidates(dash, { maxBytes = BILIBILI_DASH_MAX_BYTES } = {}) {
  const audio = bestAudioTrack(dash);
  const audioUrl = audio?.baseUrl || audio?.base_url;
  const avc = chooseSorted(dash?.video, /^avc1/i);
  const other = chooseSorted(dash?.video, /./).filter(track => !/^avc1/i.test(track?.codecs || ""));
  const videos = [...avc, ...other];
  const duration = Number(dash?.duration);
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 0;
  if (Number.isFinite(duration) && duration > 0 && limit > 0) {
    const audioBw = Number(audio?.bandwidth) || 0;
    const within = [];
    const over = [];
    for (const track of videos) {
      const bw = Number(track?.bandwidth) || 0;
      const estimated = bw > 0 ? ((bw + audioBw) / 8) * duration : 0;
      if (estimated > limit) over.push(track);
      else within.push(track);
    }
    over.sort((a, b) => (a.bandwidth || 0) - (b.bandwidth || 0));
    return [...within, ...over].map(track => ({ video: track.baseUrl || track.base_url, audio: audioUrl }));
  }
  return videos.map(track => ({ video: track.baseUrl || track.base_url, audio: audioUrl }));
}

export function dashTracks(dash, options) {
  const candidates = dashTrackCandidates(dash, options);
  if (candidates.length) return candidates[0];
  const audio = bestAudioTrack(dash);
  return { video: undefined, audio: audio?.baseUrl || audio?.base_url };
}

// Only fetch tracks returned for this account and CID. FFmpeg sees local files.
export async function cacheDashVideo(dash, bvid, signal, { maxBytes = BILIBILI_DASH_MAX_BYTES } = {}) {
  const candidates = dashTrackCandidates(dash, { maxBytes });
  if (!candidates.length) throw new BilibiliError("playback_unavailable", "B 站暂未提供可播放的画面。", 502);
  const dir = await mkdtemp(path.join(os.tmpdir(), "dy-bilibili-mp4-"));
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : BILIBILI_DASH_MAX_BYTES;
  const clear = () => rm(dir, { recursive: true, force: true }).catch(() => {});
  let lastError;
  try {
    for (const tracks of candidates) {
      let bytes = 0;
      const videoFile = path.join(dir, "video.m4s");
      const audioFile = path.join(dir, "audio.m4s");
      const playFile = path.join(dir, "play.mp4");
      const load = async (url, file) => {
        const body = await fetchBilibiliMediaStream({ url, bvid, signal });
        const contentLength = Number(body.headers.get("content-length") ?? 0);
        if (contentLength > 0 && bytes + contentLength > limit) {
          await body.body?.cancel().catch(() => undefined);
          throw new BilibiliError("video_too_large", "这条 B 站视频超过本机合流上限，可打开原作品播放。", 413);
        }
        await pipeline(Readable.fromWeb(body.body), new Transform({ transform(chunk, _, done) {
          bytes += chunk.length;
          done(bytes > limit ? new BilibiliError("video_too_large", "这条 B 站视频超过本机合流上限，可打开原作品播放。", 413) : null, chunk);
        } }), createWriteStream(file, { mode: 0o600 }), { signal });
        return file;
      };
      try {
        const video = await load(tracks.video, videoFile);
        const audio = tracks.audio ? await load(tracks.audio, audioFile) : null;
        await muxVideoTracks(video, audio, playFile, signal);
        await rm(video, { force: true });
        if (audio) await rm(audio, { force: true });
        return { file: playFile, clear };
      } catch (error) {
        await Promise.all([videoFile, audioFile, playFile].map(file => rm(file, { force: true }).catch(() => {})));
        if (error?.code === "video_too_large" && !signal?.aborted) {
          lastError = error;
          continue;
        }
        throw error;
      }
    }
    throw lastError;
  } catch (error) { await clear(); throw error; }
}
