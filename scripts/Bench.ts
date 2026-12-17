/**
 * The FreeHand bench (docs/GOLDEN.md, "Benchmark"; plan: docs/specs/FREEHAND_ADOPTION_PLAN.md, F0).
 *
 * `bun scripts/Bench.ts [--arms=A0,A1] [--n=5] [--models=<addr,addr>] [--tasks=<ids>] [--max-usd=<n>] [--report=<path>] [--fake]`
 *
 * Same model, same seed, same tasks across arms, trials interleaved. One progress line per run on stdout and in work/bench/bench.log;
 * a log that does not grow for 2 minutes ends the run with `STALE: <step>` (exit 3); `--max-usd` stops new runs at the cap (exit 4)
 * and still writes the partial report. `--fake` runs the whole loop on scripted outcomes: no host, no network, no credential.
 * Everything above `main` is pure or injected; the live path needs `LIVE=1` (else exit 2). The lock is work/bench/.lock.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { BEDROCK_MODELS } from "../tests/golden/support/Settings";
import { BENCH_TASKS } from "../tests/golden/bench/Tasks";
import { acquireLock, ExitCode, printStale, releaseLock, staleOf, STALE_LIMIT_MS } from "./Golden";
import type { ExitCodeValue } from "./Golden";
import { buildReport, overBudget, parseArgs, planRuns, progressLine, RUN_TIMEOUT_MS } from "./bench/Pure";
import type { RunResult, RunSpec } from "./bench/Pure";

export const BENCH_LOCK = "work/bench/.lock";
export const BENCH_LOG = "work/bench/bench.log";

export type Runner = (spec: RunSpec) => Promise<RunResult>;

export type BenchDeps = {
  now: () => number;
  /** One line to stdout and to the log file. */
  log: (line: string) => void;
  error: (line: string) => void;
  writeFile: (path: string, text: string) => void;
  /** The live runner (loaded on demand); `--fake` never touches it. */
  liveRunner: () => Promise<Runner>;
  env: Readonly<Record<string, string | undefined>>;
  commit: string;
  date: string;
  runTimeoutMs: number;
  staleLimitMs: number;
  /** How often the stale watcher looks at the log. */
  watchMs: number;
  lock: { acquire: () => boolean; release: () => void };
};

/** A deterministic scripted outcome: A1 loses the tasks whose number is above 6 on odd trials; nothing random, nothing slow. */
export const fakeRunner: Runner = async (spec) => {
  const n = parseInt(spec.task.slice(1, 3), 10);
  const success = !(spec.arm === "A1" && n > 6 && spec.trial % 2 === 1);
  return {
    ...spec,
    success,
    reason: success ? "ok" : "scripted failure",
    inputTokens: 1000 + n * 10,
    cachedTokens: 500,
    outputTokens: 100 + n,
    costUsd: 0.002 + n / 10_000,
    turns: 2 + (spec.arm === "A1" ? 1 : 0),
    calls: spec.arm === "A1" ? { bash: 3 } : ({ bash: 1, file_read: 1, file_write: 1 } as Record<string, number>),
    dialectErrors: spec.arm === "A1" && !success ? 1 : 0,
    timedOut: false,
    approvalsAsked: 1,
    approvalsDenied: 0,
    wallMs: 1000 + n * 100,
  };
};

const failedResult = (spec: RunSpec, wallMs: number, reason: string, timedOut: boolean): RunResult => ({
  ...spec, success: false, reason, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, turns: 0, calls: {}, dialectErrors: 0, timedOut, approvalsAsked: 0, approvalsDenied: 0, wallMs,
});

export async function main(argv: readonly string[], deps: BenchDeps): Promise<ExitCodeValue> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    deps.error(`bench: ${parsed.error}`);
    return ExitCode.Precondition;
  }
  const { args } = parsed;
  const known = BENCH_TASKS.map((t) => t.id);
  const unknown = args.tasks.filter((id) => !known.includes(id));
  if (unknown.length > 0) {
    deps.error(`bench: unknown task ${unknown.join(", ")} (known: ${known.join(", ")})`);
    return ExitCode.Precondition;
  }
  if (!args.fake && deps.env["LIVE"] !== "1") {
    deps.error("bench: the live run spends tokens and needs LIVE=1 (and `aws sso login --profile apex-dev`); use --fake for a dry run");
    return ExitCode.Precondition;
  }
  const tasks = args.tasks.length > 0 ? args.tasks : known;
  const models = args.models.length > 0 ? args.models : [deps.env["AGH_E2E_MODEL"] || BEDROCK_MODELS.Haiku45];
  const plan = planRuns(args.arms, models, tasks, args.trials);
  if (!args.fake && !deps.lock.acquire()) {
    deps.error(`bench: another bench holds ${BENCH_LOCK}`);
    return ExitCode.Precondition;
  }
  const start = deps.now();
  let lastGrowth = start;
  let stalledStep: string | undefined;
  let step = "start";
  const log = (line: string): void => {
    lastGrowth = deps.now();
    deps.log(line);
  };
  let stale: () => void = () => undefined;
  const stalePromise = new Promise<"stale">((resolve) => (stale = () => resolve("stale")));
  const watcher = setInterval(() => {
    if (stalledStep === undefined && staleOf(lastGrowth, deps.now(), deps.staleLimitMs)) {
      stalledStep = step;
      printStale(step, deps.error);
      stale();
    }
  }, deps.watchMs);
  const results: RunResult[] = [];
  let spent = 0;
  let exit: ExitCodeValue = ExitCode.Pass;
  try {
    const runner = args.fake ? fakeRunner : await deps.liveRunner();
    log(`[t+0s] bench: ${plan.length} runs, arms ${args.arms.join(",")}, models ${models.join(",")}, N ${args.trials}${args.fake ? ", fake" : ""}`);
    for (const spec of plan) {
      if (overBudget(spent, args.maxUsd)) {
        log(`[t+${Math.round((deps.now() - start) / 1000)}s] BUDGET: $${spent.toFixed(4)} reached the --max-usd cap of ${args.maxUsd}; ${plan.length - results.length} runs not started`);
        exit = ExitCode.Budget;
        break;
      }
      step = `${spec.arm} ${spec.task} trial ${spec.trial}`;
      const began = deps.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), deps.runTimeoutMs)));
      const outcome = await Promise.race([runner(spec).catch((error: unknown): RunResult => failedResult(spec, deps.now() - began, `error: ${error instanceof Error ? error.message : String(error)}`, false)), limit, stalePromise]);
      clearTimeout(timer);
      if (outcome === "stale") {
        exit = ExitCode.Stale;
        break;
      }
      const result = outcome === "timeout" ? failedResult(spec, deps.now() - began, `run timeout after ${deps.runTimeoutMs} ms`, true) : outcome;
      results.push(result);
      spent += result.costUsd;
      log(progressLine((deps.now() - start) / 1000, results.length, plan.length, result));
    }
  } finally {
    clearInterval(watcher);
    if (!args.fake) deps.lock.release();
  }
  const path = args.report ?? `docs/specs/reports/FREEHAND_BENCH_${deps.date}.md`;
  const text = buildReport({ date: deps.date, commit: deps.commit, models, trials: args.trials, fake: args.fake, partial: results.length < plan.length, spentUsd: spent }, results, tasks);
  deps.writeFile(path, text);
  deps.log(text);
  deps.log(`bench: report written to ${path}`);
  return exit;
}

async function realCommit(): Promise<string> {
  try {
    const child = Bun.spawn(["git", "rev-parse", "--short", "HEAD"], { stdout: "pipe", stderr: "pipe" });
    return (await new Response(child.stdout).text()).trim() || "unknown";
  } catch {
    return "unknown";
  }
}

if (import.meta.main) {
  const t0 = Date.now();
  mkdirSync(dirname(BENCH_LOG), { recursive: true });
  const code = await main(process.argv.slice(2), {
    now: Date.now,
    log: (line) => {
      console.log(line);
      appendFileSync(BENCH_LOG, `${line}\n`);
    },
    error: (line) => console.error(line),
    writeFile: (path, text) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, "utf8");
    },
    liveRunner: async () => (await import("./bench/LiveRunner")).liveRun,
    env: process.env,
    commit: await realCommit(),
    date: new Date(t0).toISOString().slice(0, 10),
    runTimeoutMs: RUN_TIMEOUT_MS,
    staleLimitMs: STALE_LIMIT_MS,
    watchMs: 10_000,
    lock: { acquire: () => acquireLock(BENCH_LOCK), release: () => releaseLock(BENCH_LOCK) },
  });
  process.exit(code);
}
