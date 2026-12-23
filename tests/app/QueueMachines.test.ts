import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";

import {
  FailReason,
  ItemEventType,
  ItemKind,
  PanelKind,
  SORT_IDLE,
  SortEventType,
  SortKind,
  actionsOf,
  failureText,
  itemStateIn,
  leaseLost,
  panelModeOf,
  moveFailure,
  panelNote,
  reasonOf,
  reorder,
  sortTransition,
  sortableOf,
  transitions,
} from "@agent-harness/app/features/chat/QueueMachines";
import type { PanelFacts, PanelMode, QueueItemEvent, QueueItemUi, SortEvent, SortState } from "@agent-harness/app/features/chat/QueueMachines";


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

describe("sorting the queued messages", () => {
  const ids = ["a", "b", "c"];
  const dragging = (over: { before: string | null } | null = null): SortState => ({ kind: SortKind.Dragging, requestId: "b", over });
  const saving: SortState = { kind: SortKind.Saving, requestId: "b", order: ["b", "a", "c"] };
  const start: SortEvent = { type: SortEventType.DragStart, requestId: "b" };
  const over = (before: string | null): SortEvent => ({ type: SortEventType.DragOver, before });
  const drop = (before: string | null): SortEvent => ({ type: SortEventType.Drop, before, ids });
  const sync = (list: readonly string[], editing = false): SortEvent => ({ type: SortEventType.Sync, ids: list, editing });

  test.each<[string, SortState, SortEvent, SortState]>([
    ["idle: drag start", SORT_IDLE, start, dragging()],
    ["dragging: over a new place", dragging(), over("c"), dragging({ before: "c" })],
    ["dragging: drop in a new place", dragging(), drop("a"), saving],
    ["dragging: drop at the end", dragging(), drop(null), { kind: SortKind.Saving, requestId: "b", order: ["a", "c", "b"] }],
    ["dragging: drop in the same place", dragging(), drop("c"), SORT_IDLE],
    ["dragging: drop on itself", dragging(), drop("b"), SORT_IDLE],
    ["dragging: drop on an item that is gone", dragging(), drop("x"), SORT_IDLE],
    ["dragging: cancel", dragging(), { type: SortEventType.DragEnd }, SORT_IDLE],
    ["dragging: its message is gone", dragging(), sync(["a", "c"]), SORT_IDLE],
    ["dragging: an edit begins", dragging(), sync(ids, true), SORT_IDLE],
    ["dragging: another message came", dragging(), sync([...ids, "d"]), dragging()],
    ["saving: success", saving, { type: SortEventType.Saved }, SORT_IDLE],
    ["saving: refusal", saving, { type: SortEventType.Refused }, SORT_IDLE],
  ])("%s", (_name, state, event, next) => {
    expect(sortTransition(state, event)).toEqual(next);
  });

  test.each<[string, SortState, SortEvent]>([
    ["idle: drop", SORT_IDLE, drop("a")],
    ["idle: over", SORT_IDLE, over("a")],
    ["idle: a late success", SORT_IDLE, { type: SortEventType.Saved }],
    ["idle: a late refusal", SORT_IDLE, { type: SortEventType.Refused }],
    ["dragging: a start", dragging(), { type: SortEventType.DragStart, requestId: "a" }],
    ["dragging: a late success", dragging(), { type: SortEventType.Saved }],
    ["saving: a second start", saving, start],
    ["saving: a drop", saving, drop("a")],
    ["saving: a sync", saving, sync(["a"], true)],
  ])("%s is ignored", (_name, state, event) => {
    expect(sortTransition(state, event)).toBe(state);
  });

  test.each<[string, SortState, boolean, number, boolean]>([
    ["two idle messages", SORT_IDLE, false, 2, true],
    ["a drag", dragging(), false, 3, true],
    ["one message", SORT_IDLE, false, 1, false],
    ["an edit", SORT_IDLE, true, 3, false],
    ["a move being saved", saving, false, 3, false],
  ])("sorting is on with %s: %p", (_name, state, editing, count, on) => {
    expect(sortableOf(state, { editing, count })).toBe(on);
  });

  test.each<[string, string, string | null, readonly string[] | null]>([
    ["up", "c", "b", ["a", "c", "b"]],
    ["down", "a", "c", ["b", "a", "c"]],
    ["to the end", "a", null, ["b", "c", "a"]],
    ["the same place", "b", "c", null],
    ["an unknown message", "x", null, null],
  ])("reorder %s", (_name, id, before, next) => {
    expect(reorder(ids, id, before)).toEqual(next);
  });

  test.each([
    ["queue_locked", false, "being edited"],
    ["request_not_queued", false, "not waiting any more"],
    ["something_else", true, "server: something_else"],
  ])("a refused move (%s) is told: broken %p", (code, broken, text) => {
    const failure = moveFailure(new AgentError({ code, message: `server: ${code}`, status: 409 }));
    expect(failure.broken).toBe(broken);
    expect(failure.text).toContain(text);
  });
});
