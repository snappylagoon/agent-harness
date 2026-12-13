import { isAgentError } from "@agent-harness/client-sdk";

import { messageOf } from "../../lib/Errors";
import { assertNever } from "@agent-harness/client-sdk";

// The state machines of the queue (docs/specs/CHAT_COMPOSER_PLAN.md, 3.2 and 3.3), pure and exhaustive: every state is an enum or a
// discriminated union, every `switch` ends in `assertNever`, and a test walks every state against every event. Nothing here is a
// boolean flag: what an item or the panel is, is one value.
//
// Three machines meet here:
//  - the engine's own state of a request (`queued`, `applied`, ...), which the server owns;
//  - `QueueItemUi`, what one row of the queue menu is right now (this file);
//  - `PanelMode`, whether the queue is free or locked by an edit (this file). The composer's own `ComposerEdit` is in ComposerState.ts.

// ── one item ─────────────────────────────────────────────────────────────────────

export const ItemKind = {
  /** Waiting, its buttons work. */
  Queued: "queued",
  /** Another item is being edited (by me, or by someone else): nothing here can change. */
  Locked: "locked",
  /** This item is the one being edited. */
  Editing: "editing",
  /** Steer was pressed: the server has not answered. */
  Promoting: "promoting",
  /** Delete was pressed: the server has not answered. */
  Deleting: "deleting",
  /** The server refused: the reason is shown until the person acts again. */
  Failed: "failed",
} as const;
export type ItemKind = (typeof ItemKind)[keyof typeof ItemKind];

/** Why an action on an item did not happen. */
export const FailReason = {
  /** The running turn's harness takes no message before it ends (`not_steerable`). */
  NotSteerable: "not_steerable",
  /** No turn is running: the message is simply the next turn (`nothing_to_steer`). */
  NothingToSteer: "nothing_to_steer",
  /** The message is being edited (`queue_locked`). */
  Locked: "queue_locked",
  /** The message is not waiting any more (it was sent, taken back, or expired). */
  Gone: "gone",
  /** Anything else: the server's own words. */
  Error: "error",
} as const;
export type FailReason = (typeof FailReason)[keyof typeof FailReason];

export type QueueItemUi =
  | { readonly kind: typeof ItemKind.Queued }
  | { readonly kind: typeof ItemKind.Locked }
  | { readonly kind: typeof ItemKind.Editing }
  | { readonly kind: typeof ItemKind.Promoting }
  | { readonly kind: typeof ItemKind.Deleting }
  | { readonly kind: typeof ItemKind.Failed; readonly reason: FailReason };

export const ItemEventType = {
  /** The person pressed Steer. */
  Steer: "steer",
  /** The person pressed Delete. */
  Delete: "delete",
  /** The server promoted it: it is a steer now, and a new row of the other group. */
  Promoted: "promoted",
  /** The server withdrew it: the row goes away. */
  Deleted: "deleted",
  /** The server refused what was asked. */
  Refused: "refused",
  /** The failure was read. */
  Dismiss: "dismiss",
  /** Another item is being edited. */
  Lock: "lock",
  /** This item is being edited. */
  EditBegan: "editBegan",
  /** No edit is going on. */
  Released: "released",
} as const;
export type ItemEventType = (typeof ItemEventType)[keyof typeof ItemEventType];

export type QueueItemEvent =
  | { readonly type: typeof ItemEventType.Steer }
  | { readonly type: typeof ItemEventType.Delete }
  | { readonly type: typeof ItemEventType.Promoted }
  | { readonly type: typeof ItemEventType.Deleted }
  | { readonly type: typeof ItemEventType.Refused; readonly reason: FailReason }
  | { readonly type: typeof ItemEventType.Dismiss }
  | { readonly type: typeof ItemEventType.Lock }
  | { readonly type: typeof ItemEventType.EditBegan }
  | { readonly type: typeof ItemEventType.Released };

const QUEUED: QueueItemUi = { kind: ItemKind.Queued };
const LOCKED: QueueItemUi = { kind: ItemKind.Locked };
const EDITING: QueueItemUi = { kind: ItemKind.Editing };
const PROMOTING: QueueItemUi = { kind: ItemKind.Promoting };
const DELETING: QueueItemUi = { kind: ItemKind.Deleting };

/**
 * The next state of one item. An event that means nothing in a state leaves it as it is: a button of a locked item does nothing, an
 * answer that arrives for an item that is no longer waiting for it is ignored.
 */
export function transitions(state: QueueItemUi, event: QueueItemEvent): QueueItemUi {
  switch (state.kind) {
    case ItemKind.Queued:
      return fromQueued(state, event);
    case ItemKind.Locked:
      return fromLocked(state, event);
    case ItemKind.Editing:
      return fromEditing(state, event);
    case ItemKind.Promoting:
      return fromPromoting(state, event);
    case ItemKind.Deleting:
      return fromDeleting(state, event);
    case ItemKind.Failed:
      return fromFailed(state, event);
    default:
      return assertNever(state, "queue item state");
  }
}

function fromQueued(state: QueueItemUi, event: QueueItemEvent): QueueItemUi {
  switch (event.type) {
    case ItemEventType.Steer:
      return PROMOTING;
    case ItemEventType.Delete:
      return DELETING;
    case ItemEventType.Lock:
      return LOCKED;
    case ItemEventType.EditBegan:
      return EDITING;
    case ItemEventType.Promoted:
    case ItemEventType.Deleted:
    case ItemEventType.Refused:
    case ItemEventType.Dismiss:
    case ItemEventType.Released:
      return state;
    default:
      return assertNever(event, "queue item event");
  }
}

function fromLocked(state: QueueItemUi, event: QueueItemEvent): QueueItemUi {
  switch (event.type) {
    case ItemEventType.EditBegan:
      return EDITING;
    case ItemEventType.Released:
      return QUEUED;
    case ItemEventType.Steer:
    case ItemEventType.Delete:
    case ItemEventType.Promoted:
    case ItemEventType.Deleted:
    case ItemEventType.Refused:
    case ItemEventType.Dismiss:
    case ItemEventType.Lock:
      return state;
    default:
      return assertNever(event, "queue item event");
  }
}

function fromEditing(state: QueueItemUi, event: QueueItemEvent): QueueItemUi {
  switch (event.type) {
    case ItemEventType.Released:
      return QUEUED;
    case ItemEventType.Steer:
    case ItemEventType.Delete:
    case ItemEventType.Promoted:
    case ItemEventType.Deleted:
    case ItemEventType.Refused:
    case ItemEventType.Dismiss:
    case ItemEventType.Lock:
    case ItemEventType.EditBegan:
      return state;
    default:
      return assertNever(event, "queue item event");
  }
}

function fromPromoting(state: QueueItemUi, event: QueueItemEvent): QueueItemUi {
  switch (event.type) {
    case ItemEventType.Promoted:
      return QUEUED;
    case ItemEventType.Refused:
      return { kind: ItemKind.Failed, reason: event.reason };
    case ItemEventType.Steer:
    case ItemEventType.Delete:
    case ItemEventType.Deleted:
    case ItemEventType.Dismiss:
    case ItemEventType.Lock:
    case ItemEventType.EditBegan:
    case ItemEventType.Released:
      return state;
    default:
      return assertNever(event, "queue item event");
  }
}

function fromDeleting(state: QueueItemUi, event: QueueItemEvent): QueueItemUi {
  switch (event.type) {
    case ItemEventType.Deleted:
      return QUEUED;
    case ItemEventType.Refused:
      return { kind: ItemKind.Failed, reason: event.reason };
    case ItemEventType.Steer:
    case ItemEventType.Delete:
    case ItemEventType.Promoted:
    case ItemEventType.Dismiss:
    case ItemEventType.Lock:
    case ItemEventType.EditBegan:
    case ItemEventType.Released:
      return state;
    default:
      return assertNever(event, "queue item event");
  }
}

function fromFailed(state: QueueItemUi, event: QueueItemEvent): QueueItemUi {
  switch (event.type) {
    case ItemEventType.Steer:
      return PROMOTING;
    case ItemEventType.Delete:
      return DELETING;
    case ItemEventType.Promoted:
    case ItemEventType.Deleted:
    case ItemEventType.Dismiss:
      return QUEUED;
    case ItemEventType.Refused:
      return { kind: ItemKind.Failed, reason: event.reason };
    case ItemEventType.Lock:
      return LOCKED;
    case ItemEventType.EditBegan:
      return EDITING;
    case ItemEventType.Released:
      return state;
    default:
      return assertNever(event, "queue item event");
  }
}

/** Whether the item's Steer, Edit and Delete work: only while it is waiting (or says why the last try failed). */
export function actionsOf(state: QueueItemUi): "enabled" | "disabled" {
  switch (state.kind) {
    case ItemKind.Queued:
    case ItemKind.Failed:
      return "enabled";
    case ItemKind.Locked:
    case ItemKind.Editing:
    case ItemKind.Promoting:
    case ItemKind.Deleting:
      return "disabled";
    default:
      return assertNever(state, "queue item state");
  }
}

// ── the panel ───────────────────────────────────────────────────────────────────

export const PanelKind = {
  /** No edit: the queue is free. */
  Idle: "idle",
  /** Edit was pressed here: the lease is being taken. */
  Beginning: "beginning",
  /** I hold the lease: the composer is editing this request. */
  Locked: "locked",
  /** Someone else (another window of mine, or another person) holds the lease. */
  LockedByOther: "lockedByOther",
} as const;
export type PanelKind = (typeof PanelKind)[keyof typeof PanelKind];

export type PanelMode =
  | { readonly kind: typeof PanelKind.Idle }
  | { readonly kind: typeof PanelKind.Beginning; readonly requestId: string }
  | { readonly kind: typeof PanelKind.Locked; readonly requestId: string; readonly leaseId: string }
  | { readonly kind: typeof PanelKind.LockedByOther; readonly requestId: string };

/** What the panel is made of: the composer's own edit, the begin in flight, and the lease the server lists. */
export type PanelFacts = {
  /** The request and lease the composer is editing, or null. */
  readonly editing: { readonly requestId: string; readonly leaseId: string } | null;
  /** The request whose lease is being taken, or null. */
  readonly beginning: string | null;
  /** The live lease on the server's list, or null. */
  readonly lease: { readonly requestId: string } | null;
};

/** The mode from the facts: my own edit first, then my begin in flight, then someone else's lease. */
export function panelModeOf(facts: PanelFacts): PanelMode {
  if (facts.editing !== null) {
    return { kind: PanelKind.Locked, requestId: facts.editing.requestId, leaseId: facts.editing.leaseId };
  }
  if (facts.beginning !== null) {
    return { kind: PanelKind.Beginning, requestId: facts.beginning };
  }
  if (facts.lease !== null) {
    return { kind: PanelKind.LockedByOther, requestId: facts.lease.requestId };
  }
  return { kind: PanelKind.Idle };
}

/** The event the mode sends to the item `requestId`: the one being edited here is `Editing`; every other, while any edit goes on, is `Locked`. */
export function itemEventOf(mode: PanelMode, requestId: string): QueueItemEvent {
  switch (mode.kind) {
    case PanelKind.Idle:
      return { type: ItemEventType.Released };
    case PanelKind.Beginning:
    case PanelKind.Locked:
      return { type: mode.requestId === requestId ? ItemEventType.EditBegan : ItemEventType.Lock };
    case PanelKind.LockedByOther:
      return { type: ItemEventType.Lock };
    default:
      return assertNever(mode, "queue panel mode");
  }
}

/** What an item is on screen: what the person did to it, seen through the panel's mode. */
export function itemStateIn(local: QueueItemUi, mode: PanelMode, requestId: string): QueueItemUi {
  return transitions(local, itemEventOf(mode, requestId));
}

/** The line at the top of the open queue menu, or null when the queue is free. `running` false: no turn runs, so nothing starts until the edit ends. */
export function panelNote(mode: PanelMode, running: boolean): string | null {
  switch (mode.kind) {
    case PanelKind.Idle:
      return null;
    case PanelKind.Beginning:
    case PanelKind.Locked:
      return running ? "Queue locked while you edit" : "Queue paused while you edit";
    case PanelKind.LockedByOther:
      return running ? "Queue locked: a message is being edited elsewhere" : "Queue paused: a message is being edited elsewhere";
    default:
      return assertNever(mode, "queue panel mode");
  }
}

// ── what the server said ────────────────────────────────────────────────────────

/** The reason for a refusal of Steer, Delete or Edit, from the error's code. */
export function reasonOf(error: unknown): FailReason {
  const code = isAgentError(error) ? error.code : "";
  switch (code) {
    case "not_steerable":
      return FailReason.NotSteerable;
    case "nothing_to_steer":
      return FailReason.NothingToSteer;
    case "queue_locked":
      return FailReason.Locked;
    case "request_not_queued":
    case "request_not_found":
      return FailReason.Gone;
    default:
      return FailReason.Error;
  }
}

/** What an item says under its text for a failure (`detail`: the server's own words, for the unlisted ones). */
export function failureText(reason: FailReason, detail: string): string {
  switch (reason) {
    case FailReason.NotSteerable:
      return "This agent takes no message while it works. It stays queued for the next turn.";
    case FailReason.NothingToSteer:
      return "The turn ended: this message will be sent as the next turn.";
    case FailReason.Locked:
      return "This message is being edited.";
    case FailReason.Gone:
      return "This message is not waiting any more.";
    case FailReason.Error:
      return detail;
    default:
      return assertNever(reason, "queue failure reason");
  }
}

/** The reason and its words for a thrown error. */
export function failureOf(error: unknown): { readonly reason: FailReason; readonly text: string } {
  const reason = reasonOf(error);
  return { reason, text: failureText(reason, messageOf(error)) };
}

/** Why an edit ended without saving: the lease ran out or was lost, or the message left the queue. The text is the composer's to keep. */
export function leaseLost(error: unknown): boolean {
  const code = isAgentError(error) ? error.code : "";
  return code === "queue_lease_lost" || code === "queue_lease_expired" || code === "request_not_queued" || code === "request_not_found";
}
