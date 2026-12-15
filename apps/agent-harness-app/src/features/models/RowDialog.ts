import type { CatalogueRow, RowKind } from "./Catalogue";
import type { Dict } from "./Fields";

// The lifecycle of the one dialog the Models tab opens over its lists: a read-only view of a row, or the form that edits it. One owner (`reduceRowDialog`),
// every flag the UI needs is derived from the phase. Events that do not fit the phase change nothing (a late `Saved` after the dialog closed, a close while saving).
//
//   phase       event                      next
//   closed      view / edit                viewing / editing(clean)
//   viewing     edit                       editing(clean)
//   viewing     view (another row)         viewing
//   viewing     close                      closed
//   editing     dirty(flag)                editing(flag)
//   editing     close                      closed when clean, else discarding
//   editing     save                       saving
//   discarding  discard                    closed
//   discarding  keep                       editing(dirty)
//   saving      saved                      closed
//   saving      failed(message)            failed
//   failed      save                       saving
//   failed      close                      discarding (the form still holds the person's input)

export type RowTarget = { readonly kind: Exclude<RowKind, "lab">; readonly id: string | null; readonly preset?: Dict };

export const DialogPhase = { Closed: "closed", Viewing: "viewing", Editing: "editing", Discarding: "discarding", Saving: "saving", Failed: "failed" } as const;
export type DialogPhase = (typeof DialogPhase)[keyof typeof DialogPhase];

export type RowDialogState =
  | { readonly phase: "closed" }
  | { readonly phase: "viewing"; readonly target: RowTarget }
  | { readonly phase: "editing"; readonly target: RowTarget; readonly dirty: boolean }
  | { readonly phase: "discarding"; readonly target: RowTarget }
  | { readonly phase: "saving"; readonly target: RowTarget }
  | { readonly phase: "failed"; readonly target: RowTarget; readonly message: string };

export const DialogEvent = { View: "view", Edit: "edit", Dirty: "dirty", Close: "close", Discard: "discard", Keep: "keep", Save: "save", Saved: "saved", Failed: "failed" } as const;

export type RowDialogEvent =
  | { readonly type: "view"; readonly target: RowTarget }
  | { readonly type: "edit"; readonly target: RowTarget }
  | { readonly type: "dirty"; readonly dirty: boolean }
  | { readonly type: "close" }
  | { readonly type: "discard" }
  | { readonly type: "keep" }
  | { readonly type: "save" }
  | { readonly type: "saved" }
  | { readonly type: "failed"; readonly message: string };

export const CLOSED: RowDialogState = { phase: DialogPhase.Closed };

export function reduceRowDialog(state: RowDialogState, event: RowDialogEvent): RowDialogState {
  switch (state.phase) {
    case DialogPhase.Closed:
      return event.type === DialogEvent.View ? { phase: DialogPhase.Viewing, target: event.target } : event.type === DialogEvent.Edit ? { phase: DialogPhase.Editing, target: event.target, dirty: false } : state;
    case DialogPhase.Viewing:
      return event.type === DialogEvent.View ? { phase: DialogPhase.Viewing, target: event.target } : event.type === DialogEvent.Edit ? { phase: DialogPhase.Editing, target: event.target, dirty: false } : event.type === DialogEvent.Close ? CLOSED : state;
    case DialogPhase.Editing:
      return event.type === DialogEvent.Dirty ? { ...state, dirty: event.dirty } : event.type === DialogEvent.Save ? { phase: DialogPhase.Saving, target: state.target } : event.type === DialogEvent.Close ? (state.dirty ? { phase: DialogPhase.Discarding, target: state.target } : CLOSED) : state;
    case DialogPhase.Discarding:
      return event.type === DialogEvent.Discard ? CLOSED : event.type === DialogEvent.Keep ? { phase: DialogPhase.Editing, target: state.target, dirty: true } : state;
    case DialogPhase.Saving:
      return event.type === DialogEvent.Saved ? CLOSED : event.type === DialogEvent.Failed ? { phase: DialogPhase.Failed, target: state.target, message: event.message } : state;
    case DialogPhase.Failed:
      return event.type === DialogEvent.Save ? { phase: DialogPhase.Saving, target: state.target } : event.type === DialogEvent.Close ? { phase: DialogPhase.Discarding, target: state.target } : state;
  }
}

/** Does the form show (and keep its input) in this phase? The discard question sits over it. */
export const formShows = (state: RowDialogState): boolean => state.phase === DialogPhase.Editing || state.phase === DialogPhase.Saving || state.phase === DialogPhase.Failed || state.phase === DialogPhase.Discarding;

/** A row a person may edit: a shipped row is patched, the user's own is changed; a row from a bundle or a project is theirs and is only shown. */
export const isEditable = (row: CatalogueRow): boolean => row.origin === "shipped" || row.origin === "user" || row.origin === "patched";
