/**
 * Live progress of the golden run: "tests X of N" while the steps run (docs/GOLDEN.md, "Reading the progress lines").
 *
 * Everything here is pure (tests/scripts/GoldenProgress.test.ts): the parser of one output line, the per-step counter, the expected
 * totals read from the previous report, and the formatting of the START, END and HEARTBEAT lines. The scheduler feeds it the lines
 * that `ctx.log` receives and prints what it returns. Plain text only: the output is read from a log file.
 */
import type { GoldenReport } from "../Golden";

export type Tally = { passed: number; failed: number; skipped: number };

export type TestLine =
  | { kind: "test"; outcome: "pass" | "fail" | "skip"; name: string }
  /** The BDD runner's `── 436 scenarios to run (0 skipped) ──` header. */
  | { kind: "bdd-total"; total: number }
  /** The BDD runner's `[  5/436] ▶ <scenario>` line. */
  | { kind: "bdd-start"; name: string }
  /** The BDD runner's `[  5/436] ✔ 1.2s ...` or `✘` line. */
  | { kind: "bdd-end"; ok: boolean }
  /** The step runs its command a second time (provider throttle): the counts start over. */
  | { kind: "reset" };

const BUN_LINE = /^\((pass|fail|skip|todo)\) (.*?)(?: \[[0-9.]+m?s\])?$/;
const BDD_TOTAL = /^── (\d+) scenarios to run\b/;
const BDD_LINE = /^\[\s*\d+\/\d+\] (▶|✔|✘)(?: (.*))?$/;
const OUTCOME = { pass: "pass", fail: "fail", skip: "skip", todo: "skip" } as const;

/** Reads one output line of a step; `undefined` when it says nothing about the tests. */
export function parseTestLine(line: string): TestLine | undefined {
  const bun = BUN_LINE.exec(line);
  if (bun) return { kind: "test", outcome: OUTCOME[bun[1] as keyof typeof OUTCOME], name: bun[2] as string };
  const total = BDD_TOTAL.exec(line);
  if (total) return { kind: "bdd-total", total: parseInt(total[1] as string, 10) };
  const bdd = BDD_LINE.exec(line);
  if (bdd) return bdd[1] === "▶" ? { kind: "bdd-start", name: bdd[2] as string } : { kind: "bdd-end", ok: bdd[1] === "✔" };
  return line.startsWith("RETRY:") ? { kind: "reset" } : undefined;
}

/**
 * The steps whose total the BDD runner announces and whose scenarios the `[k/N]` lines count. In every other step the `(pass)` lines
 * count: the full `bun test` and the guards run the same BDD file, so its header there is not their total.
 */
export const BDD_STEPS: ReadonlySet<string> = new Set(["G00-bdd"]);

export type Progress = {
  tally: Tally;
  /** The exact total announced by the step, when it announces one. */
  announced: number | undefined;
  /** The scenario the BDD runner started last (the name of a failure on its `✘` line). */
  scenario: string;
  /** Names already reported as failing: bun prints a failure again in its closing summary. */
  failures: readonly string[];
};

export const startProgress = (): Progress => ({ tally: { passed: 0, failed: 0, skipped: 0 }, announced: undefined, scenario: "", failures: [] });

export const doneOf = (t: Tally): number => t.passed + t.failed + t.skipped;

/** The counter: the state after one more line, and the name of a test that has just failed (once per test). */
export function advance(state: Progress, line: string, stepId: string): { state: Progress; failed?: string } {
  const parsed = parseTestLine(line);
  if (!parsed) return { state };
  const bdd = BDD_STEPS.has(stepId);
  switch (parsed.kind) {
    case "reset":
      return { state: startProgress() };
    case "bdd-total":
      // a second header is a second run of the runner: the counts start over
      return { state: bdd ? { ...(state.announced === undefined ? state : startProgress()), announced: parsed.total } : state };
    case "bdd-start":
      return { state: { ...state, scenario: parsed.name } };
    case "bdd-end":
      return bdd ? count(state, parsed.ok ? "pass" : "fail", state.scenario) : { state };
    case "test":
      return bdd ? { state } : count(state, parsed.outcome, parsed.name);
  }
}

function count(state: Progress, outcome: "pass" | "fail" | "skip", name: string): { state: Progress; failed?: string } {
  const key = { pass: "passed", fail: "failed", skip: "skipped" } as const;
  if (outcome === "fail" && state.failures.includes(name)) return { state };
  const tally = { ...state.tally, [key[outcome]]: state.tally[key[outcome]] + 1 };
  if (outcome !== "fail") return { state: { ...state, tally } };
  return { state: { ...state, tally, failures: [...state.failures, name] }, failed: name };
}

/** The tests each step ran in the previous report (`work/golden/report/report.json`); steps with none are left out. */
export function expectedTotals(report: GoldenReport | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of report?.steps ?? []) {
    const total = doneOf(s.tests ?? { passed: 0, failed: 0, skipped: 0 });
    if (total > 0) out[s.id] = total;
  }
  return out;
}

/** The step total: the announced one is exact; the one from the last run is expected (`~`). */
export function totalOf(state: Progress, expected: number | undefined): { n: number; exact: boolean } | undefined {
  if (state.announced !== undefined) return { n: state.announced, exact: true };
  return expected === undefined ? undefined : { n: expected, exact: false };
}

// ---------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------

/** `4/~9`, `4/436` or `4 so far`. */
export function formatDone(state: Progress, expected: number | undefined): string {
  const done = doneOf(state.tally);
  const total = totalOf(state, expected);
  return total ? `${done}/${total.exact ? "" : "~"}${total.n}` : `${done} so far`;
}

/** The step's tests inside a heartbeat: `[tests 4/~9, 0 failed]`. */
export function formatHeartbeat(id: string, seconds: number, state: Progress, expected: number | undefined, last: string): string {
  return `HEARTBEAT ${id} ${seconds}s [tests ${formatDone(state, expected)}, ${state.tally.failed} failed] last: ${last}`;
}

/** The final counts of a step: `tests 3/0/0` (passed/failed/skipped). */
export const formatFinal = (t: Tally): string => `tests ${t.passed}/${t.failed}/${t.skipped}`;

export type Overall = { finished: number; steps: number; done: number; total: number; known: boolean };

/** `[steps 4/40] tests done 123 of ~3400`; without any expected total, `tests done 123 so far`. */
export function formatOverall(o: Overall): string {
  const tests = o.known ? `tests done ${o.done} of ~${Math.max(o.total, o.done)}` : `tests done ${o.done} so far`;
  return `[steps ${o.finished}/${o.steps}] ${tests}`;
}

/**
 * The overall figures. A finished step counts what it ran; a running one its live count against its announced or expected total;
 * one that has not started, its expected total. A step with no estimate adds to the done count only.
 */
export function overallOf(
  steps: readonly { id: string; finished?: Tally; running?: Progress }[],
  expected: Readonly<Record<string, number>>,
  finishedSteps: number,
): Overall {
  let done = 0;
  let total = 0;
  let known = false;
  for (const s of steps) {
    if (s.finished) {
      const n = doneOf(s.finished);
      done += n;
      total += n;
      known = known || n > 0;
      continue;
    }
    const live = s.running ? doneOf(s.running.tally) : 0;
    const guess = s.running ? totalOf(s.running, expected[s.id])?.n : expected[s.id];
    done += live;
    total += Math.max(guess ?? 0, live);
    known = known || guess !== undefined;
  }
  return { finished: finishedSteps, steps: steps.length, done, total, known };
}
