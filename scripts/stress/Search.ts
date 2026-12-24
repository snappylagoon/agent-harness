// Adaptive breaking-point search (design 4.4). The step runner is injected: this file never starts a host.
import { type BudgetVerdict, firstFailure } from "./Budgets";

export const StoppedBy = { BreakingPoint: "breaking_point", LadderEnd: "ladder_end", Stale: "stale", HostDead: "host_dead", WallLimit: "wall_limit", Aborted: "aborted" } as const;
export type StoppedBy = (typeof StoppedBy)[keyof typeof StoppedBy];

export type StepOutcome = { readonly n: number; readonly verdicts: readonly BudgetVerdict[]; readonly stale: string | null; readonly hostDead: boolean };
export type Band = { readonly low: number; readonly high: number };

export type SearchResult = {
  readonly largestPassing: number | null;
  readonly firstFailing: number | null;
  /** Set when the boundary step gave mixed results: the break is somewhere between low and high. */
  readonly band: Band | null;
  readonly firstViolated: BudgetVerdict | null;
  readonly stoppedBy: StoppedBy;
  readonly steps: readonly StepOutcome[];
};

/** The whole numbers from `from` to `to`, step +1: the rungs of a linear ladder. Empty when `to` is below `from`. */
export function linearSteps(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

export type SearchOptions = {
  readonly steps: readonly number[];
  /** A linear ladder: every step runs once, in order, and the search stops at the first failing step. No bisection, no confirm run (`bisections` and `confirmRuns` are ignored). */
  readonly linear?: boolean;
  readonly runStep: (n: number) => Promise<StepOutcome>;
  readonly bisections?: number;
  readonly confirmRuns?: number;
  readonly signal?: AbortSignal;
  readonly log?: (line: string) => void;
  readonly wallLimitMs?: number;
  readonly now?: () => number;
};

const failed = (outcome: StepOutcome): boolean => firstFailure(outcome.verdicts) !== null;

export async function searchBreakingPoint(options: SearchOptions): Promise<SearchResult> {
  const { runStep, signal, wallLimitMs } = options;
  const bisections = options.linear === true ? 0 : (options.bisections ?? 3);
  const confirmRuns = options.linear === true ? 0 : (options.confirmRuns ?? 2);
  const now = options.now ?? Date.now;
  const log = options.log ?? ((): void => {});
  const started = now();
  const steps: StepOutcome[] = [];
  let largestPassing: number | null = null;
  let firstFailing: number | null = null;
  let band: Band | null = null;
  let firstViolated: BudgetVerdict | null = null;

  const finish = (stoppedBy: StoppedBy): SearchResult => ({ largestPassing, firstFailing, band, firstViolated, stoppedBy, steps });

  /** The reason to stop before the next step, or null. */
  const haltBefore = (): StoppedBy | null => {
    if (signal?.aborted === true) return StoppedBy.Aborted;
    if (wallLimitMs !== undefined && now() - started >= wallLimitMs) return StoppedBy.WallLimit;
    return null;
  };
  /** The reason to stop after a step, or null. */
  const haltAfter = (outcome: StepOutcome): StoppedBy | null => (outcome.stale !== null ? StoppedBy.Stale : outcome.hostDead ? StoppedBy.HostDead : null);

  const run = async (n: number, label: string): Promise<StepOutcome> => {
    const outcome = await runStep(n);
    steps.push(outcome);
    const bad = firstFailure(outcome.verdicts);
    log(`[search] ${label} N=${n}: ${bad !== null ? `FAIL ${bad.id}` : "pass"}${outcome.stale !== null ? ` ${outcome.stale}` : ""}${outcome.hostDead ? " host dead" : ""} (${Math.round((now() - started) / 1000)} s)`);
    return outcome;
  };
  const markFailing = (n: number, outcome: StepOutcome): void => {
    firstFailing = n;
    firstViolated = firstFailure(outcome.verdicts);
  };

  let failOutcome: StepOutcome | null = null;
  for (const n of options.steps) {
    const before = haltBefore();
    if (before !== null) return finish(before);
    const outcome = await run(n, "ladder");
    const after = haltAfter(outcome);
    if (after !== null) {
      markFailing(n, outcome);
      return finish(after);
    }
    if (failed(outcome)) {
      markFailing(n, outcome);
      failOutcome = outcome;
      break;
    }
    largestPassing = n;
  }
  if (failOutcome === null) return finish(StoppedBy.LadderEnd);

  // Bisect between the last pass and the first failure.
  let low = largestPassing;
  let high = firstFailing as unknown as number;
  for (let round = 0; low !== null && round < bisections; round++) {
    const mid = Math.floor((low + high) / 2);
    if (mid <= low || mid >= high) break;
    const before = haltBefore();
    if (before !== null) return finish(before);
    const outcome = await run(mid, "bisect");
    const after = haltAfter(outcome);
    if (after !== null) return finish(after);
    if (failed(outcome)) {
      high = mid;
      markFailing(mid, outcome);
    } else {
      low = mid;
      largestPassing = mid;
    }
  }

  // Confirm the boundary step: a mixed result is a band, not a point.
  let mixed = false;
  for (let i = 0; i < confirmRuns; i++) {
    const before = haltBefore();
    if (before !== null) return finish(before);
    const outcome = await run(high, "confirm");
    const after = haltAfter(outcome);
    if (after !== null) return finish(after);
    if (!failed(outcome)) mixed = true;
  }
  if (mixed && low !== null) band = { low, high };
  return finish(StoppedBy.BreakingPoint);
}

/** One line: where it breaks, what broke first, the largest passing N. */
export function describeBreak(result: SearchResult): string {
  const passing = result.largestPassing === null ? "none" : String(result.largestPassing);
  const what = result.firstViolated === null ? "" : `: ${result.firstViolated.id}`;
  switch (result.stoppedBy) {
    case StoppedBy.BreakingPoint:
      return result.band !== null
        ? `breaks between N = ${result.band.low} and N = ${result.band.high} (flaky boundary)${what}; largest passing N = ${passing}`
        : `breaks at N = ${result.firstFailing}${what}; largest passing N = ${passing}`;
    case StoppedBy.LadderEnd:
      return `no break up to the end of the ladder; largest passing N = ${passing}`;
    default:
      return `stopped (${result.stoppedBy})${result.firstFailing === null ? "" : ` at N = ${result.firstFailing}`}${what}; largest passing N = ${passing}`;
  }
}
