// `bun run stress:orch` (docs/STRESS.md, "Orchestrator ramp"). One orchestrator session starts N sub-agents at once; N goes 1, 2, 3 ... (a linear ladder)
// and the run stops at the first failing step. Scenario R13. The step runner, the budgets, the report and the run lock are the ones of the ramp.
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

import { type Budget, type BudgetVerdict, BudgetLevel, evaluateBudgets, firstFailure, loadBudgets, worstOutcome, DEFAULT_BUDGETS_PATH } from "./Budgets";
import { type PlannedStep, type RampDeps, EXIT_BUDGET_FAIL, EXIT_INTERRUPTED, EXIT_PASS, EXIT_STALE, EXIT_USAGE, SAFE_NAME, baseArgsOf, gitHead, outcomeOf, saveStepResult } from "./Ramp";
import { PersonaName } from "./Persona";
import { type OrchRecord, type ReportStep, machineFacts, renderReport, writeReport } from "./Report";
import { ORCH_LADDER_MAX, ScenarioId, SCENARIOS, argsFor } from "./Scenarios";
import { type SearchResult, type StepOutcome, StoppedBy, linearSteps, searchBreakingPoint } from "./Search";
import { STALE_PREFIX, type StressArgs, type StressResult, runStress } from "./Stress";
import { STRESS_PROFILE } from "./Spawn";
import { Level } from "./Ui";

export const ORCH_DEFAULT_FROM = 1;
export const ORCH_DEFAULT_TO = 32;
/** The observation window of one step. The step lasts longer when the orchestrator needs it: it is never cut off. */
export const ORCH_DEFAULT_STEP_DURATION_S = 20;
export const ORCH_DEFAULT_WALL_MINUTES = 90;

export type OrchArgs = {
  readonly from: number;
  readonly to: number;
  readonly stepDurationS: number;
  readonly wallMinutes: number;
  readonly budgetsPath: string;
  readonly reportDir: string | undefined;
  readonly name: string;
  readonly seed: string;
  readonly profile: string;
  readonly dryRun: boolean;
};

const USAGE = "usage: bun run stress:orch [--from N] [--to N] [--step-duration S] [--wall-minutes M] [--budgets PATH] [--report-dir DIR] [--name NAME] [--seed X] [--profile NAME] [--dry-run]";
const VALUE_FLAGS = ["from", "to", "step-duration", "wall-minutes", "budgets", "report-dir", "name", "seed", "profile"];
const SWITCH_FLAGS = ["dry-run"];

/** Parses the command line. Throws a message with the usage on a bad flag or value. */
export function parseOrchArgs(argv: readonly string[]): OrchArgs {
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    const inline = flag.indexOf("=");
    const key = flag.startsWith("--") ? (inline < 0 ? flag.slice(2) : flag.slice(2, inline)) : "";
    if (SWITCH_FLAGS.includes(key) && inline < 0) {
      switches.add(key);
      continue;
    }
    if (!VALUE_FLAGS.includes(key)) throw new Error(`unknown argument "${flag}"\n${USAGE}`);
    const value = inline < 0 ? argv[(i += 1)] : flag.slice(inline + 1);
    if (value === undefined || value === "") throw new Error(`missing value for --${key}\n${USAGE}`);
    values.set(key, value);
  }
  const number = (key: string, fallback: number, min: number, max: number, whole: boolean): number => {
    const raw = values.get(key);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) throw new Error(`--${key} must be ${whole ? "a whole number" : "a number"} from ${min} to ${max}\n${USAGE}`);
    return n;
  };
  const from = number("from", ORCH_DEFAULT_FROM, 1, ORCH_LADDER_MAX, true);
  const to = number("to", Math.max(ORCH_DEFAULT_TO, from), 1, ORCH_LADDER_MAX, true);
  if (to < from) throw new Error(`--to (${to}) must not be below --from (${from})\n${USAGE}`);
  const name = values.get("name") ?? "orch";
  if (!SAFE_NAME.test(name)) throw new Error(`--name must be letters, digits, dot, dash or underscore\n${USAGE}`);
  return {
    from,
    to,
    stepDurationS: number("step-duration", ORCH_DEFAULT_STEP_DURATION_S, 1, 86_400, true),
    wallMinutes: number("wall-minutes", ORCH_DEFAULT_WALL_MINUTES, 1, 100_000, false),
    budgetsPath: values.get("budgets") ?? DEFAULT_BUDGETS_PATH,
    reportDir: values.get("report-dir"),
    name,
    seed: values.get("seed") ?? "1",
    profile: values.get("profile") ?? STRESS_PROFILE,
    dryRun: switches.has("dry-run"),
  };
}

/** The planned steps: N from `from` to `to`, each with the run arguments of R13. */
export function buildOrchPlan(args: OrchArgs): PlannedStep[] {
  const base = baseArgsOf(args, args.stepDurationS);
  return linearSteps(args.from, args.to).map((n) => ({ n, label: `N=${n}`, args: argsFor(ScenarioId.R13, n, base) }));
}

/** The lines `--dry-run` prints: the ladder and the run arguments of each step. */
export function describeOrchPlan(plan: readonly PlannedStep[], args: OrchArgs): string[] {
  const scenario = SCENARIOS[ScenarioId.R13];
  const lines = [`orch: ${plan.length} step(s) N=${args.from}..${args.to}, linear +1, stops at the first failing step, step duration ${args.stepDurationS} s (not cut: the orchestrator is awaited), wall limit ${args.wallMinutes} min`];
  lines.push(`${scenario.short} ${scenario.title} (${scenario.id})`);
  for (const step of plan) lines.push(`  ${step.label}: personas=${step.args.personas ?? "-"} children=${step.args.children} duration=${step.args.durationS}s seed=${step.args.seed} profile=${step.args.profile}`);
  return lines;
}

// --- the verdict of a step --------------------------------------------------

/** The budgets that only warn in the generic ramp and fail in the orch ramp. The loop lag max, the lease wait timeouts and the crash rows fail there already. The heap slope is a soak row and is never measured here. */
export const ORCH_PROMOTED_BUDGETS: readonly string[] = ["loop_lag_p99_ms", "lease_wait_max_ms", "git_queue_queued_max"];

/** The rows the orch verdict adds: they have no row in budgets.json. */
export const OrchRow = {
  TurnFailed: "orch_turn_failed",
  ChildrenUnfinished: "orch_children_unfinished",
  StaleTurns: "orch_stale_turns",
  HostStopped: "orch_host_not_stopped",
} as const;
export type OrchRow = (typeof OrchRow)[keyof typeof OrchRow];

const orchStatsOf = (result: StressResult) => result.personas.find((p) => p.name === PersonaName.Orch)?.stats;

const extraRow = (id: OrchRow, value: number): BudgetVerdict => ({ id, level: BudgetLevel.Fail, value, limit: 0, outcome: value > 0 ? Level.Fail : Level.Pass });

/**
 * The verdicts of one orch step. It passes only when none is a failure: the budgets of budgets.json (with the rows of ORCH_PROMOTED_BUDGETS promoted from warn to fail),
 * no failed turn, no turn that did not end, every one of the N children succeeded, and the host stopped cleanly (a crash is a budget row).
 */
export function orchVerdicts(result: StressResult, budgets: readonly Budget[], n: number): BudgetVerdict[] {
  const promoted = evaluateBudgets(result, budgets).map((v): BudgetVerdict => (ORCH_PROMOTED_BUDGETS.includes(v.id) && v.outcome === Level.Warn ? { ...v, level: BudgetLevel.Fail, outcome: Level.Fail } : v));
  const stats = orchStatsOf(result);
  return [
    ...promoted,
    extraRow(OrchRow.TurnFailed, (stats?.turnsFailed ?? 0) + (stats === undefined ? 1 : 0)),
    extraRow(OrchRow.ChildrenUnfinished, Math.max(0, n - (stats?.childrenDone ?? 0))),
    extraRow(OrchRow.StaleTurns, result.totals.turnsStale),
    extraRow(OrchRow.HostStopped, result.hostStopped ? 0 : 1),
  ];
}

const valueOf = (verdicts: readonly BudgetVerdict[], id: string): number => verdicts.find((v) => v.id === id)?.value ?? Number.NaN;

/** The per-step record of the report and of `orch-summary.json`. */
export function orchRecordOf(n: number, result: StressResult, verdicts: readonly BudgetVerdict[]): OrchRecord {
  const log = result.metrics.hostLog;
  const stats = orchStatsOf(result);
  const bad = firstFailure(verdicts);
  const nan = Number.NaN;
  return {
    n,
    pass: bad === null,
    firstViolated: bad?.id ?? null,
    wallMs: stats?.orchWallMs ?? nan,
    childrenSeen: stats?.childrenSeen ?? 0,
    childrenDone: stats?.childrenDone ?? 0,
    loopLag: { p50: log?.loopLag.count ? log.loopLag.p50 : nan, p99: log?.loopLag.count ? log.loopLag.p99 : nan, max: log?.loopLag.count ? log.loopLag.max : nan },
    leaseWait: { p99: log?.leaseWait.count ? log.leaseWait.p99 : nan, max: log?.leaseWait.count ? log.leaseWait.max : nan },
    gitQueueMax: log?.gitQueue.count ? log.gitQueueMaxQueued : nan,
    rssMaxMb: valueOf(verdicts, "host_rss_max_mb"),
  };
}

// --- the run ----------------------------------------------------------------

export type OrchOutcome = { readonly exitCode: number; readonly markdownPath: string; readonly rawPath: string; readonly records: readonly OrchRecord[]; readonly staleSteps: readonly string[]; readonly search: SearchResult };

const toReportStep = (n: number, result: StressResult, verdicts: readonly BudgetVerdict[]): ReportStep => ({ n, elapsedS: result.elapsedS, ops: result.metrics.ops, verdicts, stale: result.stale === null ? null : `${STALE_PREFIX} ${result.stale}` });

/** Runs the linear ladder of R13, then writes the report and `orch-summary.json`. One host at a time (`runStress` holds the run lock). */
export async function runOrch(args: OrchArgs, deps: RampDeps): Promise<OrchOutcome> {
  const now = deps.now ?? Date.now;
  const started = now();
  const stamp = new Date(started).toISOString().replace(/[:.]/g, "-");
  const rawDir = deps.rawDir ?? join(import.meta.dir, "..", "..", "work", "stress", `${args.name}-${stamp}`);
  const scenario = SCENARIOS[ScenarioId.R13];
  const steps: ReportStep[] = [];
  const records: OrchRecord[] = [];
  const staleSteps: string[] = [];

  const runStep = async (n: number): Promise<StepOutcome> => {
    const runArgs: StressArgs = argsFor(ScenarioId.R13, n, baseArgsOf(args, args.stepDurationS));
    deps.log(`orch: ${scenario.short} N=${n}`);
    const result = await deps.run({ ...runArgs, ...(deps.signal === undefined ? {} : { signal: deps.signal }), log: deps.log });
    const verdicts = orchVerdicts(result, deps.budgets, n);
    saveStepResult(rawDir, `${scenario.short}-N${n}-${steps.length}`, result);
    steps.push(toReportStep(n, result, verdicts));
    const record = orchRecordOf(n, result, verdicts);
    records.push(record);
    deps.log(`orch: N=${n} ${record.pass ? "PASS" : `FAIL ${record.firstViolated}`} wall=${record.wallMs} ms children=${record.childrenDone}/${record.childrenSeen} loop_lag p99=${record.loopLag.p99} ms`);
    if (result.stale !== null) {
      staleSteps.push(`N=${n}: ${result.stale}`);
      deps.log(`${STALE_PREFIX} ${scenario.short} N=${n} ${result.stale}`);
    }
    return outcomeOf(n, result, verdicts);
  };

  const search = await searchBreakingPoint({
    steps: linearSteps(args.from, args.to),
    linear: true,
    runStep,
    wallLimitMs: args.wallMinutes * 60_000,
    now,
    log: deps.log,
    ...(deps.signal === undefined ? {} : { signal: deps.signal }),
  });

  const verdict: Level = worstOutcome(steps.flatMap((s) => s.verdicts));
  const markdown = renderReport({
    title: `Stress orchestrator ramp: ${args.name}`,
    status: "Measured by bun run stress:orch. Raw data is in work/stress/.",
    commit: deps.commit ?? gitHead(),
    worktree: deps.worktree ?? join(import.meta.dir, "..", ".."),
    profile: args.profile,
    dataDir: `one isolated folder per run under ${os.tmpdir()}, removed after the run`,
    durationS: Math.round((now() - started) / 100) / 10,
    verdict,
    machine: machineFacts(),
    seed: args.seed,
    command: `bun run stress:orch ${process.argv.slice(2).join(" ")}`.trim(),
    scenarios: [{ id: scenario.id, title: scenario.title, steps, search }],
    orch: records,
  });
  const summary = { name: args.name, seed: args.seed, profile: args.profile, from: args.from, to: args.to, stepDurationS: args.stepDurationS, largestPassing: search.largestPassing, firstFailing: search.firstFailing, firstViolated: search.firstViolated?.id ?? null, stoppedBy: search.stoppedBy, steps: records };
  const written = writeReport({ ...(args.reportDir === undefined ? {} : { dir: args.reportDir }), name: args.name, markdown, raw: { dir: rawDir, report: { args, staleSteps, search, steps } } });
  mkdirSync(rawDir, { recursive: true });
  writeFileSync(join(rawDir, "orch-summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const failed = records.some((r) => !r.pass);
  const exitCode = staleSteps.length > 0 || search.stoppedBy === StoppedBy.Stale ? EXIT_STALE : deps.signal?.aborted === true ? EXIT_INTERRUPTED : failed ? EXIT_BUDGET_FAIL : EXIT_PASS;
  return { exitCode, markdownPath: written.markdownPath, rawPath: written.rawPath, records, staleSteps, search };
}

async function main(): Promise<void> {
  let args: OrchArgs;
  try {
    args = parseOrchArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(EXIT_USAGE);
  }
  const plan = buildOrchPlan(args);
  if (args.dryRun) {
    for (const line of describeOrchPlan(plan, args)) console.log(line);
    process.exit(EXIT_PASS);
  }
  const log = (line: string): void => console.error(line);
  const abort = new AbortController();
  let interrupts = 0;
  process.on("SIGINT", () => {
    interrupts += 1;
    log("orch: interrupted, cleaning up");
    abort.abort();
    if (interrupts > 1) process.exit(EXIT_INTERRUPTED);
  });
  log(`orch: N=${args.from}..${args.to}, step ${args.stepDurationS} s, wall limit ${args.wallMinutes} min`);
  const outcome = await runOrch(args, { run: runStress, log, signal: abort.signal, budgets: loadBudgets(args.budgetsPath) });
  log(`orch: report ${outcome.markdownPath}`);
  process.exit(outcome.exitCode);
}

if (import.meta.main) await main();
