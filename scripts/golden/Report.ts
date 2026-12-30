import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitCodeOf, renderReport, tierStatusOf } from "../Golden";
import type { GoldenReport, Lane, StepRecord, Tier } from "../Golden";
import { descriptionText, stepTitles, titleText } from "../../tests/golden/support/Titles";

import { bindFile, mergedProvenance, nativeRunProvenance } from "./Provenance";

export const REPORT_JSON = "report.json";
export const REPORT_MD = "report.md";
export const CALIBRATION_JSON = "calibration.json";
export const CALIBRATION_MD = "calibration.md";
const TIERS: readonly Tier[] = ["fast", "live", "app"];


export type CalibrationRow = { id: string; passes: number; runs: number; rate: number };

export type Calibration = {
  gate: false;
  runs: number;
  rows: CalibrationRow[];
  advisory: string[];
  flakeRate: number;
};

const isLiveRun = (r: StepRecord): boolean => r.tier === "live" && r.status !== "SKIP";

export function calibrate(reports: readonly GoldenReport[]): Calibration {
  const byId = new Map<string, { passes: number; runs: number }>();
  for (const report of reports) {
    for (const record of report.steps.filter(isLiveRun)) {
      const row = byId.get(record.id) ?? { passes: 0, runs: 0 };
      row.runs++;
      if (record.status === "PASS") row.passes++;
      byId.set(record.id, row);
    }
  }
  const rows = [...byId].map(([id, v]) => ({ id, ...v, rate: v.passes / v.runs })).sort((a, b) => a.id.localeCompare(b.id));
  const total = rows.reduce((sum, r) => sum + r.runs, 0);
  const passed = rows.reduce((sum, r) => sum + r.passes, 0);
  return {
    gate: false,
    runs: reports.length,
    rows,
    advisory: rows.filter((r) => r.passes < r.runs).map((r) => r.id),
    flakeRate: total === 0 ? 0 : (total - passed) / total,
  };
}

export function renderCalibration(c: Calibration): string {
  const lines = [
    `calibration: ${c.runs} run(s) of the live tier | NOT A MERGE GATE | flake rate ${(c.flakeRate * 100).toFixed(1)}%`,
    "",
    "| test | passes | runs | pass rate |",
    "|---|---|---|---|",
    ...c.rows.map((r) => `| ${r.id} | ${r.passes} | ${r.runs} | ${(r.rate * 100).toFixed(0)}% |`),
    "",
    `advisory list (below 100 percent): ${c.advisory.join(", ") || "(none)"}`,
  ];
  return `${lines.join("\n")}\n`;
}

export function writeCalibration(dir: string, c: Calibration): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, CALIBRATION_JSON), `${JSON.stringify(c, null, 2)}\n`);
  writeFileSync(join(dir, CALIBRATION_MD), renderCalibration(c));
}


const iso = (ms: number): string => new Date(ms).toISOString();

export function liveFlake(report: GoldenReport): { failed: number; ran: number } {
  const ran = report.steps.filter(isLiveRun);
  return { failed: ran.filter((r) => r.status === "FAIL" || r.status === "STALE").length, ran: ran.length };
}

function spanOf(report: GoldenReport): { start: number; end: number } | undefined {
  const real = report.steps.filter((s) => s.endedAt > s.startedAt);
  if (real.length === 0) return undefined;
  return { start: Math.min(...real.map((s) => s.startedAt)), end: Math.max(...real.map((s) => s.endedAt)) };
}

export function renderMarkdown(report: GoldenReport, calibration?: Calibration): string {
  const first = renderReport(report).split("\n");
  const span = spanOf(report);
  const flake = liveFlake(report);
  const m = report.meta;
  const lines = [
    first[0] as string,
    "",
    "# Golden report",
    "",
    m.gate ? (report.provenance?.mode === "merged" ? "Result: merged gate history; not a fresh acceptance run." : "Result: this run is a merge gate.") : "**NOT A MERGE GATE**: the live tier was left out or only one tier ran.",
    "",
    report.provenance?.mode === "fresh"
      ? `- provenance: fresh ${report.provenance.runId}; ${report.provenance.acceptanceEligible ? "fresh execution eligible" : "not fresh acceptance evidence: " + report.provenance.problems.join("; ")}`
      : report.provenance?.mode === "merged" ? "- provenance: merged history; not fresh acceptance evidence" : "- provenance: legacy/unbound; not fresh acceptance evidence",
    `- commit ${m.commit}${m.dirty ? " (dirty)" : ""}, aws ${m.awsProfile} ${m.awsAccount ?? "(none)"}`,
    `- started ${span ? iso(span.start) : "n/a"}, ended ${span ? iso(span.end) : "n/a"}`,
    `- wall ${report.wallSeconds.toFixed(1)}s, serial ${report.serialSeconds.toFixed(1)}s, saved by parallel lanes ${report.savedSeconds.toFixed(1)}s`,
    `- lane wall: ${Object.entries(report.laneWallSeconds).map(([l, s]) => `${l} ${(s as number).toFixed(1)}s`).join(", ") || "(none)"}`,
    `- live flake rate: ${flake.failed}/${flake.ran}`,
    ...m.warnings.map((w) => `- warning: ${w}`),
    "",
    "## Tiers",
    "",
    "| tier | status |",
    "|---|---|",
    ...TIERS.map((t) => `| ${t} | ${report.tierStatus[t]} |`),
    "",
    "## Steps",
    "",
    "| status | id | title | description | tier | lane | start | end | seconds | pass/fail/skip | log | note |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...report.steps.map((s) => {
      const status = s.advisory && s.status === "FAIL" ? "FAIL (advisory)" : s.status;
      const note = [s.reason, s.retried ? "retried once: provider throttle" : undefined].filter(Boolean).join("; ");
      const found = stepTitles(s.id);
      const title = s.title ?? titleText(found);
      const description = s.description ?? descriptionText(found);
      return `| ${status} | ${s.id} | ${title} | ${description} | ${s.tier} | ${s.lane} | ${s.endedAt > 0 ? iso(s.startedAt) : ""} | ${s.endedAt > 0 ? iso(s.endedAt) : ""} | ${s.seconds.toFixed(1)} | ${s.tests.passed}/${s.tests.failed}/${s.tests.skipped} | ${s.logPath} | ${note} |`;
    }),
    "",
    "## Cost",
    "",
    ...(Object.keys(m.usdPerModel).length > 0 ? ["| model | usd |", "|---|---|", ...Object.entries(m.usdPerModel).map(([k, v]) => `| ${k} | ${v.toFixed(4)} |`)] : ["No cost lines were reported (a live test prints `GOLDEN_COST_USD <model> <usd>`)."]),
  ];
  if (calibration) lines.push("", "## Calibration", "", ...renderCalibration(calibration).trimEnd().split("\n"));
  return `${lines.join("\n")}\n`;
}

export function renderJson(report: GoldenReport, calibration?: Calibration): string {
  const span = spanOf(report);
  const fresh = report.provenance?.mode === "fresh" ? report.provenance : undefined;
  return `${JSON.stringify({ schema: 1, startedAt: fresh ? iso(fresh.startedAt) : span ? iso(span.start) : null, endedAt: fresh ? iso(fresh.endedAt) : span ? iso(span.end) : null, runProvenance: nativeRunProvenance(report.provenance), report, calibration }, null, 2)}\n`;
}

export function parseReportJson(text: string): GoldenReport | undefined {
  try {
    const value = JSON.parse(text) as { report?: GoldenReport } | null;
    return value?.report && Array.isArray(value.report.steps) ? value.report : undefined;
  } catch {
    return undefined;
  }
}

export function writeReport(dir: string, report: GoldenReport, calibration?: Calibration): string {
  mkdirSync(dir, { recursive: true });
  const text = renderMarkdown(report, calibration);
  writeFileSync(join(dir, REPORT_MD), text);
  writeFileSync(join(dir, REPORT_JSON), renderJson(report, calibration));
  return text;
}

/** A fresh invocation is retained separately from the mutable recap/history report. */
export function writeFreshReport(dir: string, report: GoldenReport): void {
  if (report.provenance?.mode !== "fresh") throw new Error("fresh report requires fresh provenance");
  mkdirSync(dir, { recursive: true });
  const nativePath = join(dir, REPORT_JSON);
  writeFileSync(nativePath, renderJson(report), { flag: "wx" });
  writeFileSync(join(dir, REPORT_MD), renderMarkdown(report), { flag: "wx" });
  const { runId, source, inventory, inventorySha256, stepSources, acceptanceEligible, problems } = report.provenance;
  const binding = { schemaVersion: 1, producer: "agent-harness/golden-run@1", runId, run: nativeRunProvenance(report.provenance), native: bindFile(nativePath), source, inventory, inventorySha256, stepSources, acceptanceEligible, problems };
  writeFileSync(join(dir, "run-binding.json"), `${JSON.stringify(binding, null, 2)}\n`, { flag: "wx" });
}

export function readReport(dir: string): GoldenReport | undefined {
  const path = join(dir, REPORT_JSON);
  return existsSync(path) ? parseReportJson(readFileSync(path, "utf-8")) : undefined;
}

export function mergeReports(previous: GoldenReport | undefined, current: GoldenReport): GoldenReport {
  if (!previous || previous.meta.commit !== current.meta.commit) return current;
  const rerun = new Map(current.steps.map((s) => [s.id, s] as const));
  const kept = previous.steps.map((s) => rerun.get(s.id) ?? s);
  const steps = [...kept, ...current.steps.filter((s) => !previous.steps.some((p) => p.id === s.id))];
  const tiers = TIERS.filter((t) => previous.meta.tiers.includes(t) || current.meta.tiers.includes(t));
  const usdPerModel: Record<string, number> = { ...previous.meta.usdPerModel };
  for (const [model, usd] of Object.entries(current.meta.usdPerModel)) usdPerModel[model] = (usdPerModel[model] ?? 0) + usd;
  const laneWallSeconds: Partial<Record<Lane, number>> = { ...previous.laneWallSeconds };
  for (const [lane, s] of Object.entries(current.laneWallSeconds)) laneWallSeconds[lane as Lane] = (laneWallSeconds[lane as Lane] ?? 0) + (s as number);
  const wallSeconds = previous.wallSeconds + current.wallSeconds;
  const serialSeconds = steps.reduce((sum, s) => sum + s.seconds, 0);
  return {
    provenance: mergedProvenance(previous, current),
    meta: {
      ...current.meta,
      awsAccount: current.meta.awsAccount ?? previous.meta.awsAccount,
      models: Object.keys(usdPerModel),
      usdPerModel,
      warnings: [...new Set([...previous.meta.warnings, ...current.meta.warnings])],
      tiers,
      gate: previous.meta.gate || current.meta.gate,
    },
    steps,
    skipped: steps.filter((s) => s.status === "SKIP").length,
    tierStatus: { fast: tierStatusOf("fast", tiers, steps), live: tierStatusOf("live", tiers, steps), app: tierStatusOf("app", tiers, steps) },
    wallSeconds,
    laneWallSeconds,
    serialSeconds,
    savedSeconds: Math.max(0, serialSeconds - wallSeconds),
    exitCode: exitCodeOf({ records: steps, budgetExceeded: false, precondition: undefined }),
  };
}
