import { useEffect, useState } from "react";
import type { BilibiliCooldown } from "../../services/bilibili";

/** 到点解除按钮禁用，无需定时轮询采集器。 */
export function useCollectCooldown(cooldown?: BilibiliCooldown | null) {
  const until = cooldown?.until;
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const timer = setTimeout(() => refresh(value => value + 1), until - Date.now());
    return () => clearTimeout(timer);
  }, [until]);
  return until && until > Date.now() ? cooldown : null;
}
