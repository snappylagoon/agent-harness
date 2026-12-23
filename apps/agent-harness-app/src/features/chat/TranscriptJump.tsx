import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import type { Dispatch, ReactNode, RefObject } from "react";

import { useMessageScroller } from "@/components/ui/message-scroller";
import { FollowEventType } from "./ScrollFollow";
import type { FollowEvent } from "./ScrollFollow";


export const JumpTarget = { User: "user", Assistant: "assistant" } as const;
export type JumpTarget = (typeof JumpTarget)[keyof typeof JumpTarget];
export type Jump = { readonly messageId: string; readonly target: JumpTarget };

export const FINAL_ANCHOR = "final";

export const SETTLE_FRAMES = 12;
export const WAIT_FRAMES = 30;
const TOLERANCE = 1;
const STABLE_FRAMES = 2;

const messageSelector = (messageId: string): string => `[data-message-id="${CSS.escape(messageId)}"]`;

export function targetOf(viewport: HTMLElement, jump: Jump): HTMLElement | null {
  const item = viewport.querySelector<HTMLElement>(messageSelector(jump.messageId));
  if (item === null || jump.target === JumpTarget.User) return item;
  return item.querySelector<HTMLElement>(`[data-anchor="${FINAL_ANCHOR}"]`);
}

export function offsetOf(viewport: HTMLElement, target: HTMLElement): number {
  const padding = Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;
  return target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - padding;
}

type Landing = { readonly viewport: HTMLElement; readonly jump: Jump; readonly start: (target: HTMLElement) => void; readonly frame?: (run: () => void) => number; readonly cancelFrame?: (id: number) => void };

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

export function useTranscriptJump(): Controls {
  return useContext(TranscriptJumpContext);
}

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
      const start = (): void => {
        const item = element.querySelector<HTMLElement>(messageSelector(jump.messageId));
        const reachable = item !== null && offsetOf(element, item) + element.scrollTop <= element.scrollHeight - element.clientHeight + TOLERANCE;
        if (reachable) scrollToMessage(jump.messageId, { align: "start", behavior: "auto" });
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
