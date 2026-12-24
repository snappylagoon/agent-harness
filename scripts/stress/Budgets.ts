// Budgets of the stress runner (docs/STRESS.md; design 4.2). The rows live in budgets.json; this file loads, validates and evaluates them.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HostLogKind } from "@agent-harness/core/HostLog";

import type { StressResult } from "./Stress";
import { Level } from "./Ui";

export const BudgetLevel = { Warn: "warn", Fail: "fail" } as const;
export type BudgetLevel = (typeof BudgetLevel)[keyof typeof BudgetLevel];

export type Budget = { readonly id: string; readonly metric: string; readonly limit: number; readonly level: BudgetLevel };
export type BudgetVerdict = { readonly id: string; readonly level: BudgetLevel; readonly value: number; readonly limit: number; readonly outcome: Level };

export const DEFAULT_BUDGETS_PATH = join(import.meta.dir, "budgets.json");
/** The verdict id of a stale run. It has no row in budgets.json. */
export const STALE_BUDGET_ID = "stale";

/** Outcome words the host writes into its log lines (no shared constant exists yet; this file is their one home in scripts/). */
const LEASE_TIMEOUT_OUTCOMES = ["timeout", "settle_timeout"] as const;
const SQL_BUSY_LOST_OUTCOMES = ["gave_up", "abandoned"] as const;
/** The driver ops that are reads (the names the Driver records). */
const READ_OPS = ["sessions.list", "sessions.get", "projects.workspaces.status"] as const;

export function loadBudgets(path: string = DEFAULT_BUDGETS_PATH): Budget[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`budgets file ${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`budgets file ${path} must be a JSON array of rows`);
  const levels: readonly string[] = Object.values(BudgetLevel);
  const seen = new Set<string>();
  return parsed.map((row: unknown, index: number): Budget => {
    const r = row as Record<string, unknown> | null;
    const where = `budgets file ${path}, row ${index}`;
    if (r === null || typeof r !== "object") throw new Error(`${where}: not an object`);
    if (typeof r.id !== "string" || r.id === "") throw new Error(`${where}: id must be a non-empty string`);
    if (seen.has(r.id)) throw new Error(`${where}: duplicate id ${r.id}`);
    seen.add(r.id);
    if (typeof r.metric !== "string") throw new Error(`${where} (${r.id}): metric must be a string`);
    if (typeof r.limit !== "number" || !Number.isFinite(r.limit)) throw new Error(`${where} (${r.id}): limit must be a finite number`);
    if (typeof r.level !== "string" || !levels.includes(r.level)) throw new Error(`${where} (${r.id}): level must be one of ${levels.join(", ")}`);
    return { id: r.id, metric: r.metric, limit: r.limit, level: r.level as BudgetLevel };
  });
}

export type EvaluateOptions = { readonly soak?: boolean };

const sumOutcomes = (outcomes: Readonly<Record<string, number>>, names: readonly string[]): number => names.reduce((sum, name) => sum + (outcomes[name] ?? 0), 0);
const finite = (value: number): number | undefined => (Number.isFinite(value) ? value : undefined);

/** The measured value of every budget id, or undefined when the run has no data for it. */
function valuesOf(result: StressResult, opts: EvaluateOptions): Record<string, number | undefined> {
  const { hostLog: log, ops, hostRss } = result.metrics;
  const minutes = result.elapsedS / 60;
  const perMin = (count: number): number | undefined => (minutes > 0 ? count / minutes : undefined);
  const withData = (count: number | undefined, value: number): number | undefined => (count !== undefined && count > 0 ? finite(value) : undefined);
  const readP95 = READ_OPS.map((op) => ops[op]).filter((s) => s !== undefined && s.count > 0).map((s) => s!.p95);
  const opTotal = Object.values(ops).reduce((sum, s) => sum + s.count, 0);
  const opErrors = Object.values(ops).reduce((sum, s) => sum + s.errors, 0);
  const ui = result.ui !== null && !result.ui.skipped ? result.ui : null;
  return {
    loop_lag_max_ms: withData(log?.loopLag.count, log?.loopLag.max ?? Number.NaN),
    loop_lag_p99_ms: withData(log?.loopLag.count, log?.loopLag.p99 ?? Number.NaN),
    loop_lag_lines_per_min: log === undefined ? undefined : perMin(log.loopLag.count),
    lease_wait_timeouts: log === undefined ? undefined : sumOutcomes(log.leaseWaitOutcomes, LEASE_TIMEOUT_OUTCOMES),
    lease_wait_max_ms: withData(log?.leaseWait.count, log?.leaseWait.max ?? Number.NaN),
    lease_held_max_ms: withData(log?.leaseHeld.count, log?.leaseHeld.max ?? Number.NaN),
    slow_transaction_p99_ms: withData(log?.slowTransaction.count, log?.slowTransaction.p99 ?? Number.NaN),
    slow_transaction_per_min: log === undefined ? undefined : perMin(log.slowTransaction.count),
    sql_busy_gave_up: log === undefined ? undefined : sumOutcomes(log.sqlBusyOutcomes, SQL_BUSY_LOST_OUTCOMES),
    sql_busy_retries_max: withData(log?.sqlBusy.count, log?.sqlBusyRetriesMax ?? Number.NaN),
    git_queue_timed_out: log?.gitQueueTimedOut,
    git_queue_wait_p99_ms: withData(log?.gitQueue.count, log?.gitQueue.p99 ?? Number.NaN),
    git_queue_queued_max: withData(log?.gitQueue.count, log?.gitQueueMaxQueued ?? Number.NaN),
    slow_request_p99_ms: withData(log?.slowRequest.count, log?.slowRequest.p99 ?? Number.NaN),
    read_p95_ms: readP95.length === 0 ? undefined : Math.max(...readP95),
    crash: log === undefined ? undefined : (log.byKind[HostLogKind.Crash] ?? 0),
    host_rss_max_mb: hostRssMaxMb(hostRss, log?.memory),
    heap_slope_mb_per_hour: opts.soak === true ? finite(log?.memory.heapSlopeMbPerHour ?? Number.NaN) : undefined,
    unexpected_errors: result.totals.unexpected,
    error_rate_pct: opTotal > 0 ? (opErrors / opTotal) * 100 : undefined,
    ui_failure_screens: ui === null ? undefined : ui.failureScreenHits,
  };
}

/** The largest RSS of the host. The pid the collector samples can be a launcher stub (about 9 MB on Windows), so the RSS the host logs about itself on its `memory` lines counts too. */
function hostRssMaxMb(sampled: { readonly samples: number; readonly maxMb: number }, logged: { readonly samples: number; readonly rssMbMax: number } | undefined): number | undefined {
  const values = [sampled.samples > 0 ? sampled.maxMb : Number.NaN, logged !== undefined && logged.samples > 0 ? logged.rssMbMax : Number.NaN].filter((v) => Number.isFinite(v));
  return values.length === 0 ? undefined : Math.max(...values);
}

/** One verdict per budget that has data. A budget without data is skipped. A stale run adds a failing `stale` row. */
export function evaluateBudgets(result: StressResult, budgets: readonly Budget[], opts: EvaluateOptions = {}): BudgetVerdict[] {
  const values = valuesOf(result, opts);
  const verdicts: BudgetVerdict[] = [];
  for (const budget of budgets) {
    const value = values[budget.id];
    if (value === undefined) continue;
    const over = value > budget.limit;
    verdicts.push({ id: budget.id, level: budget.level, value, limit: budget.limit, outcome: !over ? Level.Pass : budget.level === BudgetLevel.Fail ? Level.Fail : Level.Warn });
  }
  if (result.stale !== null) verdicts.push({ id: STALE_BUDGET_ID, level: BudgetLevel.Fail, value: 1, limit: 0, outcome: Level.Fail });
  return verdicts;
}

export const firstFailure = (verdicts: readonly BudgetVerdict[]): BudgetVerdict | null => verdicts.find((v) => v.outcome === Level.Fail) ?? null;

export const worstOutcome = (verdicts: readonly BudgetVerdict[]): Level => (verdicts.some((v) => v.outcome === Level.Fail) ? Level.Fail : verdicts.some((v) => v.outcome === Level.Warn) ? Level.Warn : Level.Pass);
