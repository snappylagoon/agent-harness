import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BudgetLevel } from "../../scripts/stress/Budgets";
import { stats } from "../../scripts/stress/HostLogTail";
import { type ReportInput, renderReport, writeReport } from "../../scripts/stress/Report";
import { StoppedBy } from "../../scripts/stress/Search";
import { Level } from "../../scripts/stress/Ui";

const verdict = { id: "lease_wait_timeouts", level: BudgetLevel.Fail, value: 2, limit: 0, outcome: Level.Fail };
const input: ReportInput = {
  title: "Stress baseline",
  status: "Draft.",
  commit: "abc1234",
  worktree: "C:/w/hs",
  profile: "stress-mock",
  dataDir: "C:/tmp/data",
  durationS: 90,
  verdict: Level.Fail,
  machine: { cpu: "Test CPU", cores: 8, ramGb: 16, platform: "win32 10" },
  seed: 42,
  command: "bun run stress -- --seed 42 --sessions 8",
  notRun: ["R12 soak"],
  scenarios: [
    {
      id: "R1",
      title: "typists",
      steps: [{ n: 8, elapsedS: 30, ops: { "sessions.list": { ...stats([5, 10]), errors: 0 } }, verdicts: [verdict] }],
      search: { largestPassing: 4, firstFailing: 8, band: null, firstViolated: verdict, stoppedBy: StoppedBy.BreakingPoint, steps: [] },
    },
  ],
  slowTransactionLabels: [{ label: "turn:start", count: 3 }],
  leaseWaitHolders: [{ holder: "turn:start", count: 2 }],
  ui: { skipped: true, reason: "no edge" },
  leaks: [{ check: "running jobs", value: 0, ok: true }],
};

test("a fixed input renders the headings", () => {
  const md = renderReport(input);
  expect(md.startsWith("Status: Draft.")).toBe(true);
  for (const heading of ["# Stress baseline", "## What could not be run", "## R1: typists", "### N = 8", "## Breaking point", "## Top 10 slow transactions", "## Browser UI", "## Leaks", "## How to reproduce"]) expect(md).toContain(heading);
});

test("the breaking point line and the first broken budget are shown", () => {
  expect(renderReport(input)).toContain("R1: breaks at N = 8: lease_wait_timeouts; largest passing N = 4. First resource that broke: lease_wait_timeouts.");
});

test("the reproduce section has the seed and the exact command", () => {
  const md = renderReport(input);
  expect(md).toContain("Seed: 42");
  expect(md).toContain("bun run stress -- --seed 42 --sessions 8");
});

test("writeReport writes the markdown and report.json only into the given paths", () => {
  const root = mkdtempSync(join(tmpdir(), "stress-report-test-"));
  try {
    const out = writeReport({ dir: join(root, "reports"), name: "baseline", markdown: "# x", raw: { dir: join(root, "work", "run1"), report: { a: 1 } }, date: "2026-12-24" });
    expect(out.markdownPath).toBe(join(root, "reports", "2026-12-24-stress-baseline.md"));
    expect(readFileSync(out.markdownPath, "utf8")).toBe("# x");
    expect(JSON.parse(readFileSync(out.rawPath, "utf8"))).toEqual({ a: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeReport refuses a name with a path separator", () => {
  const root = mkdtempSync(join(tmpdir(), "stress-report-test-"));
  try {
    expect(() => writeReport({ dir: root, name: "../evil", markdown: "x", raw: { dir: join(root, "r"), report: {} } })).toThrow("report name");
    expect(existsSync(join(root, "r"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
