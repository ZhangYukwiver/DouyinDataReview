// 后台预建和搜索页使用完全相同的文本，保证能用内容哈希命中同一条缓存。
function videoDescription(record) {
  const title = record.title.trim();
  const caption = /^(?:未命名视频|Untitled video|抖音作品 \d+)$/iu.test(title) ? "" : title;
  const topics = (record.topics ?? []).filter(topic => !caption.includes(`#${topic}`));
  return [caption, ...topics].join(" ").replace(/#/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 256);
}

function videoSegments(kind, lines) {
  const parts = [];
  let last;
  for (const { text: raw, startMs } of lines) {
    const body = raw.trim();
    for (let offset = 0; offset < body.length; offset += 100) {
      const text = body.slice(offset, offset + 100);
      if (last && startMs !== null && last.startMs !== null && startMs >= last.startMs && startMs - last.startMs < 18000
        && last.text.length + text.length < 100) {
        last.text += `\n${text}`;
      } else {
        last = { kind, text, startMs };
        parts.push(last);
      }
    }
  }
  return parts;
}

module.exports = { videoDescription, videoSegments };
