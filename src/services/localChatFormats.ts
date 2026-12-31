import { parse as parseCsv } from "csv-parse/browser/esm/sync";
import { parse as parseLiteral } from "json5";
import { parse as parseHtml, type DefaultTreeAdapterTypes as Html } from "parse5";

export class ChatFileError extends Error {}
export const GROUP_ERROR = "检测到群聊或超过两位发言人。请只选择一位好友的单聊记录。";
export const MIXED_ERROR = "文件里有多个会话，请每次只导入一位好友的聊天记录。";
export function checkChatSize(size: number) {
  if (size > 64 * 1024 * 1024) throw new ChatFileError("文件超过 64 MB，请按时间段分开导出后再选择。");
}

function decode(bytes: Uint8Array) {
  checkChatSize(bytes.length);
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  for (const encoding of utf16 ? [utf16] : ["utf-8", "gb18030"]) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      if (!text.includes("\0")) return text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
    } catch { /* Try the next supported encoding. */ }
  }
  throw new ChatFileError("无法读取文字编码，请另存为 UTF-8 的明文文件。");
}

function csvRows(text: string) {
  const header = text.split("\n", 1)[0]!;
  const delimiter = header.includes("\t") ? "\t" : header.includes(";") && !header.includes(",") ? ";" : ",";
  try {
    // WeChatMsg 1.0.4 的单聊只写 9 列，表头另有 Remark、NickName、Sender。
    const [columns, ...rows] = parseCsv(text, { delimiter, skip_empty_lines: true, relax_column_count_less: true });
    if (!columns || columns.length < 2) throw new Error();
    return rows.map(row => Object.fromEntries(columns.map((key, i) => [key.trim(), row[i]])));
  } catch {
    throw new ChatFileError("CSV 表头、列数或引号有误。请保留导出时的表头，检查包含逗号或换行的正文。");
  }
}

const day = String.raw`\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?`;
const clock = String.raw`(?:凌晨|早上|上午|中午|下午|晚上|AM|PM)?\s*\d{1,2}[:：]\d{1,2}(?:[:：]\d{1,2}(?:\.\d{1,3})?)?`;
const dateLine = new RegExp("^\\s*(?:日期\\s*[:：]\\s*)?(" + day + ")\\s*$", "u");
const messageLine = new RegExp("^\\s*\\[?(?:(" + day + ")[ T]*)?(" + clock + ")\\]?(?:\\s+(.+))?$", "iu");

function qqPerson(label: string) {
  // QQ 消息管理器既有 昵称(帐号)，也有 昵称<邮箱>，括号可能是全角。
  const match = /^(.*?)(?:[(（<]([^()（）<>]+)[)）>])$/u.exec(label);
  return { name: (match?.[1] ?? label).trim(), id: match?.[2]?.trim() };
}

function textRows(text: string) {
  const messages: Record<string, unknown>[] = [];
  const qq = /^(?:消息对象\s*[:：]|消息记录[（(]|消息分组\s*[:：]|\d{4}[-/]\d{1,2}[-/]\d{1,2} .+[(（<]\d{5,}[)）>]\s*$)/mu.test(text);
  let target = "", date = "", time = "", sender = "", lines: string[] = [];
  const finish = () => {
    const content = lines.join("\n").trim();
    if (time && content) {
      const { name, id } = qq ? qqPerson(sender) : { name: sender, id: undefined };
      messages.push({ time, senderName: name, senderId: id, content, system: !sender });
    }
    time = sender = "";
    lines = [];
  };
  for (const line of text.split("\n")) {
    const value = line.trim();
    const object = /^消息对象\s*[:：]\s*(.+)$/u.exec(value)?.[1]?.trim();
    if (object) {
      finish();
      if (target && object !== target) throw new ChatFileError(MIXED_ERROR);
      target = object;
      continue;
    }
    if (/^(?:群名称|群名|群号|群聊名称|群聊记录|多人聊天|QQ群)\s*(?:[:：]|$)|^(?:消息分组|聊天类型|聊天对象)\s*[:：]\s*(?:多人聊天|群聊|QQ群|我的群|群组|群$)/u.test(value)) {
      throw new ChatFileError(GROUP_ERROR);
    }
    if (/^(?:消息记录[（(]|消息分组\s*[:：]|={5,}$|[-─]{8,}$)/u.test(value)) { finish(); continue; }
    const dayOnly = dateLine.exec(value);
    if (dayOnly) { finish(); date = dayOnly[1]!; continue; }
    const header = messageLine.exec(value);
    if (header && (header[1] || date)) {
      finish();
      date = header[1] ?? date;
      time = date + " " + header[2]!.trim();
      const label = header[3]?.trim() ?? "";
      const split = /^([^:：]+)[:：]\s*(.*)$/u.exec(label);
      sender = (split?.[1] ?? label).trim();
      if (split?.[2]) lines.push(split[2]);
    } else if (time) lines.push(line);
  }
  finish();
  const peer = qqPerson(target);
  return { platform: qq ? "qq" : "wechat", peerName: peer.name, peerId: peer.id, messages };
}

// 只截取赋值右侧的静态数组或对象。方括号、分号、引号都可能是聊天正文的一部分。
function literalAt(script: string, start: number): unknown {
  let quote = "", depth = 0;
  for (let i = start; i < script.length; i++) {
    const c = script[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) {
      const literal = script.slice(start, i + 1);
      try { return JSON.parse(literal); } catch { return parseLiteral(literal); }
    }
  }
  throw new ChatFileError("HTML 中的聊天数据不完整，请重新导出单个完整文件。");
}

function* elements(node: Html.ParentNode): Generator<Html.Element> {
  for (const child of node.childNodes) if ("tagName" in child) {
    yield child;
    if (!["style", "script", "iframe", "object", "template", "svg"].includes(child.tagName)) yield* elements(child);
  }
}

const attr = (node: Html.Element, key: string) => node.attrs.find(a => a.name === key)?.value;
function plain(node: Html.Element): string {
  if (node.tagName === "br") return "\n";
  if (node.tagName === "img") return attr(node, "alt") || "[图片]";
  return node.childNodes.map(child => {
    if ("value" in child) return child.value;
    if (!("tagName" in child) || ["script", "style", "iframe", "object", "svg"].includes(child.tagName)) return "";
    return plain(child);
  }).join("");
}

function bubble(node: Html.Element) {
  const parts = [...elements(node)];
  const part = (field: RegExp) => parts.find(el => field.test(attr(el, "class") ?? "") || (el.tagName === "time" && field.test("time")));
  const name = part(/\b(?:sender|nickname|name|displayname|author)\b/iu);
  const time = part(/\b(?:time|timestamp|date)\b/iu);
  const content = part(/\b(?:content|bubble|text|message-body)\b/iu);
  const cls = attr(node, "class") ?? "";
  return {
    senderName: attr(node, "data-sender") ?? attr(node, "data-name") ?? (name && plain(name)),
    senderId: attr(node, "data-sender-id"), type: attr(node, "data-type"),
    conversationId: attr(node, "data-conversation-id") ?? attr(node, "data-session-id"),
    time: attr(node, "data-time") ?? attr(node, "data-timestamp") ?? (time && (attr(time, "datetime") ?? plain(time))),
    isSelf: attr(node, "data-is-self") ?? attr(node, "data-is-send")
      ?? (/\b(?:right|self|me|sent|outgoing)\b/iu.test(cls) ? true : /\b(?:left|peer|received|incoming)\b/iu.test(cls) ? false : undefined),
    text: content ? plain(content) : node.childNodes.filter(c => "value" in c).map(c => c.value).join(""),
  };
}

function htmlData(text: string) {
  // parse5 构造纯 JS 语法树，不接触浏览器 DOM。绝不加载 src、样式、媒体或外部数据文件。
  const bubbles: unknown[] = [], embedded: unknown[] = [];
  let wxid = "", title = "";
  for (const el of elements(parseHtml(text))) {
    if (el.tagName === "title") title = plain(el);
    if (/^(?:1|true)$/iu.test(attr(el, "data-is-group") ?? attr(el, "data-is-chatroom") ?? "") ||
        /^(?:2|group|chatroom|群聊)$/iu.test(attr(el, "data-chat-type") ?? "") || attr(el, "data-group-name")) throw new ChatFileError(GROUP_ERROR);
    if (el.tagName === "script" && !attr(el, "src")) {
      const script = plain(el).trim();
      if (attr(el, "type")?.toLowerCase() === "application/json") {
        const data = JSON.parse(script);
        if (Array.isArray(data) || data?.messages || data?.chatMessages || data?.data) embedded.push(data);
        continue;
      }
      wxid ||= /\b(?:const|let|var)\s+wxid\s*=\s*["']([^"']+)["']/u.exec(script)?.[1] ?? "";
      const assignment = /(?:^|[;\n])\s*(?:(?:const|let|var)\s+|window\.)?(?:chatMessages|messageList|msgList|messages|chatData|messageData)\s*=\s*(?=[\[{])/giu;
      while (assignment.exec(script)) {
        const data = literalAt(script, assignment.lastIndex);
        if (!Array.isArray(data) || data.length) embedded.push(data);
      }
    } else if (/(?:^|\s)(?:message|msg|chat-message|message-item|msg-item|chat-item)(?:\s|$)/iu.test(attr(el, "class") ?? "") || attr(el, "data-sender")) {
      bubbles.push(bubble(el));
    }
  }
  if (embedded.length > 1) throw new ChatFileError(MIXED_ERROR);
  const data = embedded[0] ?? bubbles;
  return { value: Array.isArray(data) ? { messages: data } : data, title, wxid, encoded: embedded.length > 0 };
}

interface ChatFile { format: string; value: unknown; title?: string; wxid?: string; encoded?: boolean }

export function readChatFile(filename: string, bytes: Uint8Array): ChatFile {
  const ext = filename.split(".").pop()?.toLowerCase();
  const text = decode(bytes).trim();
  if (!text) throw new ChatFileError("文件为空，请选择包含聊天消息的文件。");
  try {
    if (ext === "html" || ext === "htm") return { ...htmlData(text), format: "HTML" };
    if (ext === "json") return { value: JSON.parse(text), format: "JSON" };
    if (ext === "csv") return { value: csvRows(text), format: "CSV" };
    if (ext === "txt") return { value: textRows(text), format: "TXT" };
  } catch (e) {
    if (e instanceof ChatFileError) throw e;
    throw new ChatFileError("无法识别文件中的聊天数据，请检查格式、内容是否完整。HTML 需要静态消息或内嵌的数据数组。");
  }
  throw new ChatFileError("请选择 CSV、JSON、HTML 或 TXT 格式的明文聊天记录。");
}
