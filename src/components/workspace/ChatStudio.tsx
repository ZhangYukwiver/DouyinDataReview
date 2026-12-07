import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { loadStudioEmojiUrls, splitChatEmoji } from "../../domain/chatEmoji";
import type { ChatSendConnection } from "../../services/chatSend";
import { getStudioActionBarItems } from "../../services/chatStudioActionBar";
import { loadAccountStickers, type StudioHandoff, type StudioSticker } from "../../services/chatStudioBridge";
import { isPhotoItem, linkSharesToLibrary, parseStudioImport, type StudioConversation, type StudioLibraryItem, type StudioMessage } from "../../services/chatStudio";
import { loadCollectorVideo } from "../../services/localCollector";
import { RecordVideoPlayer } from "./RecordVideoPlayer";
import { workspaceRequest } from "../../services/contentWorkspace";
import { foldsWithPrevious, formatChatTime, showsTimeDivider } from "./chatStudioTime";
import { Avatar, FRAME, I, Img, Popover, headerAvatar, isComposing, loadView, viewKey, type View } from "./chatStudioKit";
import { Composer, ImportPop, NewPop, Properties, Timeline, type LibraryAccess, type RightTab } from "./ChatStudioPanel";
import { useChatStudio } from "./useChatStudio";
import "./ChatStudio.css";

/** 信息演绎台（工作台「聊天 › 演绎台」页签）：左边消息时间轴、中间仿抖音私信画面（下面是输入台）、右边属性。聊天页能直接把会话带进来。 */

const clock = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

// ───────── 图标（照抖音截图自己画的，都只是装饰，不做成按钮） ─────────
const svg = (width: number, height: number, children: ReactNode, stroke = 0) => (
  <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden {...(stroke
    ? { fill: "none", stroke: "currentColor", strokeWidth: stroke, strokeLinecap: "round", strokeLinejoin: "round" } as const
    : { fill: "currentColor" })}>{children}</svg>
);
const icons = {
  back: svg(9, 16, <path d="M8 1 1.200 8 8 15" />, 1.7),
  phone: svg(22, 22, <path d="M4.800 2.200c1-.9 2.400-.8 3.100.3l1.500 2.400c.6.9.4 2.100-.4 2.800l-1 .8c1 2.100 2.900 4 5 5.100l.9-1c.7-.8 1.900-1 2.800-.4l2.400 1.500c1.100.7 1.200 2.100.3 3.100l-.9.9c-1.300 1.400-3.300 1.600-5.100.8C8.600 16.200 5.400 13 3.200 8.200c-.8-1.800-.600-3.800.7-5.100Z" />, 2),
  more: svg(20, 5, <><circle cx="2.200" cy="2.500" r="2.100" /><circle cx="10" cy="2.500" r="2.100" /><circle cx="17.800" cy="2.500" r="2.100" /></>),
  up: svg(9, 6, <path d="M4.500.6 8.600 5.500H.4Z" />),
  spark: svg(12, 15, <path d="M6.500 0C7 2.600 11.500 5 11.500 9.500a5.500 5.500 0 0 1-11 0C.5 7.700 1.400 6.100 2.600 5c.2 1.300.8 2.100 1.500 2.400C3.700 4.600 4.700 1.700 6.500 0Z" />),
  play: <svg width="22" height="27" viewBox="0 0 22 27" aria-hidden><path d="M1 3.200C1 1.500 2.800.5 4.300 1.400l15.400 9.900c1.300.9 1.300 2.800 0 3.600L4.300 24.800C2.800 25.700 1 24.700 1 23Z" fill="rgb(255 255 255 / 82%)" /></svg>,
  smallPlay: svg(9, 10, <path d="M.5 1.300C.5.5 1.300.1 2 .5l5.900 3.700c.6.4.6 1.300 0 1.700L2 9.500C1.300 9.900.5 9.500.5 8.700Z" />),
  wave: svg(76, 27, [8, 13, 26, 26, 26, 26, 26, 26, 8, 4, 13, 4, 20, 26, 26].map((h, i) =>
    <rect key={i} x={i * 5.2} y={(27 - h) / 2} width="2.200" height={h} rx="1.100" />)),
  call: svg(20, 20, <path d="M4.300 1.600c.9-.9 2.300-.8 3 .2l1.500 2.300c.6.9.4 2-.4 2.700l-.9.800c.9 2 2.700 3.900 4.800 5l.9-1c.7-.8 1.800-1 2.700-.4l2.300 1.500c1 .7 1.200 2.100.3 3l-.9 1c-1.300 1.300-3.200 1.500-4.900.8C7.900 15.400 4.800 12.200 2.700 7.600c-.8-1.800-.6-3.700.7-5Z" />, 1.6),
  // 输入栏四个图标是自己画的（抖音没有能单独取到的官方图），按图 2 量：田字 22.4×22.7，圆圈外径 27.1，线宽都是 1.81。
  grid: svg(22.4, 22.7, <><rect x=".9" y="1.300" width="7.900" height="7.900" rx="2.300" /><rect x=".9" y="13.900" width="7.900" height="7.900" rx="2.300" /><rect x="13.200" y="13.900" width="7.900" height="7.900" rx="2.300" /><rect x="13.300" y="1.600" width="7.400" height="7.400" rx="2.100" transform="rotate(45 17 5.300)" /></>, 1.81),
  voice: svg(27.1, 27.1, <><circle cx="13.550" cy="13.550" r="12.640" /><circle cx="9" cy="13.550" r="1.250" fill="currentColor" stroke="none" /><path d="M12.300 10.200a4.700 4.700 0 0 1 0 6.700M15.150 7.400a8.700 8.700 0 0 1 0 12.300" /></>, 1.81),
  emoji: svg(27.1, 27.1, <><circle cx="13.550" cy="13.550" r="12.640" /><ellipse cx="9" cy="10.300" rx="1.700" ry="2.250" fill="currentColor" stroke="none" /><ellipse cx="18.100" cy="10.300" rx="1.700" ry="2.250" fill="currentColor" stroke="none" /><path d="M10.100 14.800h6.900a3.450 3.250 0 0 1-6.900 0Z" fill="currentColor" stroke="none" /></>, 1.81),
  plus: svg(27.1, 27.1, <><circle cx="13.550" cy="13.550" r="12.640" /><path d="M13.550 6.850v13.400M6.850 13.550h13.400" /></>, 1.81),
  image: svg(26, 22, <><rect x="1" y="1" width="24" height="20" rx="3.500" /><circle cx="8" cy="7.500" r="2" /><path d="m2 18 6.500-6 4.500 4 3.500-3 7.500 6" /></>, 1.6),
  pin: svg(12, 16, <path fillRule="evenodd" d="M6 0a6 6 0 0 1 6 6c0 3.700-3.500 7.300-6 9.800C3.500 13.300 0 9.700 0 6a6 6 0 0 1 6-6Zm0 3.700a2.300 2.300 0 1 0 0 4.600 2.300 2.300 0 0 0 0-4.600Z" />),
  multi: <svg width="17" height="17" viewBox="0 0 17 17" aria-hidden><rect width="13.500" height="13.500" rx="3.800" fill="#fff" /><path d="M15.800 4.500v7.800a3.500 3.500 0 0 1-3.500 3.500H4.500" fill="none" stroke="#fff" strokeWidth="1.500" strokeLinecap="round" /></svg>,
};
const TABS = ["聊天", "公告", "置顶", "收藏", "设置"];
// ───────── 快捷条：按钮、图标、顺序全由 getStudioActionBarItems() 按官方配置算，这里只管画和什么时候重算 ─────────
/** 快捷条换档的本地时刻（秒）：01:30、05:30、12:00、18:00、21:30。 */
const BAR_SWITCH = [5400, 19800, 43200, 64800, 77400];
function msToNextBarSwitch(now = new Date()) {
  const s = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const next = BAR_SWITCH.find(b => b > s) ?? BAR_SWITCH[0]! + 86400;
  return (next - s) * 1000 - now.getMilliseconds() + 50;
}

// ───────── 手机画面 ─────────
/** 文字里的 [捂脸] 这类代码换成抖音小表情图，和真机一样；没收录的原样显示。 */
function EmojiText({ text }: { text: string }) {
  const parts = splitChatEmoji(text);
  if (!parts.some(part => "emoji" in part)) return <>{text}</>;
  return <>{parts.map((part, i) => "emoji" in part ? <img key={i} className="cs-inline-emoji" src={part.url} alt={part.emoji} referrerPolicy="no-referrer" draggable={false} /> : part.text)}</>;
}

/** 视频消息、视频分享、图文分享共用的封面卡。卡上不写标题（真机上那些字是视频画面里的字幕）。
    封面一律按图片加载，不看地址后缀；只有独立视频消息在没有封面图时才用 video 取首帧。没图或加载失败就是深色底加播放图标。 */
function CoverCard({ photo, cover, video, author, authorAvatar, multi, location }: {
  photo?: boolean; cover?: string | null; video?: string | null; author?: string | null; authorAvatar?: string | null; multi?: boolean; location?: string;
}) {
  const play = <span className="cs-play">{icons.play}</span>;
  return (
    <div className={photo ? "cs-card is-photo" : "cs-card"}>
      <div className="cs-cover">
        <Img src={cover} fallback={<>{video ? <video src={video} preload="metadata" muted playsInline /> : null}{photo ? play : null}</>} />
        {photo ? null : play}
        {multi ? <span className="cs-photo-multi">{icons.multi}</span> : null}
        {author ? <div className="cs-video-author"><Avatar src={authorAvatar} /><span>{author}</span></div> : null}
      </div>
      {location ? <div className="cs-place">{icons.pin}<span>{location}</span></div> : null}
    </div>
  );
}

function MessageBody({ message }: { message: StudioMessage }) {
  switch (message.type) {
    case "image": case "sticker": {
      const sticker = message.type === "sticker";
      return (
        <div className={sticker ? "cs-sticker" : "cs-media"}>
          <Img src={message.mediaUrl} fallback={<div className={`cs-media-empty${sticker ? " is-sticker" : ""}`}>{icons.image}</div>} />
        </div>
      );
    }
    case "video": {
      // 早期草稿把封面图存在 mediaUrl 里。
      const legacy = !message.posterUrl && message.mediaUrl?.startsWith("data:image");
      return <CoverCard cover={legacy ? message.mediaUrl : message.posterUrl} video={legacy ? null : message.mediaUrl} />;
    }
    case "share": {
      const share = message.share;
      if (share?.kind === "profile") return (
        <div className="cs-profile">
          <Avatar src={share.authorAvatarUrl} />
          <div className="cs-profile-text">
            <b className={share.title ? undefined : "is-empty"}>{share.title || "用户昵称"}</b>
            {share.subtitle ? <span>{share.subtitle}</span> : null}
          </div>
          <span className="cs-profile-follow">{share.buttonText || "已关注"}</span>
        </div>
      );
      if (share?.kind === "unavailable") return <div className="cs-unavailable"><b>{share.title}</b><span>{share.subtitle}</span></div>;
      return <CoverCard photo={share?.kind === "photo"} cover={share?.coverUrl} author={share?.author} authorAvatar={share?.authorAvatarUrl}
        multi={share?.kind === "photo" && share.multiImage} location={share?.location} />;
    }
    case "comment": {
      const { share, comment } = message;
      return (
        <div className="cs-comment">
          <div className="cs-comment-head">{comment?.author ? `分享 @${comment.author} 的评论` : "分享评论"}</div>
          <div className="cs-comment-text">{comment?.text || message.text}</div>
          <Img className="cs-comment-image" src={comment?.mediaUrl} />
          <div className="cs-comment-source">
            <div className="cs-comment-thumb"><Img src={share?.coverUrl} /><span className="cs-play">{icons.play}</span></div>
            <div><small>来自视频</small><div className="cs-clamp2">{share?.title}</div></div>
          </div>
        </div>
      );
    }
    case "call":
      return <div className="cs-bubble cs-inline">{icons.call}<span>{message.callDurationSeconds != null ? `通话时长 ${clock(message.callDurationSeconds)}` : message.text || "语音通话"}</span></div>;
    case "voice":
      return (
        <div className="cs-voice">
          <div className="cs-voice-bar">
            <span className="cs-voice-play">{icons.smallPlay}</span>{icons.wave}
            <span>{message.callDurationSeconds ? `${Math.round(message.callDurationSeconds)}"` : ""}</span>
          </div>
          {message.voiceTranscription?.status === "done" && message.text ? <div className="cs-voice-text">{message.text}</div> : null}
        </div>
      );
    default:
      return <div className="cs-bubble"><EmojiText text={message.text} /></div>;
  }
}

/** 编辑态才有的画布操作。纯净态不传这组回调，下面那些元素就根本不渲染。 */
type CanvasEdit = {
  flashId: string | null;
  onSelect: (id: string | null) => void;
  onMove: (id: string, toIndex: number) => void;
  onInsertBelow: (id: string) => void;
  onDelete: (id: string) => void;
  onText: (id: string, text: string) => void;
  onFocusMain: (id: string) => void;
};

/** 双击文字气泡后的原地编辑：气泡本身变成可输入，所以字体、配色、内边距天然一样。回车保存，Shift+回车换行，Esc 取消，点别处也保存。 */
function InlineEdit({ className, text, onDone }: { className: string; text: string; onDone: (text: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    box.current!.focus();
    getSelection()?.selectAllChildren(box.current!);
  }, []);
  return (
    <div ref={box} className={`${className} cs-editing`} contentEditable="plaintext-only" suppressContentEditableWarning role="textbox" aria-label="编辑这条消息" aria-multiline
      data-testid="chat-studio-inline-edit" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key === "Escape") { cancelled.current = true; e.currentTarget.blur(); }
        else if (e.key === "Enter" && !e.shiftKey && !isComposing(e)) { e.preventDefault(); e.currentTarget.blur(); }
      }}
      onBlur={e => {
        const value = e.currentTarget.innerText.replace(/\n$/u, "");
        onDone(cancelled.current || !value.trim() || value === text ? null : value);
      }}>{text}</div>
  );
}

function Phone({ conversation, view, emoji, selectedId, picked, edit, onLongPressHeader }: {
  conversation: StudioConversation; view: View; emoji: Record<string, string>; selectedId: string | null; picked?: ReadonlySet<string>; edit?: CanvasEdit; onLongPressHeader?: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const press = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [editingId, setEditingId] = useState<string | null>(null);
  const members = new Map(conversation.members.map(m => [m.id, m]));
  const group = conversation.type === "group";
  // 「当前时间」有值就按它算分割线，否则跟系统时钟。
  const now = conversation.referenceTime ? new Date(conversation.referenceTime) : new Date();
  useEffect(() => { scroller.current?.scrollTo(0, scroller.current.scrollHeight); }, [conversation.id]);
  // 「当前时间」留空时快捷条跟系统时间：到下一个换档点重算一次，窗口切回前台也重算（后台的定时器不准）。
  const [barTick, setBarTick] = useState(0);
  const followClock = !conversation.referenceTime;
  useEffect(() => {
    if (!followClock) return;
    const bump = () => setBarTick(n => n + 1);
    const timer = setTimeout(bump, msToNextBarSwitch());
    const onVisible = () => { if (!document.hidden) bump(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", bump);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("focus", bump); };
  }, [followClock, barTick]);
  const barItems = useMemo(
    () => getStudioActionBarItems({ type: conversation.type, sparkDays: conversation.sparkDays, referenceTime: conversation.referenceTime }, emoji),
    [conversation.type, conversation.sparkDays, conversation.referenceTime, emoji, barTick],
  );
  const endPress = () => clearTimeout(press.current);
  const last = conversation.messages.length - 1;

  return (
    <div className={`cs-phone${group ? " is-group" : ""}`} data-testid="chat-studio-phone">
      <header className="cs-header" onPointerDown={() => { press.current = setTimeout(() => onLongPressHeader?.(), 700); }}
        onPointerUp={endPress} onPointerLeave={endPress} onPointerCancel={endPress} onContextMenu={e => { if (onLongPressHeader) e.preventDefault(); }}
        onDoubleClick={onLongPressHeader}>
        {icons.back}
        {view.unread ? <span className="cs-unread">{view.unread}</span> : null}
        <div className="cs-head-avatar">
          <Avatar src={headerAvatar(conversation).src} />
          {group ? <span className="cs-online" /> : null}
        </div>
        <div className="cs-header-center">
          <div className="cs-title">
            <span>{conversation.title}</span>
            {!group && conversation.sparkDays ? <span className="cs-spark">{icons.spark}{conversation.sparkDays}</span> : null}
          </div>
          {conversation.status ? <div className="cs-status">{conversation.status}</div> : null}
        </div>
        {group ? <span className="cs-round">{icons.up}</span> : <div className="cs-header-tools">{icons.phone}{icons.more}</div>}
      </header>
      {group ? (
        <div className="cs-tabs">
          {TABS.map((tab, i) => <span key={tab} className={i === 0 ? "is-on" : undefined}>{tab}{i === 1 || i === 2 ? <i /> : null}</span>)}
        </div>
      ) : null}

      <div className="cs-messages" ref={scroller} onClick={edit && (() => edit.onSelect(null))}>
        {conversation.messages.map((message, index) => {
          const sender = members.get(message.senderId);
          const mine = Boolean(conversation.selfId) && message.senderId === conversation.selfId;
          const folded = foldsWithPrevious(conversation.messages[index - 1], message);
          const state = `${message.id === selectedId || picked?.has(message.id) ? " is-selected" : ""}${edit && message.id === edit.flashId ? " is-flash" : ""}`;
          const editing = Boolean(edit) && message.id === editingId;
          const done = (text: string | null) => { setEditingId(null); if (text !== null) edit?.onText(message.id, text); };
          const plain = message.type === "text" || message.type === "system";
          const handlers = edit && {
            onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); edit.onSelect(message.id); },
            onDoubleClick: () => { if (plain) setEditingId(message.id); else edit.onFocusMain(message.id); },
          };
          const tools = edit && !editing ? (
            <div className="ed-hover" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
              <button type="button" aria-label="上移" title="上移" disabled={index === 0} onClick={() => edit.onMove(message.id, index - 1)}>{I.up}</button>
              <button type="button" aria-label="下移" title="下移" disabled={index === last} onClick={() => edit.onMove(message.id, index + 1)}>{I.down}</button>
              <button type="button" aria-label="在下方插入" title="在下方插入" onClick={() => edit.onInsertBelow(message.id)}>{I.plus}</button>
              <button type="button" className="is-danger" aria-label="删除" title="删除" onClick={() => edit.onDelete(message.id)}>{I.trash}</button>
            </div>
          ) : null;
          return (
            <div key={message.id} id={`cs-msg-${message.id}`}>
              {showsTimeDivider(conversation.messages[index - 1]?.timestamp, message.timestamp)
                ? <div className="cs-time">{formatChatTime(message.timestamp, now)}</div> : null}
              {message.type === "system"
                ? editing ? <InlineEdit className="cs-system" text={message.text} onDone={done} />
                  : <div className={`cs-system${state}`} {...handlers}>{message.text}{tools}</div>
                : (
                  <div className={`cs-row${mine ? " is-mine" : ""}${folded ? " is-folded" : ""}${state}`} {...handlers}>
                    <Avatar src={sender?.avatar} />
                    <div className="cs-content">
                      {group && !mine && !folded ? (
                        <div className="cs-name">{sender?.name}{sender?.tag ? <span className="cs-tag">{sender.tag}</span> : null}</div>
                      ) : null}
                      {editing ? <InlineEdit className="cs-bubble" text={message.text} onDone={done} /> : <MessageBody message={message} />}
                      {message.quote ? (
                        <div className="cs-quote">
                          <span>{message.quote.text}</span>
                          <Img src={message.quote.mediaUrl} />
                        </div>
                      ) : null}
                    </div>
                    {tools}
                  </div>
                )}
            </div>
          );
        })}
      </div>

      <footer className="cs-bottom">
        <div className="cs-chips">
          {barItems.map(item => (
            <span key={item.id}>
              {item.kind === "group-ai" ? <b className="cs-chip-at">@</b> : <Img className="cs-chip-icon" src={item.iconUrl} />}
              {item.label}
            </span>
          ))}
        </div>
        <div className="cs-inputbar">{icons.grid}<span>发消息或按住说话...</span>{icons.voice}{icons.emoji}{icons.plus}</div>
      </footer>
    </div>
  );
}

export interface ChatStudioProps {
  /** 工作台的采集器连接，读账号收藏的表情包用；没连上就只有小表情 */
  connection?: ChatSendConnection | null;
  /** 聊天页「演绎台」交过来的会话；`key` 每次不同，同一会话再点一次也会重新带入。 */
  incoming?: { key: number; raw: string; sparkDays: number; status: string } | null;
  /** 在工作台的播放器里打开内容库这条（视频 / 图文分享卡上的「播放」） */
  onPlay?: (item: StudioLibraryItem) => void;
}

const LIBRARY_PAGE = 40;
/** 查内容库里抖音的视频或图文；空关键词给最近的。 */
async function searchLibrary(connection: ChatSendConnection, query: string, kind: "video" | "photo", limit = LIBRARY_PAGE): Promise<StudioLibraryItem[]> {
  const params = new URLSearchParams({ platform: "douyin", contentType: kind === "photo" ? "image" : "video", limit: String(limit) });
  if (query.trim()) params.set("query", query.trim());
  const { items } = await workspaceRequest<{ items: StudioLibraryItem[] }>(connection, `/v1/library?${params}`);
  return items;
}

export function ChatStudio({ connection = null, incoming = null, onPlay }: ChatStudioProps) {
  const studio = useChatStudio();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [clean, setClean] = useState(false);
  const [view, setView] = useState(loadView);
  const [tab, setTab] = useState<RightTab>("message");
  const [flashId, setFlashId] = useState<string | null>(null);
  /** 时间轴要滚到哪条；每次给新对象，重复点同一条也会滚。 */
  const [reveal, setReveal] = useState<{ id: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  // 官方表情地址带签名会过期，所以每次打开现取一次；没取到之前和取不到的，那个图标就不显示。
  const [emoji, setEmoji] = useState<Record<string, string>>({});
  useEffect(() => { void loadStudioEmojiUrls().then(setEmoji); }, []);

  // 账号收藏的表情包：自己配对一次本机采集器去读；连不上就只有小表情
  const [stickers, setStickers] = useState<StudioSticker[]>([]);
  const [stickerState, setStickerState] = useState<"idle" | "loading" | "ready" | "offline" | "error">("idle");
  const loadStickers = async () => {
    if (!connection) { setStickerState("offline"); return; }
    setStickerState("loading");
    try { setStickers(await loadAccountStickers(connection)); setStickerState("ready"); }
    catch { setStickerState("error"); }
  };
  useEffect(() => { void loadStickers(); }, [connection?.baseUrl, connection?.token]);

  // 工作台聊天页「在演绎台打开」交过来的会话：打开时取一次；演绎台已经开着时靠 storage 事件收到
  // 内容库：分享卡从这里挑、带入会话时按作品编号自动挂上、点「播放」用工作台播放器
  const [playing, setPlaying] = useState<StudioLibraryItem | null>(null);
  const library = useMemo<LibraryAccess>(() => ({
    search: connection ? (query, kind) => searchLibrary(connection, query, kind) : null,
    play: connection ? key => {
      void workspaceRequest<{ item: StudioLibraryItem }>(connection, `/v1/library/items/${encodeURIComponent(key)}`)
        .then(({ item }) => (onPlay ?? setPlaying)(item)).catch(() => setNotice("内容库里找不到这一条了，可能已经被移除。"));
    } : null,
  }), [connection?.baseUrl, connection?.token, onPlay]);
  const adopt = async (handoff: StudioHandoff) => {
    let parsed: StudioConversation;
    try { parsed = parseStudioImport(handoff.raw, "json"); }
    catch (e) { studio.replace(() => { throw e; }); return; }
    // 分享卡里的作品编号对得上内容库的就挂上；查不了内容库就照原样带进来
    let linked = 0;
    if (connection && parsed.messages.some(m => m.type === "share")) {
      try {
        const [videos, photos] = await Promise.all([searchLibrary(connection, "", "video", 500), searchLibrary(connection, "", "photo", 500)]);
        ({ conversation: parsed, linked } = linkSharesToLibrary(parsed, [...videos, ...photos]));
      } catch { /* 内容库读不到不影响带入 */ }
    }
    const ok = studio.replace(() => ({ ...parsed, sparkDays: handoff.sparkDays, status: handoff.status || parsed.status }));
    if (!ok) return;
    setSelectedId(null); setPicked(new Set()); setTab("message");
    setNotice(`已从聊天页带入会话${linked ? `，${linked} 张分享卡关联上了内容库` : ""}。不想要可以按 ⌘Z 回到之前的草稿。`);
  };
  useEffect(() => { if (incoming) void adopt(incoming); }, [incoming?.key]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const patchView = (patch: Partial<View>) => {
    const next = { ...view, ...patch };
    setView(next);
    try { localStorage.setItem(viewKey, JSON.stringify(next)); } catch { /* 存不下就只在这次打开里生效 */ }
  };
  const select = (id: string | null) => {
    setSelectedId(id);
    if (id) { setTab("message"); setReveal({ id }); }
  };

  // 窗口放不下时画框整体等比缩小（CSS zoom），手机比例不变。自己气泡的渐变是贴着视口画的，所以把画框上沿也换算成缩放前的 px 交给 CSS。
  const stage = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ scale: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = stage.current!;
    const measure = () => {
      const height = el.clientHeight;
      const scale = Math.min(1, (height - 24) / view.frameHeight, (el.clientWidth - 24) / FRAME.width);
      const box = el.getBoundingClientRect();
      setFit({ scale, top: (box.top + (height - view.frameHeight * scale) / 2) / scale });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [view.frameHeight, clean]);
  const frame = fit ? { "--cs-phone-height": `${view.frameHeight}px`, "--cs-scale": fit.scale, "--cs-phone-top": `${fit.top}px` } as CSSProperties : undefined;

  // 快捷键：⌘Z / ⌘⇧Z 撤销重做，↑↓ 换选中，Delete 删，Esc 先退纯净态、再取消选择。输入框里打字时不抢。
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  const root = useRef<HTMLDivElement>(null);
  keys.current = (e: KeyboardEvent) => {
    if (clean) { if (e.key === "Escape") setClean(false); return; }
    // 焦点在工作台侧栏、弹窗等别处的按键不归演绎台管
    if (e.target instanceof Node && e.target !== document.body && !root.current?.contains(e.target)) return;
    const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(e.target.tagName));
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); if (e.shiftKey) studio.redo(); else studio.undo(); return; }
    if (mod && e.key.toLowerCase() === "y" && !typing) { e.preventDefault(); studio.redo(); return; }
    if (typing || mod) return;
    const messages = studio.conversation.messages;
    const index = messages.findIndex(m => m.id === selectedId);
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && messages.length) {
      e.preventDefault();
      const next = index < 0 ? (e.key === "ArrowUp" ? messages.length - 1 : 0) : Math.min(messages.length - 1, Math.max(0, index + (e.key === "ArrowUp" ? -1 : 1)));
      setPicked(new Set());
      select(messages[next]!.id);
    } else if ((e.key === "Delete" || e.key === "Backspace") && (picked.size || index >= 0)) {
      e.preventDefault();
      remove(picked.size ? picked : new Set([selectedId!]));
    } else if (e.key === "Escape") { setPicked(new Set()); setSelectedId(null); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    // 捕获阶段：纯净态时焦点在哪、谁拦了冒泡都能收到。
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // 选中后画面滚到那条消息，放在中间。不用 scrollIntoView：时间轴同一帧也在滚，Chrome 会把前一个平滑滚动取消掉。
  // offsetTop 和 scrollTop 都在缩放后的画框里量，单位一致；离得远就直接跳过去。
  useEffect(() => {
    const row = selectedId ? document.getElementById(`cs-msg-${selectedId}`) : null;
    const box = row?.parentElement;
    if (!row || !box) return;
    const top = row.offsetTop - (box.clientHeight - row.offsetHeight) / 2;
    box.scrollTo({ top, behavior: Math.abs(top - box.scrollTop) > 1500 ? "auto" : "smooth" });
  }, [selectedId, reveal]);
  useEffect(() => {
    if (!flashId) return;
    const timer = setTimeout(() => setFlashId(null), 900);
    return () => clearTimeout(timer);
  }, [flashId]);

  function remove(ids: ReadonlySet<string>) {
    const messages = studio.conversation.messages;
    const last = Math.max(...messages.flatMap((m, i) => ids.has(m.id) ? [i] : []));
    // 删完选中下一条，接着按 Delete 能一路删下去
    const next = messages.slice(last + 1).find(m => !ids.has(m.id)) ?? [...messages].reverse().find(m => !ids.has(m.id));
    studio.deleteMessages(ids);
    setPicked(new Set());
    setSelectedId(next?.id ?? null);
    setNotice(`已删除 ${ids.size} 条，⌘Z 撤销。`);
  }
  const added = (id: string) => { setSelectedId(id); setFlashId(id); setReveal({ id }); };
  const edit: CanvasEdit = {
    flashId, onSelect: id => { setPicked(new Set()); if (id) select(id); else setSelectedId(null); }, onDelete: id => remove(new Set([id])),
    onMove: studio.moveMessage,
    onText: (id, text) => studio.updateMessage(id, { text }),
    onInsertBelow: id => { setSelectedId(id); composerInput.current?.focus(); },
    onFocusMain: id => { select(id); setTimeout(() => document.querySelector<HTMLElement>("[data-testid=chat-studio-inspector] [data-main]")?.focus()); },
  };
  const { conversation } = studio;

  if (clean) return (
    <div className="cs-root is-embedded is-clean" style={frame} data-testid="chat-studio" ref={root}>
      <div className="cs-stage" ref={stage}>
        <Phone conversation={conversation} view={view} emoji={emoji} selectedId={null} onLongPressHeader={() => setClean(false)} />
      </div>
      <button className="cs-exit" onClick={() => setClean(false)} data-testid="chat-studio-exit">返回编辑（Esc）</button>
    </div>
  );

  return (
    <div className="cs-root is-embedded" style={frame} data-testid="chat-studio" ref={root}>
      <header className="ed-topbar">
        <div className="ed-brand">
          <span title={conversation.title}>{conversation.title}</span>
          <i>{conversation.type === "group" ? "群聊" : "单聊"} · {conversation.messages.length} 条</i>
        </div>
        <div className="ed-topbar-actions">
          <button type="button" className="ed-btn is-ghost is-square" aria-label="撤销" title="撤销（⌘Z）" disabled={!studio.canUndo} onClick={studio.undo}>{I.undo}</button>
          <button type="button" className="ed-btn is-ghost is-square" aria-label="重做" title="重做（⌘⇧Z）" disabled={!studio.canRedo} onClick={studio.redo}>{I.redo}</button>
          <span className="ed-divider" />
          <Popover button={<>{I.import}导入</>} width={320} right>
            {close => <ImportPop studio={studio} onDone={() => { setSelectedId(null); setPicked(new Set()); close(); }} />}
          </Popover>
          <Popover button={<>{I.plus}新建{I.chevron}</>} width={220} right>
            {close => <NewPop studio={studio} close={close} onDone={() => { setSelectedId(null); setPicked(new Set()); }} />}
          </Popover>
          <Popover button={<>{I.export}导出{I.chevron}</>} width={210} right>
            {close => (
              <div className="ed-menu">
                <button type="button" onClick={() => { studio.downloadHTML(); close(); }}>{I.screen}<span>导出 HTML</span></button>
                <button type="button" onClick={() => { studio.downloadJSON(); close(); }}>{I.file}<span>导出草稿 JSON</span></button>
              </div>
            )}
          </Popover>
          <button type="button" className="ed-btn is-primary" onClick={() => setClean(true)} data-testid="chat-studio-present"
            title="只留手机画面，用来录屏。按 Esc、双击顶部栏或点右上角「返回编辑」回来">{I.screen}纯净展示</button>
        </div>
      </header>
      {studio.error || notice ? (
        <div className={`ed-banner${studio.error ? " is-error" : ""}`} role={studio.error ? "alert" : "status"}>
          {studio.error ?? notice}
          <button type="button" className="ed-btn is-ghost is-square" aria-label="关掉提示" onClick={() => { studio.clearError(); setNotice(null); }}>{I.x}</button>
        </div>
      ) : null}
      <div className="ed-main">
        <Timeline studio={studio} selectedId={selectedId} picked={picked} onPick={ids => { setPicked(ids); if (ids.size > 1) setTab("message"); }}
          onSelect={select} scrollTo={reveal} />
        <div className="ed-center">
          <div className="cs-stage" ref={stage} onClick={e => { if (e.target === e.currentTarget) { setSelectedId(null); setPicked(new Set()); } }}>
            <Phone conversation={conversation} view={view} emoji={emoji} selectedId={selectedId} picked={picked} edit={edit} />
          </div>
          <Composer studio={studio} selectedId={selectedId} inputRef={composerInput} onAdded={added}
            stickers={stickers} stickerState={stickerState} onReloadStickers={() => void loadStickers()} library={library} />
        </div>
        <Properties studio={studio} view={view} onView={patchView} tab={tab} onTab={setTab} selectedId={selectedId} onSelect={select}
          onDelete={id => remove(new Set([id]))} picked={picked} onPick={setPicked} library={library} />
      </div>
      {/* 分享卡「播放」：和内容库同一个播放器，弹在上面 */}
      {playing && connection ? (
        <RecordVideoPlayer title="演绎台" onClose={() => setPlaying(null)} commentsConnection={connection}
          record={{ id: playing.key, videoId: playing.contentId, title: playing.title || playing.contentId, author: playing.author, url: playing.url,
            coverUrl: playing.coverUrl ?? null, occurredAt: null, mediaType: isPhotoItem(playing) ? "image" : "video" }}
          onLoadVideo={(record, signal, onProgress) => loadCollectorVideo(connection.baseUrl, connection.token, record.url!, signal, onProgress)} />
      ) : null}
    </div>
  );
}
