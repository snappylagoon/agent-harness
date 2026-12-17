import { describe, expect, test } from "bun:test";
import { BlockingReason, CommitStatusState, FindingState, GateState, ReviewState } from "../../packages/plugin-code-review/src/Names";
import {
  commitStatusPayload,
  idMarker,
  parseMarker,
  planPosting,
  planSummary,
  plannedOf,
  renderComment,
  stickySummary,
  summaryMarker,
  SummaryAction,
  SummaryReason,
  MarkerKind,
  verifyPosted,
  type ExistingComment,
  type GateView,
  type PostFinding,
} from "../../packages/plugin-code-review/src/Post";

const DIFF = "@@ -1,2 +1,4 @@\n a\n+b\n+c\n d\n";
const diffs = { "a.ts": DIFF };
const f = (id: string, over: Partial<PostFinding> = {}): PostFinding => ({ id, path: "a.ts", start_line: 2, end_line: 2, severity: "high", category: "bug", state: FindingState.Pending, content: "text", ...over });
const opts = { maxInline: 10, severityFloor: "medium" };
const own = (body: string, id = "c1"): ExistingComment => ({ id, body, path: "a.ts", line: 2, authoredByPlugin: true });
const gate = (state: GateState, over: Partial<GateView> = {}): GateView => ({ state, blocking: [], ...over });

describe("markers", () => {
  test("round trip", () => {
    expect(parseMarker(`x\n${idMarker("f_1")}`)).toEqual({ kind: MarkerKind.Finding, id: "f_1" });
    expect(parseMarker(summaryMarker("r-1"))).toEqual({ kind: MarkerKind.Summary, id: "r-1" });
  });
  test.each([
    ["none", "hello"],
    ["bad kind", "<!-- code-review:other:x -->"],
    ["no spaces", "<!--code-review:finding:x-->"],
    ["empty id", "<!-- code-review:finding: -->"],
    ["two markers", `${idMarker("a")}${idMarker("b")}`],
  ])("rejects %s", (_n, body) => expect(parseMarker(body)).toBeNull());
});

describe("planPosting routing", () => {
  test.each([
    ["low below floor", f("1", { severity: "low" }), SummaryReason.BelowFloor],
    ["line not in diff", f("1", { start_line: 9, end_line: 9 }), SummaryReason.PlacementFailed],
    ["file level", f("1", { start_line: 0, end_line: 0 }), SummaryReason.PlacementFailed],
    ["unknown path", f("1", { path: "z.ts" }), SummaryReason.PlacementFailed],
    ["dismissed", f("1", { state: FindingState.Dismissed }), SummaryReason.NotShown],
  ])("%s goes to the summary", (_n, finding, reason) => {
    const plan = planPosting([finding], [], diffs, opts);
    expect(plan.create).toHaveLength(0);
    expect(plan.toSummary).toEqual([{ finding, reason }]);
  });
  test("cap overflow keeps the most serious", () => {
    const plan = planPosting([f("m", { severity: "medium" }), f("c", { severity: "critical" })], [], diffs, { ...opts, maxInline: 1 });
    expect(plan.create.map((c) => c.findingId)).toEqual(["c"]);
    expect(plan.toSummary).toEqual([{ finding: expect.objectContaining({ id: "m" }), reason: SummaryReason.OverCap }]);
  });
  test("multi-line finding sets startLine", () => {
    expect(planPosting([f("1", { start_line: 2, end_line: 3 })], [], diffs, opts).create[0]).toMatchObject({ line: 3, startLine: 2 });
  });
});

describe("planPosting existing comments", () => {
  const finding = f("1");
  test("same body is skipped", () => {
    const plan = planPosting([finding], [own(renderComment(finding))], diffs, opts);
    expect(plan.skip.map((s) => s.commentId)).toEqual(["c1"]);
  });
  test("changed body is updated, not recreated", () => {
    const plan = planPosting([finding], [own(`old\n${idMarker("1")}`)], diffs, opts);
    expect(plan.update.map((u) => u.commentId)).toEqual(["c1"]);
    expect(plan.create).toHaveLength(0);
  });
  test("a foreign comment with our marker is never updated", () => {
    const plan = planPosting([finding], [{ ...own(renderComment(finding)), authoredByPlugin: false }], diffs, opts);
    expect(plan.update).toHaveLength(0);
    expect(plan.create).toHaveLength(1);
  });
  test("a comment of a vanished finding is left alone", () => {
    const plan = planPosting([], [own(renderComment(finding))], diffs, opts);
    expect(Object.keys(plan).sort()).toEqual(["create", "skip", "toSummary", "update"]);
    expect(plannedOf(plan)).toHaveLength(0);
  });
});

test("a model-written marker is stripped and a mention neutralised", () => {
  const body = renderComment(f("1", { content: `hi @bob <!-- code-review:finding:evil --> and <!-- code-review:summary:x` }));
  expect(parseMarker(body)).toEqual({ kind: MarkerKind.Finding, id: "1" });
  expect(body).toContain("`@bob`");
});

describe("sticky summary", () => {
  const review = { id: "r1", title: "Review", state: ReviewState.Complete, items: [] };
  const { body, marker } = stickySummary(review, gate(GateState.Blocked, { blocking: [{ reason: BlockingReason.Finding }] }), [], [{ finding: f("1", { severity: "low" }), reason: SummaryReason.BelowFloor }]);
  test("starts with the marker and has the gate line and overflow", () => {
    expect(body.startsWith(marker)).toBe(true);
    expect(body).toContain("Gate: blocked. Blocking reasons: 1.");
    expect(body).toContain("below the severity floor");
  });
  test.each([
    ["create when absent", [] as ExistingComment[], SummaryAction.Create],
    ["skip when identical", [own(body, "s")], SummaryAction.Skip],
    ["update when changed", [own(`old ${marker}`, "s")], SummaryAction.Update],
    ["create when not ours", [{ ...own(body, "s"), authoredByPlugin: false }], SummaryAction.Create],
  ])("%s", (_n, existing, action) => expect(planSummary(existing, body).action).toBe(action));
});

describe("verifyPosted", () => {
  const plan = planPosting([f("1")], [], diffs, opts);
  const planned = plannedOf(plan);
  const good = { id: "c9", body: planned[0]!.body, path: "a.ts", line: 2, authoredByPlugin: true };
  test("ok", () => expect(verifyPosted(planned, [good]).ok).toBe(true));
  test("empty read-back is missing", () => expect(verifyPosted(planned, [])).toEqual({ ok: false, missing: ["1"], altered: [] }));
  test("changed body is altered", () => expect(verifyPosted(planned, [{ ...good, body: `x\n${idMarker("1")}` }]).altered).toEqual(["1"]));
  test("moved line is altered", () => expect(verifyPosted(planned, [{ ...good, line: 3 }]).altered).toEqual(["1"]));
});

describe("commitStatusPayload", () => {
  test.each([
    [GateState.Passed, CommitStatusState.Success],
    [GateState.Waived, CommitStatusState.Success],
    [GateState.Blocked, CommitStatusState.Failure],
    [GateState.Error, CommitStatusState.Error],
    [GateState.Pending, CommitStatusState.Pending],
    [GateState.Evaluating, CommitStatusState.Pending],
  ])("%s maps to %s", (state, expected) => expect(commitStatusPayload(gate(state), "review").state).toBe(expected));
  test("a waived description names the waiver", () => expect(commitStatusPayload(gate(GateState.Waived, { waivedBy: "ann" }), "c").description).toContain("waived by ann"));
  test("description is at most 140 characters on one line", () => {
    const d = commitStatusPayload(gate(GateState.Waived, { waiverReason: `${"é".repeat(200)}\nx` }), "c").description;
    expect(Array.from(d).length).toBe(140);
    expect(d.endsWith("\u2026")).toBe(true);
    expect(d).not.toContain("\n");
  });
  test("target_url only when given", () => {
    expect("target_url" in commitStatusPayload(gate(GateState.Passed), "c")).toBe(false);
    expect(commitStatusPayload(gate(GateState.Passed), "c", "https://x.test").target_url).toBe("https://x.test");
  });
});
