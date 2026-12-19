import { assertNever } from "@agent-harness/client-sdk";

// Whether the transcript follows the end of a streaming reply (docs/APP.md, "Transcript scrolling"). One owner of the decision; the Message Scroller library only pins while
// it is told `autoScroll`, so `followingOf(state)` is what the screen passes it.
//
//   state              event                                       next
//   Following          Wheel up / Key up (and something to scroll)  Escaped
//   Following          Scrolled, top fell                            Escaped   (scrollbar drag, touch, trackpad, even inside the 8px edge: a clamp when the content shrinks keeps the top, and never falls)
//   Following          Scrolled, top did not fall                   Following (a pin while the content grows puts it away from the edge with no movement: not the person)
//   Escaped            Scrolled, top rose, at the end               Following (a move back toward the edge; a scroll that did not rise never resumes: growth is not the person)
//   any                RevealRequired (a message was just sent while reading history)  RevealRequired  (a jump in flight is cancelled)
//   RevealRequired     Wheel up / Key up (and something to scroll)  Escaped   (the person scrolled away: cancel the pending reveal)
//   RevealRequired     Revealed                                    Following (the sent message is in view, or the reveal was dropped; streaming follows again)
//   RevealRequired     WorkOpened / JumpedAway                     Escaped   (the same, by a press or a jump)
//   RevealRequired     Scrolled, ContentGrew, ProgrammaticScroll   unchanged (the reveal's own scroll, loading and growth are not the person)
//   Following          WorkOpened (a "Worked for" row opened by hand)  Escaped   (what grows is above the end: the pin must not carry the row the person pressed out from under the pointer)
//   Following          JumpedAway (message rail or scroll-to-start button)  Escaped   (the jump leaves the end: streaming must not pull the view back; same reasoning as WorkOpened)
//   any                ScrollToEndPressed                           ScrollingToEnd (smooth jump; pin stays off while content loads)
//   ScrollingToEnd     ScrollToEndSettled                           Following
//   ScrollingToEnd     Wheel / navigation key / pointer / touch     Escaped (cancel the jump)
//   ScrollingToEnd     Scrolled, ContentGrew, Revealed, JumpedAway, WorkOpened  unchanged
//   any                ContentGrew, ProgrammaticScroll              unchanged (growth is never a reason to pin or to release)
//   other              Wheel down, other keys, stale completions    unchanged (Revealed and ScrollToEndSettled do nothing outside the state they complete)
//
// A programmatic pin only ever raises the top (or clamps it to the end, distance 0), so a fall with room below is the person's. The library's own rule re-pinned
// whenever a scroll left the view within 8px of the end, which beat a slow scroll up while content grew. The same rule re-pinned an escaped view on any scroll
// that had not fallen (content growing above pushed the distance up while the top stayed put), so an escaped view resumes following only by moving toward the end.

export const FollowKind = { Following: "following", Escaped: "escaped", ScrollingToEnd: "scrolling_to_end", RevealRequired: "reveal_required" } as const;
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
  RevealRequired: "reveal_required",
  Revealed: "revealed",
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
  | { readonly type: typeof FollowEventType.ScrollToEndSettled }
  /** A message was just sent while the person was not at the end: bring it into view and keep the pin off until then. */
  | { readonly type: typeof FollowEventType.RevealRequired }
  /** The pending reveal is over (the message is in view, or it was cancelled): a completion that is late does nothing. */
  | { readonly type: typeof FollowEventType.Revealed };

/** Within this many pixels of the end the view counts as at the end (the library's default edge). */
export const END_EDGE = 8;
/** A top that fell by at least this much is a scroll up. */
const UP_EPSILON = 1;
/** A top that rose by at least this much has moved toward the end; less is rounding. */
const DOWN_EPSILON = 1;
const UP_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "PageUp", "Home"]);
const SCROLL_KEYS: ReadonlySet<string> = new Set([...UP_KEYS, "ArrowDown", "PageDown", "End", " "]);

export const FOLLOWING: FollowState = { kind: FollowKind.Following };
export const ESCAPED: FollowState = { kind: FollowKind.Escaped };
export const SCROLLING_TO_END: FollowState = { kind: FollowKind.ScrollingToEnd };
export const REVEAL_REQUIRED: FollowState = { kind: FollowKind.RevealRequired };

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
      // Lazy rendering may change geometry during the jump and the reveal; explicit input owns
      // cancellation, and scrollend or the scroller's own report owns completion against the latest height.
      if (state.kind === FollowKind.ScrollingToEnd || state.kind === FollowKind.RevealRequired) return state;
      const fell = event.top < event.previousTop - UP_EPSILON;
      const rose = event.top > event.previousTop + DOWN_EPSILON;
      // A fall with room is the person's, at any distance (even inside the edge).
      if (fell && (event.distance > UP_EPSILON || state.kind === FollowKind.Following)) return ESCAPED;
      // Escaped: only a move toward the end that arrives at the edge resumes. Following: a scroll that did not fall stays.
      if (state.kind === FollowKind.Following) return FOLLOWING;
      return rose && event.distance <= END_EDGE ? FOLLOWING : state;
    }
    case FollowEventType.ContentGrew:
    case FollowEventType.ProgrammaticScroll:
      return state;
    case FollowEventType.WorkOpened:
      return state.kind === FollowKind.Following || state.kind === FollowKind.RevealRequired ? ESCAPED : state;
    case FollowEventType.JumpedAway:
      return state.kind === FollowKind.ScrollingToEnd ? state : ESCAPED;
    case FollowEventType.ScrollToEndPressed:
      return SCROLLING_TO_END;
    case FollowEventType.ScrollToEndSettled:
      return state.kind === FollowKind.ScrollingToEnd ? FOLLOWING : state;
    case FollowEventType.RevealRequired:
      return REVEAL_REQUIRED;
    case FollowEventType.Revealed:
      return state.kind === FollowKind.RevealRequired ? FOLLOWING : state;
    default:
      return assertNever(event);
  }
}
