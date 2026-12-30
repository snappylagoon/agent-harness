import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import type { GoldenReport, Step } from "../Golden";

export type SourceSnapshot = { revision: string | null; clean: boolean; error?: string };
export type SourceBinding = { before: string | null; after: string | null; cleanBefore: boolean; cleanAfter: boolean };
export type FileBinding = { path: string; sha256: string; bytes: number };
export type GoldenInventory = { schemaVersion: 1; producer: "wave13/golden-inventory@1"; complete: true; method: "source-discovery"; generatorInputs: { "Golden.ts": string; "Steps.ts": string }; harnessRevision: string | null; steps: { id: string; tier: Step["tier"]; advisory: boolean }[] };
export type StepBinding = { runId: string; startedAt: number; endedAt: number; source: SourceBinding; logSha256: string; log: FileBinding };
export type FreshProvenance = {
  schemaVersion: 1; producer: "agent-harness/golden-run@1"; mode: "fresh"; runId: string;
  startedAt: number; endedAt: number; source: SourceBinding;
  inventory: FileBinding; inventorySha256: string; selectedIds: string[];
  selection: { full: boolean; calibration: boolean };
  stepSources: Record<string, StepBinding>;
  acceptanceEligible: boolean; problems: string[];
};
export type RunProvenance = FreshProvenance | { schemaVersion: 1; mode: "merged"; runIds: string[]; acceptanceEligible: false };

export const sourceBinding = (before: SourceSnapshot, after: SourceSnapshot): SourceBinding => ({ before: before.revision, after: after.revision, cleanBefore: before.clean, cleanAfter: after.clean });
export const cleanBinding = (source: SourceBinding, revision: string | null): boolean =>
  typeof revision === "string" && /^[a-f0-9]{40}$/.test(revision) && source.before === revision && source.after === revision && source.cleanBefore && source.cleanAfter;

/** Derive this from the unselected runner inventory, never from result rows. */
export function goldenInventory(steps: readonly Step[], revision: string | null, generatorInputs: GoldenInventory["generatorInputs"]): GoldenInventory {
  if (new Set(steps.map((s) => s.id)).size !== steps.length) throw new Error("duplicate Golden inventory id");
  return { schemaVersion: 1, producer: "wave13/golden-inventory@1", complete: true, method: "source-discovery", generatorInputs, harnessRevision: revision, steps: steps.map((s) => ({ id: s.id, tier: s.tier, advisory: s.advisory === true })) };
}

/** Bound the original regular file, without reading unlimited or linked evidence. */
export function bindFile(path: string): FileBinding {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0 || info.size > 16 * 1024 * 1024) throw new Error(`unusable evidence file: ${path}`);
  const fd = openSync(path, "r");
  try {
    const before = fstatSync(fd), hash = createHash("sha256"), block = Buffer.alloc(64 * 1024);
    let bytes = 0;
    for (;;) {
      const n = readSync(fd, block, 0, block.length, null);
      if (n === 0) break;
      bytes += n;
      if (bytes > 16 * 1024 * 1024) throw new Error("evidence file grew beyond limit");
      hash.update(block.subarray(0, n));
    }
    const after = fstatSync(fd);
    if (bytes !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) throw new Error("evidence file changed during digest");
    return { path, sha256: hash.digest("hex"), bytes };
  } finally { closeSync(fd); }
}

export async function readSourceSnapshot(cwd: string): Promise<SourceSnapshot> {
  const git = async (args: string[]): Promise<string> => {
    const child = Bun.spawn(["git", "--no-optional-locks", ...args], { cwd, stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: 5000, killSignal: "SIGKILL" });
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (code !== 0) throw new Error(`source probe failed: git ${args[0]} exit ${code}`);
    return text.trim();
  };
  try {
    const revision = await git(["rev-parse", "HEAD"]);
    const status = await git(["status", "--porcelain=v1", "--untracked-files=normal"]);
    const after = await git(["rev-parse", "HEAD"]);
    if (!/^[a-f0-9]{40}$/.test(revision) || after !== revision) throw new Error("source revision moved during probe");
    return { revision, clean: status === "" };
  } catch (error) { return { revision: null, clean: false, error: String(error) }; }
}

export function freshAcceptanceProblems(report: GoldenReport, inventory: GoldenInventory, p: Omit<FreshProvenance, "acceptanceEligible" | "problems">): string[] {
  const problems: string[] = [];
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(p.runId) || !Number.isSafeInteger(p.startedAt) || !Number.isSafeInteger(p.endedAt) || p.endedAt <= p.startedAt) problems.push("invalid run identity/window");
  if (Object.values(inventory.generatorInputs).some((hash) => !/^[a-f0-9]{64}$/.test(hash))) problems.push("missing inventory generator source digest");
  if (!p.selection.full || p.selection.calibration) problems.push("partial selection or calibration");
  if (!cleanBinding(p.source, inventory.harnessRevision)) problems.push("run source is dirty, unreadable or changed");
  if (!report.meta.gate || report.exitCode !== 0 || report.skipped !== 0 || report.meta.dirty || report.meta.commit !== inventory.harnessRevision) problems.push("native run is not a clean green full gate");
  if (JSON.stringify(report.meta.tiers) !== JSON.stringify(["fast", "live", "app"])) problems.push("missing required tiers");
  if (!/^[a-f0-9]{64}$/.test(p.inventorySha256) || p.inventorySha256 !== p.inventory.sha256) problems.push("missing inventory digest");
  const expected = new Map(inventory.steps.map((s) => [s.id, s]));
  if (expected.size !== inventory.steps.length) problems.push("duplicate inventory id");
  const ids = report.steps.map((s) => s.id);
  if (!expected.size || new Set(ids).size !== ids.length || ids.length !== expected.size || ids.some((id) => !expected.has(id)) || p.selectedIds.length !== expected.size || new Set(p.selectedIds).size !== expected.size || p.selectedIds.some((id) => !expected.has(id))) problems.push("incomplete or duplicate inventory coverage");
  for (const tier of ["fast", "live", "app"] as const) if (!inventory.steps.some((s) => s.tier === tier && !s.advisory) || report.tierStatus[tier] !== "PASS") problems.push(`required tier not green: ${tier}`);
  for (const row of report.steps) {
    const want = expected.get(row.id), stamp = p.stepSources[row.id];
    if (!want || row.tier !== want.tier || (row.advisory === true) !== want.advisory || !(row.status === "PASS" || want.advisory && row.status === "FAIL") || Object.values(row.tests).some((n) => !Number.isSafeInteger(n) || n < 0) || row.tests.skipped !== 0 || !want.advisory && row.tests.failed !== 0) problems.push(`step incomplete or inconsistent: ${row.id}`);
    if (!Number.isSafeInteger(row.startedAt) || !Number.isSafeInteger(row.endedAt) || row.startedAt < p.startedAt || row.endedAt > p.endedAt || row.endedAt <= row.startedAt) problems.push(`step outside run window: ${row.id}`);
    if (!stamp || stamp.runId !== p.runId || stamp.startedAt !== row.startedAt || stamp.endedAt !== row.endedAt || !cleanBinding(stamp.source, inventory.harnessRevision) || !/^[a-f0-9]{64}$/.test(stamp.logSha256) || stamp.logSha256 !== stamp.log.sha256 || stamp.log.path !== row.logPath) problems.push(`missing source/log binding: ${row.id}`);
  }
  if (Object.keys(p.stepSources).some((id) => !expected.has(id))) problems.push("extra step source bindings");
  return problems;
}

export function mergedProvenance(...reports: GoldenReport[]): RunProvenance {
  const runIds = reports.flatMap((r) => r.provenance?.mode === "fresh" ? [r.provenance.runId] : r.provenance?.mode === "merged" ? r.provenance.runIds : []);
  return { schemaVersion: 1, mode: "merged", runIds: [...new Set(runIds)], acceptanceEligible: false };
}

/** Native envelope/receipt identity; history is deliberately not a fresh run. */
export function nativeRunProvenance(p: RunProvenance | undefined) {
  if (!p) return undefined;
  if (p.mode === "merged") return { fresh: false, merged: true, sourceReportCount: Math.max(2, p.runIds.length), runIds: p.runIds };
  return { id: p.runId, fresh: true, merged: false, sourceReportCount: 1, startedAt: p.startedAt, endedAt: p.endedAt, inventorySha256: p.inventorySha256 };
}
