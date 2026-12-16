/**
 * The life of a task folder as one pure reducer (docs/PROJECTS.md, "Lifecycle"). No I/O. The state is a `TaskFolderPhase`, or
 * `null` when the folder has no phase (nothing in flight and nothing to track).
 *
 * | From        | Event                        | To          |
 * |-------------|------------------------------|-------------|
 * | none        | CreateRequested              | Creating    |
 * | Creating    | RepoReady                    | Creating    |
 * | Creating    | AllReady                     | Ready       |
 * | Creating    | RepoFailed                   | RollingBack |
 * | RollingBack | RolledBack                   | none        |
 * | Ready       | RemoveRequested              | Removing    |
 * | Removing    | Removed                      | none        |
 * | Removing    | RemoveFailed                 | Ready       |
 * | Ready       | FolderVanished               | Missing     |
 * | Missing     | Recreate                     | Creating    |
 * | Missing     | Forget                       | none        |
 *
 * Stale events are dropped: RepoReady, RepoFailed and AllReady when the state is not Creating, and RolledBack or Removed when
 * the state is none. Every other pair throws `TaskFolderTransitionError`.
 */

import { assertNever, TaskFolderPhase } from "@agent-harness/protocol";

export const TaskFolderEventKind = {
  CreateRequested: "create_requested",
  RepoReady: "repo_ready",
  AllReady: "all_ready",
  RepoFailed: "repo_failed",
  RolledBack: "rolled_back",
  RemoveRequested: "remove_requested",
  Removed: "removed",
  RemoveFailed: "remove_failed",
  FolderVanished: "folder_vanished",
  Recreate: "recreate",
  Forget: "forget",
} as const;
export type TaskFolderEventKind = (typeof TaskFolderEventKind)[keyof typeof TaskFolderEventKind];

export type TaskFolderEvent =
  | { readonly kind: typeof TaskFolderEventKind.CreateRequested }
  | { readonly kind: typeof TaskFolderEventKind.RepoReady; readonly repo: string }
  | { readonly kind: typeof TaskFolderEventKind.AllReady }
  | { readonly kind: typeof TaskFolderEventKind.RepoFailed; readonly repo: string }
  | { readonly kind: typeof TaskFolderEventKind.RolledBack }
  | { readonly kind: typeof TaskFolderEventKind.RemoveRequested }
  | { readonly kind: typeof TaskFolderEventKind.Removed }
  | { readonly kind: typeof TaskFolderEventKind.RemoveFailed; readonly code?: string }
  | { readonly kind: typeof TaskFolderEventKind.FolderVanished }
  | { readonly kind: typeof TaskFolderEventKind.Recreate }
  | { readonly kind: typeof TaskFolderEventKind.Forget };

/** `phase: null` is the state without a phase. */
export type TaskFolderTransition = { readonly kind: "moved"; readonly phase: TaskFolderPhase | null } | { readonly kind: "dropped" };

/** A legal event in a state that does not allow it. Internal: it does not cross the wire. */
export class TaskFolderTransitionError extends Error {
  constructor(
    readonly from: TaskFolderPhase | null,
    readonly event: TaskFolderEventKind,
  ) {
    super(`task folder: event '${event}' is not allowed in phase '${from ?? "none"}'`);
    this.name = "TaskFolderTransitionError";
  }
}

/** The phases a running task holds: they come from the in-flight map, not from disk. */
export function isInFlight(phase: TaskFolderPhase | null): boolean {
  return phase === TaskFolderPhase.Creating || phase === TaskFolderPhase.RollingBack || phase === TaskFolderPhase.Removing;
}

const moved = (phase: TaskFolderPhase | null): TaskFolderTransition => ({ kind: "moved", phase });
const DROPPED: TaskFolderTransition = { kind: "dropped" };

export function reduceTaskFolder(state: TaskFolderPhase | null, event: TaskFolderEvent): TaskFolderTransition {
  const refuse = (): never => {
    throw new TaskFolderTransitionError(state, event.kind);
  };
  switch (event.kind) {
    case TaskFolderEventKind.CreateRequested:
      return state === null ? moved(TaskFolderPhase.Creating) : refuse();
    case TaskFolderEventKind.RepoReady:
      return state === TaskFolderPhase.Creating ? moved(TaskFolderPhase.Creating) : DROPPED;
    case TaskFolderEventKind.AllReady:
      return state === TaskFolderPhase.Creating ? moved(TaskFolderPhase.Ready) : DROPPED;
    case TaskFolderEventKind.RepoFailed:
      return state === TaskFolderPhase.Creating ? moved(TaskFolderPhase.RollingBack) : DROPPED;
    case TaskFolderEventKind.RolledBack:
      if (state === null) return DROPPED;
      return state === TaskFolderPhase.RollingBack ? moved(null) : refuse();
    case TaskFolderEventKind.RemoveRequested:
      return state === TaskFolderPhase.Ready ? moved(TaskFolderPhase.Removing) : refuse();
    case TaskFolderEventKind.Removed:
      if (state === null) return DROPPED;
      return state === TaskFolderPhase.Removing ? moved(null) : refuse();
    case TaskFolderEventKind.RemoveFailed:
      return state === TaskFolderPhase.Removing ? moved(TaskFolderPhase.Ready) : refuse();
    case TaskFolderEventKind.FolderVanished:
      return state === TaskFolderPhase.Ready ? moved(TaskFolderPhase.Missing) : refuse();
    case TaskFolderEventKind.Recreate:
      return state === TaskFolderPhase.Missing ? moved(TaskFolderPhase.Creating) : refuse();
    case TaskFolderEventKind.Forget:
      return state === TaskFolderPhase.Missing ? moved(null) : refuse();
    default:
      return assertNever(event, "task folder event");
  }
}
