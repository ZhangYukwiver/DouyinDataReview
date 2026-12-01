import { useEffect, useState } from "react";

export const workspacePacks = {
  bilibili: () => import("./bilibiliPack"),
  kuaishou: () => import("./kuaishouPack"),
  heybox: () => import("./heyboxPack"),
};

export function useWorkspacePack<T>(enabled: boolean, load: () => Promise<T>, revision: number) {
  const [module, setModule] = useState<T>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    load().then(value => {
      if (active) { setModule(() => value); setError(""); }
    }, () => { if (active) setError("平台界面加载失败。"); });
    return () => { active = false; };
  }, [enabled, load, revision]);
  return { module: enabled ? module : undefined, error };
}
