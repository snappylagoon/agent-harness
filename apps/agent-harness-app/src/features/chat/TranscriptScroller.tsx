import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode, UIEvent, WheelEvent } from "react";

import { MessageScroller, MessageScrollerButton, MessageScrollerProvider, MessageScrollerViewport, useMessageScroller } from "@/components/ui/message-scroller";
import { TranscriptJumpProvider } from "./TranscriptJump";
import { boxTakesWheel } from "../../lib/Clamp";
import { END_EDGE, FOLLOWING, FollowEventType, followingOf, reduceFollow } from "./ScrollFollow";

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

export function TranscriptScroller({ className, viewportClassName, viewportStyle, buttonStyle, children, overlay }: Props) {
  const [state, dispatch] = useReducer(reduceFollow, FOLLOWING);
  const [jumps, setJumps] = useState(0);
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
  const onPress = useCallback(() => {
    dispatch({ type: FollowEventType.ScrollToEndPressed });
    setJumps((count) => count + 1);
  }, []);

  return (
    <MessageScrollerProvider autoScroll={followingOf(state)} defaultScrollPosition="end">
      <TranscriptJumpProvider viewport={viewport} dispatch={dispatch}>
      <MessageScroller className={className}>
        <MessageScrollerViewport ref={viewport} aria-live="polite" className={viewportClassName} style={viewportStyle} onWheel={onWheel} onKeyDown={onKeyDown} onScroll={onScroll} onClickCapture={onClickCapture}>
          {children}
        </MessageScrollerViewport>
        <ScrollToEnd jumps={jumps} onPress={onPress} style={buttonStyle} />
        {overlay}
      </MessageScroller>
      </TranscriptJumpProvider>
    </MessageScrollerProvider>
  );
}

/** The control: it follows again first (autoScroll true), and only then scrolls, smoothly, so the library pins the end it reaches. */
function ScrollToEnd({ jumps, onPress, style }: { readonly jumps: number; readonly onPress: () => void; readonly style?: CSSProperties }) {
  const { scrollToEnd } = useMessageScroller();
  const done = useRef(0);
  useEffect(() => {
    if (jumps === done.current) return;
    done.current = jumps;
    scrollToEnd({ behavior: "smooth" });
  }, [jumps, scrollToEnd]);
  return (
    <MessageScrollerButton
      className="rounded-full"
      style={style}
      onClick={(event) => {
        event.preventDefault();
        onPress();
      }}
    />
  );
}
