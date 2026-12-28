import { describe, expect, test } from "bun:test";

import {
  COMPACT_IDLE,
  CompactEventKind as E,
  CompactFailureReason as R,
  CompactStateKind as S,
  reduceCompact,
  type CompactEvent,
  type CompactFailureReason,
  type CompactState,
} from "@agent-harness/agent/default/compaction/Machine";

const check: CompactEvent = { kind: E.CheckRequested, limits: { trigger: 100, hardLimit: 200 } };
const count = (tokens: number, pruned = false): CompactEvent => ({ kind: E.Measured, tokens, pruned });
const plan: CompactEvent = { kind: E.PlanReady };
const nothing: CompactEvent = { kind: E.NothingOld };
const settled: CompactEvent = { kind: E.TurnsSettled, failures: [] };
const made = (attempt: 1 | 2): CompactEvent => ({ kind: E.BlockMade, attempt });
const failed = (attempt: 1 | 2, reason: CompactFailureReason = R.CallFailed): CompactEvent => ({
  kind: E.BlockFailed,
  attempt,
  failure: { reason, message: null },
});
const pruned: CompactEvent = { kind: E.Pruned };
const cancel: CompactEvent = { kind: E.Cancel };

const run = (events: readonly CompactEvent[]): CompactState => events.reduce(reduceCompact, COMPACT_IDLE);

const measuring = [check];
const planning = [...measuring, count(150)];
const summarizing = [...planning, plan];
const composing = [...summarizing, settled];
const verifying = [...composing, made(1)];
const pruning = [...verifying, count(150)];
const verifyingPruned = [...pruning, pruned];

describe("Compact transitions", () => {
  test.each([
    ["check", measuring, S.Measuring],
    ["at the trigger", [...measuring, count(100)], S.NotNeeded],
    ["over the trigger", planning, S.Planning],
    ["plan ready", summarizing, S.SummarizingTurns],
    ["nothing old", [...planning, nothing], S.Pruning],
    ["turns settled", composing, S.Composing],
    ["first failure", [...composing, failed(1)], S.Composing],
    ["second failure", [...composing, failed(1), failed(2)], S.Pruning],
    ["retry made", [...composing, failed(1), made(2)], S.Verifying],
    ["fits", [...verifying, count(90)], S.Compacted],
    ["too large", pruning, S.Pruning],
    ["pruned", verifyingPruned, S.Verifying],
    ["fits after pruning", [...verifyingPruned, count(100, true)], S.Compacted],
    ["at the hard limit", [...verifyingPruned, count(200, true)], S.Short],
    ["over the hard limit", [...verifyingPruned, count(201, true)], S.Failed],
  ])("%s", (_name, events, expected) => {
    expect(run(events).kind).toBe(expected);
  });

  test.each([
    ["idle", []],
    ["measuring", measuring],
    ["planning", planning],
    ["summarizing_turns", summarizing],
    ["composing", composing],
    ["verifying", verifying],
    ["pruning", pruning],
  ])("cancel from %s", (_name, events) => {
    expect(run([...events, cancel]).kind).toBe(S.Cancelled);
  });

  test.each([
    ["not_needed", [...measuring, count(1)]],
    ["compacted", [...verifying, count(90)]],
    ["short", [...verifyingPruned, count(150, true)]],
    ["failed", [...verifyingPruned, count(300, true)]],
    ["cancelled", [cancel]],
  ])("%s ignores late events", (_name, events) => {
    const final = run(events);
    for (const late of [check, count(500), settled, made(1), pruned, cancel]) {
      expect(reduceCompact(final, late)).toBe(final);
    }
  });

  test.each([
    ["an earlier attempt's failure", [...composing, failed(1)], failed(1)],
    ["an earlier attempt's block", [...composing, failed(1)], made(1)],
    ["the count before pruning", verifyingPruned, count(150)],
    ["a second plan", summarizing, plan],
    ["a block while summarizing", summarizing, made(1)],
  ])("ignores %s", (_name, events, late) => {
    const state = run(events);
    expect(reduceCompact(state, late)).toBe(state);
  });

  test.each([R.Disabled, R.NoExecutor, R.TokenCap, R.CallFailed])("a block call that gave %s names the reason", (reason) => {
    const end = run([...composing, failed(1, reason), failed(2, reason), pruned, count(150, true)]);
    expect(end).toMatchObject({ kind: S.Short, failure: { reason } });
  });

  test("too large with a good block is still_too_large, and turn failures are kept", () => {
    const turn = { turnId: "t1", reason: R.Disabled, message: null };
    const end = run([...summarizing, { kind: E.TurnsSettled, failures: [turn] }, made(1), count(150), pruned, count(150, true)]);
    expect(end).toMatchObject({ failure: { reason: R.StillTooLarge }, turnFailures: [turn], tokensBefore: 150 });
  });
});
