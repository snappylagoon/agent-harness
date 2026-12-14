import { assertNever } from "@agent-harness/client-sdk";
import type { AutomationRun } from "@agent-harness/client-sdk";
import { ExecutorRefusalReason } from "@agent-harness/protocol/AutomationExecution";

export const RUNTIME_UNAVAILABLE_MESSAGE = "Managed execution is unavailable on this host.";
export const RunsPhase = { List: "list", Selected: "selected", Cancelling: "cancelling" } as const;
export type RunsState =
  | { phase: typeof RunsPhase.List }
  | { phase: typeof RunsPhase.Selected; runId: string; problem?: string }
  | { phase: typeof RunsPhase.Cancelling; runId: string; request: number };
export const RunsEvent = { Select: "select", Back: "back", Cancel: "cancel", Cancelled: "cancelled", Failed: "failed" } as const;
type Event =
  | { type: typeof RunsEvent.Select; runId: string }
  | { type: typeof RunsEvent.Back }
  | { type: typeof RunsEvent.Cancel; request: number }
  | { type: typeof RunsEvent.Cancelled | typeof RunsEvent.Failed; request: number; message?: string };

/** Cancel replies need the matching request serial; a stale reply never changes the view. */
export function runsTransition(state: RunsState, event: Event): RunsState {
  switch (event.type) {
    case RunsEvent.Select: return state.phase === RunsPhase.Cancelling ? state : { phase: RunsPhase.Selected, runId: event.runId };
    case RunsEvent.Back: return state.phase === RunsPhase.Cancelling ? state : { phase: RunsPhase.List };
    case RunsEvent.Cancel: return state.phase === RunsPhase.Selected ? { phase: RunsPhase.Cancelling, runId: state.runId, request: event.request } : state;
    case RunsEvent.Cancelled: return state.phase === RunsPhase.Cancelling && state.request === event.request ? { phase: RunsPhase.Selected, runId: state.runId } : state;
    case RunsEvent.Failed: return state.phase === RunsPhase.Cancelling && state.request === event.request ? { phase: RunsPhase.Selected, runId: state.runId, problem: event.message ?? "Cancel failed" } : state;
    default: return assertNever(event);
  }
}

const PHASE_LABEL = { queued: "Queued", starting: "Starting", running: "Running", stopping: "Stopping", finalizing: "Finalizing", terminal: "Finished" } as const;
const OUTCOME_LABEL = { succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled", timed_out: "Timed out", lost: "Lost", rejected: "Rejected" } as const;

export const canCancel = (run: AutomationRun): boolean => run.state.phase === "queued" || run.state.phase === "starting" || run.state.phase === "running";
/** Retry is only ever an explicit act on a terminal run with a fresh approval, never automatic. */
export const canRetry = (run: AutomationRun): boolean => run.state.phase === "terminal";
export const runtimeUnavailable = (run: AutomationRun): boolean => run.state.phase === "terminal" && run.state.outcome === "rejected" && run.state.reason === ExecutorRefusalReason.RuntimeUnavailable;
export function runLabel(run: AutomationRun): string {
  const state = run.state;
  return state.phase === "terminal" || state.phase === "finalizing" ? OUTCOME_LABEL[state.outcome] : PHASE_LABEL[state.phase];
}
