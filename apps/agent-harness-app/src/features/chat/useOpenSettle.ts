import { useCallback, useEffect, useReducer } from "react";
import type { RefObject } from "react";

import { END_EDGE } from "./ScrollFollow";
import { LOADING, OpenSettleEventKind, OpenSettleKind, SETTLE_MAX_MS, SHOWN, isHidden, reduceOpenSettle } from "./OpenSettle";

const atEndOf = (node: HTMLElement): boolean => node.scrollHeight - node.clientHeight - node.scrollTop <= END_EDGE;

/**
 * Keeps a freshly opened transcript hidden while it is scrolled to the end, and shows it when the end holds still (`OpenSettle.ts`).
 * `ready` undefined turns the gate off (the chat is always shown); false is "loading"; true starts positioning.
 */
export function useOpenSettle(viewport: RefObject<HTMLElement | null>, ready: boolean | undefined): { readonly hidden: boolean; readonly input: () => void } {
  const [state, dispatch] = useReducer(reduceOpenSettle, ready === undefined ? SHOWN : LOADING);
  useEffect(() => {
    if (ready === true) dispatch({ kind: OpenSettleEventKind.Ready });
  }, [ready]);
  useEffect(() => {
    if (state.kind !== OpenSettleKind.Positioning) return;
    const began = performance.now();
    let frame = 0;
    const tick = (): void => {
      const node = viewport.current;
      const atEnd = node === null || atEndOf(node);
      if (node !== null && !atEnd) node.scrollTo({ top: node.scrollHeight, behavior: "instant" });
      dispatch({ kind: OpenSettleEventKind.Frame, atEnd, elapsedMs: performance.now() - began });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // A hidden tab runs no frames: the timer still shows the chat.
    const timer = setTimeout(() => dispatch({ kind: OpenSettleEventKind.TimedOut }), SETTLE_MAX_MS + 50);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [state.kind, viewport]);
  const input = useCallback((): void => dispatch({ kind: OpenSettleEventKind.Input }), []);
  return { hidden: isHidden(state), input };
}
