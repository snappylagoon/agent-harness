import { assertNever } from "@agent-harness/client-sdk";

import type { PlusSub } from "./ClientActions";
import type { ComposerModalKind } from "./ComposerModals";
import { PLUS_CLOSED, PlusEventType, PlusKind, reducePlus } from "./PlusMenuState";
import type { PlusEvent, PlusState } from "./PlusMenuState";

// The popup the composer shows over the message box: none, the "+" menu (with its submenu), the queue menu, the context meter or the help
// dialog. One value, so `/queue` while the "+" menu is open replaces it instead of showing two. The "+" menu keeps its own machine
// (`reducePlus`): this one wraps it and maps it in and out.

export const PopupKind = { None: "none", Plus: "plus", Queue: "queue", Meter: "meter", Help: "help", Modal: "modal" } as const;
export type PopupKind = (typeof PopupKind)[keyof typeof PopupKind];

export type Popup =
  | { readonly kind: typeof PopupKind.None }
  | { readonly kind: typeof PopupKind.Plus; readonly sub: PlusSub | null }
  | { readonly kind: typeof PopupKind.Queue }
  | { readonly kind: typeof PopupKind.Meter }
  | { readonly kind: typeof PopupKind.Help; readonly search: string }
  /** A modal of `ComposerModals` (folders, skills, MCP servers, tools, plugins); `adding` opens its add form when it has one. */
  | { readonly kind: typeof PopupKind.Modal; readonly modal: ComposerModalKind; readonly adding?: boolean };

export const NO_POPUP: Popup = { kind: PopupKind.None };

export const PopupEventType = {
  /** Another popup (or the "+" menu on a submenu) opens: it replaces the one showing. */
  Open: "open",
  /** An event of the "+" menu itself (its submenu opened, it closed). */
  Plus: "plus",
  /** The popup of this kind closed itself; a close of one that was replaced does nothing. */
  Close: "close",
} as const;
export type PopupEvent =
  | { readonly type: typeof PopupEventType.Open; readonly popup: Exclude<Popup, { readonly kind: typeof PopupKind.None }> }
  | { readonly type: typeof PopupEventType.Plus; readonly event: PlusEvent }
  | { readonly type: typeof PopupEventType.Close; readonly kind: PopupKind };

/** The "+" menu's own state inside a popup: open only while it is the popup. */
export const plusOf = (popup: Popup): PlusState => (popup.kind === PopupKind.Plus ? { kind: PlusKind.Open, sub: popup.sub } : PLUS_CLOSED);

export function reducePopup(state: Popup, event: PopupEvent): Popup {
  switch (event.type) {
    case PopupEventType.Open:
      return event.popup;
    case PopupEventType.Plus: {
      const opened = event.event.type === PlusEventType.Opened;
      // a sub-menu event of a menu that is not showing does nothing; "opened" is the only one that takes over from another popup
      const next = reducePlus(opened ? PLUS_CLOSED : plusOf(state), event.event);
      if (next.kind === PlusKind.Open) {
        return { kind: PopupKind.Plus, sub: next.sub };
      }
      return state.kind === PopupKind.Plus ? NO_POPUP : state;
    }
    case PopupEventType.Close:
      return state.kind === event.kind ? NO_POPUP : state;
    default:
      return assertNever(event, "popup event");
  }
}
