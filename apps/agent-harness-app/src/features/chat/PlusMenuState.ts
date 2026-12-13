import { assertNever } from "@agent-harness/client-sdk";
import type { PlusSub } from "./ClientActions";

// The "+" menu as a state machine, so a command (`/skills`, `/tools`, `/plugins`) can open it on a submenu: Closed, or Open with the submenu
// that is showing (none: the top level). The menu and its submenus both report their own opening and closing here.

export const PlusKind = { Closed: "closed", Open: "open" } as const;
export type PlusState = { readonly kind: typeof PlusKind.Closed } | { readonly kind: typeof PlusKind.Open; readonly sub: PlusSub | null };

export const PLUS_CLOSED: PlusState = { kind: PlusKind.Closed };

export const PlusEventType = {
  /** A command (or the button) opens the menu, on a submenu or at the top. */
  Opened: "opened",
  /** The menu closed itself (Esc, a click away, a choice). */
  Closed: "closed",
  /** A submenu opened (hover, arrow) or closed. */
  SubOpened: "subOpened",
  SubClosed: "subClosed",
} as const;
export type PlusEvent =
  | { readonly type: typeof PlusEventType.Opened; readonly sub: PlusSub | null }
  | { readonly type: typeof PlusEventType.Closed }
  | { readonly type: typeof PlusEventType.SubOpened; readonly sub: PlusSub }
  | { readonly type: typeof PlusEventType.SubClosed; readonly sub: PlusSub };

export function reducePlus(state: PlusState, event: PlusEvent): PlusState {
  switch (event.type) {
    case PlusEventType.Opened:
      return { kind: PlusKind.Open, sub: event.sub };
    case PlusEventType.Closed:
      return PLUS_CLOSED;
    case PlusEventType.SubOpened:
      return state.kind === PlusKind.Open ? { kind: PlusKind.Open, sub: event.sub } : state;
    case PlusEventType.SubClosed:
      // Only the submenu that is showing can close itself: another one opening first has already replaced it.
      return state.kind === PlusKind.Open && state.sub === event.sub ? { kind: PlusKind.Open, sub: null } : state;
    default:
      return assertNever(event, "plus menu event");
  }
}
