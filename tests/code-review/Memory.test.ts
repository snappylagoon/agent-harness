import { describe, expect, test } from "bun:test";

import { FindingCategory, FindingSeverity, FindingState } from "../../packages/plugin-code-review/src/Names";
import { fingerprintOf } from "../../packages/plugin-code-review/src/Finding";
import { CarryAction, NOT_APPLIED_NOTE, carryOver, matchPrior, priorFindingsBlock, repeatSuppressed } from "../../packages/plugin-code-review/src/Memory";
import type { EarlierComment, NewFinding, PriorFinding } from "../../packages/plugin-code-review/src/Memory";

const nf = (extra: Partial<NewFinding> = {}): NewFinding => ({
  path: "src/a.ts", content: "The loop reads past the end of the array", existing_code: "for (i = 0; i <= n; i++)", category: FindingCategory.Bug, start_line: 10, end_line: 12, ...extra,
});
const prior = (id: string, extra: Partial<PriorFinding> = {}): PriorFinding => {
  const base = nf(extra as Partial<NewFinding>);
  return {
    id, path: base.path, category: base.category, content: base.content, existing_code: base.existing_code, start_line: base.start_line ?? 0, end_line: base.end_line ?? 0,
    fingerprint: fingerprintOf(base.path, base.category, base.existing_code ?? "", base.content), state: FindingState.Pending, ...extra,
  };
};

describe("matchPrior", () => {
  const rows: readonly (readonly [string, readonly NewFinding[], readonly PriorFinding[], readonly (string | null)[]])[] = [
    ["same fingerprint, line moved far", [nf({ start_line: 90, end_line: 91 })], [prior("p1")], ["p1"]],
    ["reworded content, same lines", [nf({ content: "something else entirely", existing_code: "other()" })], [prior("p1")], ["p1"]],
    ["reworded, moved, same words mostly", [nf({ existing_code: "", content: "The loop reads past the end of the array!", start_line: 50, end_line: 50 })], [prior("p1", { existing_code: "", start_line: 10, end_line: 12 })], ["p1"]],
    ["different path never matches", [nf({ path: "src/b.ts" })], [prior("p1")], [null]],
    ["different words, other lines: no match", [nf({ content: "Unrelated naming issue", existing_code: "x", start_line: 80, end_line: 80 })], [prior("p1")], [null]],
    ["one prior is claimed once", [nf(), nf()], [prior("p1")], ["p1", null]],
    ["tie goes to the smaller line distance", [nf({ start_line: 11, end_line: 11, existing_code: "z" , content: "q"})], [prior("p2", { start_line: 5, end_line: 11 }), prior("p1", { start_line: 11, end_line: 11 })], ["p1"]],
    ["full tie goes to the smaller id", [nf({ existing_code: "z", content: "q", start_line: 10, end_line: 12 })], [prior("pb", { start_line: 10, end_line: 12 }), prior("pa", { start_line: 10, end_line: 12 })], ["pa"]],
    ["no prior", [nf()], [], [null]],
  ];
  test.each(rows)("%s", (_l, news, priors, expected) => {
    expect(matchPrior(news, priors)).toEqual(expected);
  });
});

describe("carryOver", () => {
  const run = (state: FindingState, refound: boolean, complete = true, changed = true, capped = false) => {
    const out = carryOver([prior("p1", { state })], { refound: new Set(refound ? ["p1"] : []) }, complete, changed, capped)[0];
    if (out === undefined) throw new Error("carryOver returned no entry for the one prior");
    return out;
  };
  const rows: readonly (readonly [string, FindingState, boolean, boolean, boolean, boolean, CarryAction, FindingState])[] = [
    // label, state, refound, complete, changed, capped, action, next
    ["pending, re-found", FindingState.Pending, true, true, true, false, CarryAction.Keep, FindingState.Pending],
    ["confirmed, re-found", FindingState.Confirmed, true, true, true, false, CarryAction.Keep, FindingState.Confirmed],
    ["dismissed, re-found", FindingState.Dismissed, true, true, true, false, CarryAction.Suppress, FindingState.Dismissed],
    ["pending, all four gate conditions", FindingState.Pending, false, true, true, false, CarryAction.Resolve, FindingState.Removed],
    ["pending, ledger incomplete", FindingState.Pending, false, false, true, false, CarryAction.Keep, FindingState.Pending],
    ["pending, head unchanged", FindingState.Pending, false, true, false, false, CarryAction.Keep, FindingState.Pending],
    ["pending, capped run", FindingState.Pending, false, true, true, true, CarryAction.Keep, FindingState.Pending],
    ["confirmed has no remove edge", FindingState.Confirmed, false, true, true, false, CarryAction.Keep, FindingState.Confirmed],
    ["dismissed, not re-found", FindingState.Dismissed, false, true, true, false, CarryAction.Keep, FindingState.Dismissed],
    ["false positive, not re-found", FindingState.FalsePositive, false, true, true, false, CarryAction.Keep, FindingState.FalsePositive],
    ["applied, not re-found", FindingState.Applied, false, true, true, false, CarryAction.Keep, FindingState.Applied],
    ["removed, not re-found", FindingState.Removed, false, true, true, false, CarryAction.Keep, FindingState.Removed],
  ];
  test.each(rows)("%s", (_l, state, refound, complete, changed, capped, action, next) => {
    const out = run(state, refound, complete, changed, capped);
    expect([out.action, out.next]).toEqual([action, next]);
  });
  test("the refusal reason of the table is returned", () => {
    expect(run(FindingState.Confirmed, false).reason).toBe("remove in confirmed");
  });
});

describe("priorFindingsBlock", () => {
  test("no prior gives an empty string", () => expect(priorFindingsBlock([])).toBe(""));
  test("active and dismissed go to their own sections", () => {
    const block = priorFindingsBlock([prior("a1"), prior("d1", { state: FindingState.Dismissed })]);
    expect(block.indexOf("a1")).toBeLessThan(block.indexOf("never to raise again"));
    expect(block.indexOf("d1")).toBeGreaterThan(block.indexOf("never to raise again"));
  });
  test("the not-applied note is present", () => expect(priorFindingsBlock([prior("a1")])).toContain(NOT_APPLIED_NOTE));
  test("severity is shown when known", () => expect(priorFindingsBlock([prior("a1", { severity: FindingSeverity.High })])).toContain("bug high:"));
  test("a section is bounded and counts the rest", () => {
    const many = ["a", "b", "c", "d"].map((id) => prior(id));
    const block = priorFindingsBlock(many, { sectionMax: 3 });
    expect(block).toContain("1 more not shown");
    expect(block).not.toContain("- d ");
  });
  test("text is capped", () => expect(priorFindingsBlock([prior("a1", { content: "x".repeat(500) })], { textCap: 20 })).toContain("more characters not shown"));
  test("order is path, line, id", () => {
    const block = priorFindingsBlock([prior("z", { path: "b.ts" }), prior("y", { path: "a.ts", start_line: 20, end_line: 20 }), prior("x", { path: "a.ts", start_line: 5, end_line: 5 })]);
    expect(block.indexOf("- x ")).toBeGreaterThan(-1);
    expect(block.indexOf("- x ")).toBeLessThan(block.indexOf("- y "));
    expect(block.indexOf("- y ")).toBeLessThan(block.indexOf("- z "));
  });
});

describe("repeatSuppressed", () => {
  const comment = (extra: Partial<EarlierComment> = {}): EarlierComment => ({ path: "src/a.ts", body: "an old remark", start_line: 100, end_line: 100, ...extra });
  const cand = nf({ existing_code: "q", content: "Missing null check on the user", start_line: 10, end_line: 12 });
  const fp = fingerprintOf("src/a.ts", FindingCategory.Bug, "q", cand.content);
  const rows: readonly (readonly [string, EarlierComment, boolean])[] = [
    ["same fingerprint", comment({ fingerprint: fp }), true],
    ["overlapping lines, same category", comment({ start_line: 11, end_line: 11, category: FindingCategory.Bug }), true],
    ["overlapping lines, other category", comment({ start_line: 11, end_line: 11, category: FindingCategory.Security }), false],
    ["overlapping lines, no category known", comment({ start_line: 11, end_line: 11 }), false],
    ["same fingerprint, other path", comment({ path: "src/b.ts", fingerprint: fp }), false],
    ["similar text", comment({ body: "Missing null check on the user!" }), true],
    ["unrelated", comment(), false],
  ];
  test.each(rows)("%s", (_l, earlier, suppressed) => {
    expect(repeatSuppressed(cand, [earlier]).suppressed).toBe(suppressed);
  });
  test("the marker id in the body suppresses", () => {
    const e = comment({ body: "<!-- finding:abc123 --> text" });
    expect(repeatSuppressed({ ...cand, id: "abc123" }, [e]).by).toBe(e);
  });
});
