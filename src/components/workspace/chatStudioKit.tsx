import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ChatMessageType } from "../../domain/chatRecords";
import type { StudioConversation, StudioMessage, StudioMessageInput, StudioShare } from "../../services/chatStudio";
import type { useChatStudio } from "./useChatStudio";

/** 信息演绎台里画面和编辑面板共用的东西：类型清单、图片压缩、头像，以及编辑器的图标和小控件。 */

export type Studio = ReturnType<typeof useChatStudio>;
export const AVATAR_PX = 128;
export const IMAGE_PX = 720;
export const THUMB_PX = 160;

/** 类型清单：[数据里的类型, 短名（胶囊和下拉用）, 全名（目录预览用）, 图标]。前 6 个常用，后 6 个收在「更多」里。数据里只有这 12 种。 */
export const KINDS = [
  ["text", "文字", "文字", "text"], ["image", "图片", "图片", "image"], ["share:video", "视频", "视频分享", "video"],
  ["share:photo", "图文", "图文分享", "album"], ["voice", "语音", "语音", "mic"], ["share:profile", "名片", "用户名片", "card"],
  ["sticker", "表情", "表情", "smile"], ["video", "本地视频", "本地视频", "film"], ["share:unavailable", "视频无法查看", "视频无法查看", "slash"],
  ["comment", "评论分享", "评论分享", "comment"], ["call", "通话", "通话", "phone"], ["system", "系统提示", "系统提示", "info"],
] as const;
export const MAIN_KINDS = KINDS.slice(0, 6);
export const MORE_KINDS = KINDS.slice(6);
export type Kind = (typeof KINDS)[number][0] | "unknown";
export type ShareKind = NonNullable<StudioShare["kind"]>;
/** 没有 kind 的旧分享按视频分享算。 */
export const kindOf = (message: Pick<StudioMessage, "type" | "share">): Kind =>
  message.type === "share" ? `share:${message.share?.kind ?? "video"}` : message.type;
export const kindName = (kind: Kind, full = false) => KINDS.find(([key]) => key === kind)?.[full ? 2 : 1] ?? "其他";
/** 这几种的 share 说的是同一件事（一个作品），互相切换时标题、封面、作者照搬。名片和「视频无法查看」的标题是别的意思。 */
const isWork = (kind: Kind) => kind === "share:video" || kind === "share:photo" || kind === "comment";
// ponytail: 切到别的类型前的作品信息只在这次打开里记着，刷新就忘；要跨刷新得让数据层存。
const rememberedWork = new Map<string, StudioShare>();

/** 换类型时技术那边只留发送者、时间和引用，其余要跟新类型一起传：文字、能通用的图、时长，以及作品信息。 */
export function switchKindPatch(message: StudioMessage, next: Kind): Partial<StudioMessageInput> {
  const current = kindOf(message);
  // 评论分享的来源作品没有地点和作者头像，所以和之前记的合并，别把它们冲掉。
  if (isWork(current) && message.share) rememberedWork.set(message.id, { ...rememberedWork.get(message.id), ...message.share });
  const work = isWork(next) ? rememberedWork.get(message.id) : undefined;
  const picture = message.type === "video" ? message.posterUrl : message.type === "share" || message.type === "comment" ? message.share?.coverUrl : message.mediaUrl;
  const patch: Partial<StudioMessageInput> = { type: next.startsWith("share:") ? "share" : next as ChatMessageType, text: message.text };
  if (next === "image" || next === "sticker") patch.mediaUrl = picture ?? undefined;
  if (next === "video") patch.posterUrl = picture ?? undefined;
  if (next === "voice" || next === "call" || next === "video") patch.callDurationSeconds = message.callDurationSeconds;
  if (next.startsWith("share:") || next === "comment") {
    patch.share = {
      ...(next.startsWith("share:") ? { kind: next.slice(6) as ShareKind } : {}),
      ...(work ? { title: work.title, author: work.author, url: work.url, coverUrl: work.coverUrl } : isWork(next) ? { coverUrl: picture ?? null } : {}),
      ...(work && next !== "comment" ? { authorAvatarUrl: work.authorAvatarUrl, location: work.location } : {}),
    };
  }
  return patch;
}

/** 上传前在浏览器里缩小，免得 data URL 撑爆本地存储。 */
export async function compressImage(file: Blob, max: number): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/webp", 0.82);
}
/** 粘贴板或拖进来的东西里的图片文件。 */
export const imagesFrom = (data: DataTransfer | null) => [...data?.files ?? []].filter(file => file.type.startsWith("image/"));
/** 中文输入法正在组词时按的 Enter 是「上屏」，不是发送。 */
export const isComposing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

/** 只存在本机的画面设置，不进导出。旧版存过的状态栏开关和时间直接忽略。 */
export type View = { unread: string; frameHeight: number };
export const viewKey = "douyin.chat-studio.view.v1";
export const FRAME = { width: 390, height: 844, min: 600, max: 1000 };
export const clampFrame = (value: unknown) => Math.min(FRAME.max, Math.max(FRAME.min, Math.round(Number(value)) || FRAME.height));
export function loadView(): View {
  try {
    const saved = JSON.parse(localStorage.getItem(viewKey) ?? "{}");
    return { unread: String(saved.unread ?? ""), frameHeight: clampFrame(saved.frameHeight) };
  } catch { return { unread: "", frameHeight: FRAME.height }; }
}

/** 顶部栏头像：自定义的优先；单聊里知道谁是「我」、对面又只有一个人时跟着对方；否则不猜。算出来的不存回草稿。 */
export function headerAvatar(conversation: StudioConversation): { src: string; source: string; other?: StudioConversation["members"][number] } {
  const others = conversation.type === "direct" && conversation.selfId ? conversation.members.filter(m => m.id !== conversation.selfId) : [];
  const other = others.length === 1 ? others[0] : undefined;
  if (conversation.avatar) return { src: conversation.avatar, source: "自定义头像", other };
  if (other) return { src: other.avatar, source: `跟随对方「${other.name}」${other.avatar ? "" : "（对方还没有头像）"}`, other };
  return { src: "", source: conversation.type === "group" ? "缺省头像（群聊请上传或点选）" : conversation.selfId ? "缺省头像" : "缺省头像（没选谁是「我」，不猜对方）" };
}

/** 所有图片都走这里：不带 Referer；加载失败换成占位，地址一变就重新试。 */
export function Img({ src, className, fallback = null }: { src?: string | null; className?: string; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <>{fallback}</>;
  return <img className={className} src={src} alt="" referrerPolicy="no-referrer" draggable={false} onError={() => setFailed(src)} />;
}
const person = <svg className="cs-avatar" viewBox="0 0 38 38" aria-hidden><circle cx="19" cy="14.500" r="6.800" fill="#f4f4f4" /><path d="M5.500 34a13.500 11 0 0 1 27 0v4h-27Z" fill="#f4f4f4" /></svg>;
export function Avatar({ src, className = "cs-avatar" }: { src?: string | null; className?: string }) {
  return <Img src={src} className={className} fallback={<span className={className}>{person}</span>} />;
}

// ───────── 编辑器图标：16px、线宽 1.5、颜色跟文字 ─────────
const ic = (children: ReactNode) => (
  <svg className="ed-ic" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
export const I = {
  import: ic(<path d="M8 2v8m0 0L5 7m3 3 3-3M2.500 10.500v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />),
  export: ic(<path d="M8 10V2m0 0L5 5m3-3 3 3M2.500 10.500v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />),
  plus: ic(<path d="M8 3v10M3 8h10" />),
  chevron: ic(<path d="m4.500 6.500 3.500 3.500 3.500-3.500" />),
  up: ic(<path d="M8 13V3m0 0L4 7m4-4 4 4" />),
  down: ic(<path d="M8 3v10m0 0 4-4m-4 4L4 9" />),
  left: ic(<path d="M10 4 6 8l4 4" />),
  right: ic(<path d="m6 4 4 4-4 4" />),
  trash: ic(<path d="M3 4.500h10M6.500 4.500V3h3v1.500M4.500 4.500l.5 8a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1l.5-8M6.750 7v4M9.250 7v4" />),
  x: ic(<path d="m4.500 4.500 7 7m0-7-7 7" />),
  send: ic(<path d="M8 13V3m0 0L4 7m4-4 4 4" />),
  screen: ic(<><rect x="4.500" y="1.500" width="7" height="13" rx="1.500" /><path d="M7.250 12.250h1.500" /></>),
  list: ic(<path d="M5.500 4h8M5.500 8h8M5.500 12h8M2.500 4h.010M2.500 8h.010M2.500 12h.010" />),
  search: ic(<><circle cx="7" cy="7" r="4.250" /><path d="m10.250 10.250 3.250 3.250" /></>),
  file: ic(<><path d="M9 2H4.500a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5.500L9 2Z" /><path d="M9 2v3.500h3.500" /></>),
  text: ic(<path d="M3.500 4.500V3h9v1.500M8 3v10m-1.750 0h3.500" />),
  image: ic(<><rect x="2" y="3" width="12" height="10" rx="1.500" /><circle cx="5.750" cy="6.500" r="1" /><path d="m2.500 11.500 3.500-3 2.500 2 2-1.500 3 2.500" /></>),
  video: ic(<><rect x="2" y="3" width="12" height="10" rx="1.500" /><path d="M6.750 6v4l3.500-2-3.500-2Z" /></>),
  album: ic(<><rect x="2" y="4.500" width="9.500" height="9.500" rx="1.500" /><path d="M5 2h7.500A1.500 1.500 0 0 1 14 3.500V11" /></>),
  mic: ic(<><rect x="6" y="2" width="4" height="7" rx="2" /><path d="M3.500 7.500a4.500 4.500 0 0 0 9 0M8 12v2" /></>),
  card: ic(<><rect x="1.500" y="3" width="13" height="10" rx="1.500" /><circle cx="5.500" cy="7" r="1.500" /><path d="M3.500 11c.3-1 1-1.500 2-1.500s1.700.5 2 1.500M10 6.500h2.500M10 9h2.500" /></>),
  smile: ic(<><circle cx="8" cy="8" r="6" /><path d="M5.500 9.500a3 3 0 0 0 5 0M6 6.500h.010M10 6.500h.010" /></>),
  film: ic(<><rect x="2" y="2.500" width="12" height="11" rx="1.500" /><path d="M5 2.500v11M11 2.500v11M2 8h12M2 5.250h3M2 10.750h3M11 5.250h3M11 10.750h3" /></>),
  slash: ic(<><rect x="2" y="3" width="12" height="10" rx="1.500" /><path d="m5.500 5.500 5 5" /></>),
  comment: ic(<path d="M2.500 4A1.500 1.500 0 0 1 4 2.500h8A1.500 1.500 0 0 1 13.500 4v5.500A1.500 1.500 0 0 1 12 11H7l-3 2.500V11a1.500 1.500 0 0 1-1.500-1.500V4Z" />),
  phone: ic(<path d="M3.200 2.500h2.300l1 2.700-1.400 1c.7 1.500 1.700 2.500 3.200 3.200l1-1.400 2.700 1v2.300a1 1 0 0 1-1.100 1C6.600 12 4 9.400 2.200 3.600a1 1 0 0 1 1-1.100Z" />),
  info: ic(<><circle cx="8" cy="8" r="6" /><path d="M8 7.250v3.500M8 5.250h.010" /></>),
  undo: ic(<path d="M5.500 4 2.500 7l3 3M2.500 7h7a4 4 0 0 1 0 8H7" />),
  redo: ic(<path d="m10.500 4 3 3-3 3M13.500 7h-7a4 4 0 0 0 0 8H9" />),
  calendar: ic(<><rect x="2" y="3" width="12" height="11" rx="1.500" /><path d="M2 6.500h12M5.500 1.500v3M10.500 1.500v3" /></>),
  sort: ic(<path d="M5 2.500v11m0 0-2.500-2.500M5 13.500l2.500-2.500M11 13.500v-11m0 0L8.500 5M11 2.500 13.500 5" />),
  first: ic(<path d="M3.500 3v10M12 4 8 8l4 4" />),
  last: ic(<path d="M12.500 3v10M4 4l4 4-4 4" />),
  link: ic(<><path d="M6.500 9.500a3 3 0 0 0 4.200.2l2-2a3 3 0 0 0-4.200-4.200l-.700.700" /><path d="M9.500 6.500a3 3 0 0 0-4.200-.2l-2 2a3 3 0 0 0 4.200 4.200l.700-.700" /></>),
  refresh: ic(<path d="M13 3v3.500H9.500M3 13V9.500h3.500M12.400 6.500A5 5 0 0 0 3.500 5M3.600 9.500A5 5 0 0 0 12.500 11" />),
};
export const kindIcon = (kind: Kind) => I[KINDS.find(([key]) => key === kind)?.[3] ?? "info"];

// ───────── 编辑器小控件 ─────────
/** 弹层：点按钮打开，点别处或按 Esc 关上。 */
export function Popover({ button, buttonClass = "ed-btn", label, up, right, width, children }: {
  button: ReactNode; buttonClass?: string; label?: string; up?: boolean; right?: boolean; width?: number; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="ed-pop-anchor" ref={root}>
      <button type="button" className={`${buttonClass}${open ? " is-open" : ""}`} aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}>{button}</button>
      {open ? <div className={`ed-pop${up ? " is-up" : ""}${right ? " is-right" : ""}`} role="dialog" style={{ width }}>{children(() => setOpen(false))}</div> : null}
    </div>
  );
}

export function Field({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <label className={`ed-field${wide ? " is-wide" : ""}`}><span>{label}</span>{children}</label>;
}

/** 失焦才提交：成员名不能为空，逐字提交会让人没法清空重打。 */
export function CommitInput({ value, onCommit, className = "ed-input", ...rest }: {
  value: string; onCommit: (value: string) => void; className?: string; placeholder?: string; "aria-label"?: string; inputMode?: "numeric"; "data-main"?: boolean;
}) {
  return <input key={value} className={className} defaultValue={value} {...rest}
    onBlur={e => { if (e.target.value !== value) onCommit(e.target.value); }}
    onKeyDown={e => { if (e.key === "Enter" && !isComposing(e)) e.currentTarget.blur(); }} />;
}

/** 选图片文件的按钮：真正的 input 藏着但还能用键盘聚焦。 */
export function FilePick({ children, className = "ed-btn", label, max, multiple, onPick }: {
  children: ReactNode; className?: string; label: string; max: number; multiple?: boolean; onPick: (dataUrl: string) => void;
}) {
  return (
    <label className={`${className} ed-file`} title={label}>
      {children}
      <input type="file" accept="image/*" aria-label={label} multiple={multiple} onChange={async e => {
        const files = [...e.target.files ?? []];
        e.target.value = "";
        for (const file of files) onPick(await compressImage(file, max));
      }} />
    </label>
  );
}

/** 一张图：缩略图 + 地址框（也能直接粘贴图片）+ 上传 + 移除。 */
export function ImageField({ value, onChange, label, max = IMAGE_PX, round, main }: {
  value?: string | null; onChange: (value: string) => void; label: string; max?: number; round?: boolean; main?: boolean;
}) {
  const uploaded = value?.startsWith("data:");
  return (
    <div className="ed-image">
      <span className={`ed-thumb${round ? " is-round" : ""}`}><Img src={value} fallback={round ? I.card : I.image} /></span>
      <input className="ed-input" aria-label={label} data-main={main || undefined} value={uploaded ? "" : value ?? ""}
        placeholder={uploaded ? "已上传，可粘贴图片替换" : "粘贴图片或填地址"} onChange={e => onChange(e.target.value)}
        onPaste={async e => {
          const [file] = imagesFrom(e.clipboardData);
          if (!file) return;
          e.preventDefault();
          onChange(await compressImage(file, max));
        }} />
      <FilePick className="ed-btn is-square" label={`上传${label}`} max={max} onPick={onChange}>{I.export}</FilePick>
      {value ? <button type="button" className="ed-btn is-square is-ghost" aria-label={`移除${label}`} title="移除" onClick={() => onChange("")}>{I.x}</button> : null}
    </div>
  );
}
