import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type RefObject } from "react";
import { CHAT_EMOJI } from "../../domain/chatEmoji";
import type { StudioSticker } from "../../services/chatStudioBridge";
import { shareFromLibrary, type StudioConversation, type StudioLibraryItem, type StudioMessage, type StudioMessageInput, type StudioShare } from "../../services/chatStudio";
import { dayKey, groupByDay, indexAtOrAfter, isoToLocalInput, localInputToIso } from "./chatStudioTime";
import {
  AVATAR_PX, Avatar, CommitInput, FRAME, Field, FilePick, I, IMAGE_PX, ImageField, Img, KINDS, MAIN_KINDS, MORE_KINDS, Popover, THUMB_PX,
  clampFrame, compressImage, headerAvatar, imagesFrom, isComposing, kindIcon, kindName, kindOf, switchKindPatch,
  type Kind, type Studio, type View,
} from "./chatStudioKit";

/** 信息演绎台的两侧栏：左边是消息时间轴（按日期分组、跳到某天某刻、搜索、多选），右边是属性（选中消息 / 会话 / 画面）。 */

type NewMessage = Omit<StudioMessageInput, "senderId" | "timestamp">;
const short = (name: string) => [...name].length > 6 ? `${[...name].slice(0, 6).join("")}…` : name;
const hhmm = (iso: string) => isoToLocalInput(iso).slice(11, 16);
const preview = (message: StudioMessage) => {
  const kind = kindOf(message);
  return kind === "text" ? message.text : kind === "system" ? `[系统提示] ${message.text}` : `[${kindName(kind, true)}]${message.text && kind !== "sticker" && kind !== "image" ? ` ${message.text}` : ""}`;
};

export function Seg<T extends string>({ value, options, onChange, label, small }: { value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; label: string; small?: boolean }) {
  return (
    <div className={`ed-seg${small ? " is-small" : ""}`} role="tablist" aria-label={label}>
      {options.map(([key, name]) => (
        <button key={key} type="button" role="tab" aria-selected={key === value} className={key === value ? "is-on" : undefined} onClick={() => onChange(key)}>{name}</button>
      ))}
    </div>
  );
}

// ───────── 顶部：导入、新建 ─────────
export function ImportPop({ studio, onDone }: { studio: Studio; onDone: () => void }) {
  const [text, setText] = useState("");
  const [failed, setFailed] = useState(false);
  const finish = (ok: boolean) => { setFailed(!ok); if (ok) onDone(); };
  return (
    <div className="ed-stack">
      <p className="ed-hint">最方便的是在工作台的聊天页点「在演绎台打开」。这里可以导入本软件导出的 JSON / TXT，或直接粘贴。</p>
      <label className="ed-btn is-primary ed-file">
        {I.file}选择文件（JSON / TXT）
        <input type="file" accept=".json,.txt,application/json,text/plain" data-testid="chat-studio-file" aria-label="选择文件" onChange={async e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) finish(await studio.importFile(file));
        }} />
      </label>
      <textarea className="ed-input" rows={5} value={text} onChange={e => setText(e.target.value)} data-testid="chat-studio-paste" aria-label="粘贴聊天记录"
        placeholder={"或者粘贴文本，一行一条：\n小乙：周末去哪\n我：都行"} />
      {failed && studio.error ? <div className="ed-note" role="alert">{studio.error}</div> : null}
      <button type="button" className="ed-btn" disabled={!text.trim()} onClick={() => finish(studio.importText(text))}>导入</button>
    </div>
  );
}

export function NewPop({ studio, close, onDone }: { studio: Studio; close: () => void; onDone: () => void }) {
  const create = (type: StudioConversation["type"]) => { studio.createConversation(type); onDone(); close(); };
  return (
    <div className="ed-menu">
      {(["direct", "group"] as const).map(type => (
        <button key={type} type="button" onClick={() => create(type)}>{type === "group" ? "新建群聊" : "新建单聊"}</button>
      ))}
      <p className="ed-hint ed-menu-note">会替换当前草稿，可以用撤销（⌘Z）找回。</p>
    </div>
  );
}

// ───────── 左栏：时间轴 ─────────
type Range = { from: string; to: string };

/** 「跳到」：日期 + 时刻，落在第一条不早于它的消息上；上面一排是每一天的快捷跳转。 */
function JumpBar({ conversation, onJump }: { conversation: StudioConversation; onJump: (index: number) => void }) {
  const { messages } = conversation;
  const first = messages[0]?.timestamp, last = messages.at(-1)?.timestamp;
  const [value, setValue] = useState("");
  useEffect(() => { if (!value && first) setValue(isoToLocalInput(first).slice(0, 16)); }, [first, value]);
  if (!first || !last) return null;
  const jump = (local: string) => { if (local) onJump(indexAtOrAfter(messages, Date.parse(localInputToIso(local)))); };
  return (
    <div className="ed-jump" data-testid="chat-studio-jump">
      <span className="ed-jump-label" title="跳到某天某刻">{I.calendar}</span>
      <input className="ed-input" type="datetime-local" aria-label="跳到这个时间" value={value} data-testid="chat-studio-jump-input"
        min={isoToLocalInput(first).slice(0, 16)} max={isoToLocalInput(last).slice(0, 16)}
        onChange={e => { setValue(e.target.value); jump(e.target.value); }}
        onKeyDown={e => { if (e.key === "Enter") jump(value); }} />
      <button type="button" className="ed-btn is-square is-ghost" aria-label="第一条" title="第一条" onClick={() => onJump(0)}>{I.first}</button>
      <button type="button" className="ed-btn is-square is-ghost" aria-label="最后一条" title="最后一条" onClick={() => onJump(messages.length - 1)}>{I.last}</button>
    </div>
  );
}

function Timeline({ studio, selectedId, picked, onPick, onSelect, scrollTo }: {
  studio: Studio; selectedId: string | null; picked: ReadonlySet<string>; onPick: (ids: Set<string>) => void;
  onSelect: (id: string | null) => void; scrollTo: { id: string } | null;
}) {
  const { conversation } = studio;
  const { messages } = conversation;
  const members = useMemo(() => new Map(conversation.members.map(m => [m.id, m])), [conversation.members]);
  const [query, setQuery] = useState("");
  const [sender, setSender] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | null>(null);

  const needle = query.trim().toLocaleLowerCase("zh-CN");
  const visible = (message: StudioMessage) => (!sender || message.senderId === sender)
    && (!needle || `${preview(message)} ${members.get(message.senderId)?.name ?? ""}`.toLocaleLowerCase("zh-CN").includes(needle));
  const filtering = Boolean(needle || sender);
  const groups = useMemo(() => groupByDay(messages), [messages]);
  const hits = filtering ? messages.filter(visible).length : messages.length;
  const unordered = useMemo(() => messages.some((m, i) => i > 0 && Date.parse(m.timestamp) < Date.parse(messages[i - 1]!.timestamp)), [messages]);

  // 选中（画面上点的、跳到的、属性栏翻页的）都滚进视野，并把所在那天展开
  useEffect(() => {
    if (!scrollTo) return;
    const message = messages.find(m => m.id === scrollTo.id);
    if (message) setCollapsed(current => {
      const key = dayKey(message.timestamp);
      if (!current.has(key)) return current;
      const next = new Set(current); next.delete(key); return next;
    });
    requestAnimationFrame(() => {
      const box = list.current, row = box?.querySelector<HTMLElement>(`[data-id="${CSS.escape(scrollTo.id)}"]`);
      if (!box || !row) return;
      const a = box.getBoundingClientRect(), b = row.getBoundingClientRect();
      if (b.top < a.top + 32 || b.bottom > a.bottom) box.scrollTop += b.top - a.top - (box.clientHeight - b.height) / 2;
    });
  }, [scrollTo]);

  const click = (index: number, id: string, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    if (e.shiftKey && anchor.current !== null) {
      const [a, b] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
      onPick(new Set(messages.slice(a, b + 1).filter(visible).map(m => m.id)));
      return;
    }
    anchor.current = index;
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(picked);
      if (next.has(id)) next.delete(id); else next.add(id);
      onPick(next);
      return;
    }
    onPick(new Set());
    onSelect(id);
  };
  const toggleDay = (key: string) => setCollapsed(current => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return (
    <aside className="ed-side is-left" data-testid="chat-studio-timeline" aria-label="消息时间轴">
      <div className="ed-side-head">
        <b>消息<span>{filtering ? `${hits} / ${messages.length}` : messages.length} 条</span></b>
        {unordered ? <button type="button" className="ed-btn is-ghost" title="有消息的时间比上一条早，按时间重排一遍" onClick={studio.sortByTime}>{I.sort}按时间排</button> : null}
      </div>
      <JumpBar conversation={conversation} onJump={index => { const m = messages[index]; if (m) { onPick(new Set()); onSelect(m.id); } }} />
      <div className="ed-filter-row">
        <label className="ed-search">{I.search}<input value={query} placeholder="搜索消息" aria-label="搜索消息" onChange={e => setQuery(e.target.value)} /></label>
        <select className="ed-input ed-sender-filter" aria-label="只看某人" value={sender} onChange={e => setSender(e.target.value)}>
          <option value="">所有人</option>
          {conversation.members.map(m => <option key={m.id} value={m.id}>{m.name}{m.id === conversation.selfId ? "（我）" : ""}</option>)}
        </select>
      </div>
      {messages.length ? (
        <div className="ed-tl" ref={list} role="listbox" aria-multiselectable aria-label="消息">
          {groups.map(group => {
            const rows = messages.slice(group.first, group.first + group.count);
            const shown = filtering ? rows.filter(visible) : rows;
            if (!shown.length) return null;
            const closed = collapsed.has(group.key) && !filtering;
            return (
              <section key={`${group.key}-${group.first}`} className="ed-day">
                <button type="button" className="ed-day-head" aria-expanded={!closed} onClick={() => toggleDay(group.key)}>
                  <span className={`ed-caret${closed ? " is-closed" : ""}`}>{I.chevron}</span>{group.label}<span>{shown.length}</span>
                </button>
                {closed ? null : shown.map(message => {
                  const index = messages.indexOf(message);
                  const member = members.get(message.senderId);
                  const mine = message.senderId === conversation.selfId;
                  const on = message.id === selectedId, chosen = picked.has(message.id);
                  return (
                    <button key={message.id} type="button" role="option" aria-selected={on || chosen} data-id={message.id}
                      className={`ed-tl-row${on ? " is-on" : ""}${chosen ? " is-picked" : ""}${mine ? " is-mine" : ""}`}
                      onClick={e => click(index, message.id, e)}>
                      <time>{hhmm(message.timestamp)}</time>
                      <Avatar src={member?.avatar} className="cs-avatar ed-av20" />
                      <b>{mine ? "我" : short(member?.name ?? "")}</b>
                      <i>{preview(message)}</i>
                      {message.share?.libraryKey ? <span className="ed-tl-link" title="已关联内容库">{I.link}</span> : null}
                    </button>
                  );
                })}
              </section>
            );
          })}
          {filtering && !hits ? <p className="ed-empty">没有找到。</p> : null}
        </div>
      ) : <p className="ed-empty">还没有消息。<br />在画面下方输入，或从工作台聊天页带一个会话进来。</p>}
      <p className="ed-side-foot">点选一条；⌘ 点选多条，Shift 连选一段</p>
    </aside>
  );
}

// ───────── 内容库选择器：视频分享、图文分享从内容库挑一条 ─────────
export type LibraryAccess = {
  /** 按关键词查内容库（抖音的视频和图文）；没连上采集器时为 null */
  search: ((query: string, kind: "video" | "photo") => Promise<StudioLibraryItem[]>) | null;
  /** 在工作台播放器里打开这条 */
  play: ((key: string) => void) | null;
};

function LibraryPicker({ library, kind, current, onPick, onClear }: {
  library: LibraryAccess; kind: "video" | "photo"; current?: string; onPick: (item: StudioLibraryItem) => void; onClear?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<StudioLibraryItem[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!library.search) return;
    let live = true;
    const timer = setTimeout(() => {
      library.search!(query, kind).then(found => { if (live) { setItems(found); setError(""); } })
        .catch(e => { if (live) setError(e instanceof Error ? e.message : "内容库读取失败。"); });
    }, query ? 250 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [query, kind, library.search]);
  if (!library.search) return <p className="ed-hint">连上本机采集器后能从内容库选。</p>;
  return (
    <div className="ed-stack ed-library" data-testid="chat-studio-library">
      <label className="ed-search">{I.search}<input autoFocus value={query} placeholder={`搜内容库里的${kind === "photo" ? "图文" : "视频"}：标题、作者`} aria-label="搜内容库" onChange={e => setQuery(e.target.value)} /></label>
      {error ? <div className="ed-note" role="alert">{error}</div> : null}
      {items === null && !error ? <p className="ed-hint">正在读内容库…</p> : null}
      {items?.length === 0 ? <p className="ed-hint">没有找到。内容库里的抖音{kind === "photo" ? "图文" : "视频"}才能选。</p> : null}
      {items?.length ? (
        <div className="ed-library-list" role="listbox" aria-label="内容库">
          {items.map(item => (
            <button key={item.key} type="button" role="option" aria-selected={item.key === current} className={`ed-library-row${item.key === current ? " is-on" : ""}`} onClick={() => onPick(item)}>
              <span className="ed-library-cover"><Img src={item.coverUrl} fallback={kind === "photo" ? I.album : I.video} /></span>
              <span className="ed-library-text"><b>{item.title || "无标题"}</b><i>{item.author || "未知作者"}</i></span>
            </button>
          ))}
        </div>
      ) : null}
      {current && onClear ? <button type="button" className="ed-btn is-ghost" onClick={onClear}>{I.x}取消关联（封面标题留着）</button> : null}
    </div>
  );
}

/** 卡片已挂内容库时的那一行：显示关联、能播放、能换一条 */
function LibraryLink({ library, share, kind, onPick, onClear }: {
  library: LibraryAccess; share: StudioShare; kind: "video" | "photo"; onPick: (item: StudioLibraryItem) => void; onClear: () => void;
}) {
  return (
    <div className="ed-field is-wide">
      <span>内容库</span>
      <div className="ed-row ed-linked" data-testid="chat-studio-library-link">
        {share.libraryKey ? <span className="ed-link-badge" title={share.libraryKey}>{I.link}已关联</span> : <span className="ed-hint is-grow">没关联，封面和标题是手填的</span>}
        {share.libraryKey && library.play ? <button type="button" className="ed-btn" onClick={() => library.play!(share.libraryKey!)}>{I.video}播放</button> : null}
        <Popover button={<>{I.search}{share.libraryKey ? "换一条" : "从内容库选"}</>} width={340} right label="从内容库选">
          {close => <LibraryPicker library={library} kind={kind} current={share.libraryKey} onPick={item => { onPick(item); close(); }} onClear={share.libraryKey ? () => { onClear(); close(); } : undefined} />}
        </Popover>
      </div>
    </div>
  );
}

// ───────── 右栏：多选时的批量操作 ─────────
function BulkPanel({ studio, picked, onClear }: { studio: Studio; picked: ReadonlySet<string>; onClear: () => void }) {
  const { conversation } = studio;
  const chosen = conversation.messages.filter(m => picked.has(m.id));
  const [minutes, setMinutes] = useState("");
  const first = chosen[0]?.timestamp ?? "";
  const shift = (ms: number) => studio.updateMessages(picked, m => ({ timestamp: new Date(Date.parse(m.timestamp) + ms).toISOString() }));
  return (
    <div className="ed-stack" data-testid="chat-studio-bulk">
      <div className="ed-panel-title"><b>已选 {chosen.length} 条</b><button type="button" className="ed-btn is-ghost" onClick={onClear}>取消选择</button></div>
      <section className="ed-card">
        <h3>发送者</h3>
        <select className="ed-input" aria-label="改成谁发的" value="" onChange={e => { if (e.target.value) studio.updateMessages(picked, () => ({ senderId: e.target.value })); }}>
          <option value="">都改成…</option>
          {conversation.members.map(m => <option key={m.id} value={m.id}>{m.name}{m.id === conversation.selfId ? "（我）" : ""}</option>)}
        </select>
      </section>
      <section className="ed-card">
        <h3>时间</h3>
        <p className="ed-hint">整段平移，间隔不变。</p>
        <Field label="第一条改到" wide>
          <input className="ed-input" type="datetime-local" step={1} value={first ? isoToLocalInput(first) : ""}
            onChange={e => { if (e.target.value && first) shift(Date.parse(localInputToIso(e.target.value)) - Date.parse(first)); }} />
        </Field>
        <div className="ed-row">
          <input className="ed-input" inputMode="numeric" placeholder="分钟数，可为负" aria-label="平移分钟" value={minutes} onChange={e => setMinutes(e.target.value)} />
          <button type="button" className="ed-btn" disabled={!Number(minutes)} onClick={() => { shift(Number(minutes) * 60_000); setMinutes(""); }}>平移</button>
        </div>
      </section>
      <section className="ed-card">
        <h3>范围</h3>
        <button type="button" className="ed-btn" title="把选中这段以外的消息都删掉" onClick={() => {
          const times = chosen.map(m => Date.parse(m.timestamp));
          studio.keepRange(Math.min(...times), Math.max(...times));
          onClear();
        }}>只保留这段时间的消息</button>
        <button type="button" className="ed-btn is-danger" onClick={() => { studio.deleteMessages(picked); onClear(); }}>{I.trash}删除这 {chosen.length} 条</button>
      </section>
    </div>
  );
}

// ───────── 右栏：选中一条时的属性 ─────────
/** 只列画面上看得到的字段（照 MessageBody 逐个类型对过），看不到的不显示、数据原样留着。 */
function Inspector({ studio, message, index, onSelect, onDelete, library }: {
  studio: Studio; message: StudioMessage; index: number; onSelect: (id: string | null) => void; onDelete: (id: string) => void; library: LibraryAccess;
}) {
  const { conversation } = studio;
  const [quoteOpen, setQuoteOpen] = useState(false);
  const patch = (value: Partial<StudioMessageInput>) => studio.updateMessage(message.id, value);
  const share: StudioShare = { title: null, author: null, coverUrl: null, url: null, ...message.share };
  const sharePatch = (value: Partial<StudioShare>) => patch({ share: value });
  const comment = { id: null, author: null, text: null, mediaUrl: null, mediaType: null, ...message.comment };
  const kind = kindOf(message);
  const total = conversation.messages.length;
  const sender = conversation.members.find(m => m.id === message.senderId);
  const shareText = (label: string, key: "title" | "author" | "location" | "subtitle", main?: boolean) => (
    <Field label={label}>
      <input className="ed-input" data-main={main || undefined} value={share[key] ?? ""} onChange={e => sharePatch({ [key]: e.target.value || (key === "location" || key === "subtitle" ? undefined : null) })} />
    </Field>
  );
  const duration = (main?: boolean) => (
    <Field label="时长（秒）">
      <input className="ed-input" type="number" min={0} data-main={main || undefined} value={message.callDurationSeconds ?? ""}
        onChange={e => patch({ callDurationSeconds: e.target.value === "" ? undefined : Math.max(0, Number(e.target.value)) })} />
    </Field>
  );
  const textArea = (label: string, onChange: (value: string) => void, value = message.text) => (
    <Field label={label} wide><textarea className="ed-input" rows={4} data-main value={value} onChange={e => onChange(e.target.value)} /></Field>
  );
  const cover = <Field label="封面" wide><ImageField main label="封面" value={share.coverUrl} onChange={coverUrl => sharePatch({ coverUrl })} /></Field>;
  const authorAvatar = (label: string, main?: boolean) => (
    <Field label={label} wide><ImageField label={label} round main={main} max={AVATAR_PX} value={share.authorAvatarUrl} onChange={authorAvatarUrl => sharePatch({ authorAvatarUrl })} /></Field>
  );
  const link = (kind: "video" | "photo") => <LibraryLink library={library} share={share} kind={kind}
    onPick={item => patch({ share: shareFromLibrary(item, share) })} onClear={() => sharePatch({ libraryKey: undefined })} />;
  const fields: Partial<Record<Kind, ReactNode>> = {
    image: <Field label="图片" wide><ImageField main label="图片" value={message.mediaUrl} onChange={mediaUrl => patch({ mediaUrl: mediaUrl || undefined })} /></Field>,
    sticker: <Field label="表情图" wide><ImageField main label="表情图" value={message.mediaUrl} onChange={mediaUrl => patch({ mediaUrl: mediaUrl || undefined })} /></Field>,
    video: (
      <>
        <Field label="封面" wide><ImageField main label="封面" value={message.posterUrl} onChange={posterUrl => patch({ posterUrl: posterUrl || undefined })} /></Field>
        <Field label="视频文件地址（没有封面时取第一帧）" wide>
          <input className="ed-input" value={message.mediaUrl?.startsWith("data:") ? "" : message.mediaUrl ?? ""} placeholder={message.mediaUrl?.startsWith("data:") ? "已上传" : "https://…"}
            onChange={e => patch({ mediaUrl: e.target.value || undefined })} />
        </Field>
      </>
    ),
    "share:video": <>{link("video")}{cover}{shareText("作者", "author")}{shareText("地点", "location")}{authorAvatar("作者头像")}</>,
    "share:photo": (
      <>{link("photo")}{cover}{shareText("作者", "author")}{shareText("地点", "location")}{authorAvatar("作者头像")}
        <label className="ed-switch is-wide"><input type="checkbox" checked={Boolean(share.multiImage)} onChange={e => sharePatch({ multiImage: e.target.checked })} />右上角显示多图标记</label></>
    ),
    "share:profile": (
      <>{shareText("昵称", "title", true)}{shareText("副标题", "subtitle")}
        <Field label="按钮文字"><CommitInput value={share.buttonText ?? ""} placeholder="已关注" onCommit={buttonText => sharePatch({ buttonText })} /></Field>
        {authorAvatar("头像")}</>
    ),
    "share:unavailable": (
      <>
        <Field label="主文字" wide><CommitInput data-main value={share.title ?? ""} onCommit={title => sharePatch({ title })} /></Field>
        <Field label="副文字" wide><CommitInput value={share.subtitle ?? ""} onCommit={subtitle => sharePatch({ subtitle })} /></Field>
      </>
    ),
    comment: (
      <>
        <Field label="评论者"><input className="ed-input" value={comment.author ?? ""} onChange={e => patch({ comment: { ...comment, author: e.target.value } })} /></Field>
        <Field label="来自视频的标题"><input className="ed-input" value={share.title ?? ""} onChange={e => sharePatch({ title: e.target.value })} /></Field>
        {textArea("评论文字", value => patch({ text: value, comment: { ...comment, text: value } }), comment.text ?? message.text)}
        <Field label="评论配图" wide><ImageField label="评论配图" value={comment.mediaUrl} onChange={mediaUrl => patch({ comment: { ...comment, mediaUrl: mediaUrl || null, mediaType: mediaUrl ? "image" : null } })} /></Field>
        <Field label="视频封面" wide><ImageField label="视频封面" value={share.coverUrl} onChange={coverUrl => sharePatch({ coverUrl })} /></Field>
      </>
    ),
    // 没填时长时，卡片上显示的是这行文字。
    call: <>{duration(true)}{message.callDurationSeconds == null ? <Field label="没有时长时显示的文字"><input className="ed-input" value={message.text} placeholder="语音通话" onChange={e => patch({ text: e.target.value })} /></Field> : null}</>,
    voice: <>{duration(true)}{textArea("转写文字", value => patch({ text: value, voiceTranscription: value ? { status: "done" } : undefined }), message.voiceTranscription?.status === "done" ? message.text : "")}</>,
  };
  return (
    <div className="ed-inspector" data-testid="chat-studio-inspector">
      <div className="ed-panel-title">
        <b>第 {index + 1} 条 <span>/ {total}</span></b>
        <span className="ed-space" />
        <button type="button" className="ed-btn is-square is-ghost" aria-label="上一条" title="上一条（↑）" disabled={index === 0} onClick={() => onSelect(conversation.messages[index - 1]!.id)}>{I.left}</button>
        <button type="button" className="ed-btn is-square is-ghost" aria-label="下一条" title="下一条（↓）" disabled={index === total - 1} onClick={() => onSelect(conversation.messages[index + 1]!.id)}>{I.right}</button>
        <button type="button" className="ed-btn is-square is-ghost is-danger" aria-label="删除这条消息" title="删除（Delete）" onClick={() => onDelete(message.id)}>{I.trash}</button>
      </div>
      <div className="ed-form">
        <Field label="发送者">
          <span className="ed-select-avatar"><Avatar src={sender?.avatar} className="cs-avatar ed-av20" />
            <select className="ed-input" aria-label="发送者" value={message.senderId} onChange={e => patch({ senderId: e.target.value })}>
              {conversation.members.map(m => <option key={m.id} value={m.id}>{m.name}{m.id === conversation.selfId ? "（我）" : ""}</option>)}
            </select>
          </span>
        </Field>
        <Field label="类型">
          <select className="ed-input" aria-label="类型" value={kind} onChange={e => patch(switchKindPatch(message, e.target.value as Kind))}>
            <optgroup label="常用">{MAIN_KINDS.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</optgroup>
            <optgroup label="更多">{MORE_KINDS.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</optgroup>
            {message.type === "unknown" ? <option value="unknown">其他</option> : null}
          </select>
        </Field>
        <Field label={message.timestampInferred ? "时间（原记录没有，先按导入时刻填的）" : "时间"} wide>
          <input className="ed-input" type="datetime-local" step={1} value={isoToLocalInput(message.timestamp)} aria-label="消息时间"
            onChange={e => { if (e.target.value) patch({ timestamp: localInputToIso(e.target.value) }); }} />
        </Field>
        {fields[kind] ?? textArea("文字", value => patch({ text: value }))}
        {message.type === "system" ? null : message.quote || quoteOpen ? (
          <Field label="引用回复（显示在这条下面）" wide>
            <div className="ed-image">
              {message.quote?.mediaUrl ? <span className="ed-thumb"><Img src={message.quote.mediaUrl} /></span> : null}
              <input className="ed-input" autoFocus={quoteOpen && !message.quote} value={message.quote?.text ?? ""} placeholder="如：小乙：[分享视频]我真服了" aria-label="引用文字"
                onChange={e => patch({ quote: e.target.value || message.quote?.mediaUrl ? { ...message.quote, text: e.target.value } : undefined })} />
              <FilePick className="ed-btn is-square" label="引用的缩略图" max={THUMB_PX} onPick={mediaUrl => patch({ quote: { text: message.quote?.text ?? "", mediaUrl } })}>{I.image}</FilePick>
              <button type="button" className="ed-btn is-square is-ghost" aria-label="去掉引用回复" title="去掉引用回复" onClick={() => { patch({ quote: undefined }); setQuoteOpen(false); }}>{I.x}</button>
            </div>
          </Field>
        ) : <button type="button" className="ed-add-line is-wide" onClick={() => setQuoteOpen(true)}>{I.plus}添加引用回复</button>}
      </div>
    </div>
  );
}

// ───────── 右栏：会话（标题、火花、成员） ─────────
function ChatTab({ studio }: { studio: Studio }) {
  const { conversation } = studio;
  const group = conversation.type === "group";
  const head = headerAvatar(conversation);
  const [newMember, setNewMember] = useState("");
  const [filter, setFilter] = useState("");
  const [failedAt, setFailedAt] = useState<string | null>(null);
  const custom = conversation.avatar && !conversation.members.some(m => m.avatar === conversation.avatar);
  const pick = (key: string, on: boolean, label: string, avatar: string) => (
    <button key={key} type="button" className={`ed-pick${on ? " is-on" : ""}`} aria-pressed={on} aria-label={label} title={label} onClick={() => studio.updateConversation({ avatar })}>
      <Avatar src={avatar || (key === "follow" ? head.other?.avatar : "")} className="cs-avatar ed-av32" />
    </button>
  );
  const shown = conversation.members.filter(m => m.name.includes(filter.trim()));
  return (
    <div className="ed-stack">
      <section className="ed-card">
        <h3>会话<span>{group ? "群聊" : "单聊"}</span></h3>
        <div className="ed-form">
          <Field label={group ? "群名（人数直接写进去）" : "标题"} wide>
            <input className="ed-input" aria-label="标题" value={conversation.title} placeholder={group ? "如：相亲相爱一家人(5)" : "对方昵称"} onChange={e => studio.updateConversation({ title: e.target.value })} />
          </Field>
          <Field label="状态行" wide={group}>
            <input className="ed-input" aria-label="状态行" value={conversation.status} placeholder={group ? "如：81名群友在线" : "如：1小时内在线"} onChange={e => studio.updateConversation({ status: e.target.value })} />
          </Field>
          {group ? null : (
            <Field label="火花天数">
              <input className="ed-input" type="number" min={0} aria-label="火花天数" value={conversation.sparkDays || ""} placeholder="0，不显示"
                onChange={e => studio.updateConversation({ sparkDays: Math.max(0, Math.floor(Number(e.target.value)) || 0) })} />
            </Field>
          )}
          <div className="ed-field is-wide" data-testid="chat-studio-head-avatar">
            <span>顶部栏头像</span>
            <div className="ed-picks">
              {pick("follow", !conversation.avatar, group || !head.other ? "默认头像" : `跟随对方「${head.other.name}」`, "")}
              {conversation.members.filter(member => member.avatar).slice(0, 12).map(member => pick(member.id, member.avatar === conversation.avatar, `用「${member.name}」的头像`, member.avatar))}
              {custom ? pick("custom", true, "上传的头像", conversation.avatar) : null}
              <FilePick className="ed-pick is-upload" label="上传头像" max={AVATAR_PX} onPick={avatar => studio.updateConversation({ avatar })}>{I.export}</FilePick>
            </div>
          </div>
        </div>
      </section>

      <section className="ed-card">
        <h3>成员<span>{conversation.members.length} 人</span></h3>
        {conversation.members.length > 8 ? <input className="ed-input ed-filter" placeholder="筛选成员" aria-label="筛选成员" value={filter} onChange={e => setFilter(e.target.value)} /> : null}
        {shown.map(member => (
          <div key={member.id}>
            <div className="ed-member" data-testid="chat-studio-member">
              <FilePick className="ed-avatar-btn" label={`换「${member.name}」的头像`} max={AVATAR_PX} onPick={avatar => studio.updateMember(member.id, { avatar })}>
                <Avatar src={member.avatar} className="cs-avatar ed-av32" />
              </FilePick>
              <CommitInput className="ed-input is-quiet" value={member.name} aria-label="成员名称" onCommit={name => studio.updateMember(member.id, { name })} />
              {group ? <input className="ed-input is-quiet ed-tag" value={member.tag} placeholder="标签" aria-label="成员标签" onChange={e => studio.updateMember(member.id, { tag: e.target.value })} /> : null}
              {member.id === conversation.selfId
                ? <button type="button" className="ed-me is-badge" title="点一下取消（都按对方显示）" aria-label={`${member.name} 是我，点一下取消`} onClick={() => studio.updateConversation({ selfId: "" })}>我</button>
                : <button type="button" className="ed-chip is-small ed-setme" aria-label={`把 ${member.name} 设为我`} onClick={() => studio.updateConversation({ selfId: member.id })}>设为我</button>}
              <button type="button" className="ed-btn is-square is-ghost is-danger ed-reveal" aria-label={`删除成员 ${member.name}`} title="删除成员"
                onClick={() => setFailedAt(studio.removeMember(member.id) ? null : member.id)}>{I.trash}</button>
            </div>
            {failedAt === member.id && studio.error ? <div className="ed-note is-row" role="alert">{studio.error}</div> : null}
          </div>
        ))}
        <label className="ed-member is-add">
          <span className="ed-av32 ed-plus">{I.plus}</span>
          <input className="ed-input is-quiet" value={newMember} placeholder="添加成员，输入名字后回车" aria-label="添加成员" onChange={e => setNewMember(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !isComposing(e) && newMember.trim() && studio.addMember(newMember)) setNewMember(""); }} />
        </label>
      </section>
    </div>
  );
}

// ───────── 右栏：画面 ─────────
const TIMES = [["早", "08:37"], ["午", "13:00"], ["晚", "19:30"], ["深夜", "23:15"]] as const;
const HEIGHTS = [["真机", 774], ["标准", 844]] as const;

function ViewTab({ studio, view, onView }: { studio: Studio; view: View; onView: (patch: Partial<View>) => void }) {
  const reference = studio.conversation.referenceTime;
  const local = reference ? isoToLocalInput(reference).slice(0, 16) : "";
  const setTime = (value: string) => studio.updateConversation({ referenceTime: value ? localInputToIso(value) : undefined });
  const lastAt = studio.conversation.messages.at(-1)?.timestamp;
  return (
    <div className="ed-stack">
      <section className="ed-card">
        <h3>画面里的「现在」</h3>
        <p className="ed-hint">分割线的「昨天」「周几」和底部快捷条按它算。</p>
        <input className="ed-input" type="datetime-local" aria-label="当前时间" value={local} onChange={e => setTime(e.target.value)} />
        <div className="ed-chips">
          {TIMES.map(([name, time]) => (
            <button key={time} type="button" className={`ed-chip${local.slice(11) === time ? " is-on" : ""}`} aria-pressed={local.slice(11) === time}
              // 只改时间，日期留着；没设过就用今天。
              onClick={() => setTime(`${local.slice(0, 10) || isoToLocalInput(new Date().toISOString()).slice(0, 10)}T${time}`)}>{name} {time}</button>
          ))}
          {lastAt ? <button type="button" className="ed-chip" title="最后一条消息之后一分钟" onClick={() => setTime(isoToLocalInput(new Date(Date.parse(lastAt) + 60_000).toISOString()).slice(0, 16))}>紧接最后一条</button> : null}
          <button type="button" className={`ed-chip${reference ? "" : " is-on"}`} aria-pressed={!reference} onClick={() => setTime("")}>跟随系统</button>
        </div>
      </section>
      <section className="ed-card">
        <h3>画框高度<span>{FRAME.width} × {view.frameHeight}</span></h3>
        <p className="ed-hint">窗口放不下时整体等比缩小。只存在这台电脑上，不进导出。</p>
        <div className="ed-row">
          <input className="ed-range" type="range" aria-label="画框高度" min={FRAME.min} max={FRAME.max} value={view.frameHeight} onChange={e => onView({ frameHeight: clampFrame(e.target.value) })} />
          <span className="ed-narrow"><CommitInput value={String(view.frameHeight)} inputMode="numeric" aria-label="画框高度数值" onCommit={value => onView({ frameHeight: clampFrame(value) })} /></span>
        </div>
        <div className="ed-chips">
          {HEIGHTS.map(([name, height]) => (
            <button key={height} type="button" className={`ed-chip${view.frameHeight === height ? " is-on" : ""}`} aria-pressed={view.frameHeight === height} onClick={() => onView({ frameHeight: height })}>{name} {height}</button>
          ))}
        </div>
      </section>
      <section className="ed-card">
        <h3>未读数</h3>
        <p className="ed-hint">显示在返回箭头旁边，留空不显示。</p>
        <input className="ed-input" aria-label="未读数" value={view.unread} placeholder="如：1" onChange={e => onView({ unread: e.target.value })} />
      </section>
    </div>
  );
}

export type RightTab = "message" | "chat" | "view";

function Properties({ studio, view, onView, tab, onTab, selectedId, onSelect, onDelete, picked, onPick, library }: {
  studio: Studio; view: View; onView: (patch: Partial<View>) => void; tab: RightTab; onTab: (tab: RightTab) => void;
  selectedId: string | null; onSelect: (id: string | null) => void; onDelete: (id: string) => void;
  picked: ReadonlySet<string>; onPick: (ids: Set<string>) => void; library: LibraryAccess;
}) {
  const index = studio.conversation.messages.findIndex(m => m.id === selectedId);
  const message = studio.conversation.messages[index];
  return (
    <aside className="ed-side is-right" data-testid="chat-studio-panel" aria-label="属性">
      <div className="ed-tabs"><Seg label="属性分区" value={tab} onChange={onTab} options={[["message", picked.size > 1 ? `已选 ${picked.size}` : "消息"], ["chat", "会话与成员"], ["view", "画面"]] as const} /></div>
      <div className="ed-body" data-testid="chat-studio-body">
        {tab === "message" ? picked.size > 1 ? <BulkPanel studio={studio} picked={picked} onClear={() => onPick(new Set())} />
          : message ? <Inspector key={message.id} studio={studio} message={message} index={index} onSelect={onSelect} onDelete={onDelete} library={library} />
            : <p className="ed-empty">在左边时间轴或画面上点一条消息来编辑。<br />双击文字气泡可以直接改字。</p> : null}
        {tab === "chat" ? <ChatTab studio={studio} /> : null}
        {tab === "view" ? <ViewTab studio={studio} view={view} onView={onView} /> : null}
      </div>
    </aside>
  );
}

export { Timeline, Properties, BulkPanel };

// ───────── 画面下方的输入台（新消息直接加进画面） ─────────
const emptyForm = { cover: "", author: "", location: "", multi: false, seconds: "", name: "", subtitle: "", note: "" };

/** 表情面板：账号收藏的表情包（发成「表情包」消息）+ 抖音小表情（插进文字）。 */
function EmojiPanel({ stickers, stickerState, onReload, onSticker, onEmoji }: {
  stickers: StudioSticker[]; stickerState: "idle" | "loading" | "ready" | "offline" | "error"; onReload: () => void;
  onSticker: (sticker: StudioSticker) => void; onEmoji: (code: string) => void;
}) {
  const [tab, setTab] = useState<"stickers" | "emoji">(stickers.length ? "stickers" : "emoji");
  useEffect(() => { if (stickers.length) setTab("stickers"); }, [stickers.length > 0]);
  return (
    <div className="ed-emoji" data-testid="chat-studio-emoji">
      <div className="ed-row">
        <Seg small label="表情分类" value={tab} onChange={setTab} options={[["stickers", `我收藏的${stickers.length ? ` ${stickers.length}` : ""}`], ["emoji", "小表情"]] as const} />
        <span className="ed-space" />
        {tab === "stickers" ? <button type="button" className="ed-btn is-ghost is-square" title="重新读取" aria-label="重新读取收藏的表情" onClick={onReload}>{I.refresh}</button> : null}
      </div>
      {tab === "stickers" ? stickers.length ? (
        <div className="ed-sticker-grid">
          {stickers.map(sticker => (
            <button key={sticker.id} type="button" className="ed-sticker" title="发这张表情包" onClick={() => onSticker(sticker)}><Img src={sticker.url} /></button>
          ))}
        </div>
      ) : (
        <p className="ed-hint ed-emoji-empty" data-testid="chat-studio-sticker-state">{{
          idle: "", loading: "正在读当前抖音账号收藏的表情…",
          offline: "没连上本机的工作台。从工作台打开演绎台（或先打开桌面应用）就能读到你账号收藏的表情包。",
          error: "暂时读不到收藏的表情。确认工作台里抖音已登录、开启了读取聊天，再点右上角重试。",
          ready: "这个账号还没有收藏表情包。",
        }[stickerState]}</p>
      ) : (
        <div className="ed-emoji-grid">
          {CHAT_EMOJI.map(([code, url]) => (
            <button key={code} type="button" title={code} aria-label={code} onClick={() => onEmoji(code)}><img src={url} alt="" referrerPolicy="no-referrer" /></button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Composer({ studio, selectedId, inputRef, onAdded, stickers, stickerState, onReloadStickers, library }: {
  studio: Studio; selectedId: string | null; inputRef: RefObject<HTMLTextAreaElement | null>; onAdded: (id: string) => void;
  stickers: StudioSticker[]; stickerState: "idle" | "loading" | "ready" | "offline" | "error"; onReloadStickers: () => void; library: LibraryAccess;
}) {
  const { conversation } = studio;
  const [sender, setSender] = useState("");
  const [kind, setKind] = useState<Kind>("text");
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [dragging, setDragging] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [where, setWhere] = useState<"end" | "below">("end");
  const set = (patch: Partial<typeof emptyForm>) => setForm(current => ({ ...current, ...patch }));
  const senderId = conversation.members.some(m => m.id === sender) ? sender : conversation.selfId || conversation.members[0]!.id;
  // 「我」第一，其余按最近发言。只在换会话、成员增减时重排，不然两个人轮流发时胶囊会在手底下乱跳。
  const order = useMemo(() => {
    const recent = [...new Set(conversation.messages.map(m => m.senderId).reverse())];
    const rank = (id: string) => id === conversation.selfId ? -1 : recent.includes(id) ? recent.indexOf(id) : recent.length;
    return [...conversation.members].sort((a, b) => rank(a.id) - rank(b.id)).map(m => m.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, conversation.members.length, conversation.selfId]);
  const members = order.map(id => conversation.members.find(m => m.id === id)).filter(m => m !== undefined);
  const shown = members.slice(0, 6);
  if (members.length > 6 && !shown.some(m => m.id === senderId)) shown[5] = members.find(m => m.id === senderId)!;

  const selectedIndex = conversation.messages.findIndex(m => m.id === selectedId);
  const below = where === "below" && selectedIndex >= 0;
  /** 一次加一条或几条，时间跟上面那条走，这样不会凭空多出一条时间分割线。 */
  function add(inputs: NewMessage[]) {
    const index = below ? selectedIndex + 1 : conversation.messages.length;
    const timestamp = conversation.messages[index - 1]?.timestamp ?? conversation.referenceTime;
    const last = studio.insertMessages(index, inputs.map(input => ({ senderId, timestamp, ...input })));
    if (last) onAdded(last);
    return Boolean(last);
  }
  /** 先发图片，再发文字。 */
  function send() {
    const body = text.trim();
    const inputs: NewMessage[] = images.map(mediaUrl => ({ type: "image", mediaUrl }));
    if (body) inputs.push({ type: kind === "system" ? "system" : "text", text: body });
    if (inputs.length && add(inputs)) { setText(""); setImages([]); }
    inputRef.current?.focus();
  }
  function addCard() {
    const seconds = Math.max(0, Number(form.seconds || (kind === "voice" ? 5 : 60)) || 0);
    const work = { coverUrl: form.cover || null, author: form.author || null };
    const cards: Partial<Record<Kind, NewMessage>> = {
      "share:video": { type: "share", share: { kind: "video", ...work, ...(form.location ? { location: form.location } : {}) } },
      "share:photo": { type: "share", share: { kind: "photo", ...work, multiImage: form.multi } },
      "share:profile": { type: "share", share: { kind: "profile", authorAvatarUrl: form.cover, title: form.name || null, ...(form.subtitle ? { subtitle: form.subtitle } : {}) } },
      "share:unavailable": { type: "share", share: { kind: "unavailable" } },
      voice: { type: "voice", callDurationSeconds: seconds, text: form.note, ...(form.note ? { voiceTranscription: { status: "done" } } : {}) },
      call: { type: "call", callDurationSeconds: seconds },
      sticker: { type: "sticker", mediaUrl: form.cover || undefined },
      video: { type: "video", posterUrl: form.cover || undefined },
      comment: { type: "comment", text: form.note, comment: { author: form.name || null, text: form.note || null } },
    };
    const card = cards[kind];
    if (card && add([card])) setForm(emptyForm);
  }
  const hasCover = kind === "share:video" || kind === "share:photo" || kind === "share:profile" || kind === "sticker" || kind === "video";
  async function takeImages(files: File[]) {
    if (hasCover) return set({ cover: await compressImage(files[0]!, kind === "share:profile" ? AVATAR_PX : IMAGE_PX) });
    const urls = await Promise.all(files.map(file => compressImage(file, IMAGE_PX)));
    setImages(current => [...current, ...urls]);
  }
  const onDrop = (e: DragEvent) => {
    setDragging(false);
    const files = imagesFrom(e.dataTransfer);
    if (!files.length) return;
    e.preventDefault();
    void takeImages(files);
  };
  const insertEmoji = (code: string) => {
    const box = inputRef.current;
    const at = box?.selectionStart ?? text.length, end = box?.selectionEnd ?? text.length;
    setText(text.slice(0, at) + code + text.slice(end));
    requestAnimationFrame(() => { box?.focus(); box?.setSelectionRange(at + code.length, at + code.length); });
  };

  const input = (label: string, key: "author" | "location" | "name" | "subtitle" | "note" | "seconds", placeholder = "") => (
    <input className="ed-input" aria-label={label} placeholder={placeholder || label} value={form[key]} inputMode={key === "seconds" ? "numeric" : undefined} onChange={e => set({ [key]: e.target.value })} />
  );
  const addButton = <button type="button" className="ed-btn is-primary" data-testid="chat-studio-add-card" onClick={addCard}>添加</button>;
  // 从内容库挑一条直接加成分享卡；地点、多图标记这些演绎时手填的跟着下面的表单走
  const fromLibrary = (kind: "video" | "photo") => (
    <div className="ed-row">
      <Popover button={<>{I.search}从内容库选{kind === "photo" ? "图文" : "视频"}</>} buttonClass="ed-btn is-primary" width={340} up label="从内容库选">
        {close => <LibraryPicker library={library} kind={kind} onPick={item => {
          if (add([{ type: "share", share: { ...shareFromLibrary(item), ...(form.location ? { location: form.location } : {}), ...(kind === "photo" ? { multiImage: form.multi } : {}) } }])) setForm(emptyForm);
          close();
        }} />}
      </Popover>
      <span className="ed-hint">或者下面手填</span>
    </div>
  );
  const cover = (label: string, round?: boolean) => <ImageField label={label} round={round} max={round ? AVATAR_PX : IMAGE_PX} value={form.cover} onChange={value => set({ cover: value })} />;
  const forms: Partial<Record<Kind, ReactNode>> = {
    image: (
      <div className="ed-row">
        <FilePick label="选择图片" max={IMAGE_PX} multiple onPick={url => setImages(current => [...current, url])}>{I.image}选择图片</FilePick>
        <span className="ed-hint">也可以在输入框里粘贴，或把图片拖进来</span>
      </div>
    ),
    "share:video": <>{fromLibrary("video")}{cover("封面")}<div className="ed-row">{input("作者", "author")}{input("地点", "location", "地点（可选）")}{addButton}</div></>,
    "share:photo": (
      <>{fromLibrary("photo")}{cover("封面")}<div className="ed-row">{input("作者", "author")}
        <label className="ed-switch"><input type="checkbox" checked={form.multi} onChange={e => set({ multi: e.target.checked })} />多图标记</label>{addButton}</div></>
    ),
    "share:profile": <>{cover("头像", true)}<div className="ed-row">{input("昵称", "name")}{input("副标题", "subtitle", "如：粉丝 93")}{addButton}</div></>,
    voice: <div className="ed-row"><span className="ed-narrow">{input("时长（秒）", "seconds", "5 秒")}</span>{input("转写文字", "note", "转写文字（可选）")}{addButton}</div>,
    sticker: <div className="ed-row">{cover("表情图")}{addButton}</div>,
    video: <div className="ed-row">{cover("封面")}{addButton}</div>,
    "share:unavailable": <div className="ed-row"><span className="ed-hint is-grow">一张灰色的「视频无法查看」卡片</span>{addButton}</div>,
    comment: <div className="ed-row"><span className="ed-narrow is-name">{input("评论者", "name")}</span>{input("评论文字", "note")}{addButton}</div>,
    call: <div className="ed-row"><span className="ed-narrow">{input("时长（秒）", "seconds", "60 秒")}</span><span className="ed-hint is-grow">通话时长</span>{addButton}</div>,
  };
  const inMore = MORE_KINDS.some(([key]) => key === kind);
  const senderChip = (member: StudioConversation["members"][number], close?: () => void) => (
    <button key={member.id} type="button" className={`ed-chip is-person${member.id === senderId ? " is-on" : ""}`} aria-pressed={member.id === senderId} title={member.name}
      onClick={() => { setSender(member.id); close?.(); }}>
      <Avatar src={member.avatar} className="cs-avatar ed-av20" /><span>{close ? member.name : short(member.name)}</span>
      {member.id === conversation.selfId && member.name !== "我" ? <i className="ed-me">我</i> : null}
    </button>
  );

  return (
    <div className={`ed-composer${dragging ? " is-drag" : ""}`} data-testid="chat-studio-composer"
      onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }} onDrop={onDrop}
      onPaste={e => {
        const files = imagesFrom(e.clipboardData);
        if (!files.length || e.defaultPrevented) return;
        e.preventDefault();
        void takeImages(files);
      }}
      onKeyDown={e => { if (e.key === "Enter" && !isComposing(e) && e.target instanceof HTMLInputElement && e.target.type !== "file" && forms[kind] && kind !== "image") { e.preventDefault(); addCard(); } }}>
      <div className="ed-composer-top">
        <div className="ed-senders" aria-label="以谁的身份发">
          {shown.map(member => senderChip(member))}
          {members.length > 6 ? (
            <Popover button={<>全部{I.chevron}</>} buttonClass="ed-chip" label="全部成员" up width={240}>
              {close => <div className="ed-menu is-scroll">{members.map(member => senderChip(member, close))}</div>}
            </Popover>
          ) : null}
        </div>
        {selectedIndex >= 0 ? <Seg small label="加到哪里" value={below && where === "below" ? "below" : "end"} onChange={setWhere} options={[["end", "加到末尾"], ["below", "加到选中那条下面"]] as const} /> : null}
      </div>
      <div className="ed-kinds" aria-label="消息类型">
        {MAIN_KINDS.map(([key, name]) => (
          <button key={key} type="button" className={`ed-chip${key === kind ? " is-on" : ""}`} aria-pressed={key === kind} onClick={() => setKind(key)}>{kindIcon(key)}{name}</button>
        ))}
        <Popover button={<>{inMore ? kindIcon(kind) : null}{inMore ? kindName(kind) : "更多"}{I.chevron}</>} buttonClass={`ed-chip${inMore ? " is-on" : ""}`} label="更多类型" up width={176}>
          {close => (
            <div className="ed-menu">
              {MORE_KINDS.map(([key, name]) => (
                <button key={key} type="button" className={key === kind ? "is-on" : undefined} onClick={() => { setKind(key); close(); }}>{kindIcon(key)}{name}</button>
              ))}
            </div>
          )}
        </Popover>
      </div>
      {forms[kind] ? <div className="ed-card-form" data-testid="chat-studio-card-form">{forms[kind]}</div> : null}
      {emojiOpen ? <EmojiPanel stickers={stickers} stickerState={stickerState} onReload={onReloadStickers} onEmoji={insertEmoji}
        onSticker={sticker => add([{ type: "sticker", mediaUrl: sticker.url }])} /> : null}
      <div className="ed-inputbox">
        {images.length ? (
          <div className="ed-thumbs">
            {images.map((url, i) => (
              <span key={i} className="ed-thumb is-big"><img src={url} alt="" />
                <button type="button" aria-label="移除这张图片" onClick={() => setImages(images.filter((_, at) => at !== i))}>{I.x}</button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="ed-inputrow">
          <button type="button" className={`ed-btn is-square is-ghost${emojiOpen ? " is-open" : ""}`} aria-label="表情" aria-expanded={emojiOpen} title="表情包和小表情"
            data-testid="chat-studio-emoji-toggle" onClick={() => setEmojiOpen(!emojiOpen)}>{I.smile}</button>
          <div className="ed-grow" data-value={`${text}​`}>
            <textarea ref={inputRef} rows={1} value={text} aria-label="消息内容" data-testid="chat-studio-input"
              placeholder={kind === "system" ? "输入系统提示，回车添加" : "输入消息，回车加到画面，Shift + 回车换行"}
              onChange={e => setText(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !isComposing(e)) { e.preventDefault(); send(); } }} />
          </div>
          <button type="button" className="ed-btn is-primary is-square" aria-label="发送" title="加到画面（回车）" data-testid="chat-studio-send" disabled={!text.trim() && !images.length} onClick={send}>{I.send}</button>
        </div>
      </div>
    </div>
  );
}

export type { Range };
