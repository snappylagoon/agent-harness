import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SpeechEventKind, type SpeechEarly, type SpeechVad } from "@agent-harness/core/Speech";
import { ignoreUnknown } from "@agent-harness/protocol/Never";

import type { AudioSource, AudioSourceError, Unsubscribe } from "./AudioSource";
import { AudioSourceErrorKind } from "./AudioSource";
import type { DraftEdit, Span } from "./Commit";
import {
  canCancel, canRetry, canStart, canStop, DictationEffectKind, DictationErrorReason, DictationEventKind as K, DictationPhase, HostFailure, initialDictation, interimOf, isBusy, LiveMode,
  NO_SPEECH_CLEAR_MS, reduceDictation, type DictationEvent, type DictationState,
} from "./DictationState";
import { createFrameSender, FrameSenderFailureKind, type FrameSender, type FrameSenderFailure } from "./FrameSender";
import { toSourceError } from "./SourceFailure";


export interface SpeechApi {
  start(input: { model?: string; language?: string; vad?: SpeechVad; early?: SpeechEarly; run: number }): Promise<{ sessionId: string; run: number }>;
  audio(input: { sessionId: string; run: number; seq: number; pcmB64: string }): Promise<unknown>;
  stop(input: { sessionId: string; run: number; cancel?: boolean }): Promise<unknown>;
  follow(input: { sessionId: string }): AsyncIterable<unknown> & { close?(): unknown };
}

export interface DictationTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface DictationControllerDeps {
  speech: SpeechApi;
  source: AudioSource;
  model?: string;
  language?: string;
  deviceId?: string;
  voice?: () => { language: string | undefined; deviceId: string | null;  liveText?: boolean;  vad?: SpeechVad;  early?: SpeechEarly };
  onCommit(text: string): void;
  onInsert?(text: string, at: Span | null): Span | null;
  timers?: DictationTimers;
}

export interface DictationView {
  phase: DictationState["phase"];
  level: number;
  canStart: boolean;
  canStop: boolean;
  canCancel: boolean;
  canRetry: boolean;
  error: DictationErrorReason | null;
  interim: string;
}

export interface DictationController {
  getState(): DictationState;
  getView(): DictationView;
  subscribe(listener: () => void): Unsubscribe;
  start(): Promise<boolean>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
  retry(): Promise<void>;
  dismiss(): void;
  draftEdited(edit: DraftEdit): void;
  draftCleared(): void;
  sessionChanged(): void;
  dispose(): Promise<void>;
}

const defaultTimers: DictationTimers = { set: (callback, ms) => setTimeout(callback, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };

export function pcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm.length; i++) view.setInt16(i * 2, pcm[i] as number, true);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

interface HostSession {
  id: string;
  hostRun: number;
  sender: FrameSender;
  closed: boolean;
  following: boolean;
  stream: { close?(): unknown } | null;
}

function failureOf(code: string | null, remote: boolean): HostFailure {
  switch (code) {
    case AiErrorCode.SpeechEngineFailed: return remote ? HostFailure.Remote : HostFailure.EngineStopped;
    case AiErrorCode.SpeechNotAvailable: return HostFailure.EngineStopped;
    case AiErrorCode.SpeechModelMissing: return HostFailure.ModelMissing;
    case AiErrorCode.SpeechBackpressure: return HostFailure.Backpressure;
    default: return HostFailure.Unknown;
  }
}

const isRemoteAddress = (model: string | undefined): boolean => model !== undefined && !model.startsWith("local:");

const codeOf = (caught: unknown): string | null => {
  const code = (caught as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

export function createDictationController(deps: DictationControllerDeps): DictationController {
  const timers = deps.timers ?? defaultTimers;
  const listeners = new Set<() => void>();
  let state: DictationState = initialDictation;
  const phaseNow = (): DictationState["phase"] => state.phase;
  let level = 0;
  let view: DictationView | null = null;
  let session: HostSession | null = null;
  let noSpeechTimer: unknown = null;
  let sourceSubs: Unsubscribe[] = [];
  let disposed = false;

  const runOf = (s: DictationState): number => (s.phase === DictationPhase.Idle ? s.lastRun : s.run);

  function computeView(): DictationView {
    return {
      phase: state.phase,
      level: state.phase === DictationPhase.Listening ? level : 0,
      canStart: canStart(state),
      canStop: canStop(state),
      canCancel: canCancel(state),
      canRetry: canRetry(state),
      error: state.phase === DictationPhase.Error ? state.reason : null,
      interim: interimOf(state),
    };
  }
  const changed = (): void => {
    view = null;
    for (const listener of [...listeners]) listener();
  };

  function dispatch(event: DictationEvent): boolean {
    const result = reduceDictation(state, event);
    const before = state;
    state = result.state;
    for (const effect of result.effects) {
      if (effect.kind === DictationEffectKind.Commit) deps.onCommit(effect.text);
      else if (effect.kind === DictationEffectKind.InsertPhrase) insertPhrase(effect.text, effect.at);
      else if (effect.kind === DictationEffectKind.StartNoSpeechTimer) {
        const run = runOf(state);
        noSpeechTimer = timers.set(() => dispatch({ kind: K.NoSpeechExpired, run }), NO_SPEECH_CLEAR_MS);
      } else if (noSpeechTimer !== null) {
        timers.clear(noSpeechTimer);
        noSpeechTimer = null;
      }
    }
    if (state !== before) {
      if (!isBusy(state) && !canRetry(state)) closeSession();
      changed();
    }
    return !result.refused;
  }

  function insertPhrase(text: string, at: Span | null): void {
    const run = runOf(state);
    const took = deps.onInsert?.(text, at) ?? null;
    if (took === null) {
      deps.onCommit(text);
      dispatch({ kind: K.DraftSessionChanged, run });
      return;
    }
    dispatch({ kind: K.PhraseInserted, run, start: took.start, end: took.end });
  }

  function closeSession(): void {
    const s = session;
    session = null;
    if (s === null) return;
    s.closed = true;
    s.sender.close();
    void s.stream?.close?.();
  }

  function dropSourceSubscriptions(): void {
    for (const off of sourceSubs.splice(0)) off();
  }

  async function stopSource(): Promise<void> {
    await deps.source.stop().catch(() => undefined);
    dropSourceSubscriptions();
    level = 0;
  }

  const cancelHost = (s: HostSession | null): void => {
    if (s !== null && s.id !== "") void deps.speech.stop({ sessionId: s.id, run: s.hostRun, cancel: true }).catch(() => undefined);
  };

  function hostFailure(s: HostSession, code: string | null, detail?: string): void {
    if (s !== session) return;
    const run = runOf(state);
    const failure = failureOf(code, isRemoteAddress(deps.model));
    if (state.phase === DictationPhase.Listening) {
      const hadSession = session;
      void stopSource();
      dispatch({ kind: K.HostFailed, run, failure, ...(detail === undefined ? {} : { detail }) });
      cancelHost(hadSession);
    } else if (state.phase === DictationPhase.Stopping) dispatch({ kind: K.HostFailed, run, failure, ...(detail === undefined ? {} : { detail }) });
  }

  const senderFailed = (s: HostSession, failure: FrameSenderFailure): void => {
    if (s.closed) return;
    hostFailure(s, failure.kind === FrameSenderFailureKind.BufferFull ? AiErrorCode.SpeechBackpressure : failure.code);
  };

  async function follow(s: HostSession): Promise<void> {
    s.following = true;
    try {
      const stream = deps.speech.follow({ sessionId: s.id });
      s.stream = stream;
      for await (const raw of stream) {
        if (s.closed || s !== session) return;
        onHostEvent(s, raw as { kind?: unknown; run?: unknown; text?: unknown; code?: unknown; detail?: unknown });
      }
    } catch {
      if (!s.closed && s === session && state.phase === DictationPhase.Stopping) hostFailure(s, null);
    } finally {
      s.following = false;
    }
  }

  function onHostEvent(s: HostSession, event: { kind?: unknown; run?: unknown; text?: unknown; code?: unknown; detail?: unknown }): void {
    if (event.run !== s.hostRun) return;
    const run = runOf(state);
    const text = typeof event.text === "string" ? event.text : "";
    const kind = event.kind as SpeechEventKind | undefined;
    switch (kind) {
      case SpeechEventKind.Phrase: dispatch({ kind: K.Phrase, run, text }); return;
      case SpeechEventKind.Partial: dispatch({ kind: K.Partial, run, text }); return;
      case SpeechEventKind.Final: dispatch({ kind: K.Final, run, text }); return;
      case SpeechEventKind.Empty: dispatch({ kind: K.Empty, run }); return;
      case SpeechEventKind.Error: hostFailure(s, typeof event.code === "string" ? event.code : null, typeof event.detail === "string" && event.detail !== "" ? event.detail : undefined); return;
      case SpeechEventKind.Ended:
        if (state.phase === DictationPhase.Listening) {
          void stopSource();
          dispatch({ kind: K.SessionChanged, run });
        } else if (state.phase === DictationPhase.Stopping) dispatch({ kind: K.EngineFailed, run });
        return;
      case undefined: return;
      default: ignoreUnknown(kind); return;
    }
  }

  async function finishStop(s: HostSession): Promise<void> {
    await s.sender.drained();
    if (s.closed || s !== session) return;
    try {
      await deps.speech.stop({ sessionId: s.id, run: s.hostRun });
      if (!s.following && !s.closed) void follow(s);
    } catch (caught) {
      hostFailure(s, codeOf(caught));
    }
  }

  async function prepareFailed(run: number, event: "permission_denied" | "model_missing" | "engine_failed"): Promise<void> {
    const s = session;
    await stopSource();
    if (state.phase === DictationPhase.Stopping && runOf(state) === run) dispatch({ kind: K.Empty, run });
    else dispatch({ kind: event, run });
    cancelHost(s);
    closeSession();
  }

  const sourceEvent = (error: AudioSourceError): DictationEvent["kind"] => {
    const listening = state.phase === DictationPhase.Listening;
    if (error.kind === AudioSourceErrorKind.DeviceLost) return K.DeviceLost;
    if (error.kind === AudioSourceErrorKind.Interrupted) return K.Interrupted;
    if (error.kind === AudioSourceErrorKind.PermissionDenied) return listening ? K.Interrupted : K.PermissionDenied;
    return listening ? K.Interrupted : K.EngineFailed;
  };

  function onSourceError(error: AudioSourceError): void {
    if (state.phase !== DictationPhase.Listening && state.phase !== DictationPhase.Preparing) return;
    const run = runOf(state);
    const kind = sourceEvent(error);
    if (state.phase === DictationPhase.Preparing) {
      void prepareFailed(run, kind as "permission_denied" | "engine_failed");
      return;
    }
    const s = session;
    void stopSource();
    dispatch({ kind, run } as DictationEvent);
    cancelHost(s);
  }

  async function runStart(run: number): Promise<void> {
    const s: HostSession = {
      id: "", hostRun: run, closed: false, following: false, stream: null,
      sender: createFrameSender({
        send: (seq, frame) => deps.speech.audio({ sessionId: s.id, run: s.hostRun, seq, pcmB64: pcm16ToBase64(frame) }),
        timers,
        onFailure: (failure) => senderFailed(s, failure),
      }),
    };
    const stale = (): boolean => disposed || runOf(state) !== run || (state.phase !== DictationPhase.Preparing && state.phase !== DictationPhase.Stopping);
    const voice = deps.voice?.();
    const language = voice === undefined ? deps.language : voice.language;
    const liveText = voice?.liveText === true;
    const vad = voice?.vad;
    const early = voice?.early;
    const deviceId = voice === undefined ? deps.deviceId : (voice.deviceId ?? undefined);
    try {
      const started = await deps.speech.start({ ...(deps.model === undefined ? {} : { model: deps.model }), ...(language === undefined ? {} : { language }), ...(vad === undefined ? {} : { vad }), ...(early === undefined ? {} : { early }), run });
      if (stale()) {
        void deps.speech.stop({ sessionId: started.sessionId, run, cancel: true }).catch(() => undefined);
        return;
      }
      s.id = started.sessionId;
      session = s;
      void follow(s);
    } catch (caught) {
      if (stale()) return;
      const code = codeOf(caught);
      await prepareFailed(run, code === AiErrorCode.SpeechModelMissing ? K.ModelMissing : K.EngineFailed);
      return;
    }
    if (phaseNow() === DictationPhase.Stopping) {
      await finishStop(s);
      return;
    }
    sourceSubs = [
      deps.source.onFrame((pcm) => {
        if (s.closed || session !== s) return;
        s.sender.push(pcm);
      }),
      deps.source.onLevel((value) => {
        level = value;
        if (state.phase === DictationPhase.Listening) changed();
      }),
      deps.source.onError(onSourceError),
    ];
    try {
      await deps.source.start({ ...(deviceId === undefined ? {} : { deviceId }) });
    } catch (caught) {
      if (disposed || runOf(state) !== run) return;
      const error = toSourceError(caught);
      await prepareFailed(run, error.kind === AudioSourceErrorKind.PermissionDenied ? K.PermissionDenied : K.EngineFailed);
      return;
    }
    if (disposed || runOf(state) !== run) return;
    if (phaseNow() === DictationPhase.Stopping) {
      await stopSource();
      await finishStop(s);
      return;
    }
    dispatch({ kind: K.Ready, run, mode: liveText ? LiveMode.Live : LiveMode.Buffer });
  }

  return {
    getState: () => state,
    getView: () => (view ??= computeView()),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async start() {
      if (disposed || !dispatch({ kind: K.Start })) return false;
      await runStart(runOf(state));
      return true;
    },
    async stop() {
      if (!canStop(state)) return;
      const preparing = state.phase === DictationPhase.Preparing;
      dispatch({ kind: K.Stop, run: runOf(state) });
      if (preparing) return;
      const s = session;
      await stopSource();
      if (s !== null) await finishStop(s);
    },
    async cancel() {
      if (!canCancel(state)) return;
      const s = session;
      dispatch({ kind: K.Cancel });
      await stopSource();
      cancelHost(s);
    },
    async retry() {
      const s = session;
      if (!canRetry(state) || s === null) return;
      dispatch({ kind: K.Retry });
      await finishStop(s);
    },
    dismiss() {
      dispatch({ kind: K.Dismiss });
    },
    draftEdited(edit) {
      dispatch({ kind: K.DraftEdited, run: runOf(state), edit });
    },
    draftCleared() {
      dispatch({ kind: K.DraftCleared, run: runOf(state) });
    },
    sessionChanged() {
      dispatch({ kind: K.DraftSessionChanged, run: runOf(state) });
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      const s = session;
      const busy = isBusy(state);
      await stopSource();
      if (busy) cancelHost(s);
      closeSession();
      if (noSpeechTimer !== null) timers.clear(noSpeechTimer);
      noSpeechTimer = null;
      listeners.clear();
    },
  };
}
