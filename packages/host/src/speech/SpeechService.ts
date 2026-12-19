import { AiErrorCode, SPEECH_MAX_QUEUED_FRAMES, SPEECH_PARTIAL_EVERY_MS, SPEECH_PARTIAL_MAX_PHRASE_MS, SPEECH_SAMPLE_RATE, SpeechEarly, SpeechEventKind, SpeechVad, newId, base64ToBytes, encodePcm16Wav, pcm16ToFloat32 } from "@agent-harness/core";

import { DEFAULT_DICTATION_MODEL, SPEECH_FRAME_BYTES } from "./Destination";
import { EARLY_QUIET_FRAMES, EarlyEffectKind, EarlyEventKind, EarlyStateKind, PhraseCloseReason, idleEarly, reduceEarly } from "./EarlyTranscription";
import type { EarlyEffect, EarlyEvent, EarlyState } from "./EarlyTranscription";
import { SpeechError } from "./Engine";
import { PartialEffectKind, PartialEventKind, idlePartial, reducePartial } from "./PartialTranscription";
import type { PartialEffect, PartialEvent, PartialState } from "./PartialTranscription";
import { SessionEventKind, SessionPhase, idleSession, isBusy, reduceSession } from "./SessionState";
import type { SessionEvent, SessionState } from "./SessionState";
import { cleanTranscript, vocabularyHints } from "./TextCleanup";
import type { CleanupOptions, VocabularyEntry } from "./TextCleanup";
import { AdaptiveEnergyVad, DEFAULT_NOISE_ESCAPE, EnergyVad, VadCutter, hasAudibleWindow } from "./Vad";
import type { Vad } from "./Vad";

/** What `speech.follow` sends, each carrying the client's `run`. */
export type SpeechEvent =
  | { readonly kind: typeof SpeechEventKind.Phrase | typeof SpeechEventKind.Final; readonly run: number; readonly text: string }
  /** A draft of the open phrase; `phraseSeq` is the number the phrase will get, and the `phrase` with that number replaces it. */
  | { readonly kind: typeof SpeechEventKind.Partial; readonly run: number; readonly text: string; readonly phraseSeq: number }
  | { readonly kind: typeof SpeechEventKind.Empty | typeof SpeechEventKind.Ended; readonly run: number }
  | { readonly kind: typeof SpeechEventKind.Error; readonly run: number; readonly code: string; /** The engine's own message, cut to 200 characters (the same text as the log line): so the person is never blind. */ readonly detail: string };

export type SpeechStreamItem = { readonly seq: number; readonly event: SpeechEvent };

/** Clock facts of one decoded phrase, all from the injected clock (an internal measure hook, not a wire type). */
export type PhraseTiming = {
  /** The phrase of the session, counted from 1. */
  readonly phraseSeq: number;
  /** When the last speech frame of the phrase was processed. */
  readonly speechEndMs: number;
  /** When the cutter returned the phrase (hangover, maximum length or the flush at stop). */
  readonly closedMs: number;
  readonly decodeStartMs: number;
  readonly decodeEndMs: number;
  /** Samples of the phrase. */
  readonly samples: number;
  /** Whether the phrase came from the flush at stop. */
  readonly flushed: boolean;
};

export type SpeechUtterance = {
  readonly kind: "partial" | "phrase" | "final";
  readonly text: string;
  readonly sessionId: string;
  readonly run: number;
};

export type SpeechServiceOptions = {
  /** Called once per decoded phrase (also when its text is empty), never when the decode throws. An error in it is ignored. Default: none. */
  readonly onPhraseTiming?: (timing: PhraseTiming) => void;
  /** Called for each emitted partial, phrase or final utterance. An error in it is ignored. Default: none. */
  readonly onUtterance?: (utterance: SpeechUtterance) => void;
  /** One phrase as a WAV (16 kHz mono PCM16) to the transcription model at the address; the text. `hints`: the spelling hints of the session (comma separated terms), or null. Rejects with a `SpeechError` to name a code. */
  readonly transcribe: (wav: Uint8Array, language: string | null, model: string, signal?: AbortSignal, hints?: string | null) => Promise<string>;
  /** Makes the voice activity detector of a session (default: by the session option `vad`: `EnergyVad`, or `AdaptiveEnergyVad` for `adaptive`). Wins over the option. */
  readonly vad?: () => Vad;
  /** Events kept per session for a late `speech.follow` (default 100). */
  readonly backlog?: number;
  /** Where a session failure and the first refusal of a full queue are recorded, one line each, without audio or text (default: `console.warn`, the host's stderr). */
  readonly log?: (line: string) => void;
  /** The clock in milliseconds (default `Date.now`; tests give a fake one). */
  readonly now?: () => number;
  /** Partial drafts of an open phrase (local sessions only): at most one each this many ms (default `SPEECH_PARTIAL_EVERY_MS`); 0 or a negative value turns them off. */
  readonly partialEveryMs?: number;
};

/** Where in a session a failure happened: a closed phrase on the way to the model (the first call of a session also loads the engine), the flush at stop, or the audio queue. */
export const SpeechFailurePhase = { Transcribe: "transcribe", Flush: "flush", Queue: "queue" } as const;
export type SpeechFailurePhase = (typeof SpeechFailurePhase)[keyof typeof SpeechFailurePhase];

/** How a session ended: with the transcription failing, or otherwise (stopped, cancelled, closed). */
const SessionEnd = { Failed: "failed", Over: "over" } as const;
type SessionEnd = (typeof SessionEnd)[keyof typeof SessionEnd];

/** A speculative decode of the open phrase: its snapshot, the clock at its start and its text (null when it failed; a failure is never reported by it). */
type Speculation = { readonly snapshotId: number; readonly samples: number; readonly startMs: number; readonly result: Promise<string | null> };

/** One dictation session: its run, its phrase cutter, the audio still to be processed (a chain), the events and the followers. */
class Session {
  readonly events: SpeechStreamItem[] = [];
  readonly texts: string[] = [];
  readonly cutter: VadCutter;
  expectedSeq = 0;
  /** Frames accepted and not yet through the chain: the queue, bounded by `SPEECH_MAX_QUEUED_FRAMES`. */
  queued = 0;
  /** Frames accepted in all. */
  accepted = 0;
  /** Whether the full queue was already recorded in the log. */
  refusalLogged = false;
  /** What the chain is doing now, and since when (for the log of a failure). */
  working: { readonly phase: SpeechFailurePhase; readonly since: number; readonly first: boolean } | null = null;
  transcriptions = 0;
  /** Clock of the last speech frame processed. */
  lastSpeechMs = 0;
  discarded = false;
  /** Early transcription of the open phrase (EarlyTranscription.ts) and the speculative decode it started, if still wanted. */
  earlyState: EarlyState = idleEarly;
  speculation: Speculation | null = null;
  /** Partial drafts of the open phrase (PartialTranscription.ts). */
  partialState: PartialState = idlePartial;
  /** `null` while the session is open: one value, so "failed" and "ended" cannot contradict each other. */
  end: SessionEnd | null = null;
  chain: Promise<void> = Promise.resolve();
  private nextSeq = 1;
  private readonly wake = new Set<() => void>();

  constructor(
    readonly id: string,
    readonly run: number,
    readonly language: string | null,
    readonly model: string,
    readonly cleanup: CleanupOptions,
    readonly hints: string | null,
    vad: Vad,
    private readonly backlog: number,
    readonly startedAt: number,
    noiseEscape = false,
    /** The session option `early` (absent means `auto`); early transcription reads it. */
    readonly early: SpeechEarly = SpeechEarly.Auto,
    /** Whether the model address is local: an immutable fact; only a local session speculates. */
    readonly local = false,
    private readonly onUtterance?: (utterance: SpeechUtterance) => void,
  ) {
    this.cutter = new VadCutter(vad, noiseEscape ? { noiseEscape: DEFAULT_NOISE_ESCAPE } : {});
  }

  get ended(): boolean {
    return this.end !== null;
  }

  get failed(): boolean {
    return this.end === SessionEnd.Failed;
  }

  emit(event: SpeechEvent): void {
    this.events.push({ seq: this.nextSeq++, event });
    if (this.events.length > this.backlog) {
      this.events.shift();
    }
    if (this.onUtterance !== undefined && (event.kind === SpeechEventKind.Partial || event.kind === SpeechEventKind.Phrase || event.kind === SpeechEventKind.Final)) {
      try { this.onUtterance({ kind: event.kind, text: event.text, sessionId: this.id, run: event.run }); } catch { /* never break speech */ }
    }
    for (const wake of this.wake) {
      wake();
    }
  }

  /** The events after `after`, then the live ones, until `ended` or the signal. */
  async *follow(after: number, signal: AbortSignal | undefined): AsyncGenerator<SpeechStreamItem, void, undefined> {
    let cursor = after;
    for (;;) {
      for (const item of this.events.filter((candidate) => candidate.seq > cursor)) {
        cursor = item.seq;
        yield item;
        if (item.event.kind === SpeechEventKind.Ended) {
          return;
        }
      }
      if (signal?.aborted === true) {
        return;
      }
      await new Promise<void>((resolve) => {
        const done = (): void => {
          this.wake.delete(done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        this.wake.add(done);
        signal?.addEventListener("abort", done);
        if (this.events.some((candidate) => candidate.seq > cursor)) {
          done();
        }
      });
    }
  }
}

/**
 * The dictation session service (docs/DICTATION.md). One session at a time (`SessionState.ts`). Audio frames are processed in order through
 * a chain: each goes through the phrase cutter, and a closed phrase is sent as a WAV to the transcription model (`options.transcribe`) before the
 * next frame is looked at, so up to `SPEECH_MAX_QUEUED_FRAMES` unprocessed frames wait in the queue (more are refused with `speech_backpressure`, which is retryable). A transcription failure ends the session
 * with an `error` event; it never throws out of the chain. The engine and its lifetime belong to the `local` provider, not to this service.
 */
export class SpeechService {
  private state: SessionState = idleSession;
  private session: Session | null = null;

  constructor(private readonly options: SpeechServiceOptions) {}

  /** Frames of the open session that wait for the chain (0 without a session). */
  get queued(): number {
    return this.session?.queued ?? 0;
  }

  /** Frames the open session accepted in all (0 without a session). */
  get framesAccepted(): number {
    return this.session?.accepted ?? 0;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private log(line: string): void {
    (this.options.log ?? ((text: string) => console.warn(text)))(line);
  }

  get phase(): SessionState["phase"] {
    return this.state.phase;
  }

  /** Stops the active dictation session (cancel=true), if one is open. */
  async stopActive(): Promise<void> {
    if (this.session === null || this.session.ended) return;
    await this.stop({ sessionId: this.session.id, run: this.session.run, cancel: true }).catch(() => undefined);
  }

  private step(event: SessionEvent): void {
    this.state = reduceSession(this.state, event);
  }

  /** Opens the one session. The caller checked consent and the local engine; this only takes the slot. */
  start(input: {
    readonly language?: string | undefined;
    readonly run: number;
    readonly model?: string | undefined;
    readonly removeFillers?: boolean | undefined;
    readonly vocabulary?: readonly VocabularyEntry[] | undefined;
    readonly vad?: SpeechVad | undefined;
    readonly early?: SpeechEarly | undefined;
    /** Whether the model runs on a local engine (default false: nothing speculates). */
    readonly local?: boolean | undefined;
  }): { readonly sessionId: string; readonly run: number } {
    if (isBusy(this.state)) {
      throw new SpeechError(AiErrorCode.SpeechSessionBusy, "a dictation session is already open");
    }
    const sessionId = newId();
    this.step({ kind: SessionEventKind.Start, sessionId, run: input.run });
    const vocabulary = input.vocabulary ?? [];
    const adaptive = input.vad === SpeechVad.Adaptive;
    const cleanup = { removeFillers: input.removeFillers === true, vocabulary };
    this.session = new Session(sessionId, input.run, input.language ?? null, input.model ?? DEFAULT_DICTATION_MODEL, cleanup, vocabularyHints(vocabulary), this.options.vad?.() ?? (adaptive ? new AdaptiveEnergyVad() : new EnergyVad()), this.options.backlog ?? 100, this.now(), adaptive, input.early ?? SpeechEarly.Auto, input.local === true, this.options.onUtterance);
    return { sessionId, run: input.run };
  }

  /**
   * One frame in. The ack (`acceptedSeq`) means the frame is in the queue, not processed. Refused unless it is the next `seq` of this session and run;
   * with `SPEECH_MAX_QUEUED_FRAMES` frames waiting it is refused with the retryable `speech_backpressure` and `seq` stays the same: the client sends it again.
   */
  audio(input: { readonly sessionId: string; readonly run: number; readonly seq: number; readonly pcmB64: string }): { readonly acceptedSeq: number } {
    const session = this.known(input.sessionId, input.run);
    if (session.failed) {
      throw new SpeechError(AiErrorCode.SpeechEngineFailed, "the transcription failed; the session ended");
    }
    if (this.state.phase !== SessionPhase.Listening) {
      throw new SpeechError(AiErrorCode.SpeechSessionNotFound, "the session is not listening", { session_id: input.sessionId });
    }
    if (input.seq !== session.expectedSeq) {
      throw new SpeechError(AiErrorCode.InvalidInput, `expected frame ${session.expectedSeq}, got ${input.seq}`);
    }
    if (session.queued >= SPEECH_MAX_QUEUED_FRAMES) {
      if (!session.refusalLogged) {
        session.refusalLogged = true;
        this.log(this.line("queue full", session, { code: AiErrorCode.SpeechBackpressure, phase: SpeechFailurePhase.Queue, queued: session.queued }));
      }
      throw new SpeechError(AiErrorCode.SpeechBackpressure, `${SPEECH_MAX_QUEUED_FRAMES} frames are waiting; send frame ${input.seq} again shortly`);
    }
    const bytes = base64ToBytes(input.pcmB64);
    if (bytes.length === 0 || bytes.length % 2 !== 0 || bytes.length > 2 * SPEECH_FRAME_BYTES) {
      throw new SpeechError(AiErrorCode.InvalidInput, `a frame is PCM16: an even number of bytes, 1 to ${2 * SPEECH_FRAME_BYTES}; got ${bytes.length}`);
    }
    const frame = pcm16ToFloat32(new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)));
    session.expectedSeq += 1;
    session.queued += 1;
    session.accepted += 1;
    this.enqueue(session, async () => {
      const wasOpen = session.cutter.isOpen;
      const phrase = session.cutter.push(frame);
      const at = this.now();
      const speech = session.cutter.lastFrameWasSpeech;
      if (speech) {
        session.lastSpeechMs = at;
      }
      const effects = this.earlyFrame(session, wasOpen, speech, at);
      this.partialFrame(session, wasOpen, phrase !== null, at);
      if (phrase !== null) {
        await this.transcribe(session, phrase, SpeechFailurePhase.Transcribe, at, effects);
      }
    }, () => {
      session.queued -= 1;
    });
    return { acceptedSeq: input.seq };
  }

  /** End the session. Without `cancel` the open phrase is flushed and `final` (or `empty`) follows; with it everything not transcribed is discarded. */
  async stop(input: { readonly sessionId: string; readonly run: number; readonly cancel?: boolean | undefined }): Promise<{ readonly stopped: boolean }> {
    const session = this.known(input.sessionId, input.run);
    if (session.ended) {
      return { stopped: true };
    }
    if (input.cancel === true) {
      session.discarded = true;
      this.early(session, { kind: EarlyEventKind.Stopped });
      this.partial(session, { kind: PartialEventKind.Stopped });
      this.step({ kind: SessionEventKind.Cancel, sessionId: session.id });
      this.finish(session);
      return { stopped: true };
    }
    if (this.state.phase !== SessionPhase.Listening) {
      return { stopped: true };
    }
    this.step({ kind: SessionEventKind.Stop, sessionId: session.id });
    this.enqueue(session, async () => {
      const wasOpen = session.cutter.isOpen;
      const rest = session.cutter.flush();
      const effects = wasOpen ? this.early(session, { kind: EarlyEventKind.PhraseClosed, reason: PhraseCloseReason.Flush }) : [];
      this.partial(session, { kind: PartialEventKind.PhraseClosed });
      if (rest !== null) {
        await this.transcribe(session, rest, SpeechFailurePhase.Flush, this.now(), effects);
      }
      const text = cleanTranscript(session.texts.join(" "), session.cleanup);
      session.emit(text === "" ? { kind: SpeechEventKind.Empty, run: session.run } : { kind: SpeechEventKind.Final, run: session.run, text });
      this.step({ kind: SessionEventKind.Done, sessionId: session.id });
      this.finish(session);
    });
    await session.chain;
    return { stopped: true };
  }

  /** The events of a session after `after` (a seq), live until `ended`. An unknown session refuses now, not at the first read. */
  follow(input: { readonly sessionId: string; readonly after?: number | undefined; readonly signal?: AbortSignal | undefined }): AsyncGenerator<SpeechStreamItem, void, undefined> {
    if (this.session === null || this.session.id !== input.sessionId) {
      throw new SpeechError(AiErrorCode.SpeechSessionNotFound, `no dictation session ${input.sessionId}`, { session_id: input.sessionId });
    }
    return this.session.follow(input.after ?? 0, input.signal);
  }

  /** Host stop: an open session is cancelled. */
  close(): void {
    const session = this.session;
    if (session !== null && !session.ended) {
      session.discarded = true;
      this.early(session, { kind: EarlyEventKind.Stopped });
      this.partial(session, { kind: PartialEventKind.Stopped });
      this.step({ kind: SessionEventKind.Cancel, sessionId: session.id });
      this.finish(session);
    }
  }

  private known(sessionId: string, run: number): Session {
    const session = this.session;
    if (session === null || session.id !== sessionId || session.run !== run) {
      throw new SpeechError(AiErrorCode.SpeechSessionNotFound, `no dictation session ${sessionId} for run ${run}`, { session_id: sessionId });
    }
    return session;
  }

  private enqueue(session: Session, work: () => Promise<void>, settled?: () => void): void {
    session.chain = session.chain.then(async () => {
      try {
        if (!session.discarded && !session.failed) {
          await work();
        }
      } catch (error) {
        this.fail(session, error);
      } finally {
        settled?.();
      }
    });
  }

  /** Runs one event through the early reducer and returns its effects; a discard drops the speculation here. */
  private early(session: Session, event: EarlyEvent): readonly EarlyEffect[] {
    const { state, effects } = reduceEarly(session.earlyState, event, { local: session.local, early: session.early });
    session.earlyState = state;
    return effects;
  }

  /** Drives the early reducer with the frame just pushed; the effects of a phrase that closed are returned for `transcribe`. */
  private earlyFrame(session: Session, wasOpen: boolean, speech: boolean, at: number): readonly EarlyEffect[] {
    if (!session.local || session.early !== SpeechEarly.Auto) {
      return [];
    }
    const cutter = session.cutter;
    if (wasOpen && !cutter.isOpen) {
      // a close by a speech frame is the maximum length or the noise escape: its audio is not the snapshot
      const effects = this.early(session, { kind: EarlyEventKind.PhraseClosed, reason: speech ? PhraseCloseReason.Max : PhraseCloseReason.Hangover });
      this.dropSpeculation(session, effects);
      return effects;
    }
    const effects: EarlyEffect[] = [];
    if (!wasOpen && cutter.isOpen) {
      this.early(session, { kind: EarlyEventKind.PhraseOpened });
    }
    if (!cutter.isOpen) {
      return effects;
    }
    if (speech) {
      effects.push(...this.early(session, { kind: EarlyEventKind.FrameSpeech }));
    } else {
      const open = session.earlyState;
      const snapshot = open.kind === EarlyStateKind.Open && open.quietFrames + 1 >= EARLY_QUIET_FRAMES ? cutter.peek() : null;
      const audible = snapshot !== null && hasAudibleWindow(snapshot) ? snapshot : null;
      effects.push(...this.early(session, { kind: EarlyEventKind.FrameQuiet, snapshotSamples: audible?.length ?? null, at }));
      const start = effects.find((effect) => effect.kind === EarlyEffectKind.StartSpeculation);
      if (start?.kind === EarlyEffectKind.StartSpeculation && audible !== null) {
        this.speculate(session, start.snapshotId, audible, at);
      }
    }
    this.dropSpeculation(session, effects);
    return [];
  }

  private partial(session: Session, event: PartialEvent): readonly PartialEffect[] {
    const { state, effects } = reducePartial(session.partialState, event, { everyMs: this.partialEveryMs(), maxSamples: (SPEECH_PARTIAL_MAX_PHRASE_MS * SPEECH_SAMPLE_RATE) / 1000 });
    session.partialState = state;
    return effects;
  }

  private partialEveryMs(): number {
    return this.options.partialEveryMs ?? SPEECH_PARTIAL_EVERY_MS;
  }

  /** Drives the partial reducer with the frame just pushed; a start effect decodes the open phrase without waiting (local sessions only). */
  private partialFrame(session: Session, wasOpen: boolean, closed: boolean, at: number): void {
    if (!session.local || this.partialEveryMs() <= 0) {
      return;
    }
    const cutter = session.cutter;
    if (closed || (wasOpen && !cutter.isOpen)) {
      this.partial(session, { kind: PartialEventKind.PhraseClosed });
      return;
    }
    if (!cutter.isOpen) {
      return;
    }
    if (!wasOpen) {
      this.partial(session, { kind: PartialEventKind.PhraseOpened, phraseSeq: session.transcriptions + 1, at });
    }
    // this frame is the one running in the chain: another queued frame, a working decode or a speculation means a real decode is near or busy
    const decodeBusy = session.queued > 1 || session.working !== null || session.speculation !== null;
    const audio = cutter.peek();
    const audible = audio !== null && hasAudibleWindow(audio) ? audio : null;
    const effects = this.partial(session, { kind: PartialEventKind.Frame, at, openSamples: audible?.length ?? null, decodeBusy });
    const start = effects.find((effect) => effect.kind === PartialEffectKind.StartPartial);
    if (start?.kind === PartialEffectKind.StartPartial && audible !== null) {
      this.decodePartial(session, start.snapshotId, audible);
    }
  }

  /** Starts the decode of the open phrase without waiting for it. A failure is swallowed: the real decode reports it. */
  private decodePartial(session: Session, snapshotId: number, audio: Float32Array): void {
    void this.options
      .transcribe(encodePcm16Wav(audio), session.language, session.model, undefined, session.hints)
      .then((heard) => heard, () => null)
      .then((heard) => {
        if (session.discarded || session.ended) {
          return;
        }
        const text = heard === null ? null : cleanTranscript(heard.trim(), session.cleanup);
        for (const effect of this.partial(session, { kind: PartialEventKind.DecodeDone, snapshotId, text })) {
          if (effect.kind === PartialEffectKind.EmitPartial) {
            session.emit({ kind: SpeechEventKind.Partial, run: session.run, text: effect.text, phraseSeq: effect.phraseSeq });
          }
        }
      });
  }

  private dropSpeculation(session: Session, effects: readonly EarlyEffect[]): void {
    if (effects.some((effect) => effect.kind === EarlyEffectKind.DiscardSpeculation)) {
      session.speculation = null;
    }
  }

  /** Starts the decode of the snapshot without waiting for it (later frames keep flowing). A failure is swallowed: the real decode reports it. */
  private speculate(session: Session, snapshotId: number, snapshot: Float32Array, startMs: number): void {
    const result = this.options
      .transcribe(encodePcm16Wav(snapshot), session.language, session.model, undefined, session.hints)
      .then((heard) => heard, () => null)
      .then((text) => {
        if (!session.discarded) {
          this.dropSpeculation(session, this.early(session, { kind: EarlyEventKind.DecodeDone, snapshotId, text }));
        }
        return text;
      });
    session.speculation = { snapshotId, samples: snapshot.length, startMs, result };
  }

  /** The text of the speculation named by the effects, when it is the very audio of the closed phrase; else null (decode the phrase). */
  private async speculated(session: Session, phrase: Float32Array, effects: readonly EarlyEffect[]): Promise<{ readonly text: string; readonly startMs: number } | null> {
    const use = effects.find((effect) => effect.kind === EarlyEffectKind.UseResult || effect.kind === EarlyEffectKind.AwaitResult);
    const speculation = session.speculation;
    session.speculation = null;
    if (use === undefined || speculation === null || speculation.snapshotId !== use.snapshotId || speculation.samples !== phrase.length) {
      return null;
    }
    const text = await speculation.result;
    return text === null ? null : { text, startMs: speculation.startMs };
  }

  private async transcribe(session: Session, phrase: Float32Array, phase: SpeechFailurePhase, closedMs: number, effects: readonly EarlyEffect[] = []): Promise<void> {
    if (!hasAudibleWindow(phrase)) {
      return;
    }
    const early = await this.speculated(session, phrase, effects);
    const decodeStartMs = early?.startMs ?? this.now();
    session.transcriptions += 1;
    const phraseSeq = session.transcriptions;
    let heard: string;
    if (early === null) {
      session.working = { phase, since: decodeStartMs, first: phraseSeq === 1 };
      heard = await this.options.transcribe(encodePcm16Wav(phrase), session.language, session.model, undefined, session.hints);
      session.working = null;
    } else {
      heard = early.text;
    }
    this.reportTiming({ phraseSeq, speechEndMs: session.lastSpeechMs, closedMs, decodeStartMs, decodeEndMs: this.now(), samples: phrase.length, flushed: phase === SpeechFailurePhase.Flush });
    const text = cleanTranscript(heard.trim(), session.cleanup);
    if (session.discarded || text === "") {
      return;
    }
    session.texts.push(text);
    session.emit({ kind: SpeechEventKind.Phrase, run: session.run, text });
  }

  private reportTiming(timing: PhraseTiming): void {
    try {
      this.options.onPhraseTiming?.(timing);
    } catch {
      // a measure hook never fails the session
    }
  }

  /** The transcription failed: an `error` event, then `ended`; the session is over and the host goes on. */
  private fail(session: Session, error: unknown): void {
    if (session.ended) {
      return;
    }
    const code = error instanceof SpeechError ? error.code : AiErrorCode.SpeechEngineFailed;
    const working = session.working;
    const detail = error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200);
    this.log(this.line("failed", session, {
      code,
      phase: working?.phase ?? SpeechFailurePhase.Queue,
      // the first call of a session loads the engine too: a long call there is the load
      first_call: working?.first ?? false,
      call_ms: working === null ? 0 : this.now() - working.since,
      detail,
    }));
    this.step({ kind: SessionEventKind.Fail, sessionId: session.id, code });
    session.emit({ kind: SpeechEventKind.Error, run: session.run, code, detail });
    this.finish(session, SessionEnd.Failed);
  }

  /** One log line: the facts of a session failure, never the audio or the text. */
  private line(what: string, session: Session, facts: Record<string, string | number | boolean>): string {
    const parts = Object.entries({ ...facts, model: session.model, session_ms: this.now() - session.startedAt, phrases: session.texts.length }).map(([key, value]) => `${key}=${typeof value === "string" ? JSON.stringify(value) : String(value)}`);
    return `speech session ${session.id} ${what}: ${parts.join(" ")}`;
  }

  private finish(session: Session, end: SessionEnd = SessionEnd.Over): void {
    if (session.ended) {
      return;
    }
    session.end = end;
    session.emit({ kind: SpeechEventKind.Ended, run: session.run });
  }
}
