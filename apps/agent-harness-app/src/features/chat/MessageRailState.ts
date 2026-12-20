import { assertNever } from "@agent-harness/client-sdk";


export const RailKind = { Idle: "idle", HoverOpen: "hover_open", PinnedOpen: "pinned_open" } as const;
export type RailKind = (typeof RailKind)[keyof typeof RailKind];

export type RailState =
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
  | { readonly type: typeof RailEventType.MarksChanged; readonly turnIds: readonly string[] };

export const IDLE: RailState = { kind: RailKind.Idle, latched: false };
const LATCHED: RailState = { kind: RailKind.Idle, latched: true };

export const isOpen = (state: RailState): state is Exclude<RailState, { kind: typeof RailKind.Idle }> => state.kind !== RailKind.Idle;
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
