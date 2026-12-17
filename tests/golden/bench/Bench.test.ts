import { describe, expect, test } from "bun:test";

import { ExitCode } from "../../../scripts/Golden";
import { main } from "../../../scripts/Bench";
import type { BenchDeps } from "../../../scripts/Bench";
import { aggregate, buildReport, dialectKind, overBudget, parseArgs, planRuns, progressLine, wilson } from "../../../scripts/bench/Pure";
import type { RunResult } from "../../../scripts/bench/Pure";
import { BENCH_TASKS } from "./Tasks";

// OFFLINE: the pure parts of the bench and one dry run on the fake runner. No model, no host, no network.

describe("parseArgs", () => {
  test.each([
    [[], { arms: ["A0", "A1"], trials: 5, fake: false }],
    [["--arms=A1", "--n=2", "--fake", "--max-usd=1.5"], { arms: ["A1"], trials: 2, fake: true, maxUsd: 1.5 }],
    [["--models=a:b,c:d", "--tasks=t01_create_file"], { models: ["a:b", "c:d"], tasks: ["t01_create_file"] }],
  ] as const)("accepts %j", (argv, expected) => {
    const parsed = parseArgs(argv);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.args).toMatchObject(expected);
  });

  test.each([
    [["--arms=A9"], "unknown arm"],
    [["--n=0"], "--n needs"],
    [["--max-usd=-1"], "--max-usd needs"],
    [["--wat"], "bad argument"],
  ] as const)("rejects %j", (argv, message) => {
    const parsed = parseArgs(argv);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain(message);
  });
});

test.each([
  [0, 0, null, 0, 1],
  [5, 10, 0.5, 0.2366, 0.7634],
  [10, 10, 1, 0.7225, 1],
  [0, 10, 0, 0, 0.2775],
])("wilson %i/%i", (k, n, rate, low, high) => {
  const i = wilson(k, n);
  expect(i.rate).toBe(rate);
  expect(i.low).toBeCloseTo(low, 3);
  expect(i.high).toBeCloseTo(high, 3);
});

test.each([
  ["ParserError: Unexpected token 'x' in expression", "ps_parse"],
  ["The term 'ls -la' is not recognized as the name of a cmdlet", "not_recognized"],
  ["'foo' is not recognized as an internal or external command", "not_recognized"],
  ["found a byte order mark in the file", "encoding"],
  ["hello world", null],
])("dialect of %j", (output, kind) => expect(dialectKind(output)).toBe(kind));

test.each([
  [0.5, 1, false],
  [1, 1, true],
  [2, 1, true],
  [100, undefined, false],
])("overBudget(%f, %p)", (spent, max, expected) => expect(overBudget(spent, max)).toBe(expected));

test("planRuns interleaves arms inside a trial", () => {
  const plan = planRuns(["A0", "A1"], ["m"], ["t1", "t2"], 2);
  expect(plan.map((r) => `${r.trial}${r.task}${r.arm}`)).toEqual(["1t1A0", "1t1A1", "1t2A0", "1t2A1", "2t1A0", "2t1A1", "2t2A0", "2t2A1"]);
});

const result = (over: Partial<RunResult>): RunResult => ({
  arm: "A0", model: "m", task: "t04_repo_edit", trial: 1, success: true, reason: "ok", inputTokens: 10, cachedTokens: 5, outputTokens: 2, costUsd: 0.5, turns: 1,
  calls: { bash: 2 }, dialectErrors: 0, timedOut: false, approvalsAsked: 1, approvalsDenied: 0, wallMs: 14_200, ...over,
});

test("aggregate sums per arm and model", () => {
  const rows = aggregate([result({}), result({ success: false, timedOut: true, dialectErrors: 1, calls: { bash: 1, file_read: 1 } }), result({ arm: "A1" })]);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ arm: "A0", runs: 2, successes: 1, timeouts: 1, dialectErrors: 1, inputTokens: 20, calls: { bash: 3, file_read: 1 } });
});

test("progress line", () => expect(progressLine(123, 7, 80, result({ arm: "A1", trial: 2 }))).toBe("[t+123s] 7/80 A1 t04 trial 2 PASS 14.2s $0.500"));

test("report table has the header, a row per arm and a cell per task", () => {
  const text = buildReport({ date: "2026-01-02", commit: "abc", models: ["m"], trials: 1, fake: true, partial: false, spentUsd: 1 }, [result({}), result({ arm: "A1", success: false })], ["t04_repo_edit"]);
  expect(text).toContain("Status: complete run. Date 2026-01-02. Commit abc. Models m. N 1");
  expect(text).toContain("fake: true");
  expect(text).toContain("| A0 | m | 1 | 100% [");
  expect(text).toContain("| t04_repo_edit | 1/1 | 0/1 |");
});

const deps = (over: Partial<BenchDeps> = {}): { deps: BenchDeps; lines: string[]; files: Map<string, string> } => {
  const lines: string[] = [];
  const files = new Map<string, string>();
  return {
    lines,
    files,
    deps: {
      now: Date.now, log: (l) => void lines.push(l), error: (l) => void lines.push(l), writeFile: (p, t) => void files.set(p, t),
      liveRunner: async () => { throw new Error("the live runner must not load"); }, env: {}, commit: "abc", date: "2026-01-02",
      runTimeoutMs: 5000, staleLimitMs: 60_000, watchMs: 1000, lock: { acquire: () => true, release: () => undefined }, ...over,
    },
  };
};

describe("main", () => {
  test("a fake dry run reports every arm and task", async () => {
    const { deps: d, lines, files } = deps();
    expect(await main(["--fake", "--arms=A0,A1", "--n=2", "--max-usd=1", "--report=mem.md"], d)).toBe(ExitCode.Pass);
    const report = files.get("mem.md") ?? "";
    expect(report).toContain("fake: true");
    expect(report).toContain("| A0 |");
    expect(report).toContain("| A1 |");
    for (const task of BENCH_TASKS) expect(report).toContain(task.id);
    expect(lines.some((l) => /^\[t\+\d+s\] 32\/32 A1 t08 trial 2 /.test(l))).toBe(true);
  });

  test("the budget stops new runs and still writes the partial report", async () => {
    const { deps: d, files } = deps();
    expect(await main(["--fake", "--n=2", "--max-usd=0.005", "--report=mem.md"], d)).toBe(ExitCode.Budget);
    expect(files.get("mem.md")).toContain("partial run");
  });

  test.each([
    [["--arms=A9"], {}],
    [["--tasks=nope", "--fake"], {}],
    [["--n=1"], {}],
  ] as const)("precondition for %j", async (argv, env) => {
    const { deps: d, files } = deps({ env });
    expect(await main(argv, d)).toBe(ExitCode.Precondition);
    expect(files.size).toBe(0);
  });

  test("a run that hangs is a timeout, and a log that stops growing is STALE", async () => {
    const hang = (): Promise<RunResult> => new Promise(() => undefined);
    const timed = deps({ runTimeoutMs: 20, liveRunner: async () => hang, env: { LIVE: "1" } });
    expect(await main(["--arms=A1", "--n=1", "--tasks=t01_create_file", "--report=mem.md"], timed.deps)).toBe(ExitCode.Pass);
    expect(timed.files.get("mem.md")).toContain("| A1 | ");
    expect(timed.lines.some((l) => l.includes("TIMEOUT"))).toBe(true);
    const stale = deps({ runTimeoutMs: 60_000, staleLimitMs: 30, watchMs: 10, liveRunner: async () => hang, env: { LIVE: "1" } });
    expect(await main(["--arms=A1", "--n=1", "--tasks=t01_create_file", "--report=mem.md"], stale.deps)).toBe(ExitCode.Stale);
    expect(stale.lines).toContain("STALE: A1 t01_create_file trial 1");
  });
});
