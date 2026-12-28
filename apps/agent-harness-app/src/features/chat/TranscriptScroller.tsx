import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, ReactNode, Ref, RefObject, UIEvent, WheelEvent } from "react";

import { MessageScroller, MessageScrollerButton, MessageScrollerProvider, MessageScrollerViewport, useMessageScroller, useMessageScrollerScrollable } from "@/components/ui/message-scroller";
import { Button } from "@/components/ui/button";
import { TranscriptJumpProvider } from "./TranscriptJump";
import { boxTakesWheel } from "../../lib/Clamp";
import { reducedMotion } from "../layout/TabReveal";
import { useOpenSettle } from "./useOpenSettle";
import { END_EDGE, FOLLOWING, FollowEventType, FollowKind, followingOf, reduceFollow } from "./ScrollFollow";
import type { FollowEvent, FollowState } from "./ScrollFollow";


type Props = {
  readonly onEarlier?: (() => Promise<boolean>) | undefined;
  readonly firstTurnId?: string | undefined;
  readonly className?: string;
  readonly viewportClassName?: string;
  readonly viewportStyle?: CSSProperties;
  readonly buttonStyle?: CSSProperties;
  readonly children: ReactNode;
  readonly overlay?: ReactNode;
  /** Suspend automatic pinning in the render that inserts the sent row. */
  readonly sending?: boolean;
  readonly handle?: Ref<TranscriptScrollerHandle>;
  /** Opt in to the open gate: false while the transcript loads, true once its turns are in. The chat is hidden until its end holds still. */
  readonly ready?: boolean;
  /** The turns are in the page but `ready` is not yet true: keep them hidden. */
  readonly arrived?: boolean;
};

export type TranscriptScrollerHandle = {
  readonly showEarlier: () => void;
  readonly scrollToEnd: () => void;
  /** Animate to the end after a send, so the sent message rises to the top of the free area. At once under reduced motion. */
  readonly scrollToSent: () => void;
  readonly cancel: () => void;
};

export type TranscriptReveal = (messageId: string) => void;

export const TranscriptRevealContext = createContext<TranscriptReveal | null>(null);

export function useTranscriptReveal(): TranscriptReveal | null {
  return useContext(TranscriptRevealContext);
}

/** The CSS variable holding the height between the top padding and the composer: the room a turn can take. */
export const TRANSCRIPT_AVAIL = "--transcript-avail";

export { useTranscriptJump } from "./TranscriptJump";

const distanceOf = (viewport: HTMLElement): number => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
const END_RETRY_FRAMES = 10;
/** A streaming reply keeps moving the end: an animated jump that has not caught it by now finishes at once. */
export const END_ANIMATION_MS = 1500;
const scrollableOf =(viewport: HTMLElement): boolean => viewport.scrollHeight - viewport.clientHeight > END_EDGE;
const JumpDirection = { Start: "start", End: "end" } as const;
type JumpDirection = (typeof JumpDirection)[keyof typeof JumpDirection];
type ScrollJump = { readonly direction: JumpDirection; readonly sequence: number };

const WAIT_FRAMES = 60;
const WAIT_MS = 1000;
const SETTLE_MS = 120;

type Pending = {
  readonly token: number;
  readonly messageId: string | null;
  readonly target: HTMLElement | null;
  readonly movedAt: number;
  readonly settledTop: number;
};

const itemOf = (viewport: HTMLElement, messageId: string): HTMLElement | null => viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);

export function revealTopOf(viewport: HTMLElement, item: HTMLElement): number {
  const view = viewport.getBoundingClientRect();
  const rect = item.getBoundingClientRect();
  const height = viewport.clientHeight;
  const top = viewport.scrollTop + rect.top - view.top;
  const bottom = top + rect.height;
  const wanted = rect.height >= height ? top : bottom <= top + height ? bottom - height : top;
  const max = Math.max(0, viewport.scrollHeight - height);
  return Math.max(0, Math.min(wanted, max));
}

export function shownAt(viewport: HTMLElement, item: HTMLElement): boolean {
  const view = viewport.getBoundingClientRect();
  const rect = item.getBoundingClientRect();
  return distanceOf(viewport) <= END_EDGE || (rect.top >= view.top - 1 && rect.bottom <= view.bottom + 1);
}

function ours(viewport: HTMLElement, top: number, pending: Pending): boolean {
  if (pending.movedAt === 0) return true;
  const edge = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  return top <= pending.settledTop + 1 || Math.abs(top - edge) <= 1;
}

export function TranscriptScroller({ firstTurnId, onEarlier, className, viewportClassName, viewportStyle, buttonStyle, children, overlay, handle, sending, ready, arrived }: Props) {
  const [state, dispatch] = useReducer(reduceFollow, FOLLOWING);
  const [jump, setJump] = useState<ScrollJump | null>(null);
  const previousTop = useRef(0);
  const viewport = useRef<HTMLDivElement | null>(null);
  const settle = useOpenSettle(viewport, ready, arrived);
  const phase = useRef<FollowState>(state);
  const reveal = useRef<Pending | null>(null);
  const token = useRef(0);

  const frame = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [, setPinTick] = useState(0);
  const renderPin = useCallback((): void => setPinTick((tick) => tick + 1), []);

  const send = useCallback((event: FollowEvent): void => {
    phase.current = reduceFollow(phase.current, event);
    dispatch(event);
    renderPin();
  }, []);

  // Idle -> awaiting prepend -> idle after layout (or immediately on a failed read).
  // Keep the same turn in view even if the user keeps scrolling during the read.
  const prepend = useRef<{ firstTurnId: string | undefined; anchor: HTMLElement | null; offset: number; height: number; top: number } | null>(null);
  const showEarlier = useCallback(() => {
    const node = viewport.current;
    if (!node || !onEarlier || prepend.current) return;
    send({ type: FollowEventType.JumpedAway });
    const anchor = node.querySelector<HTMLElement>("[data-turn]");
    const top = node.scrollTop;
    previousTop.current = top;
    const pending = { firstTurnId, anchor, offset: anchor?.getBoundingClientRect().top ?? 0, height: node.scrollHeight, top };
    prepend.current = pending;
    void onEarlier().then(applied => {
      if (!applied && prepend.current === pending) prepend.current = null;
    });
  }, [firstTurnId, onEarlier, send]);
  useLayoutEffect(() => {
    const pending = prepend.current;
    const node = viewport.current;
    if (!pending || !node || firstTurnId === pending.firstTurnId) return;
    prepend.current = null;
    const movement = previousTop.current - pending.top;
    if (pending.anchor && node.contains(pending.anchor)) {
      node.scrollTop += pending.anchor.getBoundingClientRect().top - pending.offset + movement;
    } else {
      node.scrollTop = previousTop.current + node.scrollHeight - pending.height;
    }
    previousTop.current = node.scrollTop;
  }, [firstTurnId]);

  const stop = useCallback((): void => {
    token.current += 1;
    const had = reveal.current !== null;
    reveal.current = null;
    if (had) renderPin();
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; }
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
  }, []);
  useEffect(() => () => stop(), [stop]);

  const finish = useCallback((id: number): void => {
    if (token.current !== id || reveal.current === null) return;
    stop();
    send({ type: FollowEventType.Revealed });
  }, [send, stop]);

  const place = useCallback((id: number, node: HTMLElement, item: HTMLElement | null): void => {
    const current = reveal.current;
    if (current === null || current.token !== id) return;
    if (item === null) { finish(id); return; }
    if (shownAt(node, item)) {
      reveal.current = { ...current, messageId: null, target: item, movedAt: 0, settledTop: node.scrollTop };
      finish(id);
      return;
    }
    node.scrollTo({ top: revealTopOf(node, item), behavior: "instant" });
    previousTop.current = node.scrollTop;
    if (token.current !== id || reveal.current === null) return;
    reveal.current = { ...current, messageId: null, target: item, movedAt: performance.now(), settledTop: node.scrollTop };
    const guard = (): void => {
      const now = reveal.current;
      if (now === null || now.token !== id || now.messageId !== null) return;
      if (performance.now() - now.movedAt < SETTLE_MS) { frame.current = requestAnimationFrame(() => { frame.current = null; guard(); }); return; }
      finish(id);
    };
    frame.current = requestAnimationFrame(() => { frame.current = null; guard(); });
  }, [finish]);

  const look = useCallback((id: number, frames: number): void => {
    const current = reveal.current;
    if (current === null || current.token !== id || current.messageId === null) return;
    const node = viewport.current;
    const item = node === null ? null : itemOf(node, current.messageId);
    if (node !== null && item !== null) { place(id, node, item); return; }
    if (frames <= 0) { finish(id); return; }
    frame.current = requestAnimationFrame(() => { frame.current = null; look(id, frames - 1); });
  }, [finish, place]);

  const cancelByInput = useCallback((): void => {
    const current = reveal.current;
    if (current === null) return;
    finish(current.token);
  }, [finish]);

  const onWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    settle.input();
    const box = event.target instanceof Element ? event.target.closest("[data-scrolling]") : null;
    if (box !== null && event.currentTarget.contains(box) && boxTakesWheel({ deltaY: event.deltaY, scrollTop: box.scrollTop, clientHeight: box.clientHeight, scrollHeight: box.scrollHeight })) return;
    const scrollable = scrollableOf(event.currentTarget);
    if (event.deltaY < 0 && event.currentTarget.scrollHeight <= event.currentTarget.clientHeight) showEarlier();
    if (event.deltaY < 0 && scrollable) cancelByInput();
    send({ type: FollowEventType.Wheel, deltaY: event.deltaY, scrollable });
  }, [cancelByInput, send, settle.input, showEarlier]);
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    settle.input();
    const pending = phase.current.kind === FollowKind.RevealRequired;
    if (pending && (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") && scrollableOf(event.currentTarget)) cancelByInput();
    send({ type: FollowEventType.Key, key: event.key, scrollable: scrollableOf(event.currentTarget) });
  }, [cancelByInput, send, settle.input]);
  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const top = event.currentTarget.scrollTop;
    const before = previousTop.current;
    previousTop.current = top;
    const current = reveal.current;
    if (current !== null) {
      if (ours(event.currentTarget, top, current)) return;
      finish(current.token);
    }
    // Crossing the edge is a request. Further scroll events within it are not.
    const edge = event.currentTarget.scrollHeight - event.currentTarget.clientHeight > 100 ? 100 : 0;
    if (before > edge && top <= edge && !settle.hidden) showEarlier();
    send({ type: FollowEventType.Scrolled, previousTop: before, top, distance: distanceOf(event.currentTarget) });
  }, [finish, send, showEarlier, settle.hidden]);
  const onClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    const trigger = target === null ? null : target.closest("[data-slot=work-drawer-trigger]");
    if (trigger !== null) { cancelByInput(); if (trigger.getAttribute("aria-expanded") === "false") { send({ type: FollowEventType.WorkOpened }); } else if (trigger.getAttribute("data-header-position") !== "flow") { send({ type: FollowEventType.JumpedAway }); } return; }
    const current = reveal.current;
    if (current === null || current.target === null || (target !== null && current.target.contains(target))) return;
    finish(current.token);
  }, [cancelByInput, finish, send]);
  const onPointerDownCapture = useCallback(() => {
    settle.input();
    const current = reveal.current;
    if (current !== null && (current.messageId !== null || current.target === null)) { cancelByInput(); return; }
    if (phase.current.kind === FollowKind.ScrollingToEnd) send({ type: FollowEventType.JumpedAway });
  }, [cancelByInput, send, settle.input]);
  const onPress = useCallback((direction: JumpDirection) => {
    cancelByInput();
    send({ type: direction === JumpDirection.End ? FollowEventType.ScrollToEndPressed : FollowEventType.JumpedAway });
    setJump(previous => ({ direction, sequence: (previous?.sequence ?? 0) + 1 }));
  }, [cancelByInput, send]);
  const onEndSettled = useCallback(() => send({ type: FollowEventType.ScrollToEndSettled }), [send]);

  const scrollToEndNow = useCallback((): void => {
    const node = viewport.current;
    if (node === null) return;
    cancelByInput();
    send({ type: FollowEventType.ScrollToEndPressed });
    const toEnd = (): void => { node.scrollTo({ top: node.scrollHeight, behavior: "instant" }); previousTop.current = node.scrollTop; };
    toEnd();
    send({ type: FollowEventType.ScrollToEndSettled });
    // Rows below can still change height (lazy rows, the capped drawer, the reserved space): keep going to the end for a few frames.
    let frames = END_RETRY_FRAMES;
    const again = (): void => {
      if (distanceOf(node) > END_EDGE) toEnd();
      frames -= 1;
      if (frames > 0) requestAnimationFrame(again);
    };
    requestAnimationFrame(again);
  }, [cancelByInput, send]);

  useEffect(() => {
    const node = viewport.current;
    if (node === null) return;
    const measure = (): void => {
      const style = getComputedStyle(node);
      const room = node.clientHeight - (Number.parseFloat(style.paddingTop) || 0) - (Number.parseFloat(style.paddingBottom) || 0);
      node.style.setProperty(TRANSCRIPT_AVAIL, `${Math.max(0, room)}px`);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [viewportStyle?.paddingBottom]);

  useImperativeHandle(handle, () => ({
    showEarlier,
    scrollToEnd: () => onPress(JumpDirection.End),
    scrollToSent: () => {
      settle.input();
      if (reducedMotion()) scrollToEndNow();
      else onPress(JumpDirection.End);
    },
    cancel: cancelByInput,
  }), [cancelByInput, onPress, scrollToEndNow, settle.input, showEarlier]);

  const revealMessage = useCallback((messageId: string): void => {
    const node = viewport.current;
    if (node !== null && phase.current.kind === FollowKind.Following && distanceOf(node) <= END_EDGE) return;
    stop();
    const id = token.current;
    reveal.current = { token: id, messageId, target: null, movedAt: 0, settledTop: previousTop.current };
    send({ type: FollowEventType.RevealRequired });
    look(id, WAIT_FRAMES);
    timer.current = setTimeout(() => { timer.current = null; if (token.current === id && reveal.current?.messageId !== null) finish(id); }, WAIT_MS);
  }, [finish, look, send, stop]);

  return (
    <TranscriptRevealContext.Provider value={revealMessage}>
      <MessageScrollerProvider autoScroll={!sending && followingOf(state) && reveal.current === null} defaultScrollPosition="end">
        <TranscriptJumpProvider viewport={viewport} dispatch={dispatch}>
          <MessageScroller className={className}>
            <MessageScrollerViewport ref={viewport} data-settling={settle.hidden ? "true" : undefined} aria-live="polite" className={viewportClassName} style={viewportStyle} onWheel={onWheel} onKeyDown={onKeyDown} onScroll={onScroll} onClickCapture={onClickCapture}
              onPointerDownCapture={onPointerDownCapture}
              onTouchMove={() => { settle.input(); cancelByInput(); send({ type: FollowEventType.JumpedAway }); }}>
              {children}
            </MessageScrollerViewport>
            <ScrollControls jump={jump} phase={state.kind} viewport={viewport} onEndSettled={onEndSettled} onPress={onPress} endStyle={buttonStyle} />
            {overlay}
          </MessageScroller>
        </TranscriptJumpProvider>
      </MessageScrollerProvider>
    </TranscriptRevealContext.Provider>
  );
}

/** The middle of the messages and the composer: the scroll area less its scrollbar. */
const CENTERED: CSSProperties = { insetInlineStart: "calc(50% - var(--scrollbar-gutter, 0px) / 2)" };

function ScrollControls({ jump, phase, viewport, onEndSettled, onPress, endStyle }: { readonly jump: ScrollJump | null; readonly phase: FollowKind; readonly viewport: RefObject<HTMLDivElement | null>; readonly onEndSettled: () => void; readonly onPress: (direction: JumpDirection) => void; readonly endStyle?: CSSProperties }) {
  const { scrollToStart, scrollToEnd } = useMessageScroller();
  const scrollable = useMessageScrollerScrollable();
  const done = useRef(0);
  useEffect(() => {
    if (jump === null || jump.sequence === done.current) return;
    if (jump.direction === JumpDirection.End && phase !== FollowKind.ScrollingToEnd) return;
    done.current = jump.sequence;
    if (jump.direction === JumpDirection.Start) { scrollToStart({ behavior: "smooth" }); return; }
    const node = viewport.current;
    if (node === null) return;
    let limit: ReturnType<typeof setTimeout> | null = null;
    const arrive = () => {
      if (limit !== null) clearTimeout(limit);
      node.removeEventListener("scrollend", settle);
      onEndSettled();
    };
    const settle = () => {
      if (distanceOf(node) > END_EDGE) { scrollToEnd({ behavior: "smooth" }); return; }
      arrive();
    };
    node.addEventListener("scrollend", settle);
    limit = setTimeout(() => { scrollToEnd({ behavior: "instant" }); arrive(); }, END_ANIMATION_MS);
    settle();
    return () => {
      if (limit !== null) clearTimeout(limit);
      node.removeEventListener("scrollend", settle);
      if (distanceOf(node) > END_EDGE) node.scrollTo({ top: node.scrollTop, behavior: "instant" });
    };
  }, [jump, phase, viewport, onEndSettled, scrollToStart, scrollToEnd]);
  return (
    <>
      <MessageScrollerButton
        direction={JumpDirection.Start}
        render={(props, state) => {
          const visible = state.active && scrollable.end;
          return <Button {...props} variant="secondary" size="icon-sm" data-active={visible ? "true" : "false"} inert={!visible} aria-hidden={!visible} />;
        }}
        className="rounded-full shadow-sm"
        style={CENTERED}
        onClick={(event) => {
          event.preventDefault();
          onPress(JumpDirection.Start);
        }}
      />
      <MessageScrollerButton
        className="rounded-full shadow-sm"
        style={{ ...CENTERED, ...endStyle }}
        onClick={(event) => {
          event.preventDefault();
          onPress(JumpDirection.End);
        }}
      />
    </>
  );
}
