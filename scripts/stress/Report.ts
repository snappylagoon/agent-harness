// Markdown report of a stress run (design 4.3), in the style of docs/specs/reports/. Pure rendering plus one writer that stays inside the paths it is given.
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

import type { BudgetVerdict } from "./Budgets";
import type { OpSummary } from "./Metrics";
import { type SearchResult, describeBreak } from "./Search";
import { type UiResult, Level } from "./Ui";

export const DEFAULT_REPORT_DIR = join(import.meta.dir, "..", "..", "docs", "specs", "reports");
const TOP = 10;

export type Machine = { readonly cpu: string; readonly cores: number; readonly ramGb: number; readonly platform: string };
export const machineFacts = (): Machine => ({ cpu: os.cpus()[0]?.model.trim() ?? "unknown", cores: os.cpus().length, ramGb: Math.round(os.totalmem() / 2 ** 30), platform: `${os.platform()} ${os.release()}` });

export type ReportStep = { readonly n: number; readonly elapsedS: number; readonly ops: Readonly<Record<string, OpSummary>>; readonly verdicts: readonly BudgetVerdict[]; readonly stale?: string | null };
export type ReportScenario = { readonly id: string; readonly title: string; readonly steps: readonly ReportStep[]; readonly search?: SearchResult };
/** One row of the orch table (R13): the numbers of one N. A number the run did not measure is NaN (it prints as `-`). */
export type OrchRecord = {
  readonly n: number;
  readonly pass: boolean;
  /** The id of the first violated budget or orch row, or null. */
  readonly firstViolated: string | null;
  /** The lead turn plus the wait for the last child, in ms. */
  readonly wallMs: number;
  readonly childrenSeen: number;
  readonly childrenDone: number;
  readonly loopLag: { readonly p50: number; readonly p99: number; readonly max: number };
  readonly leaseWait: { readonly p99: number; readonly max: number };
  readonly gitQueueMax: number;
  readonly rssMaxMb: number;
};
export type LeakRow = { readonly check: string; readonly value: number; readonly ok: boolean };

export type ReportInput = {
  readonly title: string;
  readonly status: string;
  readonly commit: string;
  readonly worktree: string;
  readonly profile: string;
  readonly dataDir: string;
  readonly durationS: number;
  readonly verdict: Level;
  readonly machine: Machine;
  readonly seed: string | number;
  readonly command: string;
  readonly notRun?: readonly string[];
  readonly scenarios: readonly ReportScenario[];
  readonly slowTransactionLabels?: readonly { readonly label: string; readonly count: number; readonly maxMs?: number }[];
  readonly leaseWaitHolders?: readonly { readonly holder: string; readonly count: number }[];
  readonly ui?: UiResult | null;
  readonly leaks?: readonly LeakRow[];
  /** The orch table of R13: one row per N. */
  readonly orch?: readonly OrchRecord[];
};

const fmt = (value: number): string => (Number.isFinite(value) ? (Number.isInteger(value) ? String(value) : value.toFixed(1)) : "-");
const row = (cells: readonly (string | number)[]): string => `| ${cells.join(" | ")} |`;
const table = (head: readonly string[], rows: readonly (readonly (string | number)[])[]): string[] => [row(head), row(head.map(() => "---")), ...rows.map(row)];

function stepSection(step: ReportStep): string[] {
  const ops = Object.entries(step.ops).sort(([a], [b]) => a.localeCompare(b));
  const lines = [`### N = ${step.n} (${fmt(step.elapsedS)} s)`, ""];
  if (step.stale) lines.push(`${step.stale}`, "");
  lines.push(...table(["op", "count", "p50 ms", "p95 ms", "p99 ms", "max ms", "errors"], ops.map(([op, s]) => [op, s.count, fmt(s.p50), fmt(s.p95), fmt(s.p99), fmt(s.max), s.errors])), "");
  lines.push(...table(["budget", "level", "value", "limit", "result"], step.verdicts.map((v) => [v.id, v.level, fmt(v.value), fmt(v.limit), v.outcome])), "");
  return lines;
}

/** The orch table: one row per N. */
export function orchTable(records: readonly OrchRecord[]): string[] {
  return table(
    ["N", "result", "first violated", "wall ms", "children done", "loop_lag p50 ms", "loop_lag p99 ms", "loop_lag max ms", "lease_wait p99 ms", "lease_wait max ms", "git_queue max", "RSS max MB"],
    records.map((r) => [r.n, r.pass ? Level.Pass : Level.Fail, r.firstViolated ?? "-", fmt(r.wallMs), `${r.childrenDone}/${r.childrenSeen}`, fmt(r.loopLag.p50), fmt(r.loopLag.p99), fmt(r.loopLag.max), fmt(r.leaseWait.p99), fmt(r.leaseWait.max), fmt(r.gitQueueMax), fmt(r.rssMaxMb)]),
  );
}

function uiSection(ui: UiResult | null | undefined): string[] {
  if (ui === null || ui === undefined) return [];
  const lines = ["## Browser UI", ""];
  if (ui.skipped) return [...lines, `Skipped: ${ui.reason}`, ""];
  lines.push(`Failure-screen hits: ${ui.failureScreenHits}`, "");
  lines.push(...table(["page", "result", "budget rows"], ui.pages.map((p) => [p.index, p.level, p.budget.map((b) => `${b.id}=${fmt(b.value)}/${fmt(b.limit)} ${b.level}`).join("; ")])), "");
  return lines;
}

export function renderReport(input: ReportInput): string {
  const m = input.machine;
  const lines = [
    `Status: ${input.status}`,
    "",
    `# ${input.title}`,
    "",
    `- Commit: ${input.commit}`,
    `- Worktree: ${input.worktree}`,
    `- Profile: ${input.profile}`,
    `- Machine: ${m.cpu}, ${m.cores} cores, ${m.ramGb} GB RAM, ${m.platform}`,
    `- Data dir: ${input.dataDir}`,
    `- Duration: ${fmt(input.durationS)} s`,
    `- Verdict: ${input.verdict}`,
    "",
    "## What could not be run",
    "",
    ...((input.notRun ?? []).length === 0 ? ["Nothing was skipped."] : (input.notRun ?? []).map((t) => `- ${t}`)),
    "",
    "## Scenarios",
    "",
  ];
  for (const scenario of input.scenarios) {
    lines.push(`## ${scenario.id}: ${scenario.title}`, "");
    for (const step of scenario.steps) lines.push(...stepSection(step));
    if (scenario.search !== undefined) lines.push(`Breaking point: ${describeBreak(scenario.search)}`, "");
  }
  if (input.orch !== undefined && input.orch.length > 0) lines.push("## Orchestrator ramp", "", ...orchTable(input.orch), "");
  lines.push("## Breaking point", "");
  const searched = input.scenarios.filter((s) => s.search !== undefined);
  if (searched.length === 0) lines.push("No search was run.", "");
  for (const s of searched) {
    const r = s.search!;
    lines.push(`- ${s.id}: ${describeBreak(r)}. First resource that broke: ${r.firstViolated?.id ?? "none"}.`);
  }
  if (searched.length > 0) lines.push("");
  if (input.slowTransactionLabels !== undefined && input.slowTransactionLabels.length > 0) {
    lines.push(`## Top ${TOP} slow transactions`, "", ...table(["label", "count", "max ms"], input.slowTransactionLabels.slice(0, TOP).map((t) => [t.label, t.count, t.maxMs === undefined ? "-" : fmt(t.maxMs)])), "");
  }
  if (input.leaseWaitHolders !== undefined && input.leaseWaitHolders.length > 0) {
    lines.push(`## Top lease wait holders`, "", ...table(["holder", "count"], input.leaseWaitHolders.slice(0, TOP).map((h) => [h.holder, h.count])), "");
  }
  lines.push(...uiSection(input.ui));
  if (input.leaks !== undefined) lines.push("## Leaks", "", ...table(["check", "value", "result"], input.leaks.map((l) => [l.check, l.value, l.ok ? Level.Pass : Level.Fail])), "");
  lines.push("## How to reproduce", "", `Seed: ${input.seed}`, "", "```", input.command, "```", "");
  return lines.join("\n");
}

export type WriteReportInput = {
  readonly dir?: string;
  readonly name: string;
  readonly markdown: string;
  readonly raw: { readonly dir: string; readonly report: unknown };
  readonly date?: string;
};

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Writes `<dir>/<date>-stress-<name>.md` and `<raw.dir>/report.json`. Nothing else, nowhere else. */
export function writeReport(input: WriteReportInput): { readonly markdownPath: string; readonly rawPath: string } {
  if (!SAFE_NAME.test(input.name)) throw new Error(`report name ${JSON.stringify(input.name)} must be letters, digits, dot, dash or underscore`);
  const dir = input.dir ?? DEFAULT_REPORT_DIR;
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  mkdirSync(dir, { recursive: true });
  mkdirSync(input.raw.dir, { recursive: true });
  const markdownPath = join(dir, `${date}-stress-${input.name}.md`);
  const rawPath = join(input.raw.dir, "report.json");
  writeFileSync(markdownPath, input.markdown);
  writeFileSync(rawPath, `${JSON.stringify(input.raw.report, null, 2)}\n`);
  return { markdownPath, rawPath };
}
