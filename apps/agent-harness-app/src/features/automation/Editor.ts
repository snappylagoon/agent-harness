import { assertNever } from "@agent-harness/client-sdk";
import type { AutomationScriptDocument } from "@agent-harness/client-sdk";

export type Draft = { name: string; source: string; language: "typescript" | "javascript" };
type Snapshot = { base: AutomationScriptDocument | null; draft: Draft };
export const EditorPhase = { Catalogue: "catalogue", Loading: "loading", Draft: "draft", Saving: "saving", Conflict: "conflict", History: "history", ConfirmDelete: "confirm_delete", Deleting: "deleting" } as const;
export type EditorState =
  | { phase: typeof EditorPhase.Catalogue; problem?: string }
  | { phase: typeof EditorPhase.Loading; request: number }
  | ({ phase: typeof EditorPhase.Draft; problem?: string } & Snapshot)
  | ({ phase: typeof EditorPhase.Saving | typeof EditorPhase.Deleting; request: number } & Snapshot)
  | ({ phase: typeof EditorPhase.Conflict; problem: string } & Snapshot)
  | ({ phase: typeof EditorPhase.ConfirmDelete } & Snapshot)
  | { phase: typeof EditorPhase.History; document: AutomationScriptDocument; latestRevision: number };
export const EditorEvent = { New: "new", Load: "load", Loaded: "loaded", Change: "change", Save: "save", Saved: "saved", Failed: "failed", Discard: "discard", Problem: "problem", ConfirmDelete: "confirm_delete", CancelDelete: "cancel_delete", Delete: "delete", Deleted: "deleted" } as const;
type Event =
  | { type: typeof EditorEvent.New | typeof EditorEvent.Discard | typeof EditorEvent.ConfirmDelete | typeof EditorEvent.CancelDelete }
  | { type: typeof EditorEvent.Load | typeof EditorEvent.Save | typeof EditorEvent.Delete; request: number }
  | { type: typeof EditorEvent.Loaded; request: number; document: AutomationScriptDocument; historical: boolean; latestRevision: number }
  | { type: typeof EditorEvent.Saved; request: number; document: AutomationScriptDocument }
  | { type: typeof EditorEvent.Deleted; request: number }
  | { type: typeof EditorEvent.Failed; request: number; message: string; conflict: boolean }
  | { type: typeof EditorEvent.Change; draft: Draft }
  | { type: typeof EditorEvent.Problem; message: string };
export const draftOf = (document: AutomationScriptDocument): Draft => ({ name: document.name, source: document.source, language: document.manifest.language });
export const dirty = (state: EditorState): boolean => "draft" in state && (state.base === null ? state.draft.name !== "" || state.draft.source !== "" : state.draft.name !== state.base.name || state.draft.source !== state.base.source || state.draft.language !== state.base.manifest.language);
export const busy = (state: EditorState): boolean => state.phase === EditorPhase.Loading || state.phase === EditorPhase.Saving || state.phase === EditorPhase.Deleting;

/** Async replies require the matching request/phase; refetches never replace an unsaved draft. */
export function editorTransition(state: EditorState, event: Event): EditorState {
  switch (event.type) {
    case EditorEvent.New: return busy(state) ? state : { phase: EditorPhase.Draft, base: null, draft: { name: "", source: "", language: "typescript" } };
    case EditorEvent.Load: return state.phase === EditorPhase.Saving || state.phase === EditorPhase.Deleting ? state : { phase: EditorPhase.Loading, request: event.request };
    case EditorEvent.Loaded:
      if (state.phase !== EditorPhase.Loading || state.request !== event.request) return state;
      return event.historical ? { phase: EditorPhase.History, document: event.document, latestRevision: event.latestRevision } : { phase: EditorPhase.Draft, base: event.document, draft: draftOf(event.document) };
    case EditorEvent.Change: return state.phase === EditorPhase.Draft ? { ...state, draft: event.draft, problem: undefined } : state;
    case EditorEvent.Save: return state.phase === EditorPhase.Draft ? { ...state, phase: EditorPhase.Saving, request: event.request } : state;
    case EditorEvent.Saved: return state.phase === EditorPhase.Saving && state.request === event.request ? { phase: EditorPhase.Draft, base: event.document, draft: draftOf(event.document) } : state;
    case EditorEvent.Failed:
      if (!busy(state) || !("request" in state) || state.request !== event.request) return state;
      return "draft" in state ? { base: state.base, draft: state.draft, phase: event.conflict ? EditorPhase.Conflict : EditorPhase.Draft, problem: event.message } : { phase: EditorPhase.Catalogue, problem: event.message };
    case EditorEvent.Discard: return "draft" in state && state.base !== null ? { phase: EditorPhase.Draft, base: state.base, draft: draftOf(state.base) } : { phase: EditorPhase.Catalogue };
    case EditorEvent.Problem: return state.phase === EditorPhase.Draft || state.phase === EditorPhase.Conflict ? { ...state, problem: event.message } : state;
    case EditorEvent.ConfirmDelete: return state.phase === EditorPhase.Draft && state.base !== null ? { ...state, phase: EditorPhase.ConfirmDelete } : state;
    case EditorEvent.CancelDelete: return state.phase === EditorPhase.ConfirmDelete ? { ...state, phase: EditorPhase.Draft } : state;
    case EditorEvent.Delete: return state.phase === EditorPhase.ConfirmDelete ? { ...state, phase: EditorPhase.Deleting, request: event.request } : state;
    case EditorEvent.Deleted: return state.phase === EditorPhase.Deleting && state.request === event.request ? { phase: EditorPhase.Catalogue } : state;
    default: return assertNever(event);
  }
}
