import { assertNever } from "@agent-harness/core";

import { FailureClass, FindingState, ItemState, ReviewState } from "./Names";

/**
 * The three state machines of a review (docs/specs/2026-12-17-code-review-plugin-plan.md, "State machines"). Each is one pure
 * step function over a discriminated union: an event that does not fit the state, or a repeat of a final one, returns the same
 * machine with `applied: false` and a reason. Nothing here reads a clock or a store.
 */

export interface Step<M> {
  readonly machine: M;
  readonly applied: boolean;
  /** Why the event was not applied; null when it was. */
  readonly reason: string | null;
}

const applied = <M>(machine: M): Step<M> => ({ machine, applied: true, reason: null });
const refused = <M>(machine: M, reason: string): Step<M> => ({ machine, applied: false, reason });

// ---------------------------------------------------------------------------------------------------------------------
// Review

/** What the review knows of its files: the tally the terminal rule reads. */
export interface ItemTally {
  readonly selected: number;
  readonly completed: number;
  readonly reused: number;
  readonly failed: number;
  /** The class of the first failed file, for a review whose every file failed. */
  readonly firstFailure: FailureClass;
}

export type ReviewMachine =
  | { readonly state: typeof ReviewState.Selecting }
  | { readonly state: typeof ReviewState.Running }
  | { readonly state: typeof ReviewState.Complete }
  | { readonly state: typeof ReviewState.Partial }
  | { readonly state: typeof ReviewState.Failed; readonly failure: FailureClass }
  | { readonly state: typeof ReviewState.Skipped }
  | { readonly state: typeof ReviewState.Cancelled };

export const ReviewEventKind = {
  Selected: "selected",
  ItemSettled: "item_settled",
  RunFailed: "run_failed",
  Cancel: "cancel",
} as const;

export type ReviewEvent =
  | { readonly kind: typeof ReviewEventKind.Selected; readonly selected: number }
  | { readonly kind: typeof ReviewEventKind.ItemSettled; readonly tally: ItemTally }
  | { readonly kind: typeof ReviewEventKind.RunFailed; readonly failure: FailureClass }
  | { readonly kind: typeof ReviewEventKind.Cancel };

export const NEW_REVIEW: ReviewMachine = { state: ReviewState.Selecting };

const FINAL_REVIEW: ReadonlySet<ReviewState> = new Set([ReviewState.Complete, ReviewState.Partial, ReviewState.Failed, ReviewState.Skipped, ReviewState.Cancelled]);
export const isFinalReview = (state: ReviewState): boolean => FINAL_REVIEW.has(state);

/** The terminal state a tally gives, or null while a file is still open. The rule of ocr's `computeTerminal`. */
export function terminalOf(tally: ItemTally): ReviewMachine | null {
  if (tally.selected === 0) return { state: ReviewState.Skipped };
  if (tally.completed + tally.reused + tally.failed < tally.selected) return null;
  if (tally.failed === 0) return { state: ReviewState.Complete };
  if (tally.completed + tally.reused === 0) return { state: ReviewState.Failed, failure: tally.firstFailure };
  return { state: ReviewState.Partial };
}

export function reviewStep(machine: ReviewMachine, event: ReviewEvent): Step<ReviewMachine> {
  switch (event.kind) {
    case ReviewEventKind.Selected:
      if (machine.state !== ReviewState.Selecting) return refused(machine, `selected in ${machine.state}`);
      return applied(event.selected > 0 ? { state: ReviewState.Running } : { state: ReviewState.Skipped });
    case ReviewEventKind.ItemSettled: {
      if (machine.state !== ReviewState.Running) return refused(machine, `item settled in ${machine.state}`);
      const next = terminalOf(event.tally);
      return applied(next ?? machine);
    }
    case ReviewEventKind.RunFailed:
      if (machine.state !== ReviewState.Selecting && machine.state !== ReviewState.Running) return refused(machine, `run failed in ${machine.state}`);
      return applied({ state: ReviewState.Failed, failure: event.failure });
    case ReviewEventKind.Cancel:
      if (machine.state !== ReviewState.Selecting && machine.state !== ReviewState.Running) return refused(machine, `cancel in ${machine.state}`);
      return applied({ state: ReviewState.Cancelled });
    default:
      return assertNever(event, "review event");
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Item (one file)

export type ItemMachine =
  | { readonly state: typeof ItemState.Excluded }
  | { readonly state: typeof ItemState.Selected }
  | { readonly state: typeof ItemState.Completed }
  | { readonly state: typeof ItemState.Reused }
  | { readonly state: typeof ItemState.Failed; readonly failure: FailureClass };

export const ItemEventKind = {
  Complete: "complete",
  Reuse: "reuse",
  Fail: "fail",
} as const;

export type ItemEvent =
  | { readonly kind: typeof ItemEventKind.Complete }
  | { readonly kind: typeof ItemEventKind.Reuse }
  | { readonly kind: typeof ItemEventKind.Fail; readonly failure: FailureClass };

/** A file starts excluded or selected: the gates decide, and no event moves a file out of `excluded`. */
export function itemStep(machine: ItemMachine, event: ItemEvent): Step<ItemMachine> {
  switch (machine.state) {
    case ItemState.Excluded:
      return refused(machine, "an excluded file is not reviewed");
    case ItemState.Selected:
      switch (event.kind) {
        case ItemEventKind.Complete:
          return applied({ state: ItemState.Completed });
        case ItemEventKind.Reuse:
          return applied({ state: ItemState.Reused });
        case ItemEventKind.Fail:
          return applied({ state: ItemState.Failed, failure: event.failure });
        default:
          return assertNever(event, "item event");
      }
    case ItemState.Completed:
      // the same final event again is a no-op; any other is a mistake of the caller
      return refused(machine, event.kind === ItemEventKind.Complete ? "already completed" : `${event.kind} after completed`);
    case ItemState.Reused:
      return refused(machine, event.kind === ItemEventKind.Reuse ? "already reused" : `${event.kind} after reused`);
    case ItemState.Failed:
      if (event.kind === ItemEventKind.Fail && event.failure === machine.failure) return refused(machine, "already failed");
      return refused(machine, `${event.kind} after failed as ${machine.failure}`);
    default:
      return assertNever(machine, "item machine");
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Finding

export const FindingEventKind = {
  Confirm: "confirm",
  Dismiss: "dismiss",
  FalsePositive: "false_positive",
  Remove: "remove",
  Apply: "apply",
  Reopen: "reopen",
} as const;
export type FindingEventKind = (typeof FindingEventKind)[keyof typeof FindingEventKind];

/** A finding's state is a plain value: no state carries data of its own. */
export type FindingMachine = FindingState;

/** The legal moves, as data: state, event, next state. The step function reads this table. */
export const FINDING_TRANSITIONS: readonly (readonly [FindingState, FindingEventKind, FindingState])[] = [
  [FindingState.Pending, FindingEventKind.Confirm, FindingState.Confirmed],
  [FindingState.Pending, FindingEventKind.Dismiss, FindingState.Dismissed],
  [FindingState.Pending, FindingEventKind.FalsePositive, FindingState.FalsePositive],
  [FindingState.Pending, FindingEventKind.Remove, FindingState.Removed],
  [FindingState.Confirmed, FindingEventKind.Apply, FindingState.Applied],
  [FindingState.Confirmed, FindingEventKind.Dismiss, FindingState.Dismissed],
  [FindingState.Dismissed, FindingEventKind.Reopen, FindingState.Pending],
  [FindingState.FalsePositive, FindingEventKind.Reopen, FindingState.Pending],
];

export function findingStep(machine: FindingMachine, event: FindingEventKind): Step<FindingMachine> {
  const row = FINDING_TRANSITIONS.find(([from, on]) => from === machine && on === event);
  return row === undefined ? refused(machine, `${event} in ${machine}`) : applied(row[2]);
}

/** The event that a triage state asks for, from the state the caller names. `pending` is a reopen. */
export function eventForTriage(target: FindingState): FindingEventKind | null {
  switch (target) {
    case FindingState.Confirmed:
      return FindingEventKind.Confirm;
    case FindingState.Dismissed:
      return FindingEventKind.Dismiss;
    case FindingState.FalsePositive:
      return FindingEventKind.FalsePositive;
    case FindingState.Applied:
      return FindingEventKind.Apply;
    case FindingState.Pending:
      return FindingEventKind.Reopen;
    case FindingState.Removed:
      // only the filter removes a finding, never a person's triage
      return null;
    default:
      return assertNever(target, "finding state");
  }
}
