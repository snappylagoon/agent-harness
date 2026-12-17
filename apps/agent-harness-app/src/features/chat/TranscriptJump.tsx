import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import type { Dispatch, ReactNode, RefObject } from "react";

import { useMessageScroller } from "@/components/ui/message-scroller";
import { FollowEventType } from "./ScrollFollow";
import type { FollowEvent } from "./ScrollFollow";

// Jumps of the message rail inside the transcript scroller (docs/APP.md, "Message navigation"). The scroller (`TranscriptScroller.tsx`) mounts the provider, so a jump
// is a follow event first (`JumpedAway`: streaming must not pull the view back) and a scroll second. Items use content-visibility:auto, so the height of what is
// above the target settles while the scroll runs: the landing is checked again for a few frames and gives way to the person at once.

export const JumpTarget = { User: "user", Assistant: "assistant" } as const;
export type JumpTarget = (typeof JumpTarget)[keyof typeof JumpTarget];
export type Jump = { readonly turnId: string; readonly target: JumpTarget };

/** The attribute of the final message of a turn (`WorkLayout`); it is never inside the "Worked for" drawer. */
export const FINAL_ANCHOR = "final";

/** Frames the landing is re-checked, frames it waits for a target that is not drawn yet, and the pixels it accepts. */
export const SETTLE_FRAMES = 12;
export const WAIT_FRAMES = 30;
const TOLERANCE = 1;
const STABLE_FRAMES = 2;

const messageSelector = (turnId: string): string => `[data-message-id="${CSS.escape(turnId)}"]`;

/** The element a jump lands on, inside the viewport: the turn's item, or the final message in it. Null when it is not drawn (yet, or the turn has no final message). */
export function targetOf(viewport: HTMLElement, jump: Jump): HTMLElement | null {
  const item = viewport.querySelector<HTMLElement>(messageSelector(jump.turnId));
  if (item === null || jump.target === JumpTarget.User) return item;
  return item.querySelector<HTMLElement>(`[data-anchor="${FINAL_ANCHOR}"]`);
}

/** How far the target's top is from where it should be: the top of the viewport's content box (its top padding). */
export function offsetOf(viewport: HTMLElement, target: HTMLElement): number {
  const padding = Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;
  return target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - padding;
}

type Landing = { readonly viewport: HTMLElement; readonly jump: Jump; readonly start: (target: HTMLElement) => void; readonly frame?: (run: () => void) => number; readonly cancelFrame?: (id: number) => void };

/**
 * Lands on the target: waits for it to be drawn, starts the scroll, then re-checks each frame (up to SETTLE_FRAMES) until it sat still for two frames.
 * A wheel, key, touch or press on the viewport cancels it. Returns the cancel.
 */
export function land({ viewport, jump, start, frame = requestAnimationFrame, cancelFrame = cancelAnimationFrame }: Landing): () => void {
  let handle = 0;
  let began = false;
  let stable = 0;
  let waited = 0;
  let checks = 0;
  const events = ["wheel", "keydown", "touchstart", "pointerdown"] as const;
  const stop = (): void => {
    cancelFrame(handle);
    for (const type of events) viewport.removeEventListener(type, stop);
  };
  const step = (): void => {
    const target = targetOf(viewport, jump);
    if (target === null) {
      waited += 1;
      if (waited >= WAIT_FRAMES) return stop();
      handle = frame(step);
      return;
    }
    if (!began) {
      began = true;
      start(target);
    }
    const off = offsetOf(viewport, target);
    if (Math.abs(off) > TOLERANCE) {
      const before = viewport.scrollTop;
      viewport.scrollTop += off;
      // Stuck at an edge (the end of the content): nothing more to do.
      stable = viewport.scrollTop === before ? stable + 1 : 0;
    } else {
      stable += 1;
    }
    checks += 1;
    if (stable >= STABLE_FRAMES || checks >= SETTLE_FRAMES) return stop();
    handle = frame(step);
  };
  for (const type of events) viewport.addEventListener(type, stop, { passive: true });
  handle = frame(step);
  return stop;
}

export type Controls = { readonly jumpTo: (jump: Jump) => void; readonly forwardWheel: (event: { readonly deltaY: number }) => void };
const NONE: Controls = { jumpTo: () => undefined, forwardWheel: () => undefined };
export const TranscriptJumpContext = createContext<Controls>(NONE);

/** Jump to a turn's "You" message or to the top of its final message; and hand a wheel over the rail to the transcript. */
export function useTranscriptJump(): Controls {
  return useContext(TranscriptJumpContext);
}

/** Inside the Message Scroller provider. `viewport` is the scroller's viewport; `dispatch` is the follow machine's. */
export function TranscriptJumpProvider({ viewport, dispatch, children }: { readonly viewport: RefObject<HTMLDivElement | null>; readonly dispatch: Dispatch<FollowEvent>; readonly children: ReactNode }) {
  const { scrollToMessage, scrollToEnd } = useMessageScroller();
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);

  const jumpTo = useCallback(
    (jump: Jump) => {
      const element = viewport.current;
      if (element === null) return;
      dispatch({ type: FollowEventType.JumpedAway });
      cancel.current?.();
      // The library puts the turn at the top (its own mode for a jump); the assistant target is then moved to the top of its final message. A turn too close to the end to
      // reach the top (the library would add blank room below it) lands as high as the content allows: at the end.
      const start = (): void => {
        const item = element.querySelector<HTMLElement>(messageSelector(jump.turnId));
        const reachable = item !== null && offsetOf(element, item) + element.scrollTop <= element.scrollHeight - element.clientHeight + TOLERANCE;
        if (reachable) scrollToMessage(jump.turnId, { align: "start", behavior: "auto" });
        else scrollToEnd({ behavior: "auto" });
      };
      cancel.current = land({ viewport: element, jump, start });
    },
    [viewport, dispatch, scrollToMessage, scrollToEnd],
  );

  const forwardWheel = useCallback(
    (event: { readonly deltaY: number }) => {
      const element = viewport.current;
      if (element === null) return;
      dispatch({ type: FollowEventType.Wheel, deltaY: event.deltaY, scrollable: element.scrollHeight > element.clientHeight });
      element.scrollTop += event.deltaY;
    },
    [viewport, dispatch],
  );

  const value = useMemo(() => ({ jumpTo, forwardWheel }), [jumpTo, forwardWheel]);
  return <TranscriptJumpContext.Provider value={value}>{children}</TranscriptJumpContext.Provider>;
}
