import { assertNever } from "@agent-harness/client-sdk";

import type { DraftEdit, Span } from "./Commit";
import { mapSpan } from "./Commit";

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
  EngineStopped: "engine_stopped",
  Backpressure: "backpressure",
  Remote: "remote",
} as const;
export type DictationErrorReason = (typeof DictationErrorReason)[keyof typeof DictationErrorReason];

export const HostFailure = { EngineStopped: "engine_stopped", ModelMissing: "model_missing", Backpressure: "backpressure", Remote: "remote", Unknown: "unknown" } as const;
export type HostFailure = (typeof HostFailure)[keyof typeof HostFailure];

const REASON_OF_FAILURE: Record<HostFailure, DictationErrorReason> = {
  [HostFailure.EngineStopped]: DictationErrorReason.EngineStopped,
  [HostFailure.ModelMissing]: DictationErrorReason.ModelMissing,
  [HostFailure.Backpressure]: DictationErrorReason.Backpressure,
  [HostFailure.Remote]: DictationErrorReason.Remote,
  [HostFailure.Unknown]: DictationErrorReason.Interrupted,
};

export const LiveMode = { Live: "live", Buffer: "buffer" } as const;
export type LiveMode = (typeof LiveMode)[keyof typeof LiveMode];

export type Capture =
  | { mode: typeof LiveMode.Live;  committed: Span | null;  delivered: string;  interim: string }
  | { mode: typeof LiveMode.Buffer; queuedPhrases: string[];  delivered: string };

const liveCapture: Capture = { mode: LiveMode.Live, committed: null, delivered: "", interim: "" };
const bufferCapture: Capture = { mode: LiveMode.Buffer, queuedPhrases: [], delivered: "" };
const captureOf = (mode: LiveMode | undefined): Capture => (mode === LiveMode.Live ? liveCapture : bufferCapture);

export type DictationState =
  | { phase: typeof DictationPhase.Idle; lastRun: number }
  | { phase: typeof DictationPhase.Preparing; run: number }
  | ({ phase: typeof DictationPhase.Listening; run: number } & Capture)
  | ({ phase: typeof DictationPhase.Stopping; run: number } & Capture)
  | { phase: typeof DictationPhase.Error; run: number; reason: DictationErrorReason; retryable: boolean;  detail: string | null };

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

export type DictationEvent =
  | { kind: typeof K.Start | typeof K.Cancel | typeof K.Retry | typeof K.Dismiss }
  | { kind: RunKind; run: number }
  | { kind: typeof K.HostFailed; run: number; failure: HostFailure;  detail?: string }
  | { kind: typeof K.Ready; run: number; mode?: LiveMode }
  | { kind: typeof K.Phrase | typeof K.Final | typeof K.Partial; run: number; text: string }
  | { kind: typeof K.PhraseInserted; run: number; start: number; end: number }
  | { kind: typeof K.DraftEdited; run: number; edit: DraftEdit };

export const DictationEffectKind = { Commit: "commit", InsertPhrase: "insert_phrase", ClearNoSpeechTimer: "clear_no_speech_timer", StartNoSpeechTimer: "start_no_speech_timer" } as const;
export type DictationEffect =
  | { kind: typeof DictationEffectKind.Commit; text: string; queued: string[]; span: Span | null }
  | { kind: typeof DictationEffectKind.InsertPhrase; text: string; at: Span | null }
  | { kind: typeof DictationEffectKind.ClearNoSpeechTimer | typeof DictationEffectKind.StartNoSpeechTimer };

export type DictationResult = { state: DictationState; effects: DictationEffect[]; refused: boolean };

export const initialDictation: DictationState = { phase: DictationPhase.Idle, lastRun: 0 };

const currentRun = (state: DictationState): number => (state.phase === DictationPhase.Idle ? state.lastRun : state.run);
const same = (state: DictationState): DictationResult => ({ state, effects: [], refused: false });
const to = (state: DictationState, effects: DictationEffect[] = []): DictationResult => ({ state, effects, refused: false });
const fail = (run: number, reason: DictationErrorReason, retryable = false, detail: string | null = null): DictationState => ({ phase: DictationPhase.Error, run, reason, retryable, detail });
const hostFail = (run: number, event: Extract<DictationEvent, { kind: typeof K.HostFailed }>): DictationState =>
  event.failure === HostFailure.Unknown ? fail(run, DictationErrorReason.Transcription, true) : fail(run, REASON_OF_FAILURE[event.failure], false, event.failure === HostFailure.EngineStopped ? (event.detail ?? null) : null);
const idle = (lastRun: number): DictationState => ({ phase: DictationPhase.Idle, lastRun });
const clearTimer: DictationEffect = { kind: DictationEffectKind.ClearNoSpeechTimer };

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

export const interimOf = (state: DictationState): string => (state.phase === DictationPhase.Listening && state.mode === LiveMode.Live ? state.interim : "");

export const isBusy = (state: DictationState): boolean =>
  state.phase === DictationPhase.Preparing || state.phase === DictationPhase.Listening || state.phase === DictationPhase.Stopping;
export const canStart = (state: DictationState): boolean => state.phase === DictationPhase.Idle || state.phase === DictationPhase.Error;
export const canStop = (state: DictationState): boolean => state.phase === DictationPhase.Preparing || state.phase === DictationPhase.Listening;
export const canCancel = (state: DictationState): boolean => state.phase === DictationPhase.Listening;
export const canRetry = (state: DictationState): boolean => state.phase === DictationPhase.Error && state.retryable;
