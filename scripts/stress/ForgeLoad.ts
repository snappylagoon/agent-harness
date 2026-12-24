// Forge load check (docs/STRESS.md, docs/specs/reports/2026-12-24-forge-load.md).
// Builds the real ForgeWatcher and the real forge admission (GitScheduler, class forge) in process. The gh child is a fake that sleeps.
// A real gh is never spawned. Run: `bun run stress:forge` (N=0 baseline, then N=20).
import { ForgeWatcher } from "../../packages/host/src/methods/ForgeWatcher";
import type { IForgeWatchKey } from "../../packages/host/src/methods/ForgeWatcher";
import { systemClock } from "../../packages/host/src/taskfolders";
import { GitPriority, forgeQueueDepth, scheduleForge } from "../../packages/plugin-projects/src";
import { loadBudgets } from "./Budgets";
import { stats } from "./HostLogTail";

export const FORGE_LOAD = { provider: "github", repo: "acme/widgets", watches: 20, fakeGhMs: 1500, durationS: 60, stepS: 10, sampleMs: 100, childLimit: 4, hardTimeoutS: 100 } as const;
export const EXIT_OK = 0;
export const EXIT_OVER_BUDGET = 1;
export const EXIT_STALE = 2;

export type ForgeLoadOptions = {
  readonly watches: number;
  readonly fakeGhMs: number;
  readonly durationS: number;
  readonly stepS: number;
  readonly sampleMs: number;
  /** Replaces the fake gh sleep (a test passes a short one). */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
};

export type ForgeLoadResult = {
  readonly watches: number;
  readonly elapsedS: number;
  readonly loopLagMaxMs: number;
  readonly loopLagP99Ms: number;
  readonly queueDepthMax: number;
  readonly childPeak: number;
  readonly children: number;
  readonly events: number;
};

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** One run with `watches` watched pull requests. The loop lag is the drift of a `sampleMs` interval. */
export async function runForgeLoad(options: ForgeLoadOptions): Promise<ForgeLoadResult> {
  const sleep = options.sleep ?? realSleep;
  const log = options.log ?? ((): void => undefined);
  let running = 0;
  let childPeak = 0;
  let children = 0;
  let events = 0;
  let queueDepthMax = 0;
  const lags: number[] = [];
  const startedAt = performance.now();

  const watcher = new ForgeWatcher({
    clock: systemClock,
    publish: () => {
      events += 1;
    },
    read: async (_key: IForgeWatchKey, signal: AbortSignal) => {
      const release = await scheduleForge({ priority: GitPriority.Background, write: false }, signal);
      running += 1;
      children += 1;
      childPeak = Math.max(childPeak, running);
      try {
        await sleep(options.fakeGhMs);
        // A new value on every read: every read after the first publishes (the worst case for events).
        return { value: { read: children }, checksPending: true, state: "open" };
      } finally {
        running -= 1;
        release();
      }
    },
  });

  let last = performance.now();
  const lagTimer = setInterval(() => {
    const now = performance.now();
    lags.push(Math.max(0, now - last - options.sampleMs));
    last = now;
    queueDepthMax = Math.max(queueDepthMax, forgeQueueDepth());
  }, options.sampleMs);

  for (let i = 1; i <= options.watches; i++) watcher.watch({ provider: FORGE_LOAD.provider, repo: FORGE_LOAD.repo, number: i }, "forge-load");
  const steps = Math.max(1, Math.round(options.durationS / options.stepS));
  try {
    for (let step = 1; step <= steps; step++) {
      await realSleep((options.durationS * 1000) / steps);
      const elapsed = ((performance.now() - startedAt) / 1000).toFixed(1);
      log(`forge load N=${options.watches} t=${elapsed}s children=${children} peak=${childPeak} queue_max=${queueDepthMax} events=${events}`);
    }
  } finally {
    clearInterval(lagTimer);
    watcher.dispose();
  }
  const lag = stats(lags);
  return {
    watches: options.watches,
    elapsedS: (performance.now() - startedAt) / 1000,
    loopLagMaxMs: Number.isNaN(lag.max) ? 0 : lag.max,
    loopLagP99Ms: Number.isNaN(lag.p99) ? 0 : lag.p99,
    queueDepthMax,
    childPeak,
    children,
    events,
  };
}

export function formatResult(result: ForgeLoadResult): string {
  return `N=${result.watches} loop_lag_max_ms=${result.loopLagMaxMs.toFixed(1)} loop_lag_p99_ms=${result.loopLagP99Ms.toFixed(1)} queue_depth_max=${result.queueDepthMax} child_peak=${result.childPeak} children=${result.children} events=${result.events}`;
}

/** The comparison against the budget row `loop_lag_max_ms` and the child limit. Returns the failure texts. */
export function judge(baseline: ForgeLoadResult, loaded: ForgeLoadResult, budgetMs: number): string[] {
  const failures: string[] = [];
  if (loaded.loopLagMaxMs > budgetMs) failures.push(`loop_lag_max_ms ${loaded.loopLagMaxMs.toFixed(1)} is above the budget ${budgetMs}`);
  if (loaded.childPeak > FORGE_LOAD.childLimit) failures.push(`child peak ${loaded.childPeak} is above ${FORGE_LOAD.childLimit}`);
  if (baseline.childPeak !== 0) failures.push(`the baseline started ${baseline.childPeak} children`);
  return failures;
}

async function main(): Promise<number> {
  const log = (line: string): void => console.log(line);
  const hard = setTimeout(() => {
    console.log("STALE: forge load");
    process.exit(EXIT_STALE);
  }, FORGE_LOAD.hardTimeoutS * 1000 * 2);
  const budget = loadBudgets().find((row) => row.id === "loop_lag_max_ms")?.limit ?? 1000;
  const common = { fakeGhMs: FORGE_LOAD.fakeGhMs, durationS: FORGE_LOAD.durationS, stepS: FORGE_LOAD.stepS, sampleMs: FORGE_LOAD.sampleMs, log };
  const baseline = await runForgeLoad({ ...common, watches: 0 });
  log(`forge load baseline: ${formatResult(baseline)}`);
  const loaded = await runForgeLoad({ ...common, watches: FORGE_LOAD.watches });
  log(`forge load loaded:   ${formatResult(loaded)}`);
  clearTimeout(hard);
  const failures = judge(baseline, loaded, budget);
  for (const failure of failures) log(`forge load FAIL: ${failure}`);
  log(`forge load: lag delta max ${(loaded.loopLagMaxMs - baseline.loopLagMaxMs).toFixed(1)} ms (budget ${budget} ms), ${failures.length === 0 ? "ok" : "over budget"}`);
  return failures.length === 0 ? EXIT_OK : EXIT_OVER_BUDGET;
}

if (import.meta.main) process.exit(await main());
