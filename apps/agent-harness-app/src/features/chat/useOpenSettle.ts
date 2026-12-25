import { useCallback, useEffect, useLayoutEffect, useReducer } from "react";
import type { RefObject } from "react";

import { END_EDGE } from "./ScrollFollow";
import { HOLD_MAX_MS, LOADING, OpenSettleEventKind, OpenSettleKind, SETTLE_MAX_MS, SHOWN, isHidden, reduceOpenSettle } from "./OpenSettle";

const atEndOf = (node: HTMLElement): boolean => node.scrollHeight - node.clientHeight - node.scrollTop <= END_EDGE;

/**
 * Keeps a freshly opened transcript hidden while it is scrolled to the end, and shows it when the end holds still (`OpenSettle.ts`).
 * `ready` undefined turns the gate off (the chat is always shown); false is "loading"; true starts positioning.
 * `arrived` true says the turns are in the page: until `ready` they stay hidden. Layout effects, so no frame is drawn in between.
 */
export function useOpenSettle(viewport: RefObject<HTMLElement | null>, ready: boolean | undefined, arrived = false): { readonly hidden: boolean; readonly input: () => void } {
  const [state, dispatch] = useReducer(reduceOpenSettle, ready === undefined ? SHOWN : LOADING);
  useLayoutEffect(() => {
    if (ready === true) dispatch({ kind: OpenSettleEventKind.Ready });
    else if (arrived) dispatch({ kind: OpenSettleEventKind.Arrived });
  }, [ready, arrived]);
  useEffect(() => {
    if (state.kind !== OpenSettleKind.Holding) return;
    const timer = setTimeout(() => dispatch({ kind: OpenSettleEventKind.TimedOut }), HOLD_MAX_MS);
    return () => clearTimeout(timer);
  }, [state.kind]);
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
