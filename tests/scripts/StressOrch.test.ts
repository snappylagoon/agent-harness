import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BudgetLevel, loadBudgets } from "../../scripts/stress/Budgets";
import { digestHostLog } from "../../scripts/stress/HostLogTail";
import { type OrchArgs, OrchRow, buildOrchPlan, describeOrchPlan, orchRecordOf, orchVerdicts, parseOrchArgs, runOrch } from "../../scripts/stress/Orch";
import { EXIT_BUDGET_FAIL, EXIT_PASS, EXIT_STALE } from "../../scripts/stress/Ramp";
import { orchTable } from "../../scripts/stress/Report";
import { parseArgs } from "../../scripts/stress/Stress";
import type { StressResult } from "../../scripts/stress/Stress";
import { Level } from "../../scripts/stress/Ui";

const quiet = (): void => undefined;
const budgets = loadBudgets();

const goodArgs: readonly [string, string[], Partial<OrchArgs>][] = [
  ["the defaults", [], { from: 1, to: 32, stepDurationS: 20, name: "orch", seed: "1", dryRun: false, profile: "stress-mock-wide" }],
  ["a range", ["--from", "3", "--to=9"], { from: 3, to: 9 }],
  ["a from above the default top", ["--from", "40"], { from: 40, to: 40 }],
  ["name, seed and duration", ["--name", "r0", "--seed", "7", "--step-duration", "45", "--report-dir", "d"], { name: "r0", seed: "7", stepDurationS: 45, reportDir: "d" }],
  ["the dry run", ["--dry-run"], { dryRun: true }],
];
test.each(goodArgs)("parseOrchArgs reads %s", (_label, argv, expected) => {
  expect(parseOrchArgs(argv)).toMatchObject(expected);
});

const badArgs: readonly [string, string[], string][] = [
  ["an unknown flag", ["--nope"], "unknown argument"],
  ["a missing value", ["--from"], "missing value"],
  ["a from of zero", ["--from", "0"], "--from"],
  ["a fractional to", ["--to", "2.5"], "--to"],
  ["a to over the ladder", ["--to", "999"], "--to"],
  ["a to below from", ["--from", "5", "--to", "3"], "must not be below"],
  ["a bad name", ["--name", "../x"], "--name"],
  ["a zero step duration", ["--step-duration", "0"], "--step-duration"],
];
test.each(badArgs)("parseOrchArgs rejects %s", (_label, argv, message) => {
  expect(() => parseOrchArgs(argv)).toThrow(message);
});

test("the dry run plan lists one step per N with the child count and the personas", () => {
  const args = parseOrchArgs(["--from", "2", "--to", "4", "--dry-run"]);
  const plan = buildOrchPlan(args);
  expect(plan.map((s) => s.n)).toEqual([2, 3, 4]);
  const text = describeOrchPlan(plan, args).join("\n");
  expect(text).toContain("3 step(s) N=2..4");
  expect(text).toContain("N=3: personas=orch=1,answerer=1 children=3");
});

const stats = (over: Record<string, number> = {}) => ({ turnsCompleted: 1, turnsFailed: 0, turnsStale: 0, sent: 1, tolerated: 0, unexpected: 0, refusals: 0, gaps: 0, orchWallMs: 1500, childrenSeen: 4, childrenDone: 4, ...over });
const line = (fields: Record<string, unknown>): string => JSON.stringify(fields);
const resultOf = (over: { stale?: string | null; hostStopped?: boolean; orch?: Record<string, number> | null; hostLog?: string[]; unexpected?: number } = {}): StressResult => {
  const orch = over.orch === null ? [] : [{ id: "orch-1", name: "orch", final: "stopped", cycles: 0, stats: stats(over.orch) }];
  return {
    ok: true,
    stale: over.stale ?? null,
    resultPath: "x",
    args: parseArgs([]),
    personas: orch,
    totals: stats({ turnsStale: over.orch?.["turnsStale"] ?? 0, unexpected: over.unexpected ?? 0 }),
    metrics: { ops: {}, errorsByCode: {}, hostRss: { samples: 1, lastMb: 400, maxMb: 410 }, hostLog: digestHostLog(over.hostLog ?? [line({ kind: "loop_lag", driftMs: 40 })]) },
    elapsedS: 20,
    hostPid: 1,
    hostStopped: over.hostStopped ?? true,
    ui: null,
  } as unknown as StressResult;
};

const verdictTable: readonly [string, Parameters<typeof resultOf>[0], string | null][] = [
  ["a clean step", {}, null],
  ["a child that did not succeed", { orch: { childrenDone: 3 } }, OrchRow.ChildrenUnfinished],
  ["a lead turn that failed", { orch: { turnsFailed: 1 } }, OrchRow.TurnFailed],
  ["no orch persona report", { orch: null }, OrchRow.TurnFailed],
  ["a turn that did not end", { orch: { turnsStale: 1 } }, OrchRow.StaleTurns],
  ["a host that did not stop cleanly", { hostStopped: false }, OrchRow.HostStopped],
  ["an unexpected error", { unexpected: 1 }, "unexpected_errors"],
  ["a crash line", { hostLog: [line({ kind: "crash" })] }, "crash"],
  ["a stale run", { stale: "personas" }, "stale"],
  ["a loop lag over the max budget", { hostLog: [line({ kind: "loop_lag", driftMs: 1500 })] }, "loop_lag_max_ms"],
];
test.each(verdictTable)("orchVerdicts: %s", (_label, over, violated) => {
  const verdicts = orchVerdicts(resultOf(over), budgets, 4);
  const failing = verdicts.filter((v) => v.outcome === Level.Fail).map((v) => v.id);
  if (violated === null) expect(failing).toEqual([]);
  else expect(failing).toContain(violated);
});

const promoted: readonly [string, string, string][] = [
  ["loop_lag p99", "loop_lag_p99_ms", line({ kind: "loop_lag", driftMs: 900 })],
  ["lease_wait max", "lease_wait_max_ms", line({ kind: "lease_wait", waitedMs: 25_000, outcome: "acquired" })],
];
test.each(promoted)("orchVerdicts promotes the %s warning to a failure", (_label, id, hostLine) => {
  const generic = budgets.find((b) => b.id === id)!;
  expect(generic.level).toBe(BudgetLevel.Warn);
  const limitless = budgets.map((b) => (b.id === id ? { ...b, limit: 10 } : b));
  const verdicts = orchVerdicts(resultOf({ hostLog: [hostLine] }), limitless, 4);
  expect(verdicts.find((v) => v.id === id)).toMatchObject({ level: BudgetLevel.Fail, outcome: Level.Fail });
});

test("a warning that is not promoted stays a warning", () => {
  const tight = budgets.map((b) => (b.id === "host_rss_max_mb" ? { ...b, limit: 1 } : b));
  const verdicts = orchVerdicts(resultOf(), tight, 4);
  expect(verdicts.find((v) => v.id === "host_rss_max_mb")?.outcome).toBe(Level.Warn);
  expect(verdicts.some((v) => v.outcome === Level.Fail)).toBe(false);
});

test("the step record holds the wall time, the loop lag, the lease wait, the git queue and the RSS", () => {
  const result = resultOf({ hostLog: [line({ kind: "loop_lag", driftMs: 30 }), line({ kind: "loop_lag", driftMs: 90 })] });
  const record = orchRecordOf(4, result, orchVerdicts(result, budgets, 4));
  expect(record).toMatchObject({ n: 4, pass: true, firstViolated: null, wallMs: 1500, childrenSeen: 4, childrenDone: 4, rssMaxMb: 410 });
  expect(record.loopLag.max).toBe(90);
  expect(record.loopLag.p50).toBeGreaterThan(0);
  expect(Number.isNaN(record.leaseWait.p99)).toBe(true);
  expect(orchTable([record]).join("\n")).toContain("| 4 | PASS | - | 1500 | 4/4 |");
});

const runWith = async (failFrom: number, extra: Partial<OrchArgs> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "stress-orch-test-"));
  const args = { ...parseOrchArgs(["--from", "1", "--to", "6", "--name", "t", "--report-dir", dir]), ...extra };
  const seen: number[] = [];
  const outcome = await runOrch(args, {
    run: async (options) => {
      seen.push(options.children);
      return resultOf(options.children >= failFrom ? { orch: { childrenDone: options.children - 1 } } : { orch: { childrenSeen: options.children, childrenDone: options.children } });
    },
    log: quiet,
    budgets,
    commit: "abc",
    worktree: "w",
    rawDir: join(dir, "raw"),
  });
  return { dir, seen, outcome };
};

test("the ramp stops at the first failing step and writes the report and orch-summary.json", async () => {
  const { dir, seen, outcome } = await runWith(4);
  expect(seen).toEqual([1, 2, 3, 4]);
  expect(outcome.exitCode).toBe(EXIT_BUDGET_FAIL);
  expect(outcome.search).toMatchObject({ largestPassing: 3, firstFailing: 4 });
  expect(readdirSync(dir).some((f) => f.endsWith("-stress-t.md"))).toBe(true);
  const markdown = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("-stress-t.md"))!), "utf8");
  expect(markdown.startsWith("Status:")).toBe(true);
  expect(markdown).toContain("## Orchestrator ramp");
  const summary = JSON.parse(readFileSync(join(dir, "raw", "orch-summary.json"), "utf8"));
  expect(summary).toMatchObject({ largestPassing: 3, firstFailing: 4, firstViolated: OrchRow.ChildrenUnfinished });
  expect(summary.steps.map((s: { n: number; pass: boolean }) => [s.n, s.pass])).toEqual([[1, true], [2, true], [3, true], [4, false]]);
  expect(existsSync(join(dir, "raw", "steps", "R13-N4-3.json"))).toBe(true);
  rmSync(dir, { recursive: true, force: true });
});

test("a ramp that passes every step exits 0", async () => {
  const { dir, seen, outcome } = await runWith(99);
  expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
  expect(outcome.exitCode).toBe(EXIT_PASS);
  rmSync(dir, { recursive: true, force: true });
});

test("a stale step exits 2 and ends the ramp", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stress-orch-test-"));
  const args = parseOrchArgs(["--from", "1", "--to", "5", "--name", "t", "--report-dir", dir]);
  const seen: number[] = [];
  const outcome = await runOrch(args, { run: async (o) => (seen.push(o.children), resultOf(o.children === 2 ? { stale: "personas", hostStopped: false } : {})), log: quiet, budgets, commit: "abc", worktree: "w", rawDir: join(dir, "raw") });
  expect(seen).toEqual([1, 2]);
  expect(outcome.exitCode).toBe(EXIT_STALE);
  rmSync(dir, { recursive: true, force: true });
});
