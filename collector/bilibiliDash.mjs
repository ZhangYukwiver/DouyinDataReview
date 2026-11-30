import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { BilibiliError, fetchBilibiliMediaStream, isBilibiliMediaUrl } from "./bilibiliProtocol.mjs";
import { muxVideoTracks } from "./videoAnalysisMedia.mjs";

export function dashTracks(dash) {
  const choose = (rows, codec) => (Array.isArray(rows) ? rows : [])
    .filter(track => codec.test(track.codecs || "") && isBilibiliMediaUrl(track.baseUrl || track.base_url))
    .sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
  const video = choose(dash?.video, /^avc1/i) || choose(dash?.video, /./);
  const audio = choose(dash?.audio, /^mp4a/i) || choose(dash?.audio, /./);
  return { video: video?.baseUrl || video?.base_url, audio: audio?.baseUrl || audio?.base_url };
}

// Only fetch tracks returned for this account and CID. FFmpeg sees local files.
export async function cacheDashVideo(dash, bvid, signal) {
  const tracks = dashTracks(dash);
  if (!tracks.video) throw new BilibiliError("playback_unavailable", "B 站暂未提供可播放的画面。", 502);
  const dir = await mkdtemp(path.join(os.tmpdir(), "dy-bilibili-mp4-"));
  const limit = 512 * 1024 * 1024;
  let bytes = 0;
  const clear = () => rm(dir, { recursive: true, force: true }).catch(() => {});
  const load = async (url, name) => {
    const file = path.join(dir, name);
    const body = await fetchBilibiliMediaStream({ url, bvid, signal });
    await pipeline(Readable.fromWeb(body.body), new Transform({ transform(chunk, _, done) {
      bytes += chunk.length;
      done(bytes > limit ? new BilibiliError("video_too_large", "这条 B 站视频超过本机合流上限，可打开原作品播放。", 413) : null, chunk);
    } }), createWriteStream(file, { mode: 0o600 }), { signal });
    return file;
  };
  try {
    const video = await load(tracks.video, "video.m4s");
    const audio = tracks.audio ? await load(tracks.audio, "audio.m4s") : null;
    const file = path.join(dir, "play.mp4");
    await muxVideoTracks(video, audio, file, signal);
    await rm(video);
    if (audio) await rm(audio);
    return { file, clear };
  } catch (error) { await clear(); throw error; }
}
