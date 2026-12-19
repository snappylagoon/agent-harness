import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode, RefObject, UIEvent, WheelEvent } from "react";

import { MessageScroller, MessageScrollerButton, MessageScrollerProvider, MessageScrollerViewport, useMessageScroller, useMessageScrollerScrollable } from "@/components/ui/message-scroller";
import { Button } from "@/components/ui/button";
import { TranscriptJumpProvider } from "./TranscriptJump";
import { boxTakesWheel } from "../../lib/Clamp";
import { END_EDGE, FOLLOWING, FollowEventType, FollowKind, followingOf, reduceFollow } from "./ScrollFollow";

// The chat transcript's scroller: the Message Scroller library plus the follow machine (`ScrollFollow.ts`). The machine decides when the view is pinned to the end
// (`autoScroll`); this file only turns DOM events into its events. The library's own escape (a wheel, a touch or a key, ignored for 180ms after each pin, and undone
// by any scroll that ends within 8px of the end) lost against streaming content.

type Props = {
  readonly className?: string;
  readonly viewportClassName?: string;
  readonly viewportStyle?: CSSProperties;
  readonly buttonStyle?: CSSProperties;
  readonly children: ReactNode;
  /** Drawn over the scroller, inside its provider: the message rail (`MessageRailView.tsx`) reads the scroller and jumps through it. */
  readonly overlay?: ReactNode;
};

export { useTranscriptJump } from "./TranscriptJump";

const distanceOf = (viewport: HTMLElement): number => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
const scrollableOf = (viewport: HTMLElement): boolean => viewport.scrollHeight - viewport.clientHeight > END_EDGE;
const JumpDirection = { Start: "start", End: "end" } as const;
type JumpDirection = (typeof JumpDirection)[keyof typeof JumpDirection];
type ScrollJump = { readonly direction: JumpDirection; readonly sequence: number };

export function TranscriptScroller({ className, viewportClassName, viewportStyle, buttonStyle, children, overlay }: Props) {
  const [state, dispatch] = useReducer(reduceFollow, FOLLOWING);
  const [jump, setJump] = useState<ScrollJump | null>(null);
  const previousTop = useRef(0);
  const viewport = useRef<HTMLDivElement | null>(null);

  // A wheel over an expanded message's own scroll box (`ClampedContent`) that still has room in that direction scrolls the box, not the chat: it is not the person leaving the end.
  // At the box's end the wheel chains to the chat (the box does not trap it), and then it counts.
  const onWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    const box = event.target instanceof Element ? event.target.closest("[data-scrolling]") : null;
    if (box !== null && event.currentTarget.contains(box) && boxTakesWheel({ deltaY: event.deltaY, scrollTop: box.scrollTop, clientHeight: box.clientHeight, scrollHeight: box.scrollHeight })) return;
    dispatch({ type: FollowEventType.Wheel, deltaY: event.deltaY, scrollable: scrollableOf(event.currentTarget) });
  }, []);
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => dispatch({ type: FollowEventType.Key, key: event.key, scrollable: scrollableOf(event.currentTarget) }), []);
  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const top = event.currentTarget.scrollTop;
    dispatch({ type: FollowEventType.Scrolled, previousTop: previousTop.current, top, distance: distanceOf(event.currentTarget) });
    previousTop.current = top;
  }, []);
  // A closed "Worked for" row pressed open grows the content above the end: stop pinning, so the pressed row stays where the pointer is.
  const onClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const trigger = event.target instanceof Element ? event.target.closest("[data-slot=work-drawer-trigger]") : null;
    if (trigger?.getAttribute("aria-expanded") === "false") dispatch({ type: FollowEventType.WorkOpened });
  }, []);
  const onPress = useCallback((direction: JumpDirection) => {
    dispatch({ type: direction === JumpDirection.End ? FollowEventType.ScrollToEndPressed : FollowEventType.JumpedAway });
    setJump(previous => ({ direction, sequence: (previous?.sequence ?? 0) + 1 }));
  }, []);
  const onEndSettled = useCallback(() => dispatch({ type: FollowEventType.ScrollToEndSettled }), []);

  return (
    <MessageScrollerProvider autoScroll={followingOf(state)} defaultScrollPosition="end">
      <TranscriptJumpProvider viewport={viewport} dispatch={dispatch}>
      <MessageScroller className={className}>
        <MessageScrollerViewport ref={viewport} aria-live="polite" className={viewportClassName} style={viewportStyle} onWheel={onWheel} onKeyDown={onKeyDown} onScroll={onScroll} onClickCapture={onClickCapture}
          onPointerDownCapture={() => { if (state.kind === FollowKind.ScrollingToEnd) dispatch({ type: FollowEventType.JumpedAway }); }}
          onTouchMove={() => dispatch({ type: FollowEventType.JumpedAway })}>
          {children}
        </MessageScrollerViewport>
        <ScrollControls jump={jump} phase={state.kind} viewport={viewport} onEndSettled={onEndSettled} onPress={onPress} endStyle={buttonStyle} />
        {overlay}
      </MessageScroller>
      </TranscriptJumpProvider>
    </MessageScrollerProvider>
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
