// `bun run stress:ramp` and `bun run stress:soak` (docs/STRESS.md, "Commands"). The ramp searches the breaking point of each scenario; the soak is one long run of R11.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

import { DEFAULT_BUDGETS_PATH, type Budget, type BudgetVerdict, evaluateBudgets, firstFailure, loadBudgets, worstOutcome } from "./Budgets";
import { type Level } from "./Ui";
import { type ReportScenario, type ReportStep, machineFacts, renderReport, writeReport } from "./Report";
import { type Scenario, type ScenarioId, DEFAULT_RAMP_SCENARIOS, RAMP_SCENARIOS, SCENARIOS, ScenarioId as Ids, SOAK_DEFAULT_BREAKING_POINT, argsFor, findScenario } from "./Scenarios";
import { type SearchResult, type StepOutcome, StoppedBy, searchBreakingPoint } from "./Search";
import { STALE_PREFIX, type StressArgs, type StressResult, type StressRunOptions, parseArgs, runStress } from "./Stress";
import { STRESS_PROFILE } from "./Spawn";

export const DEFAULT_STEP_DURATION_S = 30;
export const DEFAULT_WALL_MINUTES = 90;
export const DEFAULT_SOAK_HOURS = 1;
export const EXIT_PASS = 0;
export const EXIT_BUDGET_FAIL = 1;
export const EXIT_STALE = 2;
export const EXIT_USAGE = 64;
export const EXIT_INTERRUPTED = 130;

export const RampMode = { Ramp: "ramp", Soak: "soak", DesktopMock: "desktop_mock" } as const;
export type RampMode = (typeof RampMode)[keyof typeof RampMode];

export type RampArgs = {
  readonly mode: RampMode;
  readonly scenarios: readonly ScenarioId[];
  readonly stepDurationS: number;
  readonly wallMinutes: number;
  readonly budgetsPath: string;
  readonly reportDir: string | undefined;
  readonly name: string;
  readonly seed: string;
  readonly profile: string;
  readonly dryRun: boolean;
  readonly hours: number;
  readonly ofBreakingPoint: number;
};

const USAGE = [
  "usage: bun run stress:ramp [--scenario R1|R1,R3|all] [--step-duration S] [--wall-minutes M] [--budgets PATH] [--report-dir DIR] [--name NAME] [--seed X] [--profile NAME] [--dry-run]",
  "       bun run stress:ramp --desktop-mock [--step-duration S] [--wall-minutes M] [--seed X] [--report-dir DIR] [--name NAME] [--dry-run]",
  "       bun run stress:soak [--hours H] [--of-breaking-point N] [--budgets PATH] [--report-dir DIR] [--name NAME] [--seed X] [--profile NAME] [--dry-run]",
].join("\n");
const VALUE_FLAGS = ["scenario", "step-duration", "wall-minutes", "budgets", "report-dir", "name", "seed", "profile", "hours", "of-breaking-point"];
const SWITCH_FLAGS = ["dry-run", "soak", "desktop-mock"];
export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Parses the command line. Throws a message with the usage on a bad flag or value. `--soak` selects the soak mode (the `stress:soak` script). */
export function parseRampArgs(argv: readonly string[]): RampArgs {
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
  if (switches.has("desktop-mock") && (switches.has("soak") || values.has("scenario") || values.has("profile") || values.has("hours") || values.has("of-breaking-point"))) {
    throw new Error(`--desktop-mock fixes R13 and profile stress-mock; soak and scenario/profile overrides do not apply\n${USAGE}`);
  }
  const mode = switches.has("desktop-mock") ? RampMode.DesktopMock : switches.has("soak") ? RampMode.Soak : RampMode.Ramp;
  const number = (key: string, fallback: number, min: number, whole: boolean): number => {
    const raw = values.get(key);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || (whole && !Number.isInteger(n))) throw new Error(`--${key} must be ${whole ? "a whole number" : "a number"} of at least ${min}\n${USAGE}`);
    return n;
  };
  if (mode === RampMode.Soak && values.has("scenario")) throw new Error(`--scenario does not apply to the soak (it runs R11)\n${USAGE}`);
  if (mode === RampMode.Ramp && (values.has("hours") || values.has("of-breaking-point"))) throw new Error(`--hours and --of-breaking-point belong to stress:soak\n${USAGE}`);
  const name = values.get("name") ?? mode;
  if (!SAFE_NAME.test(name)) throw new Error(`--name must be letters, digits, dot, dash or underscore\n${USAGE}`);
  return {
    mode,
    scenarios: mode === RampMode.DesktopMock ? [Ids.R13] : mode === RampMode.Soak ? [Ids.R11] : parseScenarios(values.get("scenario")),
    stepDurationS: number("step-duration", DEFAULT_STEP_DURATION_S, 1, true),
    wallMinutes: number("wall-minutes", DEFAULT_WALL_MINUTES, 1, false),
    budgetsPath: values.get("budgets") ?? DEFAULT_BUDGETS_PATH,
    reportDir: values.get("report-dir"),
    name,
    seed: values.get("seed") ?? "1",
    profile: mode === RampMode.DesktopMock ? "stress-mock" : values.get("profile") ?? STRESS_PROFILE,
    dryRun: switches.has("dry-run"),
    hours: number("hours", DEFAULT_SOAK_HOURS, 0.001, false),
    ofBreakingPoint: number("of-breaking-point", SOAK_DEFAULT_BREAKING_POINT, 1, true),
  };
}

function parseScenarios(text: string | undefined): ScenarioId[] {
  if (text === undefined) return [...DEFAULT_RAMP_SCENARIOS];
  if (text.trim().toLowerCase() === "all") return [...RAMP_SCENARIOS];
  return text.split(",").map((part) => {
    const scenario = findScenario(part);
    if (scenario === undefined) throw new Error(`unknown scenario "${part}"; known: ${Object.values(SCENARIOS).map((s) => s.short).join(", ")}, all\n${USAGE}`);
    if (scenario.id === Ids.R11) throw new Error(`R11 is a soak: use bun run stress:soak\n${USAGE}`);
    if (scenario.id === Ids.R13) throw new Error(`R13 is the orchestrator ramp: use bun run stress:orch\n${USAGE}`);
    return scenario.id;
  });
}

export type PlannedStep = { readonly n: number; readonly label: string; readonly args: StressArgs };
export type PlannedScenario = { readonly id: ScenarioId; readonly scenario: Scenario; readonly steps: readonly PlannedStep[] };

/** The base arguments of every run of a plan: one run of `durationS` seconds with the plan seed and profile. */
export const baseArgsOf = (args: Pick<RampArgs, "seed" | "profile">, durationS: number): StressArgs => ({ ...parseArgs([]), seed: args.seed, profile: args.profile, durationS });

/** The planned steps of a ramp: the ladder of each scenario with the run arguments of each rung. An unavailable scenario has no steps. */
export function buildPlan(args: RampArgs): PlannedScenario[] {
  const base = baseArgsOf(args, args.mode === RampMode.Soak ? Math.round(args.hours * 3600) : args.stepDurationS);
  return args.scenarios.map((id) => {
    const scenario = SCENARIOS[id];
    const rungs = args.mode === RampMode.DesktopMock ? [6, 7, 8].map((n) => ({ n, label: `${n} children` })) : id === Ids.R11 ? [{ n: args.ofBreakingPoint, label: `50% of N=${args.ofBreakingPoint}` }] : scenario.ladder;
    return { id, scenario, steps: scenario.available ? rungs.map((rung) => ({ n: rung.n, label: rung.label, args: argsFor(id, rung.n, base) })) : [] };
  });
}

/** The lines `--dry-run` prints: each scenario, its availability and its steps with the personas, sessions, files and pages of each. */
export function describePlan(plan: readonly PlannedScenario[], args: RampArgs): string[] {
  const lines = [`${args.mode}: ${plan.length} scenario(s), step duration ${args.mode === RampMode.Soak ? `${args.hours} h` : `${args.stepDurationS} s`}, wall limit ${args.wallMinutes} min`];
  for (const { scenario, steps } of plan) {
    lines.push(`${scenario.short} ${scenario.title} (${scenario.id})${scenario.available ? "" : ` NOT RUN: ${scenario.reason}`}`);
    for (const step of steps) {
      const a = step.args;
      const desktop = args.mode === RampMode.DesktopMock ? ` children=${a.children} seed=${a.seed} profile=${a.profile}` : "";
      lines.push(`  ${step.label}: typists=${a.sessions} personas=${a.personas ?? "-"} duration=${a.durationS}s${desktop} transcript=${a.transcriptSessions}x${a.transcriptMessages} repo-files=${a.repoFiles} ui=${a.ui}`);
    }
  }
  return lines;
}

export type RampDeps = {
  readonly run: (options: StressRunOptions) => Promise<StressResult>;
  readonly log: (line: string) => void;
  readonly signal?: AbortSignal;
  readonly budgets: readonly Budget[];
  readonly now?: () => number;
  readonly commit?: string;
  readonly worktree?: string;
  readonly rawDir?: string;
};

export type RampOutcome = { readonly exitCode: number; readonly markdownPath: string; readonly rawPath: string; readonly staleSteps: readonly string[] };

const toReportStep = (n: number, result: StressResult, verdicts: readonly BudgetVerdict[]): ReportStep => ({ n, elapsedS: result.elapsedS, ops: result.metrics.ops, verdicts, stale: result.stale === null ? null : `${STALE_PREFIX} ${result.stale}` });

/** The outcome of one run for the search: a stale run or a host that was not stopped cleanly ends the search. */
export function outcomeOf(n: number, result: StressResult, verdicts: readonly BudgetVerdict[]): StepOutcome {
  return { n, verdicts, stale: result.stale === null ? null : `${STALE_PREFIX} ${result.stale}`, hostDead: result.stale !== null || !result.hostStopped };
}

/** Keeps the full result of one step (the host log digest, the error codes, the personas) next to the raw report: the report rows alone do not hold the evidence. */
export function saveStepResult(rawDir: string, label: string, result: StressResult): void {
  mkdirSync(join(rawDir, "steps"), { recursive: true });
  const { hostLogEvidence, ...rest } = result;
  writeFileSync(join(rawDir, "steps", `${label}.json`), JSON.stringify(rest, null, 2));
  if (hostLogEvidence !== undefined && hostLogEvidence.length > 0) writeFileSync(join(rawDir, "steps", `${label}.host.jsonl`), `${hostLogEvidence.join("\n")}\n`);
}

/** Runs the plan: the search of each scenario, then the report. One host at a time (`runStress` holds the run lock). */
export async function runRamp(args: RampArgs, deps: RampDeps): Promise<RampOutcome> {
  if (args.mode === RampMode.DesktopMock) {
    const { runDesktopRamp } = await import("./DesktopRamp");
    return runDesktopRamp(args, deps);
  }
  const now = deps.now ?? Date.now;
  const started = now();
  const wallMs = args.wallMinutes * 60_000;
  const plan = buildPlan(args);
  const stamp = new Date(started).toISOString().replace(/[:.]/g, "-");
  const rawDir = deps.rawDir ?? join(import.meta.dir, "..", "..", "work", "stress", `${args.name}-${stamp}`);
  const scenarios: ReportScenario[] = [];
  const notRun: string[] = [];
  const staleSteps: string[] = [];
  let anyFail = false;
  let lastUi: StressResult["ui"] = null;
  let stopAll = false;

  for (const planned of plan) {
    const { scenario } = planned;
    if (!scenario.available) {
      notRun.push(`${scenario.short} ${scenario.title}: ${scenario.reason}`);
      continue;
    }
    if (stopAll || deps.signal?.aborted === true || now() - started >= wallMs) {
      notRun.push(`${scenario.short} ${scenario.title}: not started (${stopAll ? "an earlier scenario ended stale" : deps.signal?.aborted === true ? "interrupted" : "wall limit"})`);
      continue;
    }
    for (const missing of scenario.notBuilt) notRun.push(`${scenario.short} part not built: ${missing}`);
    const steps: ReportStep[] = [];
    const runStep = async (n: number): Promise<StepOutcome> => {
      const runArgs = argsFor(scenario.id, n, baseArgsOf(args, args.stepDurationS));
      deps.log(`ramp: ${scenario.short} ${planned.steps.find((s) => s.n === n)?.label ?? `n=${n}`}`);
      const result = await deps.run({ ...runArgs, ...(deps.signal === undefined ? {} : { signal: deps.signal }), log: deps.log });
      const verdicts = evaluateBudgets(result, deps.budgets);
      saveStepResult(rawDir, `${scenario.short}-N${n}-${steps.length}`, result);
      steps.push(toReportStep(n, result, verdicts));
      if (result.ui !== null) lastUi = result.ui;
      if (result.stale !== null) {
        staleSteps.push(`${scenario.short} N=${n}: ${result.stale}`);
        deps.log(`${STALE_PREFIX} ${scenario.short} N=${n} ${result.stale}`);
      }
      return outcomeOf(n, result, verdicts);
    };
    const search: SearchResult = await searchBreakingPoint({
      steps: scenario.ladder.map((s) => s.n),
      runStep,
      bisections: scenario.bisect ? 3 : 0,
      confirmRuns: scenario.bisect ? 2 : 0,
      wallLimitMs: Math.max(0, wallMs - (now() - started)),
      now,
      log: deps.log,
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
    if (steps.some((s) => firstFailure(s.verdicts) !== null)) anyFail = true;
    if (search.stoppedBy === StoppedBy.Stale || search.stoppedBy === StoppedBy.HostDead) stopAll = true;
    scenarios.push({ id: scenario.id, title: scenario.title, steps, search });
  }

  const allVerdicts = scenarios.flatMap((s) => s.steps.flatMap((step) => step.verdicts));
  const verdict: Level = worstOutcome(allVerdicts);
  const command = `bun run stress:${args.mode === RampMode.Soak ? "soak" : "ramp"} ${process.argv.slice(2).join(" ")}`.trim();
  const markdown = renderReport({
    title: `Stress ${args.mode}: ${args.name}`,
    status: `Measured by bun run stress:${args.mode === RampMode.Soak ? "soak" : "ramp"}. Raw data is in work/stress/.`,
    commit: deps.commit ?? gitHead(),
    worktree: deps.worktree ?? join(import.meta.dir, "..", ".."),
    profile: args.profile,
    dataDir: `one isolated folder per run under ${os.tmpdir()}, removed after the run`,
    durationS: Math.round((now() - started) / 100) / 10,
    verdict,
    machine: machineFacts(),
    seed: args.seed,
    command,
    notRun,
    scenarios,
    ui: lastUi,
  });
  const written = writeReport({ ...(args.reportDir === undefined ? {} : { dir: args.reportDir }), name: args.name, markdown, raw: { dir: rawDir, report: { args, notRun, staleSteps, scenarios } } });
  const exitCode = staleSteps.length > 0 ? EXIT_STALE : deps.signal?.aborted === true ? EXIT_INTERRUPTED : anyFail ? EXIT_BUDGET_FAIL : EXIT_PASS;
  return { exitCode, markdownPath: written.markdownPath, rawPath: written.rawPath, staleSteps };
}

export function gitHead(): string {
  const out = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: join(import.meta.dir, "..", ".."), encoding: "utf8" });
  return out.status === 0 ? out.stdout.trim() : "unknown";
}

async function main(): Promise<void> {
  let args: RampArgs;
  try {
    args = parseRampArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(EXIT_USAGE);
  }
  if (args.mode === RampMode.DesktopMock) {
    try {
      const { desktopRampConfiguration } = await import("./DesktopRamp");
      const configuration = desktopRampConfiguration();
      console.error(`desktop mock: profile=${configuration.profile} source defaults=${JSON.stringify(configuration.limits)}`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(EXIT_USAGE);
    }
  }
  const plan = buildPlan(args);
  if (args.dryRun) {
    for (const line of describePlan(plan, args)) console.log(line);
    process.exit(EXIT_PASS);
  }
  const log = (line: string): void => console.error(line);
  const abort = new AbortController();
  let interrupts = 0;
  process.on("SIGINT", () => {
    interrupts += 1;
    log("ramp: interrupted, cleaning up");
    abort.abort();
    if (interrupts > 1) process.exit(EXIT_INTERRUPTED);
  });
  const budgets = loadBudgets(args.budgetsPath);
  if (args.mode === RampMode.Soak) {
    const [soak] = plan;
    const runArgs = soak!.steps[0]!.args;
    log(`soak: R11 for ${args.hours} h at 50% of N=${args.ofBreakingPoint} (progress every 10 s)`);
    const result = await runStress({ ...runArgs, exitOnStale: true, signal: abort.signal, log });
    const verdicts = evaluateBudgets(result, budgets, { soak: true });
    const soakRawDir = join(import.meta.dir, "..", "..", "work", "stress", `${args.name}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    saveStepResult(soakRawDir, `R11-N${args.ofBreakingPoint}-0`, result);
    for (const v of verdicts) log(`soak: ${v.id} ${v.outcome} value=${v.value} limit=${v.limit}`);
    const scenario = SCENARIOS[Ids.R11];
    const written = writeReport({
      ...(args.reportDir === undefined ? {} : { dir: args.reportDir }),
      name: args.name,
      markdown: renderReport({
        title: `Stress soak: ${args.name}`,
        status: "Measured by bun run stress:soak. Raw data is in work/stress/.",
        commit: gitHead(),
        worktree: join(import.meta.dir, "..", ".."),
        profile: args.profile,
        dataDir: `one isolated folder under ${os.tmpdir()}, removed after the run`,
        durationS: result.elapsedS,
        verdict: worstOutcome(verdicts),
        machine: machineFacts(),
        seed: args.seed,
        command: `bun run stress:soak ${process.argv.slice(2).join(" ")}`.trim(),
        scenarios: [{ id: scenario.id, title: scenario.title, steps: [toReportStep(args.ofBreakingPoint, result, verdicts)] }],
        ui: result.ui,
      }),
      raw: { dir: soakRawDir, report: { args, verdicts, resultPath: result.resultPath } },
    });
    log(`soak: report ${written.markdownPath}`);
    if (result.stale !== null) log(`${STALE_PREFIX} ${result.stale}`);
    process.exit(result.stale !== null ? EXIT_STALE : abort.signal.aborted ? EXIT_INTERRUPTED : firstFailure(verdicts) !== null || !result.ok ? EXIT_BUDGET_FAIL : EXIT_PASS);
  }
  log(`ramp: ${plan.length} scenario(s), step ${args.stepDurationS} s, wall limit ${args.wallMinutes} min`);
  const outcome = await runRamp(args, { run: runStress, log, signal: abort.signal, budgets });
  log(`ramp: report ${outcome.markdownPath}`);
  process.exit(outcome.exitCode);
}

if (import.meta.main) await main();
