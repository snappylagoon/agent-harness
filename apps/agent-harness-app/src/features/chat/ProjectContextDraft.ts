import { useReducer } from "react";

export const ContextDraftEvent = { Remove: "remove", Restore: "restore" } as const;
type ContextDraftEvent = { readonly kind: typeof ContextDraftEvent.Remove; readonly projectId: string; readonly name: string }
  | { readonly kind: typeof ContextDraftEvent.Restore; readonly projectId: string };
export type ContextDraft = Readonly<Record<string, readonly string[]>>;

export function contextDraftTransition(state: ContextDraft, event: ContextDraftEvent): ContextDraft {
  switch (event.kind) {
    case ContextDraftEvent.Remove: {
      const files = state[event.projectId] ?? [];
      return files.includes(event.name) ? state : { ...state, [event.projectId]: [...files, event.name] };
    }
    case ContextDraftEvent.Restore: {
      if (state[event.projectId] === undefined) return state;
      const next = { ...state };
      delete next[event.projectId];
      return next;
    }
  }
}

export function useProjectContextDraft(projectId: string | null) {
  const [state, dispatch] = useReducer(contextDraftTransition, {});
  return {
    excludedFiles: projectId === null ? [] : state[projectId] ?? [],
    remove: (name: string) => { if (projectId !== null) dispatch({ kind: ContextDraftEvent.Remove, projectId, name }); },
    restore: () => { if (projectId !== null) dispatch({ kind: ContextDraftEvent.Restore, projectId }); },
  };
}
