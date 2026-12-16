// Dictation session machine (plan: docs/specs/2026-12-16-composer-dictation-plan.md, "The session machine").
// Pure: no UI, no timers, no I/O. The owner feeds events in and runs the returned effects.
import { assertNever } from "@agent-harness/client-sdk";

/** The owner fires NoSpeechExpired this long after the no_speech error appears. */
export const NO_SPEECH_CLEAR_MS = 2500;

export const DictationPhase = { Idle: "idle", Preparing: "preparing", Listening: "listening", Stopping: "stopping", Error: "error" } as const;
export type DictationPhase = (typeof DictationPhase)[keyof typeof DictationPhase];
export const DictationErrorReason = {
  Microphone: "microphone",
  ModelMissing: "model_missing",
  Engine: "engine",
  NoSpeech: "no_speech",
  Interrupted: "interrupted",
  DeviceLost: "device_lost",
  Transcription: "transcription",
  /** The host said the speech engine failed to load or stopped (`speech_engine_failed`, `speech_not_available`). */
  EngineStopped: "engine_stopped",
  /** The audio could not be handed to the host fast enough: its queue and the buffer of the client were both full. */
  Backpressure: "backpressure",
  /** The remote transcription service answered with an error. */
  Remote: "remote",
} as const;
export type DictationErrorReason = (typeof DictationErrorReason)[keyof typeof DictationErrorReason];

/** What the host (or the path to it) reported when a session failed: the closed set the app tells apart; the owner maps the wire `code` to one. */
export const HostFailure = { EngineStopped: "engine_stopped", ModelMissing: "model_missing", Backpressure: "backpressure", Remote: "remote", Unknown: "unknown" } as const;
export type HostFailure = (typeof HostFailure)[keyof typeof HostFailure];

/** The reason a failure of the host shows while recording. `Unknown` is the old generic interruption. */
const REASON_OF_FAILURE: Record<HostFailure, DictationErrorReason> = {
  [HostFailure.EngineStopped]: DictationErrorReason.EngineStopped,
  [HostFailure.ModelMissing]: DictationErrorReason.ModelMissing,
  [HostFailure.Backpressure]: DictationErrorReason.Backpressure,
  [HostFailure.Remote]: DictationErrorReason.Remote,
  [HostFailure.Unknown]: DictationErrorReason.Interrupted,
};

export type DictationState =
  | { phase: typeof DictationPhase.Idle; lastRun: number }
  | { phase: typeof DictationPhase.Preparing; run: number }
  | { phase: typeof DictationPhase.Listening; run: number; queuedPhrases: string[] }
  | { phase: typeof DictationPhase.Stopping; run: number; queuedPhrases: string[] }
  | { phase: typeof DictationPhase.Error; run: number; reason: DictationErrorReason; retryable: boolean; /** The engine's own words for a local engine failure (host `detail`); null when the host gave none. */ detail: string | null };

export const DictationEventKind = {
  Start: "start",
  PermissionDenied: "permission_denied",
  ModelMissing: "model_missing",
  EngineFailed: "engine_failed",
  Ready: "ready",
  Phrase: "phrase",
  Stop: "stop",
  Cancel: "cancel",
  DeviceLost: "device_lost",
  Interrupted: "interrupted",
  HostFailed: "host_failed",
  SessionChanged: "session_changed",
  Final: "final",
  Empty: "empty",
  Retry: "retry",
  Dismiss: "dismiss",
  NoSpeechExpired: "no_speech_expired",
} as const;
const K = DictationEventKind;

type RunKind =
  | typeof K.PermissionDenied | typeof K.ModelMissing | typeof K.EngineFailed | typeof K.Ready | typeof K.Stop
  | typeof K.DeviceLost | typeof K.Interrupted | typeof K.SessionChanged | typeof K.Empty | typeof K.NoSpeechExpired;

/** Start, Cancel, Retry and Dismiss are commands from the person and carry no run. */
export type DictationEvent =
  | { kind: typeof K.Start | typeof K.Cancel | typeof K.Retry | typeof K.Dismiss }
  | { kind: RunKind; run: number }
  | { kind: typeof K.HostFailed; run: number; failure: HostFailure; /** The cause the host named, shown with an engine failure only. */ detail?: string }
  | { kind: typeof K.Phrase | typeof K.Final; run: number; text: string };

export const DictationEffectKind = { Commit: "commit", ClearNoSpeechTimer: "clear_no_speech_timer", StartNoSpeechTimer: "start_no_speech_timer" } as const;
export type DictationEffect =
  | { kind: typeof DictationEffectKind.Commit; text: string; queued: string[] }
  | { kind: typeof DictationEffectKind.ClearNoSpeechTimer | typeof DictationEffectKind.StartNoSpeechTimer };

export type DictationResult = { state: DictationState; effects: DictationEffect[]; refused: boolean };

export const initialDictation: DictationState = { phase: DictationPhase.Idle, lastRun: 0 };

const currentRun = (state: DictationState): number => (state.phase === DictationPhase.Idle ? state.lastRun : state.run);
const same = (state: DictationState): DictationResult => ({ state, effects: [], refused: false });
const to = (state: DictationState, effects: DictationEffect[] = []): DictationResult => ({ state, effects, refused: false });
const fail = (run: number, reason: DictationErrorReason, retryable = false, detail: string | null = null): DictationState => ({ phase: DictationPhase.Error, run, reason, retryable, detail });
/** A failed host session: the reason its failure stands for, with the host's cause when the engine stopped (any other reason has a sentence that says it all). */
const hostFail = (run: number, event: Extract<DictationEvent, { kind: typeof K.HostFailed }>): DictationState =>
  event.failure === HostFailure.Unknown ? fail(run, DictationErrorReason.Transcription, true) : fail(run, REASON_OF_FAILURE[event.failure], false, event.failure === HostFailure.EngineStopped ? (event.detail ?? null) : null);
const idle = (lastRun: number): DictationState => ({ phase: DictationPhase.Idle, lastRun });
const clearTimer: DictationEffect = { kind: DictationEffectKind.ClearNoSpeechTimer };

/** Leaving an Error clears the self-clear timer; only no_speech ever had one. */
const leaving = (state: DictationState): DictationEffect[] => (state.phase === DictationPhase.Error && state.reason === DictationErrorReason.NoSpeech ? [clearTimer] : []);

function onStart(state: DictationState): DictationResult {
  if (state.phase === DictationPhase.Idle || state.phase === DictationPhase.Error) {
    return to({ phase: DictationPhase.Preparing, run: currentRun(state) + 1 }, leaving(state));
  }
  return { state, effects: [], refused: true };
}

function onPreparing(state: Extract<DictationState, { phase: "preparing" }>, event: DictationEvent): DictationResult {
  switch (event.kind) {
    case K.PermissionDenied: return to(fail(state.run, DictationErrorReason.Microphone));
    case K.ModelMissing: return to(fail(state.run, DictationErrorReason.ModelMissing));
    case K.EngineFailed: return to(fail(state.run, DictationErrorReason.Engine));
    case K.Ready: return to({ phase: DictationPhase.Listening, run: state.run, queuedPhrases: [] });
    case K.Stop: return to({ phase: DictationPhase.Stopping, run: state.run, queuedPhrases: [] });
    default: return same(state);
  }
}

function onListening(state: Extract<DictationState, { phase: "listening" }>, event: DictationEvent): DictationResult {
  switch (event.kind) {
    case K.Phrase: return to({ ...state, queuedPhrases: [...state.queuedPhrases, event.text] });
    case K.Stop: return to({ phase: DictationPhase.Stopping, run: state.run, queuedPhrases: state.queuedPhrases });
    case K.Cancel: return to(idle(state.run));
    case K.DeviceLost: return to(fail(state.run, DictationErrorReason.DeviceLost));
    case K.Interrupted:
    case K.SessionChanged: return to(fail(state.run, DictationErrorReason.Interrupted));
    case K.HostFailed: return to(event.failure === HostFailure.Unknown ? fail(state.run, DictationErrorReason.Interrupted) : hostFail(state.run, event));
    default: return same(state);
  }
}

function onStopping(state: Extract<DictationState, { phase: "stopping" }>, event: DictationEvent): DictationResult {
  switch (event.kind) {
    case K.Final: return to(idle(state.run), [{ kind: DictationEffectKind.Commit, text: event.text, queued: state.queuedPhrases }]);
    case K.Empty: return to(fail(state.run, DictationErrorReason.NoSpeech), [{ kind: DictationEffectKind.StartNoSpeechTimer }]);
    case K.EngineFailed: return to(fail(state.run, DictationErrorReason.Transcription, true));
    // an unknown failure while the host transcribes the rest may be a one-off: it can be retried; a named one says what to change instead
    case K.HostFailed: return to(hostFail(state.run, event));
    default: return same(state);
  }
}

function onError(state: Extract<DictationState, { phase: "error" }>, event: DictationEvent): DictationResult {
  switch (event.kind) {
    case K.Retry:
      return state.retryable ? to({ phase: DictationPhase.Stopping, run: state.run + 1, queuedPhrases: [] }) : same(state);
    case K.Dismiss: return to(idle(state.run), leaving(state));
    case K.NoSpeechExpired: return state.reason === DictationErrorReason.NoSpeech ? to(idle(state.run)) : same(state);
    default: return same(state);
  }
}

const isRunEvent = (event: DictationEvent): event is Extract<DictationEvent, { run: number }> => "run" in event;

/** Every (state, event) pair not in the plan's table leaves the state unchanged; nothing throws. */
export function reduceDictation(state: DictationState, event: DictationEvent): DictationResult {
  if (isRunEvent(event) && event.run !== currentRun(state)) return same(state);
  if (event.kind === K.Start) return onStart(state);
  switch (state.phase) {
    case DictationPhase.Idle: return same(state);
    case DictationPhase.Preparing: return onPreparing(state, event);
    case DictationPhase.Listening: return onListening(state, event);
    case DictationPhase.Stopping: return onStopping(state, event);
    case DictationPhase.Error: return onError(state, event);
    default: return assertNever(state);
  }
}

export const isBusy = (state: DictationState): boolean =>
  state.phase === DictationPhase.Preparing || state.phase === DictationPhase.Listening || state.phase === DictationPhase.Stopping;
export const canStart = (state: DictationState): boolean => state.phase === DictationPhase.Idle || state.phase === DictationPhase.Error;
export const canStop = (state: DictationState): boolean => state.phase === DictationPhase.Preparing || state.phase === DictationPhase.Listening;
export const canCancel = (state: DictationState): boolean => state.phase === DictationPhase.Listening;
export const canRetry = (state: DictationState): boolean => state.phase === DictationPhase.Error && state.retryable;
