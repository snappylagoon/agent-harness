import { describe, expect, test } from "bun:test";

import {
  FINDING_TRANSITIONS, FailureClass, FindingEventKind, FindingState, ItemEventKind, ItemState, NEW_REVIEW, ReviewEventKind, ReviewState,
  eventForTriage, findingStep, itemStep, reviewStep, terminalOf,
} from "@agent-harness/plugin-code-review";
import type { ItemMachine, ItemTally, ReviewMachine } from "@agent-harness/plugin-code-review";

// The three machines of a review (docs/specs/2026-12-17-code-review-plugin-plan.md): every row is one transition or one refusal.

const tally = (selected: number, completed: number, reused: number, failed: number, firstFailure: FailureClass = FailureClass.Timeout): ItemTally => ({
  selected, completed, reused, failed, firstFailure,
});

describe("terminalOf", () => {
  const rows: readonly (readonly [string, ItemTally, ReviewMachine | null])[] = [
    ["no file selected", tally(0, 0, 0, 0), { state: ReviewState.Skipped }],
    ["a file still open", tally(3, 1, 0, 1), null],
    ["all completed", tally(2, 2, 0, 0), { state: ReviewState.Complete }],
    ["completed and reused", tally(3, 1, 2, 0), { state: ReviewState.Complete }],
    ["some failed", tally(3, 2, 0, 1), { state: ReviewState.Partial }],
    ["only reused and failed", tally(2, 0, 1, 1), { state: ReviewState.Partial }],
    ["all failed", tally(2, 0, 0, 2, FailureClass.Budget), { state: ReviewState.Failed, failure: FailureClass.Budget }],
  ];
  test.each(rows)("%s", (_label, input, expected) => {
    expect(terminalOf(input)).toEqual(expected);
  });
});

describe("reviewStep", () => {
  const running: ReviewMachine = { state: ReviewState.Running };
  const rows: readonly (readonly [string, ReviewMachine, Parameters<typeof reviewStep>[1], ReviewMachine, boolean])[] = [
    ["selected with files", NEW_REVIEW, { kind: ReviewEventKind.Selected, selected: 2 }, running, true],
    ["selected with none", NEW_REVIEW, { kind: ReviewEventKind.Selected, selected: 0 }, { state: ReviewState.Skipped }, true],
    ["selected twice", running, { kind: ReviewEventKind.Selected, selected: 2 }, running, false],
    ["a file settles, others open", running, { kind: ReviewEventKind.ItemSettled, tally: tally(2, 1, 0, 0) }, running, true],
    ["the last file settles", running, { kind: ReviewEventKind.ItemSettled, tally: tally(2, 2, 0, 0) }, { state: ReviewState.Complete }, true],
    ["settled before running", NEW_REVIEW, { kind: ReviewEventKind.ItemSettled, tally: tally(1, 1, 0, 0) }, NEW_REVIEW, false],
    ["run failed while running", running, { kind: ReviewEventKind.RunFailed, failure: FailureClass.Provider }, { state: ReviewState.Failed, failure: FailureClass.Provider }, true],
    ["run failed while selecting", NEW_REVIEW, { kind: ReviewEventKind.RunFailed, failure: FailureClass.Unknown }, { state: ReviewState.Failed, failure: FailureClass.Unknown }, true],
    ["cancel while running", running, { kind: ReviewEventKind.Cancel }, { state: ReviewState.Cancelled }, true],
    ["cancel after complete", { state: ReviewState.Complete }, { kind: ReviewEventKind.Cancel }, { state: ReviewState.Complete }, false],
    ["a final state ignores a late settle", { state: ReviewState.Partial }, { kind: ReviewEventKind.ItemSettled, tally: tally(2, 2, 0, 0) }, { state: ReviewState.Partial }, false],
  ];
  test.each(rows)("%s", (_label, from, event, to, applied) => {
    const step = reviewStep(from, event);
    expect(step.machine).toEqual(to);
    expect(step.applied).toBe(applied);
    expect(step.reason === null).toBe(applied);
  });
});

describe("itemStep", () => {
  const selected: ItemMachine = { state: ItemState.Selected };
  const failed: ItemMachine = { state: ItemState.Failed, failure: FailureClass.Timeout };
  const rows: readonly (readonly [string, ItemMachine, Parameters<typeof itemStep>[1], ItemMachine, boolean])[] = [
    ["complete", selected, { kind: ItemEventKind.Complete }, { state: ItemState.Completed }, true],
    ["reuse", selected, { kind: ItemEventKind.Reuse }, { state: ItemState.Reused }, true],
    ["fail with a class", selected, { kind: ItemEventKind.Fail, failure: FailureClass.Panic }, { state: ItemState.Failed, failure: FailureClass.Panic }, true],
    ["complete twice is a no-op", { state: ItemState.Completed }, { kind: ItemEventKind.Complete }, { state: ItemState.Completed }, false],
    ["fail after complete is refused", { state: ItemState.Completed }, { kind: ItemEventKind.Fail, failure: FailureClass.Unknown }, { state: ItemState.Completed }, false],
    ["same failure again is a no-op", failed, { kind: ItemEventKind.Fail, failure: FailureClass.Timeout }, failed, false],
    ["another failure class is refused", failed, { kind: ItemEventKind.Fail, failure: FailureClass.Budget }, failed, false],
    ["complete after failed is refused", failed, { kind: ItemEventKind.Complete }, failed, false],
    ["an excluded file never moves", { state: ItemState.Excluded }, { kind: ItemEventKind.Complete }, { state: ItemState.Excluded }, false],
  ];
  test.each(rows)("%s", (_label, from, event, to, applied) => {
    const step = itemStep(from, event);
    expect(step.machine).toEqual(to);
    expect(step.applied).toBe(applied);
  });
});

describe("findingStep", () => {
  const legal = FINDING_TRANSITIONS.map(([from, event, to]) => [`${from} + ${event}`, from, event, to] as const);
  test.each(legal)("%s", (_label, from, event, to) => {
    expect(findingStep(from, event)).toEqual({ machine: to, applied: true, reason: null });
  });

  const states = Object.values(FindingState);
  const events = Object.values(FindingEventKind);
  test("every pair that is not in the table is refused and changes nothing", () => {
    for (const from of states) {
      for (const event of events) {
        if (FINDING_TRANSITIONS.some(([f, e]) => f === from && e === event)) continue;
        const step = findingStep(from, event);
        expect(step.applied).toBe(false);
        expect(step.machine).toBe(from);
      }
    }
  });

  test("removed and applied are final", () => {
    for (const final of [FindingState.Removed, FindingState.Applied]) {
      expect(FINDING_TRANSITIONS.some(([from]) => from === final)).toBe(false);
    }
  });

  test("triage maps each target to an event, and never to remove", () => {
    expect(states.map((s) => [s, eventForTriage(s)])).toEqual([
      [FindingState.Pending, FindingEventKind.Reopen],
      [FindingState.Confirmed, FindingEventKind.Confirm],
      [FindingState.Dismissed, FindingEventKind.Dismiss],
      [FindingState.FalsePositive, FindingEventKind.FalsePositive],
      [FindingState.Removed, null],
      [FindingState.Applied, FindingEventKind.Apply],
    ]);
  });
});
