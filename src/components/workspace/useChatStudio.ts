import { useRef, useState } from "react";
import { conversationExportName, studioConversationHtml } from "../../services/conversationExport";
import {
  editStudioMessage, emptyStudioConversation, exportStudioJSON, parseStudioImport, studioId, studioMessage, studioReferenceTime, studioSparkDays,
  type StudioConversation, type StudioMember, type StudioMessageInput,
} from "../../services/chatStudio";

const draftKey = "douyin.chat-studio.draft.v1";
/** 撤销最多记这么多步。ponytail: 每步存整份会话，几千条消息时内存是步数 × 会话大小，真嫌大再改成存差异。 */
const HISTORY = 60;
type State = { conversation: StudioConversation; error: string | null; past: number; future: number };
const errorText = (e: unknown) => e instanceof Error ? e.message : "无法读取聊天记录。";

function load(): StudioConversation & { loadError?: string } {
  try {
    const raw = globalThis.localStorage?.getItem(draftKey);
    return raw == null ? emptyStudioConversation() : parseStudioImport(raw, "json");
  } catch (e) {
    return { ...emptyStudioConversation(), loadError: `上次的草稿未能读取。${errorText(e)}` };
  }
}

function position(index: number, last: number) {
  if (!Number.isInteger(index)) throw new Error("消息位置无效。");
  return Math.min(Math.max(0, index), last);
}

function checkMember(conversation: StudioConversation, id: string) {
  if (!conversation.members.some(member => member.id === id)) throw new Error("发言人不在此会话的成员列表中。");
}

export function useChatStudio() {
  const [state, setState] = useState<State>(() => {
    const { loadError, ...conversation } = load();
    return { conversation, error: loadError ?? null, past: 0, future: 0 };
  });
  const current = useRef(state.conversation);
  const past = useRef<StudioConversation[]>([]);
  const future = useRef<StudioConversation[]>([]);
  const revision = useRef(0);
  const publish = (conversation: StudioConversation, error: string | null) =>
    setState({ conversation, error, past: past.current.length, future: future.current.length });
  const report = (error: string) => publish(current.current, error);

  function save(conversation: StudioConversation): string | null {
    try { globalThis.localStorage.setItem(draftKey, JSON.stringify(conversation)); return null; }
    catch { return "本机未能保存最新修改，请在离开前导出 JSON。"; }
  }

  /** 每次修改都进撤销栈；`merge` 给连续打字用：同一个键 1.5 秒内的修改并成一步。 */
  const lastMerge = useRef<{ key: string; at: number } | null>(null);
  function change(build: (c: StudioConversation) => StudioConversation, merge?: string): boolean {
    revision.current++;
    let conversation: StudioConversation;
    try { conversation = build(current.current); }
    catch (e) { report(errorText(e)); return false; }
    if (conversation === current.current) return true;
    const now = Date.now();
    const merging = merge && lastMerge.current?.key === merge && now - lastMerge.current.at < 1500;
    if (!merging) {
      past.current.push(current.current);
      if (past.current.length > HISTORY) past.current.shift();
    }
    lastMerge.current = merge ? { key: merge, at: now } : null;
    future.current = [];
    current.current = conversation;
    publish(conversation, save(conversation));
    return true;
  }
  function travel(from: typeof past, to: typeof future) {
    const target = from.current.pop();
    if (!target) return;
    to.current.push(current.current);
    lastMerge.current = null;
    current.current = target;
    publish(target, save(target));
  }

  /** 整份换掉（导入、从工作台带进来、新建）。也能撤销回去。 */
  const replace = (next: () => StudioConversation) => change(() => next());
  const importText = (raw: string) => replace(() => parseStudioImport(raw));
  async function importFile(file: Blob): Promise<boolean> {
    const version = ++revision.current;
    try {
      const bytes = await file.arrayBuffer();
      // 读文件期间用户可能又选了文件或编辑了当前草稿。
      if (version !== revision.current) return false;
      let raw: string;
      try { raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { throw new Error("文件不是有效的 UTF-8 文本。"); }
      const json = file.type === "application/json" || ("name" in file && typeof file.name === "string" && /\.json$/iu.test(file.name));
      return replace(() => parseStudioImport(raw, json ? "json" : undefined));
    } catch (e) {
      if (version === revision.current) report(errorText(e));
      return false;
    }
  }

  function updateConversation(patch: Partial<Pick<StudioConversation, "title" | "avatar" | "status" | "sparkDays" | "selfId" | "referenceTime">>) {
    change(c => {
      if (patch.selfId) checkMember(c, patch.selfId);
      const next = { ...c, ...patch, sparkDays: studioSparkDays(patch.sparkDays ?? c.sparkDays) };
      if (patch.referenceTime !== undefined) next.referenceTime = studioReferenceTime(patch.referenceTime);
      else if ("referenceTime" in patch) delete next.referenceTime;
      return next;
    }, `conversation:${Object.keys(patch).join(",")}`);
  }
  function addMember(name: string, avatar = "") {
    const id = studioId();
    const added = change(c => {
      if (!name.trim()) throw new Error("请输入成员名称。");
      return { ...c, members: [...c.members, { id, name: name.trim(), avatar, tag: "" }] };
    });
    return added ? id : "";
  }
  function updateMember(id: string, patch: Partial<Pick<StudioMember, "name" | "avatar" | "tag">>) {
    change(c => {
      checkMember(c, id);
      if (patch.name !== undefined && !patch.name.trim()) throw new Error("请输入成员名称。");
      return { ...c, members: c.members.map(member => member.id === id ? { ...member, ...patch } : member) };
    }, `member:${id}:${Object.keys(patch).join(",")}`);
  }
  function removeMember(memberId: string): boolean {
    return change(c => {
      checkMember(c, memberId);
      if (c.messages.some(m => m.senderId === memberId)) throw new Error("请先更改该成员消息的发言人，或移除这些消息。");
      if (c.members.length === 1) throw new Error("会话至少需要保留一名成员。");
      return { ...c, members: c.members.filter(m => m.id !== memberId), selfId: c.selfId === memberId ? "" : c.selfId };
    });
  }
  /** 一次插入一条或几条（几条算一步撤销）。返回最后一条的 id。 */
  function insertMessages(index: number, inputs: StudioMessageInput[]): string {
    const ids = inputs.map(() => studioId());
    const added = change(c => {
      for (const input of inputs) checkMember(c, input.senderId);
      const messages = [...c.messages];
      messages.splice(position(index, messages.length), 0, ...inputs.map((input, i) => studioMessage(input, ids[i]!)));
      return { ...c, messages };
    });
    return added ? ids.at(-1) ?? "" : "";
  }
  function updateMessage(id: string, patch: Partial<StudioMessageInput>) {
    change(c => {
      if (patch.senderId !== undefined) checkMember(c, patch.senderId);
      return { ...c, messages: c.messages.map(message => message.id === id ? editStudioMessage(message, patch) : message) };
    }, `message:${id}:${Object.keys(patch).join(",")}`);
  }
  /** 批量：几条一起换发言人、一起平移时间。 */
  function updateMessages(ids: ReadonlySet<string>, patch: (message: StudioConversation["messages"][number]) => Partial<StudioMessageInput>) {
    change(c => ({ ...c, messages: c.messages.map(message => {
      if (!ids.has(message.id)) return message;
      const next = patch(message);
      if (next.senderId !== undefined) checkMember(c, next.senderId);
      return editStudioMessage(message, next);
    }) }));
  }
  function moveMessage(id: string, toIndex: number) {
    change(c => {
      const messages = [...c.messages];
      const from = messages.findIndex(m => m.id === id);
      if (from < 0) return c;
      const [moved] = messages.splice(from, 1);
      messages.splice(position(toIndex, messages.length), 0, moved!);
      return { ...c, messages };
    });
  }
  /** 按时间重新排一遍（导入的记录有时顺序乱）。同一时刻的保持原来的先后。 */
  const sortByTime = () => change(c => ({ ...c, messages: [...c.messages].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)) }));
  const deleteMessages = (ids: ReadonlySet<string>) => change(c => ({ ...c, messages: c.messages.filter(m => !ids.has(m.id)) }));
  /** 只留某个时间段：导入一整年的记录后，裁成要演的那一小段。 */
  const keepRange = (from: number, to: number) => change(c => ({ ...c, messages: c.messages.filter(m => {
    const t = Date.parse(m.timestamp);
    return t >= from && t <= to;
  }) }));

  function downloadJSON() {
    const c = current.current;
    const url = URL.createObjectURL(new Blob([exportStudioJSON(c)], { type: "application/json;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = conversationExportName(`演绎草稿_${c.title}`, "json");
    try { document.body.append(link); link.click(); }
    finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }
  }

  function downloadHTML() {
    const c = current.current;
    const url = URL.createObjectURL(new Blob([studioConversationHtml(c)], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = conversationExportName(c.title, "html", c.type === "group" ? "群聊" : "好友聊天");
    try { document.body.append(link); link.click(); }
    finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }
  }

  return {
    conversation: state.conversation, error: state.error, canUndo: state.past > 0, canRedo: state.future > 0,
    undo: () => travel(past, future), redo: () => travel(future, past),
    replace, importText, importFile, updateConversation, addMember, updateMember, removeMember,
    insertMessages, insertMessage: (index: number, input: StudioMessageInput) => insertMessages(index, [input]),
    updateMessage, updateMessages, moveMessage, sortByTime, deleteMessages, keepRange, downloadJSON, downloadHTML,
    createConversation: (type: StudioConversation["type"]) => { replace(() => emptyStudioConversation(type)); },
    deleteMessage: (id: string) => { deleteMessages(new Set([id])); },
    clearError: () => publish(current.current, null),
    exportJSON: () => exportStudioJSON(current.current),
  };
}
