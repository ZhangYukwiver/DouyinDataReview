import { useEffect, useMemo, useState } from "react";
import type { ExploreConnection } from "../../services/explorer";
import { getKnowledgeModel, getVideoContent, KnowledgeEmbedder, prepareKnowledgeModel, readVideoVectors, saveVideoVectors } from "../../services/knowledge";
import type { buildVideoLibrary } from "../../services/videoSearch";
import { indexVideos, scoreVideos, videoClips, type VideoClips, type VideoVectors } from "../../services/videoSemantic";

type Library = ReturnType<typeof buildVideoLibrary>;
type Session = { library: Library; vectors: VideoVectors; clips: VideoClips; model: KnowledgeEmbedder };
type State = { message: string; session?: Session; failed?: boolean; revision?: number };

export function useVideoSemantic(connection: ExploreConnection | null, owner: string | null, library: Library, query: string, refresh: number) {
  const [state, setState] = useState<State>({ message: "" });
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ session: Session; query: string; vector: Float32Array }>();
  const session = connection && state.session?.library === library ? state.session : undefined;

  useEffect(() => {
    if (!connection || !owner || !library.size) {
      setState({ message: library.size ? "" : "还没有可索引的作品。" });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let model: KnowledgeEmbedder | undefined;
    async function start(client: ExploreConnection, account: string) {
      setState({ message: "正在检查本机语义模型…" });
      let status = await getKnowledgeModel(client, signal);
      if (status.status === "idle" || status.status === "failed") {
        signal.throwIfAborted();
        status = await prepareKnowledgeModel(client);
      }
      while (status.status === "downloading") {
        signal.throwIfAborted();
        setState({ message: `正在下载语义模型 ${Math.floor(100 * status.received / status.total)}%` });
        await new Promise(resolve => setTimeout(resolve, 1000));
        signal.throwIfAborted();
        status = await getKnowledgeModel(client, signal);
      }
      signal.throwIfAborted();
      if (status.status !== "ready") throw new Error(status.message || "语义模型未就绪");
      setState({ message: "正在加载本机模型和已有索引…" });
      model = await KnowledgeEmbedder.load(client, signal);
      signal.throwIfAborted();
      const content = await getVideoContent(client, account, signal).catch(() => null);
      signal.throwIfAborted();
      const clips = videoClips(library, content?.tracks ?? []);
      const active: Session = { library, model, vectors: new Map(), clips };
      await indexVideos(library, {
        read: hashes => readVideoVectors(client, account, hashes, signal),
        save: items => saveVideoVectors(client, account, items, signal),
        embed: text => active.model.embed(text),
      }, active.vectors, signal, (done, total) => {
        if (signal.aborted) return;
        const complete = done === total;
        const message = complete ? `已索引 ${active.vectors.size} 个作品的标题和话题 · ${content ? `${clips.size} 个作品可按字幕或口播查找` : "字幕和口播读取失败，请刷新内容索引"}`
          : `本机建索引 ${done}/${total} · 可先搜已完成的部分，离开后下次继续`;
        setState({ message, session: active, revision: complete ? total : Math.floor(done / 128) * 128 });
      }, clips);
    }
    start(connection, owner).catch(() => {
      model?.close();
      if (!signal.aborted) setState({ failed: true, message: "本机语义索引暂不可用，仍可用关键词搜索。" });
    });
    return () => { controller.abort(); model?.close(); };
  }, [connection, owner, library, attempt, refresh]);

  // 输入和建库共用一个 Worker，查询最多只需等当前这条作品完成。
  useEffect(() => {
    setResult(undefined);
    if (!session || !query) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const vector = await session.model.embed(query, true);
        if (cancelled) return;
        setResult({ session, query, vector });
      } catch {
        if (!cancelled) setState({ failed: true, message: "语义搜索暂不可用，仍可用关键词搜索。" });
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [session, query]);

  const scores = useMemo(() => session && result?.session === session && result.query === query
    ? scoreVideos(session.library, session.vectors, result.vector, query, session.clips) : undefined, [session, result, query, state.revision]);
  return { message: state.message, failed: state.failed, scores, retry: () => retry(v => v + 1), searching: Boolean(query && session && !scores) };
}
