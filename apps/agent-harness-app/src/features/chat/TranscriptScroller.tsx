import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useReducer, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, ReactNode, Ref, RefObject, UIEvent, WheelEvent } from "react";

import { MessageScroller, MessageScrollerButton, MessageScrollerProvider, MessageScrollerViewport, useMessageScroller, useMessageScrollerScrollable } from "@/components/ui/message-scroller";
import { Button } from "@/components/ui/button";
import { TranscriptJumpProvider } from "./TranscriptJump";
import { boxTakesWheel } from "../../lib/Clamp";
import { END_EDGE, FOLLOWING, FollowEventType, FollowKind, followingOf, reduceFollow } from "./ScrollFollow";
import type { FollowEvent, FollowState } from "./ScrollFollow";
import { sendScrollOf } from "./SendScroll";

// The chat transcript's scroller: the Message Scroller library plus the follow machine (`ScrollFollow.ts`). The machine decides when the view is pinned to the end
// (`autoScroll`); this file only turns DOM events into its events. The library's own escape (a wheel, a touch or a key, ignored for 180ms after each pin, and undone
// by any scroll that ends within 8px of the end) lost against streaming content.
//
// Besides the library's pins, the scroller makes one programmatic scroll: revealing the message just sent while the person reads history (`revealMessage`, the
// `reveal_required` state in `ScrollFollow.ts`). Its scroll events are not the person's (they never reach the machine), any input or a press elsewhere cancels
// it, and every reveal has a token: a frame, timer or press of an older reveal, a newer reveal or an unmount does nothing.

type Props = {
  readonly className?: string;
  readonly viewportClassName?: string;
  readonly viewportStyle?: CSSProperties;
  readonly buttonStyle?: CSSProperties;
  readonly children: ReactNode;
  /** Drawn over the scroller, inside its provider: the message rail (`MessageRailView.tsx`) reads the scroller and jumps through it. */
  readonly overlay?: ReactNode;
  /** The scroller's controls for the screen that owns the session (docs/APP.md, "Transcript scrolling"): the send's reveal, and a new session dropping what was pending. */
  readonly handle?: Ref<TranscriptScrollerHandle>;
};

/** What the screen owning the transcript may ask of its scroller. */
export type TranscriptScrollerHandle = {
  /** The state of the follow machine now, for `sendScrollOf`. */
  readonly state: () => FollowState;
  /** Send a follow event asked at the send (its reveal, or nothing; see `SendScroll.ts`). A late one lands in the machine's table (a cancelled reveal or an escape is not pulled back). */
  readonly send: (event: FollowEvent) => void;
  /** Drop a pending reveal (a session change, a send that never became a turn): late frames, timers and presses of it do nothing. */
  readonly cancel: () => void;
};

/** Reveal the message of an item (`MessageScrollerItem` `messageId`, the same as `data-message-id`) by scrolling the transcript only as far as it takes. */
export type TranscriptReveal = (messageId: string) => void;

/** The reveal of the transcript whose content surrounds the reader; null outside a `TranscriptScroller`. The screen takes it when it sends, so a send reaches the scroller that is mounted. */
export const TranscriptRevealContext = createContext<TranscriptReveal | null>(null);

export function useTranscriptReveal(): TranscriptReveal | null {
  return useContext(TranscriptRevealContext);
}

export { useTranscriptJump } from "./TranscriptJump";

const distanceOf = (viewport: HTMLElement): number => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
const scrollableOf = (viewport: HTMLElement): boolean => viewport.scrollHeight - viewport.clientHeight > END_EDGE;
const JumpDirection = { Start: "start", End: "end" } as const;
type JumpDirection = (typeof JumpDirection)[keyof typeof JumpDirection];
type ScrollJump = { readonly direction: JumpDirection; readonly sequence: number };

/** Frames a sent message may take to be drawn (the turn is read again and its live view arrives) before the reveal gives up; and the same bound in milliseconds for a window whose frames are paused. */
const WAIT_FRAMES = 60;
const WAIT_MS = 1000;
/** The guard of our own reveal scroll: the scroll events it raises, and the clamp growth causes within it, are not passed to the machine. */
const SETTLE_MS = 120;

type Pending = {
  readonly token: number;
  /** The message still to be found; null once it is drawn and the view has been placed. */
  readonly messageId: string | null;
  /** The item element: a press inside it keeps the follow that the reveal took away (opening the options of the sent message). */
  readonly target: HTMLElement | null;
  /** `performance.now()` of the reveal's own scroll (0 when nothing moved), and the top it reached: the scroll events that stay there are its own. */
  readonly movedAt: number;
  readonly settledTop: number;
};

const itemOf = (viewport: HTMLElement, messageId: string): HTMLElement | null => viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);

/** The top that shows `item` whole: its top at the top of the viewport if it fits below, else the least scroll that shows its end, and the end of the content at most. */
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

/** Whether `item` shows whole in the viewport, or the view is at the end already (there is nothing below to scroll from). */
export function shownAt(viewport: HTMLElement, item: HTMLElement): boolean {
  const view = viewport.getBoundingClientRect();
  const rect = item.getBoundingClientRect();
  return distanceOf(viewport) <= END_EDGE || (rect.top >= view.top - 1 && rect.bottom <= view.bottom + 1);
}

/** Whether a scroll event still belongs to our reveal: its own scroll, which stays where it left the view, put the view at the end, or was clamped there by growth or lazy rendering. */
function ours(viewport: HTMLElement, top: number, pending: Pending): boolean {
  if (pending.movedAt === 0) return true;
  const edge = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  return top <= pending.settledTop + 1 || Math.abs(top - edge) <= 1;
}

export function TranscriptScroller({ className, viewportClassName, viewportStyle, buttonStyle, children, overlay, handle }: Props) {
  const [state, dispatch] = useReducer(reduceFollow, FOLLOWING);
  const [jump, setJump] = useState<ScrollJump | null>(null);
  const previousTop = useRef(0);
  const viewport = useRef<HTMLDivElement | null>(null);
  const phase = useRef<FollowState>(state);
  const reveal = useRef<Pending | null>(null);
  const token = useRef(0);

  const frame = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The library pins only while the machine follows AND no reveal is pending (a reveal still waits for its message while the machine is back in Following):
  // `pinTick` renders that change, since `reveal` is a ref.
  const [, setPinTick] = useState(0);
  const renderPin = useCallback((): void => setPinTick((tick) => tick + 1), []);

  // The machine is read synchronously (a frame or a timer runs before the next render) and mirrored to the reducer that renders.
  const send = useCallback((event: FollowEvent): void => {
    phase.current = reduceFollow(phase.current, event);
    dispatch(event);
    renderPin();
  }, []);

  const stop = useCallback((): void => {
    token.current += 1;
    const had = reveal.current !== null;
    reveal.current = null;
    if (had) renderPin();
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; }
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
  }, []);
  useEffect(() => () => stop(), [stop]);

  /** The pending reveal is over (placed, or the message never came: a queued or failed send): a late frame, timer or press of it does nothing (token), and the machine leaves `reveal_required`. */
  const finish = useCallback((id: number): void => {
    if (token.current !== id || reveal.current === null) return;
    stop();
    send({ type: FollowEventType.Revealed });
  }, [send, stop]);

  /** The message is drawn: place the view when it is not in view, then wait out the guard of our own scroll before the reveal is done. */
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
    // The message may be gone already (a session change, a newer reveal): the token says so, and nothing pending stays.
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

  // The person's input cancels a pending reveal at once, and the reveal is done.
  const cancelByInput = useCallback((): void => {
    const current = reveal.current;
    if (current === null) return;
    finish(current.token);
  }, [finish]);

  useImperativeHandle(handle, () => ({
    state: () => phase.current,
    send: (event) => send(event),
    cancel: () => cancelByInput(),
  }), [cancelByInput, send]);

  // A wheel over an expanded message's own scroll box (`ClampedContent`) that still has room in that direction scrolls the box, not the chat: it is not the person leaving the end.
  // At the box's end the wheel chains to the chat (the box does not trap it), and then it counts.
  const onWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    const box = event.target instanceof Element ? event.target.closest("[data-scrolling]") : null;
    if (box !== null && event.currentTarget.contains(box) && boxTakesWheel({ deltaY: event.deltaY, scrollTop: box.scrollTop, clientHeight: box.clientHeight, scrollHeight: box.scrollHeight })) return;
    const scrollable = scrollableOf(event.currentTarget);
    if (event.deltaY < 0 && scrollable) cancelByInput();
    send({ type: FollowEventType.Wheel, deltaY: event.deltaY, scrollable });
  }, [cancelByInput, send]);
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const pending = phase.current.kind === FollowKind.RevealRequired;
    if (pending && (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") && scrollableOf(event.currentTarget)) cancelByInput();
    send({ type: FollowEventType.Key, key: event.key, scrollable: scrollableOf(event.currentTarget) });
  }, [cancelByInput, send]);
  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const top = event.currentTarget.scrollTop;
    const before = previousTop.current;
    previousTop.current = top;
    const current = reveal.current;
    if (current !== null) {
      // Our own scroll and its clamp are not the person's; a scroll that moves the view off where the reveal left it is, and ends the reveal.
      if (ours(event.currentTarget, top, current)) return;
      finish(current.token);
    }
    send({ type: FollowEventType.Scrolled, previousTop: before, top, distance: distanceOf(event.currentTarget) });
  }, [finish, send]);
  // A closed "Worked for" row pressed open grows the content above the end: stop pinning, so the pressed row stays where the pointer is. A press inside the
  // message a reveal placed keeps the follow that the reveal took away (its own scroll is not the person leaving the message); a press elsewhere cancels it.
  const onClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    const trigger = target === null ? null : target.closest("[data-slot=work-drawer-trigger]");
    if (trigger?.getAttribute("aria-expanded") === "false") { cancelByInput(); send({ type: FollowEventType.WorkOpened }); return; }
    const current = reveal.current;
    if (current === null || current.target === null || (target !== null && current.target.contains(target))) return;
    finish(current.token);
  }, [cancelByInput, finish, send]);
  const onPointerDownCapture = useCallback(() => {
    const current = reveal.current;
    if (current !== null && (current.messageId !== null || current.target === null)) { cancelByInput(); return; }
    if (phase.current.kind === FollowKind.ScrollingToEnd) send({ type: FollowEventType.JumpedAway });
  }, [cancelByInput, send]);
  const onPress = useCallback((direction: JumpDirection) => {
    cancelByInput();
    send({ type: direction === JumpDirection.End ? FollowEventType.ScrollToEndPressed : FollowEventType.JumpedAway });
    setJump(previous => ({ direction, sequence: (previous?.sequence ?? 0) + 1 }));
  }, [cancelByInput, send]);
  const onEndSettled = useCallback(() => send({ type: FollowEventType.ScrollToEndSettled }), [send]);

  // A message was just sent: reveal it. A view already at the end needs nothing (the pin brings it in view), a jump in flight cancels (the reveal takes over).
  const revealMessage = useCallback((messageId: string): void => {
    const node = viewport.current;
    // Only a state that takes a reveal is asked (see SendScroll.ts): elsewhere the request is not sent here (the caller asked with `sendScrollOf`).
    const event = sendScrollOf(phase.current, 0, 1);
    if (event === null || event.type !== FollowEventType.RevealRequired) return;
    if (node !== null && phase.current.kind === FollowKind.Following && distanceOf(node) <= END_EDGE) return;
    stop();
    const id = token.current;
    reveal.current = { token: id, messageId, target: null, movedAt: 0, settledTop: previousTop.current };
    send(event);
    look(id, WAIT_FRAMES);
    timer.current = setTimeout(() => { timer.current = null; if (token.current === id && reveal.current?.messageId !== null) finish(id); }, WAIT_MS);
  }, [finish, look, send, stop]);

  return (
    <TranscriptRevealContext.Provider value={revealMessage}>
      <MessageScrollerProvider autoScroll={followingOf(state) && reveal.current === null} defaultScrollPosition="end">
        <TranscriptJumpProvider viewport={viewport} dispatch={dispatch}>
          <MessageScroller className={className}>
            <MessageScrollerViewport ref={viewport} aria-live="polite" className={viewportClassName} style={viewportStyle} onWheel={onWheel} onKeyDown={onKeyDown} onScroll={onScroll} onClickCapture={onClickCapture}
              onPointerDownCapture={onPointerDownCapture}
              onTouchMove={() => { cancelByInput(); send({ type: FollowEventType.JumpedAway }); }}>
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

/** Both directions use native smooth scrolling. Bottom restores following only
 * after scrollend reaches the current end, continuing smoothly if lazy content grew. */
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
    const settle = () => {
      if (distanceOf(node) > END_EDGE) { scrollToEnd({ behavior: "smooth" }); return; }
      node.removeEventListener("scrollend", settle);
      onEndSettled();
    };
    node.addEventListener("scrollend", settle);
    settle();
    return () => {
      node.removeEventListener("scrollend", settle);
      // Input, a newer jump or unmount cancels the previous native animation.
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
        onClick={(event) => {
          event.preventDefault();
          onPress(JumpDirection.Start);
        }}
      />
      <MessageScrollerButton
        className="rounded-full shadow-sm"
        style={endStyle}
        onClick={(event) => {
          event.preventDefault();
          onPress(JumpDirection.End);
        }}
      />
    </>
  );
}
