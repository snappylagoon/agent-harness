import { assertNever } from "@agent-harness/client-sdk";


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
  | { readonly type: typeof FollowEventType.Scrolled; readonly previousTop: number; readonly top: number; readonly distance: number }
  | { readonly type: typeof FollowEventType.ContentGrew }
  | { readonly type: typeof FollowEventType.ProgrammaticScroll }
  | { readonly type: typeof FollowEventType.WorkOpened }
  | { readonly type: typeof FollowEventType.JumpedAway }
  | { readonly type: typeof FollowEventType.ScrollToEndPressed }
  | { readonly type: typeof FollowEventType.ScrollToEndSettled }
  | { readonly type: typeof FollowEventType.RevealRequired }
  | { readonly type: typeof FollowEventType.Revealed };

export const END_EDGE = 8;
const UP_EPSILON = 1;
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
      if (state.kind === FollowKind.ScrollingToEnd || state.kind === FollowKind.RevealRequired) return state;
      const fell = event.top < event.previousTop - UP_EPSILON;
      const rose = event.top > event.previousTop + DOWN_EPSILON;
      if (fell && (event.distance > UP_EPSILON || state.kind === FollowKind.Following)) return ESCAPED;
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
