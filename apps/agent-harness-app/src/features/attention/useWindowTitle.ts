import { useEffect } from "react";

import { native } from "../../native/Native";
import { useFlag } from "../settings/Flags";
import { windowTitle } from "./Attention";
import { useAttention } from "./useAttention";

export function useAttentionTitle(base: string): void {
  const dock = useFlag("dockEnabled");
  const { count } = useAttention();
  useEffect(() => {
    if (!dock) {
      return;
    }
    const text = base;
    document.title = windowTitle(text, count);
    void native.setBadge(count).catch(() => undefined);
    return () => {
      document.title = text;
    };
  }, [dock, count, base]);
}
