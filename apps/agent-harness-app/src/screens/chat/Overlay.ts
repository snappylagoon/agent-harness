import { assertNever } from "@agent-harness/client-sdk";

// The dialog open over the chat: none, the session settings or the attachments. One value, owned by the screen, so the two cannot be
// open together and the attachments control has no state of its own to disagree with it.

export const Overlay = { None: "none", Settings: "settings", Attachments: "attachments" } as const;
export type Overlay = (typeof Overlay)[keyof typeof Overlay];

export const OverlayEventType = { Open: "open", Close: "close" } as const;
export type OverlayEvent =
  | { readonly type: typeof OverlayEventType.Open; readonly overlay: Exclude<Overlay, typeof Overlay.None> }
  | { readonly type: typeof OverlayEventType.Close; readonly overlay: Exclude<Overlay, typeof Overlay.None> };

/** Opening replaces what is open; a close only closes the overlay it names. */
export function reduceOverlay(state: Overlay, event: OverlayEvent): Overlay {
  switch (event.type) {
    case OverlayEventType.Open:
      return event.overlay;
    case OverlayEventType.Close:
      return state === event.overlay ? Overlay.None : state;
    default:
      return assertNever(event, "overlay event");
  }
}
