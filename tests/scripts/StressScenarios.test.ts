import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { evaluateBudgets, loadBudgets } from "../../scripts/stress/Budgets";
import { digestHostLog } from "../../scripts/stress/HostLogTail";
import { EXIT_BUDGET_FAIL, EXIT_PASS, EXIT_STALE, RampMode, buildPlan, describePlan, parseRampArgs, runRamp } from "../../scripts/stress/Ramp";
import { DEFAULT_RAMP_SCENARIOS, RAMP_SCENARIOS, SCENARIOS, ScenarioId, argsFor, findScenario, stepFor } from "../../scripts/stress/Scenarios";
import { parseArgs } from "../../scripts/stress/Stress";
import type { StressResult } from "../../scripts/stress/Stress";

const base = parseArgs([]);
const quiet = (): void => undefined;

test("every scenario has a ladder, or is unavailable with a reason", () => {
  expect(Object.keys(SCENARIOS).sort()).toEqual(Object.values(ScenarioId).sort());
  for (const scenario of Object.values(SCENARIOS)) {
    expect(scenario.ladder.length).toBeGreaterThan(0);
    if (scenario.available) expect(scenario.reason).toBeUndefined();
    else expect((scenario.reason ?? "").length).toBeGreaterThan(0);
  }
});

test("R9 is listed as unavailable, not faked", () => {
  expect(SCENARIOS[ScenarioId.R9].available).toBe(false);
});

const mapping: readonly [string, ScenarioId, number, Record<string, unknown>][] = [
  ["R1 N=64", ScenarioId.R1, 64, { sessions: 64, personas: undefined }],
  ["R2 M=4", ScenarioId.R2, 4, { sessions: 0, personas: "fanout=4" }],
  ["R3 S=16", ScenarioId.R3, 16, { sessions: 0, personas: "spammer=16" }],
  ["R4 N=8", ScenarioId.R4, 8, { sessions: 8, personas: "spammer=1,churner=1" }],
  ["R7 10000 messages", ScenarioId.R7, 10000, { personas: "reader=4", transcriptMessages: 10000, transcriptSessions: 4 }],
  ["R10 20000 files", ScenarioId.R10, 20000, { personas: "gitter=4", repoFiles: 20000 }],
  ["R11 at 16", ScenarioId.R11, 16, { sessions: 8 }],
  ["R12 K=4", ScenarioId.R12, 4, { sessions: 16, ui: 4 }],
  ["R13 N=12", ScenarioId.R13, 12, { sessions: 0, personas: "orch=1,answerer=1", children: 12 }],
];
test.each(mapping)("argsFor maps %s to the run arguments", (_label, id, n, expected) => {
  expect(argsFor(id, n, base)).toMatchObject(expected);
});

test("a value between two rungs is allowed only where the scenario bisects", () => {
  expect(stepFor(SCENARIOS[ScenarioId.R1], 96).n).toBe(96);
  expect(() => stepFor(SCENARIOS[ScenarioId.R7], 3000)).toThrow("no step 3000");
});

test("a scenario is found by its short name or its id", () => {
  expect(findScenario("r12")?.id).toBe(ScenarioId.R12);
  expect(findScenario("r5_poll_storm")?.short).toBe("R5");
  expect(findScenario("R99")).toBeUndefined();
});

test("R13 is found by name but is not part of the default ramp or of all", () => {
  expect(findScenario("R13")?.id).toBe(ScenarioId.R13);
  expect(SCENARIOS[ScenarioId.R13]).toMatchObject({ short: "R13", bisect: false, available: true });
  expect(DEFAULT_RAMP_SCENARIOS).not.toContain(ScenarioId.R13);
  expect(RAMP_SCENARIOS).not.toContain(ScenarioId.R13);
  expect(SCENARIOS[ScenarioId.R13].ladder.slice(0, 3).map((s) => s.n)).toEqual([1, 2, 3]);
});

test("the arguments of a ramp have defaults", () => {
  const args = parseRampArgs([]);
  expect(args).toMatchObject({ mode: RampMode.Ramp, stepDurationS: 30, wallMinutes: 90, name: "ramp", dryRun: false, seed: "1" });
  expect(args.scenarios).toEqual([...DEFAULT_RAMP_SCENARIOS]);
});

const goodArgs: readonly [string, string[], Record<string, unknown>][] = [
  ["one scenario", ["--scenario", "R1"], { scenarios: [ScenarioId.R1] }],
  ["a list", ["--scenario=R3,r7"], { scenarios: [ScenarioId.R3, ScenarioId.R7] }],
  ["step duration and wall limit", ["--step-duration", "5", "--wall-minutes", "2.5"], { stepDurationS: 5, wallMinutes: 2.5 }],
  ["the dry run", ["--dry-run"], { dryRun: true }],
  ["the soak", ["--soak", "--hours", "2", "--of-breaking-point", "20"], { mode: RampMode.Soak, hours: 2, ofBreakingPoint: 20, scenarios: [ScenarioId.R11] }],
];
test.each(goodArgs)("parseRampArgs reads %s", (_label, argv, expected) => {
  expect(parseRampArgs(argv)).toMatchObject(expected);
});

const badArgs: readonly [string, string[], string][] = [
  ["an unknown flag", ["--nope"], "unknown argument"],
  ["a missing value", ["--scenario"], "missing value"],
  ["an unknown scenario", ["--scenario", "R99"], "unknown scenario"],
  ["R11 in a ramp", ["--scenario", "R11"], "stress:soak"],
  ["R13 in a ramp", ["--scenario", "R13"], "stress:orch"],
  ["a zero step duration", ["--step-duration", "0"], "at least 1"],
  ["a bad name", ["--name", "../x"], "--name"],
  ["hours in a ramp", ["--hours", "2"], "stress:soak"],
  ["a scenario in a soak", ["--soak", "--scenario", "R1"], "does not apply"],
];
test.each(badArgs)("parseRampArgs rejects %s", (_label, argv, message) => {
  expect(() => parseRampArgs(argv)).toThrow(message);
});

test("the dry run plan lists the steps of every scenario and the reason of an unavailable one", () => {
  const args = parseRampArgs(["--dry-run", "--scenario", "R1,R9,R7"]);
  const text = describePlan(buildPlan(args), args).join("\n");
  expect(text).toContain("N=128: typists=128");
  expect(text).toContain("10000 messages:");
  expect(text).toContain("R9 Faults (r9_faults) NOT RUN: not built");
  expect(buildPlan(args).find((p) => p.id === ScenarioId.R9)?.steps).toEqual([]);
});

test("the default budgets file loads", () => {
  expect(loadBudgets().length).toBeGreaterThan(0);
});

const fakeResult = (over: Partial<StressResult>): StressResult =>
  ({
    ok: true,
    stale: null,
    resultPath: "x",
    args: base,
    personas: [],
    totals: { turnsCompleted: 1, turnsFailed: 0, turnsStale: 0, sent: 1, tolerated: 0, unexpected: 0, refusals: 0, gaps: 0 },
    metrics: { ops: {}, errorsByCode: {}, hostRss: { samples: 0, lastMb: 0, maxMb: 0 } },
    elapsedS: 1,
    hostPid: 1,
    hostStopped: true,
    ui: null,
    ...over,
  }) as unknown as StressResult;

const rampWith = async (results: (n: number) => Partial<StressResult>): Promise<{ exitCode: number; dir: string; staleSteps: readonly string[] }> => {
  const dir = mkdtempSync(join(tmpdir(), "stress-ramp-test-"));
  const args = parseRampArgs(["--scenario", "R7", "--name", "t", "--report-dir", dir]);
  const outcome = await runRamp(args, {
    run: async (options) => fakeResult(results(options.transcriptMessages)),
    log: quiet,
    budgets: loadBudgets(),
    commit: "abc",
    worktree: "w",
    rawDir: join(dir, "raw"),
  });
  return { exitCode: outcome.exitCode, dir, staleSteps: outcome.staleSteps };
};

test("a ramp that passes every step exits 0 and writes the report", async () => {
  const { exitCode, dir } = await rampWith(() => ({}));
  expect(exitCode).toBe(EXIT_PASS);
  expect(readdirSync(dir).some((f) => f.endsWith("-stress-t.md"))).toBe(true);
  expect(existsSync(join(dir, "raw", "report.json"))).toBe(true);
  rmSync(dir, { recursive: true, force: true });
});

test("a ramp keeps the full result and the host log evidence of each step", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stress-ramp-test-"));
  const args = parseRampArgs(["--scenario", "R7", "--name", "t", "--report-dir", dir]);
  const line = JSON.stringify({ kind: "loop_lag", driftMs: 1200 });
  await runRamp(args, { run: async () => ({ ...fakeResult({}), hostLogEvidence: [line] }), log: quiet, budgets: loadBudgets(), commit: "abc", worktree: "w", rawDir: join(dir, "raw") });
  const files = readdirSync(join(dir, "raw", "steps"));
  expect(files.filter((f) => f.endsWith(".host.jsonl")).length).toBe(files.filter((f) => !f.endsWith(".host.jsonl")).length);
  const result = JSON.parse(readFileSync(join(dir, "raw", "steps", "R7-N1000-0.json"), "utf8"));
  expect(result.hostLogEvidence).toBeUndefined();
  expect(readFileSync(join(dir, "raw", "steps", "R7-N1000-0.host.jsonl"), "utf8").trim()).toBe(line);
  rmSync(dir, { recursive: true, force: true });
});

test("the host RSS budget uses the RSS the host logs when the sampled pid is a launcher stub", () => {
  const memory = { samples: 3, rssMbLast: 700, rssMbMax: 2500, heapUsedMbLast: 1, heapUsedMbMax: 1, heapSlopeMbPerHour: 0 };
  const result = fakeResult({ metrics: { ops: {}, errorsByCode: {}, hostRss: { samples: 4, lastMb: 9, maxMb: 9 }, hostLog: { ...digestHostLog([]), memory } } as unknown as StressResult["metrics"] });
  const row = evaluateBudgets(result, loadBudgets()).find((v) => v.id === "host_rss_max_mb");
  expect(row?.value).toBe(2500);
});

test("a ramp with a failing budget exits 1", async () => {
  const { exitCode, dir } = await rampWith((messages) => (messages >= 5000 ? { totals: { ...fakeResult({}).totals, unexpected: 3 } } : {}));
  expect(exitCode).toBe(EXIT_BUDGET_FAIL);
  rmSync(dir, { recursive: true, force: true });
});

test("a stale step exits 2, names the step and stops the ramp", async () => {
  const { exitCode, dir, staleSteps } = await rampWith((messages) => (messages === 2000 ? { stale: "drain", hostStopped: false } : {}));
  expect(exitCode).toBe(EXIT_STALE);
  expect(staleSteps).toEqual(["R7 N=2000: drain"]);
  const report = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith(".md"))!), "utf8");
  expect(report).toContain("STALE: drain");
  rmSync(dir, { recursive: true, force: true });
});

// The isolation rules of docs/STRESS.md: the ramp runs only through runStress and never names the data folder of the desktop app.
const rampSource = readFileSync(join(import.meta.dir, "..", "..", "scripts", "stress", "Ramp.ts"), "utf8");
test("Ramp.ts imports only from scripts/stress or node, and never names the desktop app data folder", () => {
  const imports = [...rampSource.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
  for (const path of imports) expect(path.startsWith("./") || path.startsWith("node:")).toBe(true);
  for (const forbidden of ["APPDATA", "com.agentharness", "taskkill", "Stop-Process"]) expect(rampSource).not.toContain(forbidden);
});
