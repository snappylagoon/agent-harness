/**
 * The state of one write dialog (Create or Remove). One reducer owns it; the view derives everything from the state.
 *
 * | State      | Event            | Next                     |
 * |------------|------------------|--------------------------|
 * | Idle       | Submit           | Submitting               |
 * | Failed     | Submit           | Submitting (retry)       |
 * | Done       | Submit           | unchanged                |
 * | Submitting | Submit           | unchanged (one write)    |
 * | Submitting | Succeeded(r)     | Done(r)                  |
 * | Submitting | Failed(error)    | Failed(reason, message)  |
 * | other      | Succeeded/Failed | unchanged (stale answer) |
 * | any        | Reset            | Idle                     |
 */
export const WorkspaceDialogStatus = {
  Idle: "idle",
  Submitting: "submitting",
  Done: "done",
  Failed: "failed",
} as const;
export type WorkspaceDialogStatus = (typeof WorkspaceDialogStatus)[keyof typeof WorkspaceDialogStatus];

export const WorkspaceDialogEventKind = {
  Submit: "submit",
  Succeeded: "succeeded",
  Failed: "failed",
  Reset: "reset",
} as const;
export type WorkspaceDialogEventKind = (typeof WorkspaceDialogEventKind)[keyof typeof WorkspaceDialogEventKind];

/** What a failed write carries: the stable code, the plain message to show, and the host details (for example the at-risk files). */
export interface WorkspaceDialogError {
  readonly code: string | null;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>> | null;
}

export type WorkspaceDialogState<R> =
  | { readonly status: typeof WorkspaceDialogStatus.Idle }
  | { readonly status: typeof WorkspaceDialogStatus.Submitting }
  | { readonly status: typeof WorkspaceDialogStatus.Done; readonly result: R }
  | { readonly status: typeof WorkspaceDialogStatus.Failed; readonly error: WorkspaceDialogError };

export type WorkspaceDialogEvent<R> =
  | { readonly kind: typeof WorkspaceDialogEventKind.Submit }
  | { readonly kind: typeof WorkspaceDialogEventKind.Succeeded; readonly result: R }
  | { readonly kind: typeof WorkspaceDialogEventKind.Failed; readonly error: WorkspaceDialogError }
  | { readonly kind: typeof WorkspaceDialogEventKind.Reset };

export function initialWorkspaceDialog<R = never>(): WorkspaceDialogState<R> {
  return { status: WorkspaceDialogStatus.Idle };
}

export function reduceWorkspaceDialog<R>(state: WorkspaceDialogState<R>, event: WorkspaceDialogEvent<R>): WorkspaceDialogState<R> {
  switch (event.kind) {
    case WorkspaceDialogEventKind.Submit:
      return state.status === WorkspaceDialogStatus.Idle || state.status === WorkspaceDialogStatus.Failed ? { status: WorkspaceDialogStatus.Submitting } : state;
    case WorkspaceDialogEventKind.Succeeded:
      return state.status === WorkspaceDialogStatus.Submitting ? { status: WorkspaceDialogStatus.Done, result: event.result } : state;
    case WorkspaceDialogEventKind.Failed:
      return state.status === WorkspaceDialogStatus.Submitting ? { status: WorkspaceDialogStatus.Failed, error: event.error } : state;
    case WorkspaceDialogEventKind.Reset:
      return { status: WorkspaceDialogStatus.Idle };
  }
}

/** The buttons follow the state: the form is locked while a write runs and after it is done. */
export const workspaceDialogBusy = (state: WorkspaceDialogState<unknown>): boolean => state.status === WorkspaceDialogStatus.Submitting;
export const workspaceDialogEditable = (state: WorkspaceDialogState<unknown>): boolean =>
  state.status === WorkspaceDialogStatus.Idle || state.status === WorkspaceDialogStatus.Failed;
