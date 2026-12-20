// 只接收带时间码的 SRT / WebVTT，保留原片时间。字幕是纯文本，不渲染样式或 HTML。
const cue = /^(?:(\d+):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/u;
function plainText(value) {
  let result = "", insideTag = false;
  for (const character of value) {
    if (character === "<") insideTag = true;
    else if (character === ">") insideTag = false;
    else if (!insideTag) result += character;
  }
  return result.replace(/&(?:lt|gt|amp);/gu, entity => ({ "&lt;": "<", "&gt;": ">", "&amp;": "&" })[entity] ?? entity);
}
function milliseconds(value) {
  const parts = cue.exec(value);
  if (!parts) return NaN;
  return Number(parts[1] || 0) * 3600000 + Number(parts[2]) * 60000 + Number(parts[3]) * 1000 + Number(parts[4]);
}

export function parseSubtitles(source) {
  const entries = [];
  for (const block of source.replace(/\r\n?/gu, "\n").trim().split(/\n[ \t]*\n+/u)) {
    const lines = block.trim().split("\n");
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/u.test(lines[0])) continue;
    const index = lines[0].includes("-->") ? 0 : 1;
    const timing = lines[index]?.trim().match(/^(\S+)\s+-->\s+(\S+)/u);
    if (!timing) continue;
    const startMs = milliseconds(timing[1]), endMs = milliseconds(timing[2]);
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || endMs <= startMs) continue;
    const text = plainText(lines.slice(index + 1).join("\n")).trim();
    if (text) entries.push({ text, startMs, endMs });
  }
  return entries.sort((a, b) => a.startMs - b.startMs);
}
