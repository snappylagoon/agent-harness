import { describe, expect, test } from "bun:test";

import {
  CiStatus, GATE_RULES, GATE_STATUS_CONTEXT, STATUS_DESCRIPTION_MAX, applyWaiver, evaluateGate, gateStep, newGate,
  type GateCounts, type GateEventInput, type GateFinding, type GateInput, type GateMachine, type Waiver,
} from "../../packages/plugin-code-review/src/Gate";
import {
  BlockingReason, CommitStatusState, FindingCategory, FindingSeverity, FindingState, FindingVerdict, GateEvent, GateState, ReviewDepth, ReviewState,
} from "../../packages/plugin-code-review/src/Names";

const SHA = "aaa111";
const MEMBER = { isProjectMember: true };
const counts: GateCounts = { bySeverity: { critical: 1, high: 0, medium: 0, low: 0 }, failedFiles: 0 };
const waiver: Waiver = { actor: "ana", reason: "accepted risk", at: "2026-12-17T10:00:00Z", headSha: SHA };

const pending = newGate(SHA);
const evaluating = (ledger: ReviewState): GateMachine => ({ state: GateState.Evaluating, headSha: SHA, ledger });
const passed: GateMachine = { state: GateState.Passed, headSha: SHA, description: "passed" };
const blocked: GateMachine = { state: GateState.Blocked, headSha: SHA, reasons: [BlockingReason.Finding], counts };
const waived: GateMachine = { state: GateState.Waived, headSha: SHA, waiver };
const errored: GateMachine = { state: GateState.Error, headSha: SHA, message: "x" };

describe("gateStep legal rows", () => {
  const rows: [string, GateMachine, GateEventInput, GateState, CommitStatusState | null, string | null][] = [
    ["pending + final ok (complete)", pending, { kind: GateEvent.ReviewFinalOk, ledger: ReviewState.Complete }, GateState.Evaluating, null, null],
    ["pending + final ok (partial)", pending, { kind: GateEvent.ReviewFinalOk, ledger: ReviewState.Partial }, GateState.Evaluating, null, null],
    ["pending + final failed (failed)", pending, { kind: GateEvent.ReviewFinalFailed, ledger: ReviewState.Failed }, GateState.Error, CommitStatusState.Error, null],
    ["pending + final failed (cancelled)", pending, { kind: GateEvent.ReviewFinalFailed, ledger: ReviewState.Cancelled }, GateState.Error, CommitStatusState.Error, null],
    ["pending + final skipped", pending, { kind: GateEvent.ReviewFinalSkipped, ledger: ReviewState.Skipped }, GateState.Passed, CommitStatusState.Success, "skipped"],
    ["evaluating + rules pass", evaluating(ReviewState.Complete), { kind: GateEvent.RulesPass, partialFiles: [] }, GateState.Passed, CommitStatusState.Success, "passed"],
    ["evaluating partial + rules pass", evaluating(ReviewState.Partial), { kind: GateEvent.RulesPass, partialFiles: ["a.ts", "b.ts"] }, GateState.Passed, CommitStatusState.Success, "partial"],
    ["evaluating + rules block", evaluating(ReviewState.Complete), { kind: GateEvent.RulesBlock, reasons: [BlockingReason.Finding], counts }, GateState.Blocked, CommitStatusState.Failure, "1 critical"],
    ["evaluating + rules error", evaluating(ReviewState.Complete), { kind: GateEvent.RulesError, message: "boom" }, GateState.Error, CommitStatusState.Error, "boom"],
    ["blocked + waive", blocked, { kind: GateEvent.Waive, waiver }, GateState.Waived, CommitStatusState.Success, "waived"],
    ["error + rerun", errored, { kind: GateEvent.Rerun }, GateState.Pending, null, null],
    ["pending + new head", pending, { kind: GateEvent.NewHead, headSha: "bbb" }, GateState.Pending, null, null],
    ["evaluating + new head", evaluating(ReviewState.Complete), { kind: GateEvent.NewHead, headSha: "bbb" }, GateState.Pending, null, null],
    ["passed + new head", passed, { kind: GateEvent.NewHead, headSha: "bbb" }, GateState.Pending, null, null],
    ["blocked + new head", blocked, { kind: GateEvent.NewHead, headSha: "bbb" }, GateState.Pending, null, null],
    ["waived + new head", waived, { kind: GateEvent.NewHead, headSha: "bbb" }, GateState.Pending, null, null],
    ["error + new head", errored, { kind: GateEvent.NewHead, headSha: "bbb" }, GateState.Pending, null, null],
  ];
  test.each(rows)("%s", (_name, from, event, to, status, text) => {
    const step = gateStep(from, event, MEMBER);
    expect(step.applied).toBe(true);
    expect(step.state.state).toBe(to);
    expect(step.status?.state ?? null).toBe(status);
    if (text !== null) expect(step.status?.description).toContain(text);
  });

  test("a new head yields a machine for the new sha", () => {
    expect(gateStep(blocked, { kind: GateEvent.NewHead, headSha: "bbb" }, MEMBER).state).toEqual(newGate("bbb"));
  });
});

describe("gateStep illegal pairs", () => {
  const machines: [string, GateMachine][] = [["pending", pending], ["evaluating", evaluating(ReviewState.Complete)], ["passed", passed], ["blocked", blocked], ["waived", waived], ["error", errored]];
  const events: [GateEvent, GateEventInput][] = [
    [GateEvent.ReviewFinalOk, { kind: GateEvent.ReviewFinalOk, ledger: ReviewState.Complete }],
    [GateEvent.ReviewFinalFailed, { kind: GateEvent.ReviewFinalFailed, ledger: ReviewState.Failed }],
    [GateEvent.ReviewFinalSkipped, { kind: GateEvent.ReviewFinalSkipped, ledger: ReviewState.Skipped }],
    [GateEvent.RulesPass, { kind: GateEvent.RulesPass, partialFiles: [] }],
    [GateEvent.RulesBlock, { kind: GateEvent.RulesBlock, reasons: [BlockingReason.Finding], counts }],
    [GateEvent.RulesError, { kind: GateEvent.RulesError, message: "x" }],
    [GateEvent.Waive, { kind: GateEvent.Waive, waiver }],
    [GateEvent.Rerun, { kind: GateEvent.Rerun }],
  ];
  const legalFrom: Record<string, string> = {
    [GateEvent.ReviewFinalOk]: "pending", [GateEvent.ReviewFinalFailed]: "pending", [GateEvent.ReviewFinalSkipped]: "pending", [GateEvent.RulesPass]: "evaluating",
    [GateEvent.RulesBlock]: "evaluating", [GateEvent.RulesError]: "evaluating", [GateEvent.Waive]: "blocked", [GateEvent.Rerun]: "error",
  };
  const pairs = events.flatMap(([kind, event]) => machines.filter(([name]) => name !== legalFrom[kind]).map(([name, machine]) => [`${kind} in ${name}`, machine, event] as const));
  test.each(pairs)("%s", (name, machine, event) => {
    const step = gateStep(machine, event, MEMBER);
    expect(step.applied).toBe(false);
    expect(step.state).toBe(machine);
    expect(step.reason).toBe(name);
    expect(step.status).toBeNull();
  });
});

describe("gateStep guard failures", () => {
  const rows: [string, GateMachine, GateEventInput, { isProjectMember: boolean }][] = [
    ["final ok with a failed ledger", pending, { kind: GateEvent.ReviewFinalOk, ledger: ReviewState.Failed }, MEMBER],
    ["final failed with a complete ledger", pending, { kind: GateEvent.ReviewFinalFailed, ledger: ReviewState.Complete }, MEMBER],
    ["final skipped with a complete ledger", pending, { kind: GateEvent.ReviewFinalSkipped, ledger: ReviewState.Complete }, MEMBER],
    ["partial pass without files", evaluating(ReviewState.Partial), { kind: GateEvent.RulesPass, partialFiles: [] }, MEMBER],
    ["block without reasons", evaluating(ReviewState.Complete), { kind: GateEvent.RulesBlock, reasons: [], counts }, MEMBER],
    ["waive with an empty reason", blocked, { kind: GateEvent.Waive, waiver: { ...waiver, reason: "  " } }, MEMBER],
    ["waive with an empty actor", blocked, { kind: GateEvent.Waive, waiver: { ...waiver, actor: "" } }, MEMBER],
    ["waive for another head", blocked, { kind: GateEvent.Waive, waiver: { ...waiver, headSha: "zzz" } }, MEMBER],
    ["waive by a non-member", blocked, { kind: GateEvent.Waive, waiver }, { isProjectMember: false }],
    ["new head with the same sha", passed, { kind: GateEvent.NewHead, headSha: SHA }, MEMBER],
    ["new head with an empty sha", passed, { kind: GateEvent.NewHead, headSha: " " }, MEMBER],
  ];
  test.each(rows)("%s", (_name, machine, event, context) => {
    const step = gateStep(machine, event, context);
    expect(step.applied).toBe(false);
    expect(step.state).toBe(machine);
    expect(step.reason).not.toBeNull();
  });
});

describe("evaluateGate", () => {
  const base: GateInput = {
    ledger: { state: ReviewState.Complete, items: [] },
    findings: [],
    ciStatus: CiStatus.Success,
    changedLines: 10,
    changedLineCap: 100,
    riskyPathGlobs: ["src/auth/**"],
    depth: ReviewDepth.Standard,
    headSha: SHA,
    currentHeadSha: SHA,
  };
  const finding = (over: Partial<GateFinding>): GateFinding => ({ severity: FindingSeverity.Medium, category: FindingCategory.Bug, state: FindingState.Confirmed, ...over });
  const run = (over: Partial<GateInput>) => evaluateGate({ ...base, ...over });

  test("a clean review passes", () => {
    const out = run({});
    expect(out.state).toBe(GateState.Passed);
    expect(out.status).toEqual({ state: CommitStatusState.Success, description: "passed", context: GATE_STATUS_CONTEXT });
  });

  const findingRows: [string, GateFinding, boolean][] = [
    ["bar blocking", finding({ blocking: true }), true],
    ["bar not blocking, critical severity", finding({ blocking: false, severity: FindingSeverity.Critical }), false],
    ["unclassified critical falls back to severity", finding({ severity: FindingSeverity.Critical }), true],
    ["unclassified high falls back to severity", finding({ severity: FindingSeverity.High }), true],
    ["unclassified medium does not block", finding({ severity: FindingSeverity.Medium }), false],
    ["refuted never blocks", finding({ blocking: true, verdict: FindingVerdict.Refuted }), false],
    ["refuted never blocks even with the model flag", finding({ modelBlocking: true, verdict: FindingVerdict.Refuted }), false],
    ["dismissed never blocks", finding({ blocking: true, state: FindingState.Dismissed }), false],
    ["false positive never blocks", finding({ blocking: true, state: FindingState.FalsePositive }), false],
    ["removed never blocks", finding({ blocking: true, state: FindingState.Removed }), false],
    ["applied never blocks", finding({ blocking: true, state: FindingState.Applied }), false],
    ["model flag adds a block", finding({ blocking: false, modelBlocking: true }), true],
    ["model flag false does not unblock", finding({ blocking: true, modelBlocking: false }), true],
  ];
  test.each(findingRows)("finding: %s", (_name, f, blocks) => {
    const out = run({ findings: [f] });
    expect(out.state).toBe(blocks ? GateState.Blocked : GateState.Passed);
    if (blocks) expect(out.reasons).toEqual([BlockingReason.Finding]);
  });

  test("counts blocking findings by severity", () => {
    const out = run({ findings: [finding({ severity: FindingSeverity.High, blocking: true }), finding({ severity: FindingSeverity.High, blocking: true })] });
    expect(out.counts.bySeverity.high).toBe(2);
    expect(out.status.description).toContain("2 high");
  });

  const ciRows: [ReviewDepth, CiStatus, boolean][] = [
    [ReviewDepth.Quick, CiStatus.Failure, false],
    [ReviewDepth.Standard, CiStatus.Failure, true],
    [ReviewDepth.Deep, CiStatus.Failure, true],
    [ReviewDepth.Standard, CiStatus.Pending, false],
    [ReviewDepth.Standard, CiStatus.Unknown, false],
  ];
  test.each(ciRows)("ci at %s is %s: blocks %p", (depth, ciStatus, blocks) => {
    const out = run({ depth, ciStatus, headSha: SHA });
    expect(out.state).toBe(blocks ? GateState.Blocked : GateState.Passed);
    if (blocks) expect(out.reasons).toEqual([BlockingReason.CiFailed]);
  });

  test.each([CiStatus.Pending, CiStatus.Unknown])("a %s CI status is named in the description", (ciStatus) => {
    expect(run({ ciStatus }).status.description).toContain(ciStatus);
  });

  const failedRisky = { state: ReviewState.Partial, items: [{ path: "src/auth/login.ts", failed: true }] };
  test.each([[ReviewDepth.Quick, false], [ReviewDepth.Standard, false], [ReviewDepth.Deep, true]] as const)("failed risky file at %s blocks: %p", (depth, blocks) => {
    const out = run({ depth, ledger: failedRisky });
    expect(out.state).toBe(blocks ? GateState.Blocked : GateState.Passed);
    if (blocks) expect(out.reasons).toEqual([BlockingReason.RiskyPathUnreviewed]);
  });

  test("a failed file off the risky paths does not block at deep", () => {
    expect(run({ depth: ReviewDepth.Deep, ledger: { state: ReviewState.Partial, items: [{ path: "docs/a.md", failed: true }] } }).state).toBe(GateState.Passed);
  });

  const sizeRows: [ReviewDepth, ReviewState, boolean][] = [
    [ReviewDepth.Quick, ReviewState.Partial, false],
    [ReviewDepth.Standard, ReviewState.Partial, true],
    [ReviewDepth.Standard, ReviewState.Complete, false],
  ];
  test.each(sizeRows)("oversize at %s with a %s ledger blocks: %p", (depth, state, blocks) => {
    const out = run({ depth, changedLines: 500, ledger: { state, items: [] } });
    expect(out.state).toBe(blocks ? GateState.Blocked : GateState.Passed);
    if (blocks) expect(out.reasons).toEqual([BlockingReason.OversizeIncomplete]);
  });

  test("a partial ledger passes with 'partial' and the files named", () => {
    const out = run({ ledger: { state: ReviewState.Partial, items: [{ path: "a.ts", failed: true }, { path: "b.ts", failed: true }] } });
    expect(out.state).toBe(GateState.Passed);
    expect(out.status.description).toContain("partial");
    expect(out.status.description).toContain("a.ts, b.ts");
  });

  test("a skipped ledger passes with 'skipped'", () => {
    const out = run({ ledger: { state: ReviewState.Skipped, items: [] } });
    expect(out.state).toBe(GateState.Passed);
    expect(out.status.description).toContain("skipped");
  });

  test.each([ReviewState.Failed, ReviewState.Cancelled])("a %s ledger is an error, never passed", (state) => {
    const out = run({ ledger: { state, items: [] } });
    expect(out.state).toBe(GateState.Error);
    expect(out.reasons).toEqual([BlockingReason.LedgerFailed]);
    expect(out.status.state).toBe(CommitStatusState.Error);
  });

  test.each([ReviewState.Selecting, ReviewState.Running])("a %s ledger is an error", (state) => {
    expect(run({ ledger: { state, items: [] } }).state).toBe(GateState.Error);
  });

  test.each([[ReviewDepth.Deep, GateState.Error], [ReviewDepth.Standard, GateState.Passed]] as const)("a stale head at %s gives %s", (depth, state) => {
    const out = run({ depth, currentHeadSha: "bbb222" });
    expect(out.state).toBe(state);
    if (state === GateState.Error) expect(out.status.description).toContain("stale");
  });

  test("the gate rules table matches the depths", () => {
    expect(GATE_RULES).toEqual({
      quick: { ci: false, size: false, riskyPaths: false, stale: false },
      standard: { ci: true, size: true, riskyPaths: false, stale: false },
      deep: { ci: true, size: true, riskyPaths: true, stale: true },
    });
  });

  test("a valid waiver on the same head turns a block into waived", () => {
    const out = run({ ciStatus: CiStatus.Failure, waiver });
    expect(out.state).toBe(GateState.Waived);
    expect(out.status.state).toBe(CommitStatusState.Success);
  });

  test("a waiver of another head leaves the block", () => {
    expect(run({ ciStatus: CiStatus.Failure, waiver: { ...waiver, headSha: "zzz" } }).state).toBe(GateState.Blocked);
  });

  describe("fails closed", () => {
    const throwing = { ...base };
    Object.defineProperty(throwing, "findings", { get() { throw new Error("getter boom"); } });
    const rows: [string, unknown][] = [
      ["not an object", "nope"],
      ["null", null],
      ["findings not an array", { ...base, findings: {} }],
      ["NaN changed lines", { ...base, changedLines: Number.NaN }],
      ["missing head sha", { ...base, headSha: undefined }],
      ["unknown depth", { ...base, depth: "ultra" }],
      ["unknown ci status", { ...base, ciStatus: "green" }],
      ["unknown severity", { ...base, findings: [{ severity: "huge", category: FindingCategory.Bug, state: FindingState.Confirmed }] }],
      ["unknown ledger state", { ...base, ledger: { state: "weird", items: [] } }],
      ["a throwing getter", throwing],
    ];
    test.each(rows)("%s", (_name, input) => {
      const out = evaluateGate(input as GateInput);
      expect(out.state).toBe(GateState.Error);
      expect(out.status.state).toBe(CommitStatusState.Error);
      expect(out.status.description.startsWith("gate error:")).toBe(true);
    });
  });

  test("a long description is cut to the maximum with an ellipsis", () => {
    const items = Array.from({ length: 40 }, (_v, i) => ({ path: `src/very/long/path/to/file-number-${i}.ts`, failed: true }));
    const out = run({ ledger: { state: ReviewState.Partial, items } });
    expect(out.status.description.length).toBeLessThanOrEqual(STATUS_DESCRIPTION_MAX);
    expect(out.status.description).toContain("partial");
    expect(out.status.description.endsWith("more") || out.status.description.endsWith("…")).toBe(true);
  });
});

describe("applyWaiver", () => {
  const gate = evaluateGate({
    ledger: { state: ReviewState.Complete, items: [] },
    findings: [],
    ciStatus: CiStatus.Failure,
    changedLines: 1,
    changedLineCap: 10,
    riskyPathGlobs: [],
    depth: ReviewDepth.Standard,
    headSha: SHA,
    currentHeadSha: SHA,
  });
  const refusals: [string, Waiver][] = [
    ["an empty reason", { ...waiver, reason: "" }],
    ["a whitespace actor", { ...waiver, actor: "   " }],
    ["another head sha", { ...waiver, headSha: "zzz" }],
  ];
  test.each(refusals)("refuses %s", (_name, w) => {
    const out = applyWaiver(gate, w);
    expect(out.applied).toBe(false);
    expect(out.gate).toBe(gate);
    expect(out.reason).not.toBeNull();
  });

  test("refuses a gate that is not blocked", () => {
    const passedGate = evaluateGate({ ...{ ledger: { state: ReviewState.Complete, items: [] }, findings: [], ciStatus: CiStatus.Success, changedLines: 1, changedLineCap: 10, riskyPathGlobs: [], depth: ReviewDepth.Quick, headSha: SHA, currentHeadSha: SHA } });
    const out = applyWaiver(passedGate, waiver);
    expect(out.applied).toBe(false);
    expect(out.gate).toBe(passedGate);
  });

  test("waives a blocked gate, trimmed, with the status text", () => {
    const out = applyWaiver(gate, { ...waiver, actor: " ana ", reason: " accepted risk " });
    expect(out.applied).toBe(true);
    expect(out.gate.state).toBe(GateState.Waived);
    expect(out.gate.waiver).toEqual({ ...waiver, actor: "ana", reason: "accepted risk" });
    expect(out.gate.status).toEqual({ state: CommitStatusState.Success, description: "waived by ana: accepted risk", context: GATE_STATUS_CONTEXT });
  });

  test("a long reason keeps the description within the maximum", () => {
    const out = applyWaiver(gate, { ...waiver, reason: "x".repeat(300) });
    expect(out.gate.status.description.length).toBeLessThanOrEqual(STATUS_DESCRIPTION_MAX);
  });
});
