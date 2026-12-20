import { assertNever } from "@agent-harness/client-sdk";

import type { SessionRef } from "./SessionDialogs";


export const SessionDialogKind = {
  Closed: "closed",
  Rename: "rename",
  Archive: "archive",
  Delete: "delete",
  Settings: "settings",
} as const;
export type SessionDialogKind = (typeof SessionDialogKind)[keyof typeof SessionDialogKind];

export type SessionDialog =
  | { readonly kind: typeof SessionDialogKind.Closed }
  | { readonly kind: typeof SessionDialogKind.Rename | typeof SessionDialogKind.Archive | typeof SessionDialogKind.Delete; readonly session: SessionRef }
  | { readonly kind: typeof SessionDialogKind.Settings; readonly sessionId: string };

export const SessionDialogEventType = { Open: "open", Close: "close" } as const;

export type SessionDialogEvent =
  | { readonly type: typeof SessionDialogEventType.Open; readonly dialog: Exclude<SessionDialog, { readonly kind: typeof SessionDialogKind.Closed }> }
  | { readonly type: typeof SessionDialogEventType.Close; readonly kind: SessionDialogKind };

export const CLOSED_SESSION_DIALOG: SessionDialog = { kind: SessionDialogKind.Closed };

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

export function sessionOfDialog(state: SessionDialog, kind: typeof SessionDialogKind.Rename | typeof SessionDialogKind.Archive | typeof SessionDialogKind.Delete): SessionRef | null {
  return state.kind === kind ? state.session : null;
}

export const settingsIdOfDialog = (state: SessionDialog): string | null => (state.kind === SessionDialogKind.Settings ? state.sessionId : null);
