import { describe, expect, test } from "bun:test";

import { FindingCategory, FindingSeverity, FindingVerdict } from "../../packages/plugin-code-review/src/Names";
import type { FiledFinding } from "../../packages/plugin-code-review/src/Finding";
import {
  DEFAULT_PROTECTED_TOPICS, EVIDENCE_MAX_CALLERS, EVIDENCE_TOTAL_CUT, adversaryTargets, applyVerdicts, balanced, buildEvidencePack, conservativeFilter,
  fixUsable, stripUnusableFix,
} from "../../packages/plugin-code-review/src/Verify";
import type { EvidenceReader, Judgement, VerdictEntry } from "../../packages/plugin-code-review/src/Verify";

const f = (extra: Partial<FiledFinding> = {}): FiledFinding => ({
  path: "src/a.ts", content: "problem", existing_code: "const x = load(a);", category: FindingCategory.Bug, severity: FindingSeverity.Medium, start_line: 20, end_line: 22, ...extra,
});

describe("applyVerdicts: only an explicit refuted drops", () => {
  const rows: readonly (readonly [string, VerdictEntry | undefined, boolean, boolean])[] = [
    ["confirmed keeps", { verdict: FindingVerdict.Confirmed }, true, false],
    ["plausible keeps and marks", { verdict: FindingVerdict.Plausible }, true, true],
    ["refuted drops", { verdict: FindingVerdict.Refuted }, false, false],
    ["failed verifier keeps", { failed: true }, true, true],
    ["missing verdict keeps", undefined, true, true],
  ];
  test.each(rows)("%s", (_n, entry, isKept, plausible) => {
    const out = applyVerdicts([f()], new Map(entry === undefined ? [] : [[0, entry]]));
    expect(out.kept.length).toBe(isKept ? 1 : 0);
    expect(out.dropped.length).toBe(isKept ? 0 : 1);
    if (isKept) expect(out.kept[0]?.plausible).toBe(plausible);
  });
  test("verdicts are keyed by index", () => {
    const out = applyVerdicts([f({ content: "a" }), f({ content: "b" })], new Map([[1, { verdict: FindingVerdict.Refuted } as VerdictEntry]]));
    expect(out.dropped.map((d) => d.content)).toEqual(["b"]);
  });
});

describe("conservativeFilter", () => {
  const wrong: Judgement = { provenWrong: true, reason: "diff shows a guard" };
  const rows: readonly (readonly [string, Partial<FiledFinding>, Judgement | undefined, boolean])[] = [
    ["proven wrong is removed", {}, wrong, true],
    ["not proven wrong stays", {}, { provenWrong: false, reason: "" }, false],
    ["missing judgement stays", {}, undefined, false],
    ["critical is never removed", { severity: FindingSeverity.Critical }, wrong, false],
    ["security is never removed", { category: FindingCategory.Security }, wrong, false],
  ];
  test.each(rows)("%s", (_n, extra, judgement, removed) => {
    const out = conservativeFilter([f(extra)], new Map(judgement === undefined ? [] : [[0, judgement]]));
    expect(out.removed.length).toBe(removed ? 1 : 0);
    expect(out.kept.length).toBe(removed ? 0 : 1);
  });
  test("protected topics are the caller's list, case-insensitive", () => {
    const out = conservativeFilter([f({ category: FindingCategory.Performance })], new Map([[0, wrong]]), ["PERFORMANCE"]);
    expect(out.kept.length).toBe(1);
  });
  test("the default list has the four topics", () => {
    expect([...DEFAULT_PROTECTED_TOPICS]).toEqual(["memory_safety", "concurrency", "compatibility", "security"]);
  });
});

describe("buildEvidencePack", () => {
  const reader = (over: Partial<EvidenceReader> = {}): EvidenceReader & { calls: [number, number][] } => {
    const calls: [number, number][] = [];
    return {
      calls,
      readLines: (_p, from, to) => { calls.push([from, to]); return "line"; },
      grep: () => [{ path: "src/b.ts", line: 3, text: "  load(b)" }],
      hunkFor: () => "@@ -1 +1 @@\n+x",
      ...over,
    };
  };
  test("reads 10 lines around the finding", () => {
    const r = reader();
    buildEvidencePack(f(), r);
    expect(r.calls[0]).toEqual([10, 32]);
  });
  test("the start is clamped to line 1", () => {
    const r = reader();
    buildEvidencePack(f({ start_line: 3, end_line: 3 }), r);
    expect(r.calls[0]).toEqual([1, 13]);
  });
  test("callers come from grep of the symbol; the finding's own lines are skipped", () => {
    const pack = buildEvidencePack(f(), reader({ grep: () => [{ path: "src/a.ts", line: 21, text: "load(a)" }, { path: "src/b.ts", line: 3, text: " load(b) " }] }));
    expect(pack.parts.symbol).toBe("load");
    expect(pack.parts.callers).toEqual([{ path: "src/b.ts", line: 3, text: "load(b)" }]);
  });
  test("callers are bounded", () => {
    const hits = Array.from({ length: 40 }, (_, i) => ({ path: "x.ts", line: i + 1, text: "load()" }));
    expect(buildEvidencePack(f(), reader({ grep: () => hits })).parts.callers.length).toBe(EVIDENCE_MAX_CALLERS);
  });
  test("total size is bounded", () => {
    const big = "y".repeat(100_000);
    const pack = buildEvidencePack(f(), reader({ readLines: () => big, hunkFor: () => big }));
    expect(pack.text.length).toBeLessThanOrEqual(EVIDENCE_TOTAL_CUT + 100);
  });
  test("a missing hunk and empty code are tolerated", () => {
    const pack = buildEvidencePack(f({ existing_code: "{ }" }), reader({ readLines: () => "", hunkFor: () => undefined }));
    expect(pack.parts.hunk).toBeNull();
    expect(pack.parts.symbol).toBeNull();
    expect(pack.text).toContain("(not available)");
  });
  test("it is deterministic", () => {
    expect(buildEvidencePack(f(), reader()).text).toBe(buildEvidencePack(f(), reader()).text);
  });
});

describe("adversaryTargets", () => {
  const sev = (severity: FindingSeverity, n: number): FiledFinding[] => Array.from({ length: n }, (_, i) => f({ severity, content: `${severity}${i}` }));
  test("no cap: every critical and high finding is a target, none unchecked", () => {
    const out = adversaryTargets([...sev(FindingSeverity.High, 30), ...sev(FindingSeverity.Critical, 20)]);
    expect(out.targets.length).toBe(50);
    expect(out.unchecked).toEqual([]);
  });
  test("medium and low are never targets", () => {
    const out = adversaryTargets([...sev(FindingSeverity.Medium, 3), ...sev(FindingSeverity.Low, 3)], 1);
    expect(out.targets.length + out.unchecked.length).toBe(0);
  });
  test("critical comes before high", () => {
    const out = adversaryTargets([...sev(FindingSeverity.High, 1), ...sev(FindingSeverity.Critical, 1)]);
    expect(out.targets.map((t) => t.severity)).toEqual([FindingSeverity.Critical, FindingSeverity.High]);
  });
  test("a cap returns the overflow as unchecked", () => {
    const out = adversaryTargets(sev(FindingSeverity.High, 5), 2);
    expect(out.targets.length).toBe(2);
    expect(out.unchecked.length).toBe(3);
  });
});

describe("fixUsable", () => {
  const rows: readonly (readonly [string, string | undefined, boolean])[] = [
    ["undefined", undefined, false],
    ["whitespace only", "  \n ", false],
    ["same as the existing code, trimmed", "  const x = load(a);  ", false],
    ["same lines with other indentation", "\n  const x = load(a);\n", false],
    ["unbalanced paren", "const x = load(b;", false],
    ["unclosed brace", "if (a) {", false],
    ["extra closer", "a)", false],
    ["unterminated quote", "const s = 'abc;", false],
    ["a fine change", "const x = load(b);", true],
    ["bracket inside a string is ignored", 'const s = "(";', true],
    ["escaped quote in a string", String.raw`const s = "a\"(";`, true],
    ["multi-line template literal", "const s = `a\n(b`;", true],
  ];
  test.each(rows)("%s", (_n, fix, usable) => {
    expect(fixUsable(f(fix === undefined ? {} : { suggestion_code: fix }))).toBe(usable);
  });
  test("balanced on its own", () => {
    expect(balanced("{ [ ( ) ] }")).toBe(true);
    expect(balanced("{ ( ] }")).toBe(false);
  });
});

describe("stripUnusableFix", () => {
  test("an unusable fix is removed; the comment and the other fields stay", () => {
    const input = f({ suggestion_code: "load(" });
    const out = stripUnusableFix(input);
    expect("suggestion_code" in out).toBe(false);
    expect(out).toEqual({ path: input.path, content: input.content, existing_code: input.existing_code, category: input.category, severity: input.severity, start_line: 20, end_line: 22 });
  });
  test("a usable fix returns the same object", () => {
    const input = f({ suggestion_code: "const x = load(b);" });
    expect(stripUnusableFix(input)).toBe(input);
  });
});
