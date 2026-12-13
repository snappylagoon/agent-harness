import { assertNever } from "@agent-harness/client-sdk";

// The first message of the new-session landing is three calls: create the session, attach the files, start the turn. This is the machine
// of that submit: Idle, Creating, Attaching(sessionId), Starting(sessionId) or Failed(step, sessionId). A retry after a failure RESUMES at the step
// that failed (the session made is kept, the files already attached are skipped), so it never makes a second session and orphans the first.

export const SendStep = { Create: "create", Attach: "attach", Start: "start" } as const;
export type SendStep = (typeof SendStep)[keyof typeof SendStep];

export const SendKind = { Idle: "idle", Creating: "creating", Attaching: "attaching", Starting: "starting", Failed: "failed" } as const;
export type SendKind = (typeof SendKind)[keyof typeof SendKind];

export type SendState =
  | { readonly kind: typeof SendKind.Idle }
  | { readonly kind: typeof SendKind.Creating }
  | { readonly kind: typeof SendKind.Attaching; readonly sessionId: string; readonly attached: readonly string[] }
  | { readonly kind: typeof SendKind.Starting; readonly sessionId: string; readonly attached: readonly string[] }
  /** `sessionId` is null when the failure was the creation itself. */
  | { readonly kind: typeof SendKind.Failed; readonly step: SendStep; readonly sessionId: string | null; readonly attached: readonly string[]; readonly error: unknown };

export const IDLE_SEND: SendState = { kind: SendKind.Idle };

export const SendEventType = { Begin: "begin", Created: "created", Attached: "attached", FilesDone: "files_done", MoreFiles: "more_files", Started: "started", Failed: "failed" } as const;
export type SendEvent =
  | { readonly type: typeof SendEventType.Begin }
  | { readonly type: typeof SendEventType.Created; readonly sessionId: string }
  /** `key` names the file (`fileKey`), so a retry with the same files skips it. */
  | { readonly type: typeof SendEventType.Attached; readonly key: string }
  | { readonly type: typeof SendEventType.FilesDone }
  /** A retry brings files that are not attached yet: back to attaching, on the same session. */
  | { readonly type: typeof SendEventType.MoreFiles }
  | { readonly type: typeof SendEventType.Started }
  | { readonly type: typeof SendEventType.Failed; readonly error: unknown };

/** Where a failed submit resumes, as the state that is in flight again. */
function resumed(state: Extract<SendState, { readonly kind: typeof SendKind.Failed }>): SendState {
  switch (state.step) {
    case SendStep.Create:
      return { kind: SendKind.Creating };
    case SendStep.Attach:
      return { kind: SendKind.Attaching, sessionId: state.sessionId!, attached: state.attached };
    case SendStep.Start:
      return { kind: SendKind.Starting, sessionId: state.sessionId!, attached: state.attached };
    default:
      return assertNever(state.step, "send step");
  }
}

/** An event that does not fit the state (a second Begin while a call is in flight, a late reply after a failure) keeps it. */
export function reduceSend(state: SendState, event: SendEvent): SendState {
  switch (event.type) {
    case SendEventType.Begin:
      switch (state.kind) {
        case SendKind.Idle:
          return { kind: SendKind.Creating };
        case SendKind.Failed:
          return resumed(state);
        case SendKind.Creating:
        case SendKind.Attaching:
        case SendKind.Starting:
          return state;
        default:
          return assertNever(state, "send state");
      }
    case SendEventType.Created:
      return state.kind === SendKind.Creating ? { kind: SendKind.Attaching, sessionId: event.sessionId, attached: [] } : state;
    case SendEventType.Attached:
      return state.kind === SendKind.Attaching ? { ...state, attached: [...state.attached, event.key] } : state;
    case SendEventType.FilesDone:
      return state.kind === SendKind.Attaching ? { kind: SendKind.Starting, sessionId: state.sessionId, attached: state.attached } : state;
    case SendEventType.MoreFiles:
      return state.kind === SendKind.Starting ? { kind: SendKind.Attaching, sessionId: state.sessionId, attached: state.attached } : state;
    case SendEventType.Started:
      return state.kind === SendKind.Starting ? IDLE_SEND : state;
    case SendEventType.Failed:
      switch (state.kind) {
        case SendKind.Creating:
          return { kind: SendKind.Failed, step: SendStep.Create, sessionId: null, attached: [], error: event.error };
        case SendKind.Attaching:
          return { kind: SendKind.Failed, step: SendStep.Attach, sessionId: state.sessionId, attached: state.attached, error: event.error };
        case SendKind.Starting:
          return { kind: SendKind.Failed, step: SendStep.Start, sessionId: state.sessionId, attached: state.attached, error: event.error };
        case SendKind.Idle:
        case SendKind.Failed:
          return state;
        default:
          return assertNever(state, "send state");
      }
    default:
      return assertNever(event, "send event");
  }
}

/** A file's identity for "already attached": name, size and time (two files of one name in a drop differ in size or time). */
export const fileKey = (file: { readonly name: string; readonly size: number; readonly lastModified?: number }): string => `${file.name}/${file.size}/${file.lastModified ?? 0}`;

export type SendCalls<F extends { readonly name: string; readonly size: number; readonly lastModified?: number }> = {
  readonly create: () => Promise<string>;
  readonly attach: (sessionId: string, file: F) => Promise<void>;
  readonly start: (sessionId: string) => Promise<void>;
};

/** Holds the machine between attempts (a ref in the screen): `current()` is its state, `dispatch` steps it. */
export type SendStore = { current: SendState };

/**
 * One attempt of the submit, from wherever the store stands: a fresh Idle creates; a Failed one resumes at its step; one in flight is refused (a
 * double click). Resolves with the session id when the turn started; rejects with the failing call's error, the store then holding Failed.
 */
export async function runSend<F extends { readonly name: string; readonly size: number; readonly lastModified?: number }>(store: SendStore, calls: SendCalls<F>, files: readonly F[]): Promise<string | null> {
  const step = (event: SendEvent): void => {
    store.current = reduceSend(store.current, event);
  };
  const before = store.current;
  step({ type: SendEventType.Begin });
  if (store.current === before && before.kind !== SendKind.Idle && before.kind !== SendKind.Failed) {
    return null; // a call is already in flight
  }
  try {
    if (store.current.kind === SendKind.Starting && files.some((file) => !(store.current as { attached: readonly string[] }).attached.includes(fileKey(file)))) {
      step({ type: SendEventType.MoreFiles });
    }
    if (store.current.kind === SendKind.Creating) {
      step({ type: SendEventType.Created, sessionId: await calls.create() });
    }
    if (store.current.kind === SendKind.Attaching) {
      for (const file of files) {
        const state = store.current;
        if (state.kind !== SendKind.Attaching) {
          break;
        }
        const key = fileKey(file);
        if (!state.attached.includes(key)) {
          await calls.attach(state.sessionId, file);
          step({ type: SendEventType.Attached, key });
        }
      }
      step({ type: SendEventType.FilesDone });
    }
    const starting = store.current;
    if (starting.kind !== SendKind.Starting) {
      return null;
    }
    await calls.start(starting.sessionId);
    step({ type: SendEventType.Started });
    return starting.sessionId;
  } catch (error) {
    step({ type: SendEventType.Failed, error });
    throw error;
  }
}
