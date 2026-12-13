import { assertNever } from "@agent-harness/client-sdk";

// The composer's state machine (docs/specs/CHAT_COMPOSER_PLAN.md, 2.3), small and pure. What is known is four facts: whether a turn runs (from
// the feed), whether the draft has text, whether a send or a save is in flight (`pending`), and whether a queued message is being edited
// (`edit`). The phase is derived from them, so it cannot disagree with the session: when the running turn ends with a draft the phase is
// Drafting again (the message is never sent by itself).

export const PhaseKind = {
  Idle: "idle",
  Drafting: "drafting",
  Sending: "sending",
  Running: "running",
  RunningDrafting: "runningDrafting",
  Queueing: "queueing",
  /** A command line (`/rename x`) is being run: a send in flight, so Enter and Send do nothing until the engine answers. */
  Commanding: "commanding",
  /** A queued message is in the box and has text. */
  Editing: "editing",
  /** A queued message is in the box and it is empty: Save waits for text. */
  EditingEmpty: "editingEmpty",
  /** The edit is being saved. */
  Saving: "saving",
} as const;
export type Phase = (typeof PhaseKind)[keyof typeof PhaseKind];

/** A call in flight: a new turn (`send`), a message behind the running one (`queue`), the edit of a queued message (`save`), or a command line being run (`command`). The server's answer ends it. */
export const PendingKind = { Send: "send", Queue: "queue", Save: "save", Command: "command" } as const;
export type Pending = (typeof PendingKind)[keyof typeof PendingKind] | null;

export const PendingEventType = { Begin: "begin", BeginSave: "beginSave", BeginCommand: "beginCommand", Answered: "answered", Failed: "failed" } as const;
export type PendingEvent =
  | { readonly type: typeof PendingEventType.Begin; readonly running: boolean }
  | { readonly type: typeof PendingEventType.BeginSave }
  | { readonly type: typeof PendingEventType.BeginCommand }
  | { readonly type: typeof PendingEventType.Answered }
  | { readonly type: typeof PendingEventType.Failed };

/** `begin`, `beginSave` and `beginCommand` start a call (never over one in flight); the answer, or its failure, ends it. The draft's return on failure is the composer's. */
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

// ── editing a queued message ─────────────────────────────────────────────────────

/**
 * Whether the box holds a queued message being edited. Entering `Editing` stashes what the person had typed (`S`: the text and the file chips)
 * and every way out gives it back: a draft is never lost.
 */
export const EditKind = { None: "none", /** The lease is being asked for: a second request is ignored, and the stash is taken when it is granted. */ Beginning: "beginning", Editing: "editing" } as const;
export type EditKind = (typeof EditKind)[keyof typeof EditKind];

export type ComposerEdit<S> =
  | { readonly kind: typeof EditKind.None }
  | { readonly kind: typeof EditKind.Beginning; readonly requestId: string }
  | { readonly kind: typeof EditKind.Editing; readonly requestId: string; readonly leaseId: string; readonly stash: S };

export const NO_EDIT: ComposerEdit<never> = { kind: EditKind.None };

export const EditEventType = {
  /** The person asked to edit a message; the lease is not granted yet. */
  Request: "request",
  /** The lease was refused (or the call failed): back to no edit. */
  Refused: "refused",
  /** The lease was taken: the message is in the box. */
  Begin: "begin",
  /** The new text was saved. */
  Saved: "saved",
  /** The person gave the edit up. */
  Cancelled: "cancelled",
  /** The lease ran out or was lost, or the message left the queue: the text stays in the box. */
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

/**
 * The edit after an event: None -> Beginning (Request) -> Editing (Begin, with the stash taken when the lease is granted) -> None (Saved, Cancelled, Lost);
 * Beginning -> None on Refused. An event that does not fit the state (a second Request, a Begin nobody asked for) keeps it: one edit at a time.
 */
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

/** What the box holds after an edit ends: `Saved` and `Cancelled` give the stash back; `Lost` keeps the edited text, with the stash after it. */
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
  /** Save edit (the arrow up while a queued message is edited). */
  readonly save: Visibility;
  /** Cancel edit (the X). */
  readonly cancelEdit: Visibility;
  readonly stop: boolean;
};

/**
 * Which buttons the footer shows in a phase (the visibility matrix of the plan, 2.1). Stop is shown while a turn runs, editing or not, so it
 * is the one control that also depends on `running`.
 */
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

/** What Enter does in a phase: send a turn, queue behind the running one, save the edit, or nothing (an empty draft, a call in flight). */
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
