/**
 * The pure parts of the bench (docs/GOLDEN.md, "Benchmark"): arguments, arms, the run plan, the shell dialect classifier, the Wilson
 * interval, aggregation, the report and the budget check. No model, no disk, no clock: tests/golden/bench/Bench.test.ts tables them.
 */

export type ArmId = "A0" | "A1";

/** The tool list of each arm. */
export const ARMS: Readonly<Record<ArmId, { readonly tools: readonly string[]; readonly note: string }>> = {
  A0: { tools: ["bash", "list_files", "read_file", "write_file", "edit_file"], note: "the shipped desktop tools (config/plugins.desktop.yaml)" },
  A1: { tools: ["bash"], note: "bash only" },
};

export const DEFAULT_TRIALS = 5;
/** Under the 2 minute STALE limit of scripts/Golden.ts, so a hung run ends as a timeout before the watcher fires. */
export const RUN_TIMEOUT_MS = 100_000;

export type BenchArgs = {
  arms: ArmId[];
  trials: number;
  /** Model addresses; empty = the default of the caller (AGH_E2E_MODEL or Haiku). */
  models: string[];
  /** Task ids; empty = all. */
  tasks: string[];
  maxUsd: number | undefined;
  report: string | undefined;
  fake: boolean;
};

export type ParsedBench = { ok: true; args: BenchArgs } | { ok: false; error: string };

const list = (text: string): string[] => text.split(",").map((part) => part.trim()).filter((part) => part !== "");

export function parseArgs(argv: readonly string[]): ParsedBench {
  const args: BenchArgs = { arms: ["A0", "A1"], trials: DEFAULT_TRIALS, models: [], tasks: [], maxUsd: undefined, report: undefined, fake: false };
  for (const raw of argv) {
    const eq = raw.indexOf("=");
    const name = eq < 0 ? raw : raw.slice(0, eq);
    const value = eq < 0 ? undefined : raw.slice(eq + 1);
    if (name === "--fake" && value === undefined) args.fake = true;
    else if (name === "--arms" && value !== undefined) {
      const ids = list(value);
      if (ids.length === 0) return { ok: false, error: "--arms needs at least one arm" };
      for (const id of ids) {
        if (!(id in ARMS)) return { ok: false, error: `unknown arm "${id}" (known: ${Object.keys(ARMS).join(", ")})` };
      }
      args.arms = [...new Set(ids)] as ArmId[];
    } else if (name === "--n" && value !== undefined) {
      if (!/^[1-9]\d*$/.test(value)) return { ok: false, error: `--n needs a positive integer, got "${value}"` };
      args.trials = parseInt(value, 10);
    } else if (name === "--models" && value !== undefined) {
      args.models = list(value);
      if (args.models.length === 0) return { ok: false, error: "--models needs at least one model address" };
    } else if (name === "--tasks" && value !== undefined) {
      args.tasks = list(value);
      if (args.tasks.length === 0) return { ok: false, error: "--tasks needs at least one task id" };
    } else if (name === "--max-usd" && value !== undefined) {
      const n = Number(value);
      if (value === "" || !Number.isFinite(n) || n <= 0) return { ok: false, error: `--max-usd needs a positive number, got "${value}"` };
      args.maxUsd = n;
    } else if (name === "--report" && value) args.report = value;
    else return { ok: false, error: `bad argument: ${raw}` };
  }
  return { ok: true, args };
}

export type RunSpec = { arm: ArmId; model: string; task: string; trial: number };

/** Trial by trial, so a drift in the provider hits every arm alike: trial > task > model > arm. */
export function planRuns(arms: readonly ArmId[], models: readonly string[], tasks: readonly string[], trials: number): RunSpec[] {
  const plan: RunSpec[] = [];
  for (let trial = 1; trial <= trials; trial++) for (const task of tasks) for (const model of models) for (const arm of arms) plan.push({ arm, model, task, trial });
  return plan;
}

export type RunResult = RunSpec & {
  success: boolean;
  reason: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  turns: number;
  /** Calls per tool name. */
  calls: Record<string, number>;
  dialectErrors: number;
  timedOut: boolean;
  approvalsAsked: number;
  approvalsDenied: number;
  wallMs: number;
};

// ---------------------------------------------------------------------------------------------
// Shell dialect classifier
// ---------------------------------------------------------------------------------------------

export const DIALECT_KINDS: readonly { kind: string; pattern: RegExp }[] = [
  { kind: "ps_parse", pattern: /ParserError|Unexpected token|Missing (closing|expression|statement)|string is missing the terminator|Missing argument in parameter list/i },
  { kind: "not_recognized", pattern: /is not recognized as (the name of )?(a|an) (cmdlet|internal or external command)|The term '[^']*' is not recognized/i },
  { kind: "encoding", pattern: /byte order mark|\bBOM\b|\\ufeff|\\u00ef\\u00bb\\u00bf|ï»¿|invalid (utf-?8|start byte)|cannot be (decoded|converted)/i },
];

/** The dialect kind of one bash tool output (the first matching row), `null` when it shows none. */
export function dialectKind(output: string): string | null {
  return DIALECT_KINDS.find((row) => row.pattern.test(output))?.kind ?? null;
}

// ---------------------------------------------------------------------------------------------
// Statistics, aggregation
// ---------------------------------------------------------------------------------------------

export type Interval = { rate: number | null; low: number; high: number };

/** The Wilson 95% interval of `k` successes in `n` trials; `n = 0` is the whole range with no rate. */
export function wilson(k: number, n: number): Interval {
  if (n <= 0) return { rate: null, low: 0, high: 1 };
  const z = 1.96;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { rate: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export type Aggregate = {
  arm: ArmId;
  model: string;
  runs: number;
  successes: number;
  interval: Interval;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  turns: number;
  calls: Record<string, number>;
  dialectErrors: number;
  timeouts: number;
  approvalsAsked: number;
  approvalsDenied: number;
  wallMs: number;
};

/** One row per arm and model, in order of first sight. */
export function aggregate(results: readonly RunResult[]): Aggregate[] {
  const rows = new Map<string, Aggregate>();
  for (const r of results) {
    const key = `${r.arm}\u0000${r.model}`;
    const row =
      rows.get(key) ??
      ({ arm: r.arm, model: r.model, runs: 0, successes: 0, interval: wilson(0, 0), inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, turns: 0, calls: {}, dialectErrors: 0, timeouts: 0, approvalsAsked: 0, approvalsDenied: 0, wallMs: 0 } satisfies Aggregate);
    row.runs++;
    if (r.success) row.successes++;
    row.inputTokens += r.inputTokens;
    row.cachedTokens += r.cachedTokens;
    row.outputTokens += r.outputTokens;
    row.costUsd += r.costUsd;
    row.turns += r.turns;
    for (const [tool, count] of Object.entries(r.calls)) row.calls[tool] = (row.calls[tool] ?? 0) + count;
    row.dialectErrors += r.dialectErrors;
    if (r.timedOut) row.timeouts++;
    row.approvalsAsked += r.approvalsAsked;
    row.approvalsDenied += r.approvalsDenied;
    row.wallMs += r.wallMs;
    row.interval = wilson(row.successes, row.runs);
    rows.set(key, row);
  }
  return [...rows.values()];
}

/** Successes and runs per task and arm (the per-task table). */
export function perTask(results: readonly RunResult[]): Map<string, Map<ArmId, { k: number; n: number }>> {
  const table = new Map<string, Map<ArmId, { k: number; n: number }>>();
  for (const r of results) {
    const byArm = table.get(r.task) ?? new Map<ArmId, { k: number; n: number }>();
    const cell = byArm.get(r.arm) ?? { k: 0, n: 0 };
    cell.n++;
    if (r.success) cell.k++;
    byArm.set(r.arm, cell);
    table.set(r.task, byArm);
  }
  return table;
}

// ---------------------------------------------------------------------------------------------
// Budget, stale, progress, report
// ---------------------------------------------------------------------------------------------

/** True when the next run must not start: the money spent reached the cap. */
export function overBudget(spentUsd: number, maxUsd: number | undefined): boolean {
  return maxUsd !== undefined && spentUsd >= maxUsd;
}

const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;
export const formatInterval = (i: Interval): string => (i.rate === null ? "n/a" : `${pct(i.rate)} [${pct(i.low)}-${pct(i.high)}]`);
const usd = (x: number): string => `$${x.toFixed(4)}`;

/** `[t+123s] 7/80 A1 t04 trial 2 PASS 14.2s $0.003` */
export function progressLine(elapsedSec: number, done: number, total: number, r: RunResult): string {
  const verdict = r.timedOut ? "TIMEOUT" : r.success ? "PASS" : "FAIL";
  return `[t+${Math.round(elapsedSec)}s] ${done}/${total} ${r.arm} ${r.task.split("_")[0]} trial ${r.trial} ${verdict} ${(r.wallMs / 1000).toFixed(1)}s $${r.costUsd.toFixed(3)}`;
}

export type ReportInfo = { date: string; commit: string; models: readonly string[]; trials: number; fake: boolean; partial: boolean; spentUsd: number };

export function buildReport(info: ReportInfo, results: readonly RunResult[], tasks: readonly string[]): string {
  const rows = aggregate(results);
  const tools = [...new Set(rows.flatMap((row) => Object.keys(row.calls)))].sort();
  const out: string[] = [
    "# FreeHand bench",
    "",
    `Status: ${info.partial ? "partial run (stopped at the budget cap)" : "complete run"}. Date ${info.date}. Commit ${info.commit}. Models ${info.models.join(", ")}. N ${info.trials} per task and arm. fake: ${info.fake}. Spent ${usd(info.spentUsd)}.`,
    "",
    "## By arm and model",
    "",
    `| Arm | Model | Runs | Success (Wilson 95%) | Input tok | Cached tok | Output tok | Cost | Turns | ${["Calls", ...tools].join(" | ")} | Dialect errors | Timeouts | Approvals asked | Approvals denied |`,
    `|${Array(14 + tools.length).fill("---").join("|")}|`,
  ];
  for (const r of rows) {
    const total = Object.values(r.calls).reduce((a, b) => a + b, 0);
    out.push(
      `| ${r.arm} | ${r.model} | ${r.runs} | ${formatInterval(r.interval)} | ${r.inputTokens} | ${r.cachedTokens} | ${r.outputTokens} | ${usd(r.costUsd)} | ${r.turns} | ${[total, ...tools.map((t) => r.calls[t] ?? 0)].join(" | ")} | ${r.dialectErrors} | ${r.timeouts} | ${r.approvalsAsked} | ${r.approvalsDenied} |`,
    );
  }
  const arms = [...new Set(results.map((r) => r.arm))];
  const table = perTask(results);
  out.push("", "## By task (successes / runs)", "", `| Task | ${arms.join(" | ")} |`, `|${Array(arms.length + 1).fill("---").join("|")}|`);
  for (const task of tasks) {
    const cells = arms.map((arm) => {
      const c = table.get(task)?.get(arm);
      return c === undefined ? "-" : `${c.k}/${c.n}`;
    });
    out.push(`| ${task} | ${cells.join(" | ")} |`);
  }
  out.push("");
  return out.join("\n");
}
