import type { CatalogueRow, RowKind } from "./Catalogue";
import type { Dict } from "./Fields";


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

export const formShows = (state: RowDialogState): boolean => state.phase === DialogPhase.Editing || state.phase === DialogPhase.Saving || state.phase === DialogPhase.Failed || state.phase === DialogPhase.Discarding;

export const isEditable = (row: CatalogueRow): boolean => row.origin === "shipped" || row.origin === "user" || row.origin === "patched";
