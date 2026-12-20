import { useCallback, useRef, useState } from "react";

import { reduceRegen, regenIdle } from "./RegenBranch";
import type { RegenEvent, RegenState } from "./RegenBranch";

export function useRegenBranch(): { readonly state: RegenState; readonly send: (event: RegenEvent) => RegenState; readonly current: () => RegenState } {
  const [state, setState] = useState<RegenState>(regenIdle);
  const latest = useRef<RegenState>(regenIdle);
  const send = useCallback((event: RegenEvent): RegenState => {
    const next = reduceRegen(latest.current, event);
    if (next !== latest.current) {
      latest.current = next;
      setState(next);
    }
    return next;
  }, []);
  const current = useCallback(() => latest.current, []);
  return { state, send, current };
}
