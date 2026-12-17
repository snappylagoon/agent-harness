import { assertNever } from "@agent-harness/client-sdk";

// The card of the message rail (docs/APP.md, "Message navigation"). One owner of what the card shows. The delays (about 80ms to open, 150ms to close) live in the
// component's timers: the events below are what is true AFTER a delay, so this file stays pure.
//
//   state       event                                   next
//   Idle        TickHover (mouse, not latched)          HoverOpen   (the card of that turn)
//   Idle        TickFocus (focus-visible)               HoverOpen
//   Idle        TickPressed (touch)                     PinnedOpen  (a tap opens the card and keeps it)
//   Idle        TickPressed (mouse or key)              Idle        (the component jumps to the "You" message; no card)
//   Idle        TickOpenKey (Alt+ArrowDown)             PinnedOpen
//   HoverOpen   TickHover / TickFocus (turn i)          HoverOpen   (the one card moves to turn i)
//   HoverOpen   CardEntered                             PinnedOpen  (the pointer is in the card: it stays until it leaves)
//   HoverOpen   TickPressed / RowPicked                 Idle
//   HoverOpen   PointerLeft                             Idle        (the pointer left the rail AND the card; the card counts as inside)
//   HoverOpen   Escape                                  Idle, latched until the pointer leaves (a hover does not open it again at once)
//   HoverOpen   TickOpenKey                             PinnedOpen
//   HoverOpen   FocusLeft (focus left the rail and the card)  Idle
//   PinnedOpen  TickHover (the pointer went back)       HoverOpen
//   PinnedOpen  RowPicked                               Idle        (the component jumps)
//   PinnedOpen  PointerLeft                             Idle
//   PinnedOpen  Escape / FocusLeft (Tab, or a blur out)                     Idle        (the component puts focus back on the tick)
//   any         RailHidden                              Idle        (below the width where the rail shows, or without room)
//   open        MarksChanged, previewed turn gone       Idle        (stale guard)
//   Idle        PointerLeft                             Idle        (clears the latch)
// Streaming changes only the last mark's preview text, which the card reads from the marks, so it is no event.

export const RailKind = { Idle: "idle", HoverOpen: "hover_open", PinnedOpen: "pinned_open" } as const;
export type RailKind = (typeof RailKind)[keyof typeof RailKind];

export type RailState =
  /** `latched`: Escape closed a hover card; the pointer must leave the rail before a hover opens it again. */
  | { readonly kind: typeof RailKind.Idle; readonly latched: boolean }
  | { readonly kind: typeof RailKind.HoverOpen; readonly turnId: string }
  | { readonly kind: typeof RailKind.PinnedOpen; readonly turnId: string };

export const RailEventType = {
  TickHover: "tick_hover",
  TickFocus: "tick_focus",
  TickPressed: "tick_pressed",
  TickOpenKey: "tick_open_key",
  CardEntered: "card_entered",
  RowPicked: "row_picked",
  PointerLeft: "pointer_left",
  Escape: "escape",
  FocusLeft: "focus_left",
  RailHidden: "rail_hidden",
  MarksChanged: "marks_changed",
} as const;

export type RailEvent =
  | { readonly type: typeof RailEventType.TickHover; readonly turnId: string }
  | { readonly type: typeof RailEventType.TickFocus; readonly turnId: string }
  | { readonly type: typeof RailEventType.TickPressed; readonly turnId: string; readonly touch: boolean }
  | { readonly type: typeof RailEventType.TickOpenKey; readonly turnId: string }
  | { readonly type: typeof RailEventType.CardEntered }
  | { readonly type: typeof RailEventType.RowPicked }
  | { readonly type: typeof RailEventType.PointerLeft }
  | { readonly type: typeof RailEventType.Escape }
  | { readonly type: typeof RailEventType.FocusLeft }
  | { readonly type: typeof RailEventType.RailHidden }
  /** The turn ids the rail has now. */
  | { readonly type: typeof RailEventType.MarksChanged; readonly turnIds: readonly string[] };

export const IDLE: RailState = { kind: RailKind.Idle, latched: false };
const LATCHED: RailState = { kind: RailKind.Idle, latched: true };

export const isOpen = (state: RailState): state is Exclude<RailState, { kind: typeof RailKind.Idle }> => state.kind !== RailKind.Idle;
/** The turn whose card shows, or null. */
export const previewedOf = (state: RailState): string | null => (isOpen(state) ? state.turnId : null);

export function reduceRail(state: RailState, event: RailEvent): RailState {
  switch (event.type) {
    case RailEventType.TickHover:
      if (state.kind === RailKind.Idle && state.latched) return state;
      return { kind: RailKind.HoverOpen, turnId: event.turnId };
    case RailEventType.TickFocus:
      return { kind: RailKind.HoverOpen, turnId: event.turnId };
    case RailEventType.TickPressed:
      if (event.touch) return { kind: RailKind.PinnedOpen, turnId: event.turnId };
      return state.kind === RailKind.Idle ? state : IDLE;
    case RailEventType.TickOpenKey:
      return { kind: RailKind.PinnedOpen, turnId: event.turnId };
    case RailEventType.CardEntered:
      return state.kind === RailKind.HoverOpen ? { kind: RailKind.PinnedOpen, turnId: state.turnId } : state;
    case RailEventType.RowPicked:
      return IDLE;
    case RailEventType.PointerLeft:
      return IDLE;
    case RailEventType.Escape:
      return state.kind === RailKind.HoverOpen ? LATCHED : state.kind === RailKind.PinnedOpen ? IDLE : state;
    case RailEventType.FocusLeft:
      return isOpen(state) ? IDLE : state;
    case RailEventType.RailHidden:
      return IDLE;
    case RailEventType.MarksChanged:
      return isOpen(state) && !event.turnIds.includes(state.turnId) ? IDLE : state;
    default:
      return assertNever(event);
  }
}
