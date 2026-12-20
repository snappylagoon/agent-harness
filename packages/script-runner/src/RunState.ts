export const RunPhase = {
  starting: "starting",
  running: "running",
  finished: "finished",
  failed: "failed",
  timed_out: "timed_out",
  aborted: "aborted",
} as const;
export type RunPhase = (typeof RunPhase)[keyof typeof RunPhase];

export type RunState =
  | { readonly phase: typeof RunPhase.starting }
  | { readonly phase: typeof RunPhase.running; readonly pid: number | undefined }
  | { readonly phase: typeof RunPhase.finished }
  | { readonly phase: typeof RunPhase.failed; readonly exitCode: number | null; readonly message: string }
  | { readonly phase: typeof RunPhase.timed_out }
  | { readonly phase: typeof RunPhase.aborted };

export type RunEvent =
  | { readonly kind: "spawned"; readonly pid: number | undefined }
  | { readonly kind: "exited"; readonly code: number | null }
  | { readonly kind: "spawn_error"; readonly message: string }
  | { readonly kind: "timeout" }
  | { readonly kind: "abort" };

export const initialRunState: RunState = { phase: RunPhase.starting };

export function isTerminal(state: RunState): boolean {
  return state.phase !== RunPhase.starting && state.phase !== RunPhase.running;
}

export function reduceRun(state: RunState, event: RunEvent): RunState {
  if (isTerminal(state)) {
    return state;
  }
  switch (event.kind) {
    case "spawned":
      return state.phase === RunPhase.starting ? { phase: RunPhase.running, pid: event.pid } : state;
    case "spawn_error":
      return state.phase === RunPhase.starting ? { phase: RunPhase.failed, exitCode: null, message: event.message } : state;
    case "exited":
      return event.code === 0
        ? { phase: RunPhase.finished }
        : { phase: RunPhase.failed, exitCode: event.code, message: event.code === null ? "the script was ended by a signal" : `the script exited with code ${event.code}` };
    case "timeout":
      return { phase: RunPhase.timed_out };
    case "abort":
      return { phase: RunPhase.aborted };
  }
}
