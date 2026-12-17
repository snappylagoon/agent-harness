// Dictation session machine (plan: docs/specs/2026-12-16-composer-dictation-plan.md, "The session machine").
// Pure: no UI, no timers, no I/O. The owner feeds events in and runs the returned effects.
//
// Live insertion (plan docs/specs/2026-12-17-faster-dictation-plan.md, 4.3). Listening and Stopping carry one `Capture`: Live (phrases go into the draft as they
// arrive) or Buffer (the text waits for the end). The reducer never sees the draft: it hands the owner an InsertPhrase effect, the owner inserts at the end of
// `committed` (at its own caret for the first phrase) and answers with PhraseInserted{start,end}, the real range.
//
// | Event (run is current)    | Live                                                   | Buffer                                  |
// | Phrase(text)              | InsertPhrase{text, at: committed}; delivered += text;   | queuedPhrases += text                   |
// |                           | interim cleared                                         |                                         |
// | PhraseInserted(start,end) | committed = {committed.start ?? start, end}             | ignored                                 |
// | Partial(text)             | interim = text (a pending pill, not in the draft)       | ignored                                 |
// | DraftEdited(edit)         | committed = mapSpan(committed, edit) (below)            | ignored                                 |
// | DraftCleared | DraftSessionChanged | to Buffer: queued [], delivered kept (inserted text stays) | stays                       |
// | Stop                      | Stopping with the same Capture (interim cleared)        | Stopping with the same Capture          |
// | Final(text), in Stopping  | Commit{text: the part of text not in delivered, span}   | Commit{text: the part not in delivered} |
// | Cancel                    | Idle; the inserted text stays (no undo)                 | Idle                                    |
//
// mapSpan (Commit.ts), the edit is [a, a+deleted): entirely before the span: the span shifts; at or after its end: unchanged; touching the span: the text is the
// person's now, the span follows the edit (start = min, end moves by the edit) and the next phrase is still inserted at its end.
//
// Final reconcile: `delivered` is the raw phrases inserted so far. The final text is the whole transcript of the engine. When the final text starts with
// delivered (white space ignored: the engine and the phrase list may differ in spaces), only the rest is committed (nothing when there is none). When it
// does not start with delivered (the engine corrected an earlier phrase), nothing more is committed: the inserted text stands, the person already has it.
// A Buffer that never inserted has delivered "", so it commits the whole final text, as before.
import { assertNever } from "@agent-harness/client-sdk";

import type { DraftEdit, Span } from "./Commit";
import { mapSpan } from "./Commit";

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

/** How a recording puts its text into the composer. Live inserts each phrase when it arrives; Buffer holds the text until the end. */
export const LiveMode = { Live: "live", Buffer: "buffer" } as const;
export type LiveMode = (typeof LiveMode)[keyof typeof LiveMode];

export type Capture =
  | { mode: typeof LiveMode.Live; /** The text inserted so far; null until the owner reports the first insert. */ committed: Span | null; /** The raw phrases inserted so far. */ delivered: string; /** The open phrase, not in the draft. */ interim: string }
  | { mode: typeof LiveMode.Buffer; queuedPhrases: string[]; /** Phrases a Live capture inserted before it fell back to Buffer. */ delivered: string };

const liveCapture: Capture = { mode: LiveMode.Live, committed: null, delivered: "", interim: "" };
const bufferCapture: Capture = { mode: LiveMode.Buffer, queuedPhrases: [], delivered: "" };
const captureOf = (mode: LiveMode | undefined): Capture => (mode === LiveMode.Live ? liveCapture : bufferCapture);

export type DictationState =
  | { phase: typeof DictationPhase.Idle; lastRun: number }
  | { phase: typeof DictationPhase.Preparing; run: number }
  | ({ phase: typeof DictationPhase.Listening; run: number } & Capture)
  | ({ phase: typeof DictationPhase.Stopping; run: number } & Capture)
  | { phase: typeof DictationPhase.Error; run: number; reason: DictationErrorReason; retryable: boolean; /** The engine's own words for a local engine failure (host `detail`); null when the host gave none. */ detail: string | null };

export const DictationEventKind = {
  Start: "start",
  PermissionDenied: "permission_denied",
  ModelMissing: "model_missing",
  EngineFailed: "engine_failed",
  Ready: "ready",
  Phrase: "phrase",
  Partial: "partial",
  PhraseInserted: "phrase_inserted",
  DraftEdited: "draft_edited",
  DraftCleared: "draft_cleared",
  DraftSessionChanged: "draft_session_changed",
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
  | typeof K.PermissionDenied | typeof K.ModelMissing | typeof K.EngineFailed | typeof K.Stop | typeof K.DraftCleared | typeof K.DraftSessionChanged
  | typeof K.DeviceLost | typeof K.Interrupted | typeof K.SessionChanged | typeof K.Empty | typeof K.NoSpeechExpired;

/** Start, Cancel, Retry and Dismiss are commands from the person and carry no run. */
export type DictationEvent =
  | { kind: typeof K.Start | typeof K.Cancel | typeof K.Retry | typeof K.Dismiss }
  | { kind: RunKind; run: number }
  | { kind: typeof K.HostFailed; run: number; failure: HostFailure; /** The cause the host named, shown with an engine failure only. */ detail?: string }
  /** The mode of the new recording comes from the voice preference `liveText`; without one it is Buffer. */
  | { kind: typeof K.Ready; run: number; mode?: LiveMode }
  | { kind: typeof K.Phrase | typeof K.Final | typeof K.Partial; run: number; text: string }
  /** The owner inserted a phrase and reports the range it really took (space rules included). */
  | { kind: typeof K.PhraseInserted; run: number; start: number; end: number }
  | { kind: typeof K.DraftEdited; run: number; edit: DraftEdit };

export const DictationEffectKind = { Commit: "commit", InsertPhrase: "insert_phrase", ClearNoSpeechTimer: "clear_no_speech_timer", StartNoSpeechTimer: "start_no_speech_timer" } as const;
export type DictationEffect =
  /** The end of the recording: the text still to put in. `span` is the inserted text of a Live capture (put `text` at its end); null in Buffer. An empty `text` is never sent. */
  | { kind: typeof DictationEffectKind.Commit; text: string; queued: string[]; span: Span | null }
  /** Live: insert one phrase (trimmed) at the end of `at`, or at the caret of the recording when `at` is null; answer with PhraseInserted. */
  | { kind: typeof DictationEffectKind.InsertPhrase; text: string; at: Span | null }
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
    case K.Ready: return to({ phase: DictationPhase.Listening, run: state.run, ...captureOf(event.mode) });
    case K.Stop: return to({ phase: DictationPhase.Stopping, run: state.run, ...bufferCapture });
    default: return same(state);
  }
}

/** What a Capture does with the events both Listening and Stopping see. */
function onCapture(state: Extract<DictationState, { mode: LiveMode }>, event: DictationEvent): DictationState {
  if (state.mode !== LiveMode.Live) return state;
  switch (event.kind) {
    case K.PhraseInserted: return { ...state, committed: { start: state.committed?.start ?? event.start, end: event.end } };
    case K.DraftEdited: return state.committed === null ? state : { ...state, committed: mapSpan(state.committed, event.edit) };
    default: return state;
  }
}

const toBuffer = (state: Extract<DictationState, { mode: LiveMode }>): DictationState =>
  state.mode === LiveMode.Live ? { phase: state.phase, run: state.run, mode: LiveMode.Buffer, queuedPhrases: [], delivered: state.delivered } as DictationState : state;

/** The part of the final text the draft does not have yet; white space is ignored when the delivered phrases are matched. */
export function restOfFinal(finalText: string, delivered: string): string {
  const text = finalText.trim();
  const want = delivered.replace(/\s+/gu, "");
  if (want === "") return text;
  let matched = 0;
  let at = 0;
  while (at < text.length && matched < want.length) {
    const char = text[at]!;
    if (!/\s/u.test(char)) {
      if (char !== want[matched]) return "";
      matched += 1;
    }
    at += 1;
  }
  return matched < want.length ? "" : text.slice(at).trim();
}

function onListening(state: Extract<DictationState, { phase: "listening" }>, event: DictationEvent): DictationResult {
  switch (event.kind) {
    case K.Phrase: {
      if (state.mode === LiveMode.Buffer) return to({ ...state, queuedPhrases: [...state.queuedPhrases, event.text] });
      const text = event.text.trim();
      if (text === "") return same(state);
      return to({ ...state, delivered: state.delivered + text, interim: "" }, [{ kind: DictationEffectKind.InsertPhrase, text, at: state.committed }]);
    }
    case K.Partial: return state.mode === LiveMode.Live ? to({ ...state, interim: event.text }) : same(state);
    case K.PhraseInserted:
    case K.DraftEdited: return to(onCapture(state, event));
    case K.DraftCleared:
    case K.DraftSessionChanged: return to(toBuffer(state));
    case K.Stop: return to(state.mode === LiveMode.Live ? { ...state, phase: DictationPhase.Stopping, interim: "" } : { ...state, phase: DictationPhase.Stopping });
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
    case K.Final: {
      const text = restOfFinal(event.text, state.delivered);
      const commit: DictationEffect = { kind: DictationEffectKind.Commit, text, queued: state.mode === LiveMode.Buffer ? state.queuedPhrases : [], span: state.mode === LiveMode.Live ? state.committed : null };
      return to(idle(state.run), text === "" ? [] : [commit]);
    }
    case K.PhraseInserted:
    case K.DraftEdited: return to(onCapture(state, event));
    case K.DraftCleared:
    case K.DraftSessionChanged: return to(toBuffer(state));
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
      return state.retryable ? to({ phase: DictationPhase.Stopping, run: state.run + 1, ...bufferCapture }) : same(state);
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

/** The open phrase of a Live capture, for the pending pill; "" when there is none. */
export const interimOf = (state: DictationState): string => (state.phase === DictationPhase.Listening && state.mode === LiveMode.Live ? state.interim : "");

export const isBusy = (state: DictationState): boolean =>
  state.phase === DictationPhase.Preparing || state.phase === DictationPhase.Listening || state.phase === DictationPhase.Stopping;
export const canStart = (state: DictationState): boolean => state.phase === DictationPhase.Idle || state.phase === DictationPhase.Error;
export const canStop = (state: DictationState): boolean => state.phase === DictationPhase.Preparing || state.phase === DictationPhase.Listening;
export const canCancel = (state: DictationState): boolean => state.phase === DictationPhase.Listening;
export const canRetry = (state: DictationState): boolean => state.phase === DictationPhase.Error && state.retryable;
