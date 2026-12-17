import { assertNever } from "@agent-harness/core";

import { AnchorSide, resolveLines } from "../../../packages/plugin-code-review/src/Anchor";
import { duplicateOf } from "../../../packages/plugin-code-review/src/Dedupe";
import { fingerprintOf, normalisePath } from "../../../packages/plugin-code-review/src/Finding";
import type { FiledFinding } from "../../../packages/plugin-code-review/src/Finding";
import { CiStatus, evaluateGate } from "../../../packages/plugin-code-review/src/Gate";
import type { GateFinding } from "../../../packages/plugin-code-review/src/Gate";
import { FindingState, GateState, ReviewDepth, ReviewState } from "../../../packages/plugin-code-review/src/Names";
import { selectFile } from "../../../packages/plugin-code-review/src/Select";
import { applyVerdicts, conservativeFilter } from "../../../packages/plugin-code-review/src/Verify";
import { EVAL_STAGES, EvalKind, EvalStage } from "./Types";
import type { EvalCase, EvalFunnel, EvalRow, FlagExpectation, Pipeline } from "./Types";

const HEAD_SHA = "eval-head";

/** A filed finding with its anchor side and fingerprint, so one list carries everything the later stages read. */
type Working = FiledFinding & { readonly side: AnchorSide; readonly fingerprint: string };

const noStages = (): Record<EvalStage, boolean> => ({
  [EvalStage.Found]: false, [EvalStage.Anchored]: false, [EvalStage.SurvivedFilter]: false, [EvalStage.SurvivedVerify]: false, [EvalStage.BlockedGate]: false,
});

const onPathAndCategory = (f: FiledFinding, e: FlagExpectation): boolean => f.path === e.path && f.category === e.category;
const onTarget = (f: Working, e: FlagExpectation): boolean =>
  onPathAndCategory(f, e) && f.side === e.side && (f.start_line ?? 0) <= e.endLine && e.startLine <= (f.end_line ?? 0);

/** The real pure stages for one case: select, normalise, anchor, dedupe, filter, verify, gate. */
function runCase(c: EvalCase, pipeline: Pipeline): EvalRow {
  const selected = selectFile(c.file).selected;
  const filed = selected ? pipeline.model(c).findings.map((f) => ({ ...f, path: normalisePath(f.path) })) : [];

  const anchored: Working[] = [];
  for (const f of filed) {
    const anchor = resolveLines(f.existing_code, c.diff, c.fileContent);
    const working: Working = {
      ...f,
      start_line: anchor?.start ?? 0,
      end_line: anchor?.end ?? 0,
      side: anchor?.side ?? AnchorSide.File,
      fingerprint: fingerprintOf(f.path, f.category, f.existing_code, f.content),
    };
    if (duplicateOf({ ...working, start_line: working.start_line ?? 0, end_line: working.end_line ?? 0 }, anchored.map((a) => ({ ...a, start_line: a.start_line ?? 0, end_line: a.end_line ?? 0 }))) === null) anchored.push(working);
  }

  const filtered = conservativeFilter(anchored, new Map(anchored.flatMap((f, i) => { const j = pipeline.judge(c, f, i); return j === undefined ? [] : [[i, j] as const]; }))).kept;
  const verified = applyVerdicts(filtered, new Map(filtered.map((f, i) => [i, pipeline.verifier(c, f, i)] as const))).kept;

  const gateFindings: GateFinding[] = verified.map((v) => ({ severity: v.finding.severity, category: v.finding.category, state: FindingState.Pending, verdict: v.verdict }));
  const gate = evaluateGate({
    ledger: { state: ReviewState.Complete, items: [{ path: c.file.path, failed: false }] },
    findings: gateFindings,
    ciStatus: CiStatus.Success,
    changedLines: 10,
    changedLineCap: 1000,
    riskyPathGlobs: [],
    depth: ReviewDepth.Standard,
    headSha: HEAD_SHA,
    currentHeadSha: HEAD_SHA,
  });
  const blocked = gate.state === GateState.Blocked;

  const base = { id: c.id, kind: c.kind, group: c.group, pairId: c.pairId };
  switch (c.kind) {
    case EvalKind.Clean:
      return { ...base, reached: noStages(), lostAt: null, falsePositive: blocked };
    case EvalKind.Flag: {
      const e = c.expect;
      const targetIndex = verified.findIndex((v) => onTarget(v.finding, e));
      const reached: Record<EvalStage, boolean> = {
        [EvalStage.Found]: filed.some((f) => onPathAndCategory(f, e)),
        [EvalStage.Anchored]: anchored.some((f) => onTarget(f, e)),
        [EvalStage.SurvivedFilter]: filtered.some((f) => onTarget(f, e)),
        [EvalStage.SurvivedVerify]: targetIndex >= 0,
        [EvalStage.BlockedGate]: blocked && targetIndex >= 0 && gate.blockingFindings.includes(gateFindings[targetIndex]!),
      };
      return { ...base, reached, lostAt: EVAL_STAGES.find((s) => !reached[s]) ?? null, falsePositive: false };
    }
    default:
      return assertNever(c);
  }
}

/** Runs every case through the real pure stages with the scripted pipeline and counts what reached each stage. Pure and synchronous. */
export function runEval(cases: readonly EvalCase[], pipeline: Pipeline): EvalFunnel {
  const rows = cases.map((c) => runCase(c, pipeline));
  const flags = rows.filter((r) => r.kind === EvalKind.Flag);
  const stages = Object.fromEntries(EVAL_STAGES.map((s) => [s, flags.filter((r) => r.reached[s]).length])) as Record<EvalStage, number>;
  return {
    rows,
    totals: { flagCases: flags.length, cleanCases: rows.length - flags.length, stages, falsePositives: rows.filter((r) => r.falsePositive).length },
  };
}
