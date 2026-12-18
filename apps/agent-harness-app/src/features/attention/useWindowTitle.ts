import { useEffect } from "react";

import { native } from "../../native/Native";
import { useFlag } from "../settings/Flags";
import { windowTitle } from "./Attention";
import { useAttention } from "./useAttention";

/** With the dock on, the window title shows `(N)` for the sessions that wait and the native badge follows. `base` is the title with the demo suffix, which is kept. */
export function useAttentionTitle(base: string): void {
  const dock = useFlag("dockEnabled");
  const { count } = useAttention();
  useEffect(() => {
    if (!dock) {
      return;
    }
    const text = base;
    document.title = windowTitle(text, count);
    // Badges are optional on the host platform; the title still carries the count.
    void native.setBadge(count).catch(() => undefined);
    return () => {
      document.title = text;
    };
  }, [dock, count, base]);
}
