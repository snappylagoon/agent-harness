import { isAgentError } from "@agent-harness/client-sdk";

import { messageOf } from "../../lib/Errors";
import { assertNever } from "@agent-harness/client-sdk";



export const ItemKind = {
  Queued: "queued",
  Locked: "locked",
  Editing: "editing",
  Promoting: "promoting",
  Deleting: "deleting",
  Failed: "failed",
} as const;
export type ItemKind = (typeof ItemKind)[keyof typeof ItemKind];

export const FailReason = {
  NotSteerable: "not_steerable",
  NothingToSteer: "nothing_to_steer",
  Locked: "queue_locked",
  Gone: "gone",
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
  Steer: "steer",
  Delete: "delete",
  Promoted: "promoted",
  Deleted: "deleted",
  Refused: "refused",
  Dismiss: "dismiss",
  Lock: "lock",
  EditBegan: "editBegan",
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


export const PanelKind = {
  Idle: "idle",
  Beginning: "beginning",
  Locked: "locked",
  LockedByOther: "lockedByOther",
} as const;
export type PanelKind = (typeof PanelKind)[keyof typeof PanelKind];

export type PanelMode =
  | { readonly kind: typeof PanelKind.Idle }
  | { readonly kind: typeof PanelKind.Beginning; readonly requestId: string }
  | { readonly kind: typeof PanelKind.Locked; readonly requestId: string; readonly leaseId: string }
  | { readonly kind: typeof PanelKind.LockedByOther; readonly requestId: string };

export type PanelFacts = {
  readonly editing: { readonly requestId: string; readonly leaseId: string } | null;
  readonly beginning: string | null;
  readonly lease: { readonly requestId: string } | null;
};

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

export function itemStateIn(local: QueueItemUi, mode: PanelMode, requestId: string): QueueItemUi {
  return transitions(local, itemEventOf(mode, requestId));
}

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

export function failureOf(error: unknown): { readonly reason: FailReason; readonly text: string } {
  const reason = reasonOf(error);
  return { reason, text: failureText(reason, messageOf(error)) };
}

export function leaseLost(error: unknown): boolean {
  const code = isAgentError(error) ? error.code : "";
  return code === "queue_lease_lost" || code === "queue_lease_expired" || code === "request_not_queued" || code === "request_not_found";
}
