import { assertNever } from "@agent-harness/client-sdk";


export const PhaseKind = {
  Idle: "idle",
  Drafting: "drafting",
  Sending: "sending",
  Running: "running",
  RunningDrafting: "runningDrafting",
  Queueing: "queueing",
  Commanding: "commanding",
  Editing: "editing",
  EditingEmpty: "editingEmpty",
  Saving: "saving",
} as const;
export type Phase = (typeof PhaseKind)[keyof typeof PhaseKind];

export const PendingKind = { Send: "send", Queue: "queue", Save: "save", Command: "command" } as const;
export type Pending = (typeof PendingKind)[keyof typeof PendingKind] | null;

export const PendingEventType = { Begin: "begin", BeginSave: "beginSave", BeginCommand: "beginCommand", Answered: "answered", Failed: "failed" } as const;
export type PendingEvent =
  | { readonly type: typeof PendingEventType.Begin; readonly running: boolean }
  | { readonly type: typeof PendingEventType.BeginSave }
  | { readonly type: typeof PendingEventType.BeginCommand }
  | { readonly type: typeof PendingEventType.Answered }
  | { readonly type: typeof PendingEventType.Failed };

export function reducePending(pending: Pending, event: PendingEvent): Pending {
  switch (event.type) {
    case PendingEventType.Begin:
      return pending !== null ? pending : event.running ? PendingKind.Queue : PendingKind.Send;
    case PendingEventType.BeginSave:
      return pending !== null ? pending : PendingKind.Save;
    case PendingEventType.BeginCommand:
      return pending !== null ? pending : PendingKind.Command;
    case PendingEventType.Answered:
    case PendingEventType.Failed:
      return null;
    default:
      return assertNever(event, "pending event");
  }
}


export const EditKind = { None: "none",  Beginning: "beginning", Editing: "editing" } as const;
export type EditKind = (typeof EditKind)[keyof typeof EditKind];

export type ComposerEdit<S> =
  | { readonly kind: typeof EditKind.None }
  | { readonly kind: typeof EditKind.Beginning; readonly requestId: string }
  | { readonly kind: typeof EditKind.Editing; readonly requestId: string; readonly leaseId: string; readonly stash: S };

export const NO_EDIT: ComposerEdit<never> = { kind: EditKind.None };

export const EditEventType = {
  Request: "request",
  Refused: "refused",
  Begin: "begin",
  Saved: "saved",
  Cancelled: "cancelled",
  Lost: "lost",
} as const;
export type EditEventType = (typeof EditEventType)[keyof typeof EditEventType];

export type EditEvent<S> =
  | { readonly type: typeof EditEventType.Request; readonly requestId: string }
  | { readonly type: typeof EditEventType.Refused }
  | { readonly type: typeof EditEventType.Begin; readonly requestId: string; readonly leaseId: string; readonly stash: S }
  | { readonly type: typeof EditEventType.Saved }
  | { readonly type: typeof EditEventType.Cancelled }
  | { readonly type: typeof EditEventType.Lost };

export function reduceEdit<S>(edit: ComposerEdit<S>, event: EditEvent<S>): ComposerEdit<S> {
  switch (event.type) {
    case EditEventType.Request:
      return edit.kind === EditKind.None ? { kind: EditKind.Beginning, requestId: event.requestId } : edit;
    case EditEventType.Refused:
      return edit.kind === EditKind.Beginning ? { kind: EditKind.None } : edit;
    case EditEventType.Begin:
      return edit.kind === EditKind.Beginning && edit.requestId === event.requestId ? { kind: EditKind.Editing, requestId: event.requestId, leaseId: event.leaseId, stash: event.stash } : edit;
    case EditEventType.Saved:
    case EditEventType.Cancelled:
    case EditEventType.Lost:
      return edit.kind === EditKind.Editing ? { kind: EditKind.None } : edit;
    default:
      return assertNever(event, "edit event");
  }
}

export function textAfterEnd(end: Exclude<EditEventType, typeof EditEventType.Begin | typeof EditEventType.Request | typeof EditEventType.Refused>, edited: string, stashed: string): string {
  switch (end) {
    case EditEventType.Saved:
    case EditEventType.Cancelled:
      return stashed;
    case EditEventType.Lost:
      return stashed.trim() === "" ? edited : `${edited}\n\n${stashed}`;
    default:
      return assertNever(end, "edit end");
  }
}

export function phaseOf(running: boolean, hasDraft: boolean, pending: Pending, edit: ComposerEdit<unknown> = NO_EDIT, hasFiles = false): Phase {
  if (edit.kind === EditKind.Editing) {
    return pending === PendingKind.Save ? PhaseKind.Saving : hasDraft ? PhaseKind.Editing : PhaseKind.EditingEmpty;
  }
  if (pending === PendingKind.Send) {
    return PhaseKind.Sending;
  }
  if (pending === PendingKind.Queue) {
    return PhaseKind.Queueing;
  }
  if (pending === PendingKind.Command) {
    return PhaseKind.Commanding;
  }
  hasDraft ||= hasFiles;
  if (running) {
    return hasDraft ? PhaseKind.RunningDrafting : PhaseKind.Running;
  }
  return hasDraft ? PhaseKind.Drafting : PhaseKind.Idle;
}

export type Visibility = "hidden" | "disabled" | "enabled";

export type Controls = {
  readonly send: Visibility;
  readonly queue: Visibility;
  readonly save: Visibility;
  readonly cancelEdit: Visibility;
  readonly stop: boolean;
};

export function controlsOf(phase: Phase, running = false): Controls {
  switch (phase) {
    case PhaseKind.Idle:
      return { send: "disabled", queue: "hidden", save: "hidden", cancelEdit: "hidden", stop: false };
    case PhaseKind.Drafting:
      return { send: "enabled", queue: "hidden", save: "hidden", cancelEdit: "hidden", stop: false };
    case PhaseKind.Sending:
      return { send: "disabled", queue: "hidden", save: "hidden", cancelEdit: "hidden", stop: false };
    case PhaseKind.Commanding:
      return { send: running ? "hidden" : "disabled", queue: running ? "disabled" : "hidden", save: "hidden", cancelEdit: "hidden", stop: running };
    case PhaseKind.Running:
      return { send: "hidden", queue: "hidden", save: "hidden", cancelEdit: "hidden", stop: true };
    case PhaseKind.RunningDrafting:
      return { send: "hidden", queue: "enabled", save: "hidden", cancelEdit: "hidden", stop: true };
    case PhaseKind.Queueing:
      return { send: "hidden", queue: "disabled", save: "hidden", cancelEdit: "hidden", stop: true };
    case PhaseKind.Editing:
      return { send: "hidden", queue: "hidden", save: "enabled", cancelEdit: "enabled", stop: running };
    case PhaseKind.EditingEmpty:
      return { send: "hidden", queue: "hidden", save: "disabled", cancelEdit: "enabled", stop: running };
    case PhaseKind.Saving:
      return { send: "hidden", queue: "hidden", save: "disabled", cancelEdit: "disabled", stop: running };
    default:
      return assertNever(phase, "composer phase");
  }
}

export const EnterAction = { Send: "send", Queue: "queue", Save: "save", None: "none" } as const;
export type EnterAction = (typeof EnterAction)[keyof typeof EnterAction];

export function enterActionOf(phase: Phase): EnterAction {
  const controls = controlsOf(phase);
  if (controls.save === "enabled") {
    return EnterAction.Save;
  }
  if (controls.send === "enabled") {
    return EnterAction.Send;
  }
  return controls.queue === "enabled" ? EnterAction.Queue : EnterAction.None;
}
