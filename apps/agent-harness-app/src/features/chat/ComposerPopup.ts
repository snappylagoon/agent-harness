import { assertNever } from "@agent-harness/client-sdk";

import type { PlusSub } from "./ClientActions";
import type { ComposerModalKind } from "./ComposerModals";
import { PLUS_CLOSED, PlusEventType, PlusKind, reducePlus } from "./PlusMenuState";
import type { PlusEvent, PlusState } from "./PlusMenuState";


export const PopupKind = { None: "none", Plus: "plus", Meter: "meter", Help: "help", Modal: "modal" } as const;
export type PopupKind = (typeof PopupKind)[keyof typeof PopupKind];

export type Popup =
  | { readonly kind: typeof PopupKind.None }
  | { readonly kind: typeof PopupKind.Plus; readonly sub: PlusSub | null }
  | { readonly kind: typeof PopupKind.Meter }
  | { readonly kind: typeof PopupKind.Help; readonly search: string }
  | { readonly kind: typeof PopupKind.Modal; readonly modal: ComposerModalKind; readonly adding?: boolean };

export const NO_POPUP: Popup = { kind: PopupKind.None };

export const PopupEventType = {
  Open: "open",
  Plus: "plus",
  Close: "close",
} as const;
export type PopupEvent =
  | { readonly type: typeof PopupEventType.Open; readonly popup: Exclude<Popup, { readonly kind: typeof PopupKind.None }> }
  | { readonly type: typeof PopupEventType.Plus; readonly event: PlusEvent }
  | { readonly type: typeof PopupEventType.Close; readonly kind: PopupKind };

export const plusOf = (popup: Popup): PlusState => (popup.kind === PopupKind.Plus ? { kind: PlusKind.Open, sub: popup.sub } : PLUS_CLOSED);

export function reducePopup(state: Popup, event: PopupEvent): Popup {
  switch (event.type) {
    case PopupEventType.Open:
      return event.popup;
    case PopupEventType.Plus: {
      const opened = event.event.type === PlusEventType.Opened;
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
