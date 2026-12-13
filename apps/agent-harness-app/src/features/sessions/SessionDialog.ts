import { assertNever } from "@agent-harness/client-sdk";

import type { SessionRef } from "./SessionDialogs";

// Which dialog of a session's menu is open: one value, so two cannot be open together (Rename and Settings were two slots).

export const SessionDialogKind = {
  Closed: "closed",
  Rename: "rename",
  Archive: "archive",
  Delete: "delete",
  Settings: "settings",
  Automation: "automation",
} as const;
export type SessionDialogKind = (typeof SessionDialogKind)[keyof typeof SessionDialogKind];

export type SessionDialog =
  | { readonly kind: typeof SessionDialogKind.Closed }
  | { readonly kind: typeof SessionDialogKind.Rename | typeof SessionDialogKind.Archive | typeof SessionDialogKind.Delete; readonly session: SessionRef }
  | { readonly kind: typeof SessionDialogKind.Settings | typeof SessionDialogKind.Automation; readonly sessionId: string };

export const SessionDialogEventType = { Open: "open", Close: "close" } as const;

export type SessionDialogEvent =
  | { readonly type: typeof SessionDialogEventType.Open; readonly dialog: Exclude<SessionDialog, { readonly kind: typeof SessionDialogKind.Closed }> }
  | { readonly type: typeof SessionDialogEventType.Close; readonly kind: SessionDialogKind };

export const CLOSED_SESSION_DIALOG: SessionDialog = { kind: SessionDialogKind.Closed };

/** Opening replaces whatever is open; a close only closes the dialog it names (a late close of the one that was replaced does nothing). */
export function reduceSessionDialog(state: SessionDialog, event: SessionDialogEvent): SessionDialog {
  switch (event.type) {
    case SessionDialogEventType.Open:
      return event.dialog;
    case SessionDialogEventType.Close:
      return state.kind === event.kind ? CLOSED_SESSION_DIALOG : state;
    default:
      return assertNever(event, "session dialog event");
  }
}

/** The session a dialog of this kind is about; null while another (or none) is open. */
export function sessionOfDialog(state: SessionDialog, kind: typeof SessionDialogKind.Rename | typeof SessionDialogKind.Archive | typeof SessionDialogKind.Delete): SessionRef | null {
  return state.kind === kind ? state.session : null;
}

export const settingsIdOfDialog = (state: SessionDialog): string | null => (state.kind === SessionDialogKind.Settings ? state.sessionId : null);
export const automationIdOfDialog = (state: SessionDialog): string | null => (state.kind === SessionDialogKind.Automation ? state.sessionId : null);
