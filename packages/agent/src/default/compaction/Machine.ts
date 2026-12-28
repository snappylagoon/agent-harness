import { assertNever } from "@agent-harness/protocol/Never";

/** The `Compact` state machine (docs/specs/2026-12-28-compaction-for-every-session.md). Pure: one reducer owns every transition. */
export const CompactStateKind = {
  Idle: "idle",
  Measuring: "measuring",
  Planning: "planning",
  SummarizingTurns: "summarizing_turns",
  Composing: "composing",
  Verifying: "verifying",
  Pruning: "pruning",
  NotNeeded: "not_needed",
  Compacted: "compacted",
  Short: "short",
  Failed: "failed",
  Cancelled: "cancelled",
} as const;
export type CompactStateKind = (typeof CompactStateKind)[keyof typeof CompactStateKind];

export const CompactEventKind = {
  CheckRequested: "check_requested",
  Measured: "measured",
  PlanReady: "plan_ready",
  NothingOld: "nothing_old",
  TurnsSettled: "turns_settled",
  BlockMade: "block_made",
  BlockFailed: "block_failed",
  Pruned: "pruned",
  Cancel: "cancel",
} as const;
export type CompactEventKind = (typeof CompactEventKind)[keyof typeof CompactEventKind];

/** Why a call gave no result, or why the input is still too large. A skipped call is one of the first three. */
export const CompactFailureReason = {
  Disabled: "disabled",
  NoExecutor: "no_executor",
  TokenCap: "token_cap",
  CallFailed: "call_failed",
  StillTooLarge: "still_too_large",
} as const;
export type CompactFailureReason = (typeof CompactFailureReason)[keyof typeof CompactFailureReason];

export type CompactFailure = { readonly reason: CompactFailureReason; readonly message: string | null };

export type CompactTurnFailure = CompactFailure & { readonly turnId: string };

export type CompactLimits = { readonly trigger: number; readonly hardLimit: number };

export type CompactAttempt = 1 | 2;

type Run = {
  readonly limits: CompactLimits;
  readonly tokensBefore: number;
  readonly turnFailures: readonly CompactTurnFailure[];
};

type Pass = Run & { readonly blockFailure: CompactFailure | null };

export type CompactState =
  | { readonly kind: typeof CompactStateKind.Idle }
  | { readonly kind: typeof CompactStateKind.Measuring; readonly limits: CompactLimits }
  | (Run & { readonly kind: typeof CompactStateKind.Planning })
  | (Run & { readonly kind: typeof CompactStateKind.SummarizingTurns })
  | (Run & { readonly kind: typeof CompactStateKind.Composing; readonly attempt: CompactAttempt })
  | (Pass & { readonly kind: typeof CompactStateKind.Verifying; readonly pruned: boolean })
  | (Pass & { readonly kind: typeof CompactStateKind.Pruning })
  | { readonly kind: typeof CompactStateKind.NotNeeded; readonly tokens: number }
  | (Pass & { readonly kind: typeof CompactStateKind.Compacted; readonly tokensAfter: number })
  | (Pass & { readonly kind: typeof CompactStateKind.Short; readonly tokensAfter: number; readonly failure: CompactFailure })
  | (Pass & { readonly kind: typeof CompactStateKind.Failed; readonly tokensAfter: number; readonly failure: CompactFailure })
  | { readonly kind: typeof CompactStateKind.Cancelled };

export type CompactEvent =
  | { readonly kind: typeof CompactEventKind.CheckRequested; readonly limits: CompactLimits }
  /** `pruned` says whether the counted input is the one after the pruning pass, so a late count of the earlier input is ignored. */
  | { readonly kind: typeof CompactEventKind.Measured; readonly tokens: number; readonly pruned: boolean }
  | { readonly kind: typeof CompactEventKind.PlanReady }
  | { readonly kind: typeof CompactEventKind.NothingOld }
  | { readonly kind: typeof CompactEventKind.TurnsSettled; readonly failures: readonly CompactTurnFailure[] }
  | { readonly kind: typeof CompactEventKind.BlockMade; readonly attempt: CompactAttempt }
  | { readonly kind: typeof CompactEventKind.BlockFailed; readonly attempt: CompactAttempt; readonly failure: CompactFailure }
  | { readonly kind: typeof CompactEventKind.Pruned }
  | { readonly kind: typeof CompactEventKind.Cancel };

export const COMPACT_IDLE: CompactState = { kind: CompactStateKind.Idle };

type FinalKind =
  | typeof CompactStateKind.NotNeeded
  | typeof CompactStateKind.Compacted
  | typeof CompactStateKind.Short
  | typeof CompactStateKind.Failed
  | typeof CompactStateKind.Cancelled;

export type CompactFinalState = Extract<CompactState, { readonly kind: FinalKind }>;

const FINAL: ReadonlySet<CompactStateKind> = new Set<FinalKind>([
  CompactStateKind.NotNeeded,
  CompactStateKind.Compacted,
  CompactStateKind.Short,
  CompactStateKind.Failed,
  CompactStateKind.Cancelled,
]);

export function isCompactFinal(state: CompactState): state is CompactFinalState {
  return FINAL.has(state.kind);
}

/** An event the state does not wait for is stale: the same state object comes back. */
export function reduceCompact(state: CompactState, event: CompactEvent): CompactState {
  if (event.kind === CompactEventKind.Cancel) {
    return isCompactFinal(state) ? state : { kind: CompactStateKind.Cancelled };
  }
  switch (state.kind) {
    case CompactStateKind.Idle:
      return event.kind === CompactEventKind.CheckRequested ? { kind: CompactStateKind.Measuring, limits: event.limits } : state;
    case CompactStateKind.Measuring:
      if (event.kind !== CompactEventKind.Measured || event.pruned) {
        return state;
      }
      return event.tokens <= state.limits.trigger
        ? { kind: CompactStateKind.NotNeeded, tokens: event.tokens }
        : { kind: CompactStateKind.Planning, limits: state.limits, tokensBefore: event.tokens, turnFailures: [] };
    case CompactStateKind.Planning:
      if (event.kind === CompactEventKind.PlanReady) {
        return { ...state, kind: CompactStateKind.SummarizingTurns };
      }
      return event.kind === CompactEventKind.NothingOld ? { ...state, kind: CompactStateKind.Pruning, blockFailure: null } : state;
    case CompactStateKind.SummarizingTurns:
      return event.kind === CompactEventKind.TurnsSettled
        ? { ...state, kind: CompactStateKind.Composing, turnFailures: event.failures, attempt: 1 }
        : state;
    case CompactStateKind.Composing: {
      if ((event.kind !== CompactEventKind.BlockMade && event.kind !== CompactEventKind.BlockFailed) || event.attempt !== state.attempt) {
        return state;
      }
      if (event.kind === CompactEventKind.BlockFailed && state.attempt === 1) {
        return { ...state, attempt: 2 };
      }
      const { attempt: _attempt, ...run } = state;
      return event.kind === CompactEventKind.BlockMade
        ? { ...run, kind: CompactStateKind.Verifying, blockFailure: null, pruned: false }
        : { ...run, kind: CompactStateKind.Pruning, blockFailure: event.failure };
    }
    case CompactStateKind.Verifying: {
      if (event.kind !== CompactEventKind.Measured || event.pruned !== state.pruned) {
        return state;
      }
      const { pruned, ...pass } = state;
      if (event.tokens <= pass.limits.trigger) {
        return { ...pass, kind: CompactStateKind.Compacted, tokensAfter: event.tokens };
      }
      if (!pruned) {
        return { ...pass, kind: CompactStateKind.Pruning };
      }
      const failure = pass.blockFailure ?? { reason: CompactFailureReason.StillTooLarge, message: null };
      const kind = event.tokens <= pass.limits.hardLimit ? CompactStateKind.Short : CompactStateKind.Failed;
      return { ...pass, kind, tokensAfter: event.tokens, failure };
    }
    case CompactStateKind.Pruning:
      return event.kind === CompactEventKind.Pruned ? { ...state, kind: CompactStateKind.Verifying, pruned: true } : state;
    case CompactStateKind.NotNeeded:
    case CompactStateKind.Compacted:
    case CompactStateKind.Short:
    case CompactStateKind.Failed:
    case CompactStateKind.Cancelled:
      return state;
    default:
      return assertNever(state, "compaction state");
  }
}
