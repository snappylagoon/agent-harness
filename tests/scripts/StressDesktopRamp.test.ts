import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_MAX_CONCURRENT_STARTS, DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE, DEFAULT_MAX_MODEL_STREAMS, DEFAULT_MAX_RUNNING_SUBAGENTS } from "@agent-harness/agent";

import { desktopRampConfiguration, desktopRampRecord } from "../../scripts/stress/DesktopRamp";
import { loadBudgets } from "../../scripts/stress/Budgets";
import { digestHostLog } from "../../scripts/stress/HostLogTail";
import { emptyStats } from "../../scripts/stress/Persona";
import { buildPlan, describePlan, parseRampArgs, runRamp } from "../../scripts/stress/Ramp";
import { parseArgs, type StressResult } from "../../scripts/stress/Stress";

const budgets = loadBudgets();
const fixture = (n: number, over: Partial<StressResult> = {}): StressResult => ({
  ok: true, stale: null, resultPath: "fixture", args: parseArgs([]),
  personas: [{ id: "orch-1", name: "orch", final: "stopped", cycles: 1, stats: { ...emptyStats(), turnsCompleted: 1, childrenSeen: n, childrenDone: n, orchWallMs: 1200 } }],
  totals: emptyStats(), metrics: { ops: {}, errorsByCode: {}, hostRss: { samples: 0, lastMb: 0, maxMb: 0 }, hostLog: digestHostLog([JSON.stringify({ kind: "loop_lag", driftMs: 20 })]) },
  elapsedS: 30, hostPid: null, hostStopped: true, ui: null, ...over,
});

test("desktop mock plans only 6, 7 and 8 children with the normal mock profile", () => {
  const args = parseRampArgs(["--desktop-mock", "--seed", "42"]);
  const plan = buildPlan(args);
  expect(plan.flatMap((p) => p.steps.map((s) => [s.n, s.args.profile, s.args.children, s.args.personas, s.args.seed]))).toEqual([6, 7, 8].map((n) => [n, "stress-mock", n, "orch=1,answerer=1", "42"]));
  expect(describePlan(plan, args).join("\n")).toContain("children=7 seed=42 profile=stress-mock");
  expect(parseRampArgs([]).profile).toBe("stress-mock-wide");
});

test.each(["--soak", "--scenario=R1", "--profile=stress-mock-wide", "--hours=1", "--of-breaking-point=8"])("desktop mock refuses conflicting %s", (flag) => {
  expect(() => parseRampArgs(["--desktop-mock", flag])).toThrow("--desktop-mock fixes");
});

test("configuration captures defaults and refuses an inherited limit override", () => {
  const configuration = desktopRampConfiguration({});
  expect(configuration.profile).toBe("stress-mock");
  expect(configuration.limits).toEqual({
    modelStreams: DEFAULT_MAX_MODEL_STREAMS,
    runningSubagents: DEFAULT_MAX_RUNNING_SUBAGENTS,
    maxConcurrentStarts: DEFAULT_MAX_CONCURRENT_STARTS,
    maxLiveSubagentsPerTree: DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE,
  });
  expect(configuration.limitsSource).toBe("agent source defaults; stress profile and environment overrides absent");
  expect(configuration.profileOptions.plugins.some((plugin) => plugin.options?.limits !== undefined)).toBe(false);
  expect(() => desktopRampConfiguration({ AGENT_HARNESS_STRESS_LIMITS: "{}" })).toThrow("to be unset");
});

test.each([
  ["clean", fixture(6), "pass", "pass"],
  ["responsive failure with completed children", fixture(6, { metrics: { ...fixture(6).metrics, hostLog: digestHostLog([JSON.stringify({ kind: "loop_lag", driftMs: 2000 })]) } }), "pass", "fail"],
  ["unfinished children", fixture(7), "fail", "pass"],
  ["missing orch report", fixture(6, { personas: [] }), "fail", "pass"],
  ["no timing evidence", fixture(6, { metrics: { ...fixture(6).metrics, hostLog: digestHostLog([]) } }), "pass", "unmeasured"],
] as const)("record distinguishes %s", (_label, result, completion, responsiveness) => {
  const record = desktopRampRecord(_label === "unfinished children" ? 8 : 6, result, budgets);
  expect([record.completion, record.responsiveness]).toEqual([completion, responsiveness]);
  expect(record.timing.childStartupMs).toBeNull();
  expect(record.timing.desktopSwapRecoveryMs).toBeNull();
});

test.each([
  ["responsiveness failure", "fail", [6, 7, 8], 1],
  ["stale host", "stale", [6], 2],
  ["unclean shutdown", "dead", [6], 1],
  ["cancel after first step", "abort", [6], 130],
  ["wall limit after first step", "wall", [6], 1],
  ["all pass", "pass", [6, 7, 8], 0],
] as const)("fixture ramp: %s", async (_label, behavior, expected, code) => {
  const dir = mkdtempSync(join(import.meta.dir, "desktop-ramp-fixture-"));
  try {
    const args = parseRampArgs(["--desktop-mock", "--report-dir", dir]);
    const seen: number[] = [];
    const abort = new AbortController();
    let time = 0;
    const outcome = await runRamp(args, {
      budgets, log: () => undefined, commit: "fixture", rawDir: join(dir, "raw"), signal: abort.signal, now: () => time,
      run: async (o) => {
        seen.push(o.children);
        if (behavior === "abort") abort.abort();
        if (behavior === "wall") time = args.wallMinutes * 60_000;
        return fixture(o.children, behavior === "stale" ? { stale: "personas" } : behavior === "dead" ? { hostStopped: false } : behavior === "fail" ? { metrics: { ...fixture(6).metrics, hostLog: digestHostLog([JSON.stringify({ kind: "loop_lag", driftMs: 2000 })]) } } : {});
      },
    });
    expect(seen).toEqual([...expected]);
    expect(outcome.exitCode).toBe(code);
    const raw = JSON.parse(readFileSync(outcome.rawPath, "utf8"));
    expect(raw.configuration.profile).toBe("stress-mock");
    expect(raw.records.map((r: { n: number }) => r.n)).toEqual([...expected]);
    expect(raw.notRun).toEqual([6, 7, 8].filter((n) => !seen.includes(n)));
    expect(readFileSync(outcome.markdownPath, "utf8")).toContain("Completion | Responsiveness");
    expect(readFileSync(join(dir, "raw", "steps", "R13-N6-0.json"), "utf8")).toContain('"childrenDone": 6');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
