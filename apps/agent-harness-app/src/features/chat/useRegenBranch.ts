import { useCallback, useRef, useState } from "react";

import { reduceRegen, regenIdle } from "./RegenBranch";
import type { RegenEvent, RegenState } from "./RegenBranch";

/**
 * The state of `RegenBranch.ts` in a component. `send` runs the one reducer at once and answers with the new state, so a handler that asks
 * "was my press taken?" (a second press while one is in flight is not) does not wait for a render. `current` reads the state as of now.
 */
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
