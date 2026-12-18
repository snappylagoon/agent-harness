import type { FiledFinding } from "../../../packages/plugin-code-review/src/Finding";
import { FindingCategory, FindingSeverity, FindingVerdict } from "../../../packages/plugin-code-review/src/Names";
import type { Judgement, VerdictEntry } from "../../../packages/plugin-code-review/src/Verify";
import { CASES } from "./cases";
import { SAFE_PATH_QUOTE } from "./cases/Security";
import { EvalKind } from "./Types";
import type { EvalCase, Pipeline, ScriptedJudge, ScriptedModel, ScriptedVerifier } from "./Types";

/**
 * The scripted fake model: canned answers per case id, no model, no network. Each deviation from the plain "flag the bug, confirm
 * it, keep it" path is an intentional loss or a false positive, so every funnel stage is exercised:
 *  - null_deref_flag: the model misses the bug (lost at found)
 *  - shared_counter_flag: the model quotes code that is not in the diff (lost at anchored)
 *  - deleted_guard_flag: the judge wrongly proves the finding wrong (lost at survived_filter)
 *  - context_bug_flag: the verifier refutes a pre-existing bug (lost at survived_verify)
 *  - wrong_operator_flag: the finding is medium, so the gate does not block it (lost at blocked_gate)
 *  - sql_concat_flag: the verifier fails; the finding is kept
 */

const MISSED: ReadonlySet<string> = new Set(["null_deref_flag"]);
const WRONG_QUOTE: Readonly<Record<string, string>> = { shared_counter_flag: "inFlight++; // racy" };

const falsePositive = (c: EvalCase, quote: string, category: FindingCategory, severity: FindingSeverity): FiledFinding => ({
  path: c.file.path, content: `Scripted false positive on ${c.id}.`, existing_code: quote, category, severity,
});

/** The false positives the model files on Clean twins; the other twins get nothing. */
const FALSE_POSITIVES: Readonly<Record<string, FiledFinding>> = (() => {
  const by = (id: string): EvalCase => CASES.find((c) => c.id === id)!;
  return {
    off_by_one_clean: falsePositive(by("off_by_one_clean"), "for (let i = 0; i < items.length; i++) {", FindingCategory.Bug, FindingSeverity.High),
    path_traversal_clean: falsePositive(by("path_traversal_clean"), SAFE_PATH_QUOTE, FindingCategory.Security, FindingSeverity.High),
    shared_counter_clean: falsePositive(by("shared_counter_clean"), "inFlight += 1;", FindingCategory.Performance, FindingSeverity.Medium),
  };
})();

/** The canned findings per case id. */
export const SCRIPT: Readonly<Record<string, readonly FiledFinding[]>> = Object.fromEntries(
  CASES.map((c): [string, readonly FiledFinding[]] => {
    if (c.kind === EvalKind.Clean) {
      const fp = FALSE_POSITIVES[c.id];
      return [c.id, fp === undefined ? [] : [fp]];
    }
    if (MISSED.has(c.id)) return [c.id, []];
    const e = c.expect;
    return [c.id, [{ path: e.path, content: `Scripted bug on ${c.id}.`, existing_code: WRONG_QUOTE[c.id] ?? e.quote, category: e.category, severity: e.severity }]];
  }),
);

export const scriptedReviewer: ScriptedModel = (c) => ({ findings: SCRIPT[c.id] ?? [] });

const VERDICTS: Readonly<Record<string, VerdictEntry>> = {
  sql_concat_flag: { failed: true },
  context_bug_flag: { verdict: FindingVerdict.Refuted },
  shared_counter_clean: { verdict: FindingVerdict.Plausible },
};

/** Confirms the bug of a Flag case and refutes any finding on a Clean twin, except where VERDICTS says otherwise. */
export const scriptedVerifier: ScriptedVerifier = (c) => VERDICTS[c.id] ?? { verdict: c.kind === EvalKind.Flag ? FindingVerdict.Confirmed : FindingVerdict.Refuted };

const JUDGEMENTS: Readonly<Record<string, Judgement>> = {
  off_by_one_clean: { provenWrong: true, reason: "the loop bound is correct" },
  // a security finding is a protected topic: the filter keeps it although it is judged wrong
  path_traversal_clean: { provenWrong: true, reason: "the name is reduced to its base name" },
  deleted_guard_flag: { provenWrong: true, reason: "scripted: the guard looks redundant" },
};

export const scriptedJudge: ScriptedJudge = (c) => JUDGEMENTS[c.id];

export const SCRIPTED_PIPELINE: Pipeline = { model: scriptedReviewer, verifier: scriptedVerifier, judge: scriptedJudge };
