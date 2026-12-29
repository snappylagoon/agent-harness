import { TurnStage } from "./TurnStage";
import type { TurnView } from "./TurnView";

/**
 * Mutually exclusive live lifecycle phase of an active turn.
 * Client-side send phases (`CreatingSession`, `PreparingRequest`) transition to feed-driven phases
 * (`StartingAgent`, `Working`, `FinalAnswer`, `Finishing`) once `turns.follow` begins.
 */
export const LiveTurnPhase = {
  CreatingSession: "creating_session",
  PreparingRequest: "preparing_request",
  StartingAgent: "starting_agent",
  Working: "working",
  FinalAnswer: "final_answer",
  Finishing: "finishing",
} as const;
export type LiveTurnPhase = (typeof LiveTurnPhase)[keyof typeof LiveTurnPhase];

/** The one copy table for a turn's header and spinner wording. `{duration}`, `{agent}` and `{reason}` are filled by `fill`. */
export const TURN_STATUS_COPY = {
  creatingSession: "Creating session",
  preparingRequest: "Preparing request",
  startingAgent: "Starting agent",
  startingHarness: "Starting {agent}",
  finalAnswer: "Final answer",
  finishing: "Finishing",
  selectingTools: "Selecting tools",
  recallingMemory: "Recalling memory",
  compactingContext: "Compacting context",
  summarizingTurn: "Summarizing 1 turn",
  summarizingTurns: "Summarizing {count} turns",
  thinking: "Thinking",
  working: "Working",
  stopping: "Stopping",
  retrying: "{reason}",
  waitingFor: "Waiting for {agent}",
  workingFor: "Working for {duration}",
  workedFor: "Worked for {duration}",
  interruptedAfter: "Interrupted after {duration}",
  failedAfter: "Failed after {duration}",
  worked: "Worked",
  interrupted: "Interrupted",
  failed: "Failed",
} as const;

export const TurnStatusKey = {
  WorkingFor: "workingFor",
  WorkedFor: "workedFor",
  InterruptedAfter: "interruptedAfter",
  FailedAfter: "failedAfter",
} as const;
export type TurnStatusKey = (typeof TurnStatusKey)[keyof typeof TurnStatusKey];

/** How a settled turn reads: a user stop is an interruption, an error or a spent budget is a failure. */
const SETTLED_KEY: Readonly<Record<TurnStage, TurnStatusKey>> = {
  [TurnStage.Pending]: TurnStatusKey.WorkedFor,
  [TurnStage.Running]: TurnStatusKey.WorkedFor,
  [TurnStage.AwaitingApproval]: TurnStatusKey.WorkedFor,
  [TurnStage.AwaitingInput]: TurnStatusKey.WorkedFor,
  [TurnStage.AwaitingTool]: TurnStatusKey.WorkedFor,
  [TurnStage.FinalAnswer]: TurnStatusKey.WorkedFor,
  [TurnStage.Exhausted]: TurnStatusKey.FailedAfter,
  [TurnStage.Failed]: TurnStatusKey.FailedAfter,
  [TurnStage.Canceled]: TurnStatusKey.InterruptedAfter,
  [TurnStage.TimedOut]: TurnStatusKey.FailedAfter,
  [TurnStage.Unknown]: TurnStatusKey.WorkedFor,
};

/** The wording when the clock is unknown: no duration to show. */
const BARE_COPY: Readonly<Record<TurnStatusKey, string>> = {
  [TurnStatusKey.WorkingFor]: TURN_STATUS_COPY.working,
  [TurnStatusKey.WorkedFor]: TURN_STATUS_COPY.worked,
  [TurnStatusKey.InterruptedAfter]: TURN_STATUS_COPY.interrupted,
  [TurnStatusKey.FailedAfter]: TURN_STATUS_COPY.failed,
};

export type TurnClock = Pick<TurnView, "live" | "startedAt" | "endedAt">;

/** Milliseconds a turn has run (live) or ran (settled); null while either end is unknown. */
export function elapsedOf(view: TurnClock, now: number): number | null {
  const start = view.startedAt ?? null;
  if (start === null) return null;
  const end = view.live ? now : (view.endedAt ?? null);
  return end === null ? null : end - start;
}

export function formatElapsed(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  if (minutes > 0) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

const fill = (template: string, values: Readonly<Record<string, string>>): string => template.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);

export type TurnStatus = {
  readonly key: TurnStatusKey;
  /** The formatted length, or null when the clock is unknown. */
  readonly length: string | null;
};

/**
 * The header of a work section: the running clock while it runs, then the settled one.
 * The settled wording follows how the turn ended; a section other than the last passes `FinalAnswer` as `settledAs` to keep "Worked for".
 * A section with no known start shows no length, so a reload never restarts the clock at 0s.
 */
export function describeTurnStatus(span: TurnClock, now: number, mode: { readonly running: boolean; readonly settledAs?: TurnStage }): TurnStatus {
  const key = mode.running ? TurnStatusKey.WorkingFor : SETTLED_KEY[mode.settledAs ?? TurnStage.FinalAnswer];
  const elapsed = elapsedOf(span, now);
  return { key, length: formatElapsed(elapsed === null ? null : Math.max(0, elapsed)) };
}

export function formatTurnStatus(status: TurnStatus): string {
  return status.length === null ? BARE_COPY[status.key] : fill(TURN_STATUS_COPY[status.key], { duration: status.length });
}

export type LiveTurnHeader = {
  readonly phase: LiveTurnPhase;
  /** Primary header wording (`Creating session`, `Working for 12s`, `Final answer`, `Finishing`, etc.). */
  readonly title: string;
  /** Trailing detail after ` · ` when present: override (`Stopping`, retry reason), live activity (`Thinking`, `Running ls`), or elapsed duration in `FinalAnswer` / `Finishing`. */
  readonly detail: string | null;
  /** Full single-line header (`title` or `${title} · ${detail}`). */
  readonly text: string;
};

/**
 * Describes the closed drawer header for a live turn across every `LiveTurnPhase`.
 *
 * - `CreatingSession`, `PreparingRequest`, `StartingAgent`: shows the phase name cleanly without `"Working for 0s"`.
 * - `Working`: preserves `Working` / `Working for {duration}` plus optional activity detail.
 * - `FinalAnswer`, `Finishing`: shows `Final answer` / `Finishing`, with ` · {duration}` once elapsed is >= 1s.
 * - Overrides (`cancelling`, `retrying`) always take highest priority in `detail` (or `title` when non-`Working`).
 */
export function describeLiveTurnHeader(input: {
  readonly span: TurnClock;
  readonly now: number;
  readonly phase?: LiveTurnPhase;
  readonly harnessName?: string;
  readonly cancelling?: boolean;
  readonly retrying?: string;
  readonly activity?: string;
  readonly active?: boolean;
}): LiveTurnHeader {
  const phase = input.phase ?? LiveTurnPhase.Working;
  const active = input.active ?? true;
  const harness = input.harnessName !== undefined && input.harnessName !== "" ? input.harnessName : null;
  const override = active ? overrideText(input.cancelling, input.retrying) : null;

  switch (phase) {
    case LiveTurnPhase.CreatingSession:
      return liveHeader(phase, TURN_STATUS_COPY.creatingSession, override);
    case LiveTurnPhase.PreparingRequest:
      return liveHeader(phase, TURN_STATUS_COPY.preparingRequest, override);
    case LiveTurnPhase.StartingAgent:
      return liveHeader(
        phase,
        harness === null ? TURN_STATUS_COPY.startingAgent : fill(TURN_STATUS_COPY.startingHarness, { agent: harness }),
        override,
      );
    case LiveTurnPhase.Working: {
      const title = formatTurnStatus(describeTurnStatus(input.span, input.now, { running: true }));
      const activity = active && input.activity !== undefined && input.activity !== "" ? input.activity : null;
      return liveHeader(phase, title, override ?? activity);
    }
    case LiveTurnPhase.FinalAnswer: {
      const duration = positiveElapsed(input.span, input.now);
      return liveHeader(phase, TURN_STATUS_COPY.finalAnswer, override ?? duration);
    }
    case LiveTurnPhase.Finishing: {
      const duration = positiveElapsed(input.span, input.now);
      return liveHeader(phase, TURN_STATUS_COPY.finishing, override ?? duration);
    }
  }
}

function positiveElapsed(span: TurnClock, now: number): string | null {
  const ms = elapsedOf(span, now);
  if (ms === null || ms < 1000) return null;
  return formatElapsed(ms);
}

function liveHeader(phase: LiveTurnPhase, title: string, detail: string | null): LiveTurnHeader {
  return { phase, title, detail, text: detail === null ? title : `${title} \u00b7 ${detail}` };
}

function overrideText(cancelling?: boolean, retrying?: string | null): string | null {
  if (cancelling === true) return TURN_STATUS_COPY.stopping;
  if (retrying !== null && retrying !== undefined && retrying !== "") return capitalise(fill(TURN_STATUS_COPY.retrying, { reason: retrying }));
  return null;
}

export const ActiveSource = {
  Stopping: "stopping",
  Retrying: "retrying",
  Activity: "activity",
  Waiting: "waiting",
  Phase: "phase",
  Working: "working",
} as const;
export type ActiveSource = (typeof ActiveSource)[keyof typeof ActiveSource];

export type ActiveTurnLabel =
  | { readonly source: typeof ActiveSource.Stopping }
  | { readonly source: typeof ActiveSource.Retrying; readonly reason: string }
  | { readonly source: typeof ActiveSource.Activity; readonly text: string }
  | { readonly source: typeof ActiveSource.Waiting; readonly agent: string }
  | { readonly source: typeof ActiveSource.Phase; readonly phase: LiveTurnPhase }
  | { readonly source: typeof ActiveSource.Working };

const capitalise = (text: string): string => (text === "" ? text : text[0]!.toUpperCase() + text.slice(1));

const PHASE_COPY: Readonly<Record<LiveTurnPhase, string>> = {
  [LiveTurnPhase.CreatingSession]: TURN_STATUS_COPY.creatingSession,
  [LiveTurnPhase.PreparingRequest]: TURN_STATUS_COPY.preparingRequest,
  [LiveTurnPhase.StartingAgent]: TURN_STATUS_COPY.startingAgent,
  [LiveTurnPhase.Working]: TURN_STATUS_COPY.working,
  [LiveTurnPhase.FinalAnswer]: TURN_STATUS_COPY.finalAnswer,
  [LiveTurnPhase.Finishing]: TURN_STATUS_COPY.finishing,
};

/** Label priority: a stop in flight, a model retry, the live activity, the agent awaited, an explicit live phase, plain working. */
export function describeActiveTurnLabel(
  input: {
    readonly cancelling?: boolean;
    readonly retrying?: string | null;
    readonly activity?: string | null;
    readonly waitingFor?: string | null;
  },
  phase?: LiveTurnPhase,
): ActiveTurnLabel {
  if (input.cancelling === true) return { source: ActiveSource.Stopping };
  if (input.retrying !== null && input.retrying !== undefined && input.retrying !== "") return { source: ActiveSource.Retrying, reason: input.retrying };
  if (input.activity !== null && input.activity !== undefined && input.activity !== "") return { source: ActiveSource.Activity, text: input.activity };
  if (input.waitingFor !== null && input.waitingFor !== undefined && input.waitingFor !== "") return { source: ActiveSource.Waiting, agent: input.waitingFor };
  if (phase !== undefined && phase !== LiveTurnPhase.Working) return { source: ActiveSource.Phase, phase };
  return { source: ActiveSource.Working };
}

/** The label as text. `spinner` adds the ellipsis the spinner row draws; the aria text never has one. */
export function formatActiveTurnLabel(label: ActiveTurnLabel, spinner = false): { readonly label: string; readonly aria: string } {
  const aria = ((): string => {
    switch (label.source) {
      case ActiveSource.Stopping:
        return TURN_STATUS_COPY.stopping;
      case ActiveSource.Retrying:
        return capitalise(fill(TURN_STATUS_COPY.retrying, { reason: label.reason }));
      case ActiveSource.Activity:
        return label.text;
      case ActiveSource.Waiting:
        return fill(TURN_STATUS_COPY.waitingFor, { agent: label.agent });
      case ActiveSource.Phase:
        return PHASE_COPY[label.phase];
      case ActiveSource.Working:
        return TURN_STATUS_COPY.working;
    }
  })();
  const ellipsis = spinner && label.source !== ActiveSource.Activity && label.source !== ActiveSource.Retrying;
  return { label: ellipsis ? `${aria}\u2026` : aria, aria };
}
