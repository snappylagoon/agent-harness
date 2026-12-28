import { assertNever } from "@agent-harness/plugin-sdk";
import { RepoIndexEventKind, RepoIndexPhase } from "./Names";
import type { IndexSnapshot, RepoIndexEvent, RepoIndexState, StepResult } from "./Types";

export function newRepoIndex(checkoutRoot: string): RepoIndexState {
  return {
    phase: RepoIndexPhase.Unindexed,
    checkoutRoot,
    generation: 0,
  };
}

function canAcceptSameGenBuildRequest(state: RepoIndexState): boolean {
  switch (state.phase) {
    case RepoIndexPhase.Unindexed:
    case RepoIndexPhase.Contended:
    case RepoIndexPhase.Failed:
      return true;
    case RepoIndexPhase.Building:
    case RepoIndexPhase.Ready:
    case RepoIndexPhase.Refreshing:
    case RepoIndexPhase.Rebuilding:
      return false;
    default:
      return assertNever(state);
  }
}

export function reduceRepoIndex(state: RepoIndexState, event: RepoIndexEvent): StepResult<RepoIndexState> {
  if (event.generation < state.generation) {
    return { state, applied: false };
  }

  switch (event.kind) {
    case RepoIndexEventKind.BuildRequested: {
      if (event.generation > state.generation || canAcceptSameGenBuildRequest(state)) {
        return {
          state: {
            phase: RepoIndexPhase.Building,
            checkoutRoot: state.checkoutRoot,
            generation: event.generation,
            startedAt: event.at,
            filesDone: 0,
            filesTotal: event.filesTotal ?? 0,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    case RepoIndexEventKind.BuildProgress: {
      if (state.phase === RepoIndexPhase.Building && event.generation === state.generation) {
        return {
          state: {
            ...state,
            filesDone: event.filesDone,
            filesTotal: event.filesTotal,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    case RepoIndexEventKind.BuildSucceeded: {
      if (
        (state.phase === RepoIndexPhase.Building || state.phase === RepoIndexPhase.Rebuilding) &&
        event.generation === state.generation
      ) {
        return {
          state: {
            phase: RepoIndexPhase.Ready,
            checkoutRoot: state.checkoutRoot,
            generation: state.generation,
            snapshot: event.snapshot,
            lastWarning: null,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    case RepoIndexEventKind.BuildFailed: {
      if (
        (state.phase === RepoIndexPhase.Building || state.phase === RepoIndexPhase.Rebuilding) &&
        event.generation === state.generation
      ) {
        return {
          state: {
            phase: RepoIndexPhase.Failed,
            checkoutRoot: state.checkoutRoot,
            generation: state.generation,
            reason: event.reason,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    case RepoIndexEventKind.LockContended: {
      if (
        (state.phase === RepoIndexPhase.Building || state.phase === RepoIndexPhase.Rebuilding) &&
        event.generation === state.generation
      ) {
        return {
          state: {
            phase: RepoIndexPhase.Contended,
            checkoutRoot: state.checkoutRoot,
            generation: state.generation,
            holderPid: event.holderPid,
            reason: event.reason,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    case RepoIndexEventKind.DirtyDetected: {
      if (event.paths.length === 0) {
        return { state, applied: false };
      }
      if (state.phase === RepoIndexPhase.Ready) {
        return {
          state: {
            phase: RepoIndexPhase.Refreshing,
            checkoutRoot: state.checkoutRoot,
            generation: event.generation,
            snapshot: state.snapshot,
            dirtyPaths: [...event.paths],
            startedAt: event.at,
          },
          applied: true,
        };
      }
      if (state.phase === RepoIndexPhase.Refreshing) {
        const mergedPaths = Array.from(new Set([...state.dirtyPaths, ...event.paths]));
        return {
          state: {
            ...state,
            generation: event.generation,
            dirtyPaths: mergedPaths,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    case RepoIndexEventKind.RefreshSucceeded: {
      if (state.phase === RepoIndexPhase.Refreshing && event.generation === state.generation) {
        return {
          state: {
            phase: RepoIndexPhase.Ready,
            checkoutRoot: state.checkoutRoot,
            generation: state.generation,
            snapshot: event.snapshot,
            lastWarning: null,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    case RepoIndexEventKind.RefreshFailed: {
      if (state.phase === RepoIndexPhase.Refreshing && event.generation === state.generation) {
        return {
          state: {
            phase: RepoIndexPhase.Ready,
            checkoutRoot: state.checkoutRoot,
            generation: state.generation,
            snapshot: state.snapshot,
            lastWarning: event.warning,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    case RepoIndexEventKind.CorruptionDetected: {
      if (state.phase === RepoIndexPhase.Ready || state.phase === RepoIndexPhase.Refreshing) {
        return {
          state: {
            phase: RepoIndexPhase.Rebuilding,
            checkoutRoot: state.checkoutRoot,
            generation: event.generation,
            startedAt: event.at,
            previousSnapshot: state.snapshot,
          },
          applied: true,
        };
      }
      if (event.generation > state.generation) {
        return {
          state: {
            phase: RepoIndexPhase.Rebuilding,
            checkoutRoot: state.checkoutRoot,
            generation: event.generation,
            startedAt: event.at,
            previousSnapshot: null,
          },
          applied: true,
        };
      }
      return { state, applied: false };
    }

    default:
      return assertNever(event);
  }
}

export function canServeGraph(state: RepoIndexState): boolean {
  switch (state.phase) {
    case RepoIndexPhase.Ready:
    case RepoIndexPhase.Refreshing:
      return true;
    case RepoIndexPhase.Unindexed:
    case RepoIndexPhase.Building:
    case RepoIndexPhase.Rebuilding:
    case RepoIndexPhase.Contended:
    case RepoIndexPhase.Failed:
      return false;
    default:
      return assertNever(state);
  }
}

export function currentSnapshot(state: RepoIndexState): IndexSnapshot | null {
  switch (state.phase) {
    case RepoIndexPhase.Ready:
    case RepoIndexPhase.Refreshing:
      return state.snapshot;
    case RepoIndexPhase.Rebuilding:
      return state.previousSnapshot;
    case RepoIndexPhase.Unindexed:
    case RepoIndexPhase.Building:
    case RepoIndexPhase.Contended:
    case RepoIndexPhase.Failed:
      return null;
    default:
      return assertNever(state);
  }
}

export function isIndexBusy(state: RepoIndexState): boolean {
  switch (state.phase) {
    case RepoIndexPhase.Building:
    case RepoIndexPhase.Refreshing:
    case RepoIndexPhase.Rebuilding:
      return true;
    case RepoIndexPhase.Unindexed:
    case RepoIndexPhase.Ready:
    case RepoIndexPhase.Contended:
    case RepoIndexPhase.Failed:
      return false;
    default:
      return assertNever(state);
  }
}
