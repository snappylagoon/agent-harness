import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind } from "@agent-harness/core/HostLog";

import { type Budget, BudgetLevel, evaluateBudgets, firstFailure, loadBudgets, worstOutcome } from "../../scripts/stress/Budgets";
import { stats } from "../../scripts/stress/HostLogTail";
import type { HostLogDigest } from "../../scripts/stress/HostLogTail";
import type { StressResult } from "../../scripts/stress/Stress";
import { Level } from "../../scripts/stress/Ui";

const none = stats([]);
const digest = (over: Partial<HostLogDigest> = {}): HostLogDigest => ({
  lines: 0, byKind: {}, loopLag: none, loopLagInFlightMax: Number.NaN, loopStall: none, leaseWait: none, leaseWaitOutcomes: {}, leaseHeld: none,
  gitQueue: none, gitQueueMaxQueued: Number.NaN, gitQueueTimedOut: 0, slowTransaction: none, slowTransactionMaxStatements: Number.NaN, sqlBusy: none,
  sqlBusyRetriesSum: 0, sqlBusyRetriesMax: Number.NaN, sqlBusyOutcomes: {}, slowRequest: none, slowRequestStatus: {}, sqlMs: none, awaitMs: none, syncRunningMax: 0,
  memory: { samples: 0, rssMbLast: Number.NaN, rssMbMax: Number.NaN, heapUsedMbLast: Number.NaN, heapUsedMbMax: Number.NaN, heapSlopeMbPerHour: Number.NaN },
  ...over,
});
const opSummary = (p95: number, count = 10, errors = 0) => ({ ...stats(Array.from({ length: count }, () => p95)), errors });
const resultOf = (over: { hostLog?: HostLogDigest; ops?: StressResult["metrics"]["ops"]; unexpected?: number; stale?: string | null; hostRss?: StressResult["metrics"]["hostRss"]; ui?: StressResult["ui"]; elapsedS?: number } = {}): StressResult =>
  ({
    ok: true, stale: over.stale ?? null, resultPath: "", args: {} as StressResult["args"], personas: [], hostPid: null, hostStopped: true, elapsedS: over.elapsedS ?? 60, ui: over.ui ?? null,
    totals: { turnsCompleted: 0, turnsFailed: 0, turnsStale: 0, sent: 0, tolerated: 0, unexpected: over.unexpected ?? 0, refusals: 0, gaps: 0, orchWallMs: 0, childrenSeen: 0, childrenDone: 0 },
    metrics: { ops: over.ops ?? {}, errorsByCode: {}, hostRss: over.hostRss ?? { samples: 0, lastMb: 0, maxMb: 0 }, hostLog: over.hostLog },
  }) as StressResult;

const budgets = loadBudgets();
const level = (id: string): BudgetLevel => budgets.find((b) => b.id === id)!.level;
const limit = (id: string): number => budgets.find((b) => b.id === id)!.limit;
const ui = (hits: number): StressResult["ui"] => ({ skipped: false, ok: hits === 0, elapsedS: 1, pages: [], screenshots: [], failureScreenHits: hits });

/** One builder per budget id: a result whose measured value is `value`. */
const withValue: Record<string, (value: number) => StressResult> = {
  loop_lag_max_ms: (v) => resultOf({ hostLog: digest({ loopLag: stats([v]) }) }),
  loop_lag_p99_ms: (v) => resultOf({ hostLog: digest({ loopLag: stats([v]) }) }),
  loop_lag_lines_per_min: (v) => resultOf({ elapsedS: 60, hostLog: digest({ loopLag: stats(Array.from({ length: v }, () => 1)) }) }),
  lease_wait_timeouts: (v) => resultOf({ hostLog: digest({ leaseWaitOutcomes: { timeout: v } }) }),
  lease_wait_max_ms: (v) => resultOf({ hostLog: digest({ leaseWait: stats([v]) }) }),
  lease_held_max_ms: (v) => resultOf({ hostLog: digest({ leaseHeld: stats([v]) }) }),
  slow_transaction_p99_ms: (v) => resultOf({ hostLog: digest({ slowTransaction: stats([v]) }) }),
  slow_transaction_per_min: (v) => resultOf({ elapsedS: 60, hostLog: digest({ slowTransaction: stats(Array.from({ length: v }, () => 1)) }) }),
  sql_busy_gave_up: (v) => resultOf({ hostLog: digest({ sqlBusyOutcomes: { gave_up: v } }) }),
  sql_busy_retries_max: (v) => resultOf({ hostLog: digest({ sqlBusy: stats([1]), sqlBusyRetriesMax: v }) }),
  git_queue_timed_out: (v) => resultOf({ hostLog: digest({ gitQueueTimedOut: v }) }),
  git_queue_wait_p99_ms: (v) => resultOf({ hostLog: digest({ gitQueue: stats([v]) }) }),
  git_queue_queued_max: (v) => resultOf({ hostLog: digest({ gitQueue: stats([1]), gitQueueMaxQueued: v }) }),
  slow_request_p99_ms: (v) => resultOf({ hostLog: digest({ slowRequest: stats([v]) }) }),
  read_p95_ms: (v) => resultOf({ ops: { "sessions.list": opSummary(v) } }),
  crash: (v) => resultOf({ hostLog: digest({ byKind: { [HostLogKind.Crash]: v } }) }),
  host_rss_max_mb: (v) => resultOf({ hostRss: { samples: 3, lastMb: v, maxMb: v } }),
  unexpected_errors: (v) => resultOf({ unexpected: v }),
  error_rate_pct: (v) => resultOf({ ops: { x: opSummary(1, 1000, v * 10) } }),
  ui_failure_screens: (v) => resultOf({ ui: ui(v) }),
};
const soakValue = (v: number): StressResult => resultOf({ hostLog: digest({ memory: { ...digest().memory, heapSlopeMbPerHour: v } }) });

const verdictOf = (id: string, result: StressResult, soak = false) => evaluateBudgets(result, budgets, { soak }).find((v) => v.id === id);

describe("each budget gives Pass below and over its limit", () => {
  const ids = budgets.map((b) => b.id);
  test.each(ids)("%s", (id) => {
    const build = id === "heap_slope_mb_per_hour" ? soakValue : withValue[id]!;
    expect(build).toBeDefined();
    const lim = limit(id);
    const below = lim === 0 ? 0 : lim - 1;
    expect(verdictOf(id, build(below), true)?.outcome).toBe(Level.Pass);
    expect(verdictOf(id, build(lim + 1), true)?.outcome).toBe(level(id) === BudgetLevel.Fail ? Level.Fail : Level.Warn);
  });
});

describe("missing data", () => {
  test("a run without host log or ops has no verdicts except the persona count", () => {
    expect(evaluateBudgets(resultOf(), budgets).map((v) => v.id)).toEqual(["unexpected_errors"]);
  });
  test("the heap slope is skipped outside a soak", () => {
    expect(verdictOf("heap_slope_mb_per_hour", soakValue(500), false)).toBeUndefined();
  });
});

describe("stale and helpers", () => {
  test("a stale run adds a failing stale row", () => {
    const verdicts = evaluateBudgets(resultOf({ stale: "STALE: x" }), budgets);
    expect(verdicts.find((v) => v.id === "stale")?.outcome).toBe(Level.Fail);
    expect(firstFailure(verdicts)?.id).toBe("stale");
  });
  test("worstOutcome picks Fail over Warn over Pass", () => {
    const v = (outcome: Level) => ({ id: "a", level: BudgetLevel.Warn, value: 0, limit: 0, outcome });
    expect(worstOutcome([v(Level.Pass), v(Level.Warn)])).toBe(Level.Warn);
    expect(worstOutcome([v(Level.Warn), v(Level.Fail)])).toBe(Level.Fail);
    expect(worstOutcome([])).toBe(Level.Pass);
  });
});

describe("loadBudgets", () => {
  const load = (content: string): Budget[] => {
    const dir = mkdtempSync(join(tmpdir(), "stress-budgets-test-"));
    try {
      const path = join(dir, "b.json");
      writeFileSync(path, content);
      return loadBudgets(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  test.each([
    ["not an array", "{}", "JSON array"],
    ["bad level", '[{"id":"a","metric":"m","limit":1,"level":"block"}]', "level must be one of"],
    ["bad limit", '[{"id":"a","metric":"m","limit":"1","level":"warn"}]', "limit must be"],
    ["duplicate id", '[{"id":"a","metric":"m","limit":1,"level":"warn"},{"id":"a","metric":"m","limit":1,"level":"warn"}]', "duplicate id"],
  ])("%s throws a clear message", (_name, content, message) => {
    expect(() => load(content)).toThrow(message);
  });
});
