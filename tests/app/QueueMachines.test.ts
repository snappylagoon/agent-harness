import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";

import {
  FailReason,
  ItemEventType,
  ItemKind,
  PanelKind,
  actionsOf,
  failureText,
  itemStateIn,
  leaseLost,
  panelModeOf,
  panelNote,
  reasonOf,
  transitions,
} from "@agent-harness/app/features/chat/QueueMachines";
import type { PanelFacts, PanelMode, QueueItemEvent, QueueItemUi } from "@agent-harness/app/features/chat/QueueMachines";

// The queue's state machines (docs/specs/CHAT_COMPOSER_PLAN.md, 3.2 and 3.3): one table per machine that walks EVERY state against EVERY event, so a
// state or an event added without a row fails here.

const Q: QueueItemUi = { kind: ItemKind.Queued };
const L: QueueItemUi = { kind: ItemKind.Locked };
const E: QueueItemUi = { kind: ItemKind.Editing };
const P: QueueItemUi = { kind: ItemKind.Promoting };
const D: QueueItemUi = { kind: ItemKind.Deleting };
const F = (reason: FailReason): QueueItemUi => ({ kind: ItemKind.Failed, reason });
const NS = F(FailReason.NotSteerable);

const EVENTS: Readonly<Record<ItemEventType, QueueItemEvent>> = {
  steer: { type: ItemEventType.Steer },
  delete: { type: ItemEventType.Delete },
  promoted: { type: ItemEventType.Promoted },
  deleted: { type: ItemEventType.Deleted },
  refused: { type: ItemEventType.Refused, reason: FailReason.NotSteerable },
  dismiss: { type: ItemEventType.Dismiss },
  lock: { type: ItemEventType.Lock },
  editBegan: { type: ItemEventType.EditBegan },
  released: { type: ItemEventType.Released },
};

// state -> event -> next state. Every cell is written out.
const TABLE: ReadonlyArray<readonly [QueueItemUi, Readonly<Record<ItemEventType, QueueItemUi>>]> = [
  [Q, { steer: P, delete: D, promoted: Q, deleted: Q, refused: Q, dismiss: Q, lock: L, editBegan: E, released: Q }],
  [L, { steer: L, delete: L, promoted: L, deleted: L, refused: L, dismiss: L, lock: L, editBegan: E, released: Q }],
  [E, { steer: E, delete: E, promoted: E, deleted: E, refused: E, dismiss: E, lock: E, editBegan: E, released: Q }],
  [P, { steer: P, delete: P, promoted: Q, deleted: P, refused: NS, dismiss: P, lock: P, editBegan: P, released: P }],
  [D, { steer: D, delete: D, promoted: D, deleted: Q, refused: NS, dismiss: D, lock: D, editBegan: D, released: D }],
  [NS, { steer: P, delete: D, promoted: Q, deleted: Q, refused: NS, dismiss: Q, lock: L, editBegan: E, released: NS }],
];

describe("one item of the queue menu", () => {
  const cells = TABLE.flatMap(([state, row]) => (Object.keys(EVENTS) as ItemEventType[]).map((event) => [state.kind, event, state, row[event]] as const));

  test("the table covers every state and every event", () => {
    expect(TABLE.map(([state]) => state.kind).sort()).toEqual(Object.values(ItemKind).sort());
    for (const [, row] of TABLE) {
      expect(Object.keys(row).sort()).toEqual(Object.values(ItemEventType).sort());
    }
  });

  test.each(cells)("%s on %s", (_kind, event, state, next) => {
    expect(transitions(state, EVENTS[event])).toEqual(next);
  });

  test.each([
    [Q, "enabled"],
    [NS, "enabled"],
    [L, "disabled"],
    [E, "disabled"],
    [P, "disabled"],
    [D, "disabled"],
  ] as const)("%j has its buttons %s", (state, shown) => {
    expect(actionsOf(state)).toBe(shown);
  });
});

describe("the panel", () => {
  const idle: PanelMode = { kind: PanelKind.Idle };
  const mine: PanelMode = { kind: PanelKind.Locked, requestId: "r1", leaseId: "l1" };
  const beginning: PanelMode = { kind: PanelKind.Beginning, requestId: "r1" };
  const other: PanelMode = { kind: PanelKind.LockedByOther, requestId: "r2" };

  test.each<[string, PanelFacts, PanelMode]>([
    ["nothing", { editing: null, beginning: null, lease: null }, idle],
    ["my edit", { editing: { requestId: "r1", leaseId: "l1" }, beginning: null, lease: { requestId: "r1" } }, mine],
    ["a begin in flight", { editing: null, beginning: "r1", lease: null }, beginning],
    ["a lease I do not hold", { editing: null, beginning: null, lease: { requestId: "r2" } }, other],
    ["my edit wins over a listed lease", { editing: { requestId: "r1", leaseId: "l1" }, beginning: null, lease: { requestId: "r2" } }, mine],
    ["a begin wins over a listed lease", { editing: null, beginning: "r1", lease: { requestId: "r2" } }, beginning],
  ])("%s is %j", (_name, facts, mode) => {
    expect(panelModeOf(facts)).toEqual(mode);
  });

  test.each<[string, PanelMode, string, QueueItemUi, QueueItemUi]>([
    ["idle frees a locked item", idle, "r1", L, Q],
    ["idle leaves a promoting item", idle, "r1", P, P],
    ["my edit shows the item as editing", mine, "r1", Q, E],
    ["my edit locks the others", mine, "r2", Q, L],
    ["a begin in flight shows the item as editing", beginning, "r1", Q, E],
    ["another's lease locks every item", other, "r2", Q, L],
    ["another's lease locks the others too", other, "r1", Q, L],
    ["a failed item stays failed while idle", idle, "r1", NS, NS],
  ])("%s", (_name, mode, requestId, local, shown) => {
    expect(itemStateIn(local, mode, requestId)).toEqual(shown);
  });

  test.each<[PanelMode, boolean, string | null]>([
    [idle, true, null],
    [idle, false, null],
    [mine, true, "Queue locked while you edit"],
    [mine, false, "Queue paused while you edit"],
    [beginning, true, "Queue locked while you edit"],
    [other, true, "Queue locked: a message is being edited elsewhere"],
    [other, false, "Queue paused: a message is being edited elsewhere"],
  ])("the note of %j (running %p) is %j", (mode, running, note) => {
    expect(panelNote(mode, running)).toBe(note);
  });
});

describe("what the server said", () => {
  const refusal = (code: string): AgentError => new AgentError({ code, message: `server: ${code}`, status: 409 });

  test.each<[string, FailReason]>([
    ["not_steerable", FailReason.NotSteerable],
    ["nothing_to_steer", FailReason.NothingToSteer],
    ["queue_locked", FailReason.Locked],
    ["request_not_queued", FailReason.Gone],
    ["request_not_found", FailReason.Gone],
    ["something_else", FailReason.Error],
  ])("%s is %s", (code, reason) => {
    expect(reasonOf(refusal(code))).toBe(reason);
  });

  test.each([
    [FailReason.NotSteerable, "It stays queued for the next turn"],
    [FailReason.NothingToSteer, "The turn ended: this message will be sent as the next turn."],
    [FailReason.Locked, "being edited"],
    [FailReason.Gone, "not waiting any more"],
    [FailReason.Error, "boom"],
  ])("%s says %j", (reason, text) => {
    expect(failureText(reason, "boom")).toContain(text);
  });

  test.each([
    ["queue_lease_lost", true],
    ["queue_lease_expired", true],
    ["request_not_queued", true],
    ["request_not_found", true],
    ["empty_user_message", false],
    ["internal_error", false],
  ])("%s loses the lease: %p", (code, lost) => {
    expect(leaseLost(refusal(code))).toBe(lost);
  });
});
