import { assertNever } from "@agent-harness/client-sdk";

export const SplitActionPhase = { Idle: "idle", MenuOpen: "open" } as const;
export type SplitActionState = { readonly phase: typeof SplitActionPhase.Idle } | { readonly phase: typeof SplitActionPhase.MenuOpen };
export const SplitActionEvent = { Opened: "opened", Closed: "closed" } as const;
export type SplitActionEvent = { readonly type: (typeof SplitActionEvent)[keyof typeof SplitActionEvent] };
export const SPLIT_ACTION_IDLE: SplitActionState = { phase: SplitActionPhase.Idle };

// Idle + opened -> open; open + closed -> idle. Duplicate events are inert.
// The menu owns open/close (including Escape, selection and outside dismissal); its parent closing also sends closed.
// Hover/focus remain CSS interactions; open keeps the soft row highlight across the menu portal.
export function reduceSplitAction(state: SplitActionState, event: SplitActionEvent): SplitActionState {
  switch (event.type) {
    case SplitActionEvent.Opened:
      return state.phase === SplitActionPhase.MenuOpen ? state : { phase: SplitActionPhase.MenuOpen };
    case SplitActionEvent.Closed:
      return state.phase === SplitActionPhase.Idle ? state : SPLIT_ACTION_IDLE;
    default:
      return assertNever(event.type, "split action event");
  }
}
