// How a chat opens: the transcript is laid out and scrolled to the bottom while it is hidden, and shown once the bottom holds still.
// States and transitions (one reducer owns them; the scroller derives "hidden" from the state):
//
//   loading     --arrived-->          holding     (the turns are in the page, the chat is not ready to be drawn: hidden)
//   loading     --ready-->            positioning
//   holding     --ready-->            positioning
//   holding     --timed out / input-->shown
//   positioning --frame (at end)-->   positioning (still +1), or shown when still has reached SETTLE_FRAMES
//   positioning --frame (off end)-->  positioning (still 0)
//   positioning --elapsed >= max-->   shown     (a frame or the timer reports the time)
//   positioning --input-->            shown     (a wheel, key, touch, click or scroll by the person)
//   shown       --any-->              shown     (final; switching session mounts a new chat, which starts again at loading)
//
// Any other event changes nothing (a stale event).

export const OpenSettleKind = { Loading: "loading", Holding: "holding", Positioning: "positioning", Shown: "shown" } as const;
export type OpenSettleKind = (typeof OpenSettleKind)[keyof typeof OpenSettleKind];

export type OpenSettleState =
  | { readonly kind: typeof OpenSettleKind.Loading }
  | { readonly kind: typeof OpenSettleKind.Holding }
  | { readonly kind: typeof OpenSettleKind.Positioning; readonly still: number }
  | { readonly kind: typeof OpenSettleKind.Shown };

export const OpenSettleEventKind = { Arrived: "arrived", Ready: "ready", Frame: "frame", Input: "input", TimedOut: "timed_out" } as const;
export type OpenSettleEvent =
  | { readonly kind: typeof OpenSettleEventKind.Arrived }
  | { readonly kind: typeof OpenSettleEventKind.Ready }
  /** One animation frame: whether the viewport is at the end, and the milliseconds since positioning began. */
  | { readonly kind: typeof OpenSettleEventKind.Frame; readonly atEnd: boolean; readonly elapsedMs: number }
  | { readonly kind: typeof OpenSettleEventKind.Input }
  | { readonly kind: typeof OpenSettleEventKind.TimedOut };

/** Frames the bottom must hold still before the chat shows. */
export const SETTLE_FRAMES = 2;
/** The most the chat stays hidden. */
export const SETTLE_MAX_MS = 300;
/** The most arrived turns are held before positioning; above the chat view's own wait for the code editor (400 ms). */
export const HOLD_MAX_MS = 600;

export const LOADING: OpenSettleState = { kind: OpenSettleKind.Loading };
export const HOLDING: OpenSettleState = { kind: OpenSettleKind.Holding };
export const SHOWN: OpenSettleState = { kind: OpenSettleKind.Shown };

export function reduceOpenSettle(state: OpenSettleState, event: OpenSettleEvent): OpenSettleState {
  switch (state.kind) {
    case OpenSettleKind.Loading:
      if (event.kind === OpenSettleEventKind.Arrived) return HOLDING;
      return event.kind === OpenSettleEventKind.Ready ? { kind: OpenSettleKind.Positioning, still: 0 } : state;
    case OpenSettleKind.Holding:
      if (event.kind === OpenSettleEventKind.Ready) return { kind: OpenSettleKind.Positioning, still: 0 };
      return event.kind === OpenSettleEventKind.TimedOut || event.kind === OpenSettleEventKind.Input ? SHOWN : state;
    case OpenSettleKind.Positioning:
      switch (event.kind) {
        case OpenSettleEventKind.Arrived:
        case OpenSettleEventKind.Ready:
          return state;
        case OpenSettleEventKind.Input:
        case OpenSettleEventKind.TimedOut:
          return SHOWN;
        case OpenSettleEventKind.Frame: {
          if (event.elapsedMs >= SETTLE_MAX_MS) return SHOWN;
          const still = event.atEnd ? state.still + 1 : 0;
          return still >= SETTLE_FRAMES ? SHOWN : { kind: OpenSettleKind.Positioning, still };
        }
      }
      return state;
    case OpenSettleKind.Shown:
      return state;
  }
}

/** The chat is laid out but not drawn: while holding and positioning (the loading placeholder is shown, and so is a settled chat). */
export const isHidden = (state: OpenSettleState): boolean => state.kind === OpenSettleKind.Holding || state.kind === OpenSettleKind.Positioning;
