import { assertNever } from "@agent-harness/client-sdk";

// Whether the transcript follows the end of a streaming reply (docs/APP.md, "Transcript scrolling"). One owner of the decision; the Message Scroller library only pins while
// it is told `autoScroll`, so `followingOf(state)` is what the screen passes it.
//
//   state      event                                       next
//   Following  Wheel up / Key up (and something to scroll)  Escaped
//   Following  Scrolled, top fell and not at the end        Escaped   (scrollbar drag, touch, trackpad, even inside the edge threshold)
//   Escaped    Scrolled, top did not fall, at the end       Following
//   Following  WorkOpened (a "Worked for" row opened by hand)  Escaped   (what grows is above the end: the pin must not carry the row the person pressed out from under the pointer)
//   Following  JumpedAway (message rail or scroll-to-start button)  Escaped   (the jump leaves the end: streaming must not pull the view back; same reasoning as WorkOpened)
//   any        ScrollToEndPressed                           ScrollingToEnd (smooth jump; pin stays off while content loads)
//   ScrollingToEnd  ScrollToEndSettled                       Following
//   ScrollingToEnd  Wheel / navigation key / pointer / touch Escaped (cancel the jump)
//   any        ContentGrew, ProgrammaticScroll              unchanged (growth is never a reason to pin or to release)
//
// A programmatic pin only ever raises the top (or clamps it to the end, distance 0), so a fall with room below is the person's. The library's own rule re-pinned
// whenever a scroll left the view within 8px of the end, which beat a slow scroll up while content grew.

export const FollowKind = { Following: "following", Escaped: "escaped", ScrollingToEnd: "scrolling_to_end" } as const;
export type FollowKind = (typeof FollowKind)[keyof typeof FollowKind];
export type FollowState = { readonly kind: FollowKind };

export const FollowEventType = {
  Wheel: "wheel",
  Key: "key",
  Scrolled: "scrolled",
  ContentGrew: "content_grew",
  ProgrammaticScroll: "programmatic_scroll",
  WorkOpened: "work_opened",
  JumpedAway: "jumped_away",
  ScrollToEndPressed: "scroll_to_end_pressed",
  ScrollToEndSettled: "scroll_to_end_settled",
} as const;

export type FollowEvent =
  | { readonly type: typeof FollowEventType.Wheel; readonly deltaY: number; readonly scrollable: boolean }
  | { readonly type: typeof FollowEventType.Key; readonly key: string; readonly scrollable: boolean }
  /** A scroll event: the top before and after, and the distance from the end after. */
  | { readonly type: typeof FollowEventType.Scrolled; readonly previousTop: number; readonly top: number; readonly distance: number }
  | { readonly type: typeof FollowEventType.ContentGrew }
  | { readonly type: typeof FollowEventType.ProgrammaticScroll }
  | { readonly type: typeof FollowEventType.WorkOpened }
  | { readonly type: typeof FollowEventType.JumpedAway }
  | { readonly type: typeof FollowEventType.ScrollToEndPressed }
  | { readonly type: typeof FollowEventType.ScrollToEndSettled };

/** Within this many pixels of the end the view counts as at the end (the library's default edge). */
export const END_EDGE = 8;
/** A top that fell by at least this much, with room below, is a scroll up. */
const UP_EPSILON = 1;
const UP_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "PageUp", "Home"]);
const SCROLL_KEYS: ReadonlySet<string> = new Set([...UP_KEYS, "ArrowDown", "PageDown", "End", " "]);

export const FOLLOWING: FollowState = { kind: FollowKind.Following };
export const ESCAPED: FollowState = { kind: FollowKind.Escaped };
export const SCROLLING_TO_END: FollowState = { kind: FollowKind.ScrollingToEnd };

export function followingOf(state: FollowState): boolean {
  return state.kind === FollowKind.Following;
}

export function reduceFollow(state: FollowState, event: FollowEvent): FollowState {
  switch (event.type) {
    case FollowEventType.Wheel:
      return (event.deltaY < 0 || state.kind === FollowKind.ScrollingToEnd && event.deltaY !== 0) && event.scrollable ? ESCAPED : state;
    case FollowEventType.Key:
      return (state.kind === FollowKind.ScrollingToEnd ? SCROLL_KEYS : UP_KEYS).has(event.key) && event.scrollable ? ESCAPED : state;
    case FollowEventType.Scrolled: {
      // Lazy rendering may change geometry during the jump; explicit input owns
      // cancellation, and scrollend owns completion against the latest height.
      if (state.kind === FollowKind.ScrollingToEnd) return state;
      const fell = event.top < event.previousTop - UP_EPSILON;
      if (fell && event.distance > UP_EPSILON) return ESCAPED;
      return !fell && event.distance <= END_EDGE ? FOLLOWING : state;
    }
    case FollowEventType.ContentGrew:
    case FollowEventType.ProgrammaticScroll:
      return state;
    case FollowEventType.WorkOpened:
    case FollowEventType.JumpedAway:
      return ESCAPED;
    case FollowEventType.ScrollToEndPressed:
      return SCROLLING_TO_END;
    case FollowEventType.ScrollToEndSettled:
      return state.kind === FollowKind.ScrollingToEnd ? FOLLOWING : state;
    default:
      return assertNever(event);
  }
}
