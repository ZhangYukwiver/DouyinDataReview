import { useCallback, useEffect, useState } from "react";
import type { ExploreConnection } from "../../services/explorer";
import { changeVideoAutoIndex, getVideoAutoIndex, type VideoAutoIndexState } from "../../services/knowledge";

type State = { value: VideoAutoIndexState | null; error?: string };

export function useVideoAutoIndex(connection: ExploreConnection | null, owner: string | null, active: boolean) {
  const [state, setState] = useState<State>({ value: null });
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!connection || !owner || !active) {
      setState({ value: null });
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const value = await getVideoAutoIndex(connection, owner, controller.signal);
        if (controller.signal.aborted) return;
        setState({ value });
        timer = setTimeout(poll, value.status === "running" ? 1000 : 3000);
      } catch (error) {
        if (controller.signal.aborted) return;
        setState({ value: null, error: error instanceof Error ? error.message : "后台索引状态读取失败。" });
        timer = setTimeout(poll, 5000);
      }
    };
    void poll();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [connection, owner, active, revision]);

  const run = useCallback(async (action: Parameters<typeof changeVideoAutoIndex>[2]) => {
    if (!connection || !owner) return;
    try {
      const value = await changeVideoAutoIndex(connection, owner, action);
      setState({ value });
      refresh(value => value + 1);
    } catch (error) {
      setState(current => ({ ...current, error: error instanceof Error ? error.message : "后台索引操作失败。" }));
    }
  }, [connection, owner]);
  return { ...state, start: (limit: 100 | 500 | 0) => run({ action: "start", limit }), pause: () => run("pause"), resume: () => run("resume"), retry: () => run("retry"), stop: () => run("stop") };
}
