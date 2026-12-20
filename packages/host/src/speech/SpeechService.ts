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

export type SpeechEvent =
  | { readonly kind: typeof SpeechEventKind.Phrase | typeof SpeechEventKind.Final; readonly run: number; readonly text: string }
  | { readonly kind: typeof SpeechEventKind.Partial; readonly run: number; readonly text: string; readonly phraseSeq: number }
  | { readonly kind: typeof SpeechEventKind.Empty | typeof SpeechEventKind.Ended; readonly run: number }
  | { readonly kind: typeof SpeechEventKind.Error; readonly run: number; readonly code: string;  readonly detail: string };

export type SpeechStreamItem = { readonly seq: number; readonly event: SpeechEvent };

export type PhraseTiming = {
  readonly phraseSeq: number;
  readonly speechEndMs: number;
  readonly closedMs: number;
  readonly decodeStartMs: number;
  readonly decodeEndMs: number;
  readonly samples: number;
  readonly flushed: boolean;
};

export type SpeechUtterance = {
  readonly kind: "partial" | "phrase" | "final";
  readonly text: string;
  readonly sessionId: string;
  readonly run: number;
};

export type SpeechServiceOptions = {
  readonly onPhraseTiming?: (timing: PhraseTiming) => void;
  readonly onUtterance?: (utterance: SpeechUtterance) => void;
  readonly transcribe: (wav: Uint8Array, language: string | null, model: string, signal?: AbortSignal, hints?: string | null) => Promise<string>;
  readonly vad?: () => Vad;
  readonly backlog?: number;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  readonly partialEveryMs?: number;
};

export const SpeechFailurePhase = { Transcribe: "transcribe", Flush: "flush", Queue: "queue" } as const;
export type SpeechFailurePhase = (typeof SpeechFailurePhase)[keyof typeof SpeechFailurePhase];

const SessionEnd = { Failed: "failed", Over: "over" } as const;
type SessionEnd = (typeof SessionEnd)[keyof typeof SessionEnd];

type Speculation = { readonly snapshotId: number; readonly samples: number; readonly startMs: number; readonly result: Promise<string | null> };

class Session {
  readonly events: SpeechStreamItem[] = [];
  readonly texts: string[] = [];
  readonly cutter: VadCutter;
  expectedSeq = 0;
  queued = 0;
  accepted = 0;
  refusalLogged = false;
  working: { readonly phase: SpeechFailurePhase; readonly since: number; readonly first: boolean } | null = null;
  transcriptions = 0;
  lastSpeechMs = 0;
  discarded = false;
  earlyState: EarlyState = idleEarly;
  speculation: Speculation | null = null;
  partialState: PartialState = idlePartial;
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
    readonly early: SpeechEarly = SpeechEarly.Auto,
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
      try { this.onUtterance({ kind: event.kind, text: event.text, sessionId: this.id, run: event.run }); } catch {  }
    }
    for (const wake of this.wake) {
      wake();
    }
  }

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

export class SpeechService {
  private state: SessionState = idleSession;
  private session: Session | null = null;

  constructor(private readonly options: SpeechServiceOptions) {}

  get queued(): number {
    return this.session?.queued ?? 0;
  }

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

  async stopActive(): Promise<void> {
    if (this.session === null || this.session.ended) return;
    await this.stop({ sessionId: this.session.id, run: this.session.run, cancel: true }).catch(() => undefined);
  }

  private step(event: SessionEvent): void {
    this.state = reduceSession(this.state, event);
  }

  start(input: {
    readonly language?: string | undefined;
    readonly run: number;
    readonly model?: string | undefined;
    readonly removeFillers?: boolean | undefined;
    readonly vocabulary?: readonly VocabularyEntry[] | undefined;
    readonly vad?: SpeechVad | undefined;
    readonly early?: SpeechEarly | undefined;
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

  follow(input: { readonly sessionId: string; readonly after?: number | undefined; readonly signal?: AbortSignal | undefined }): AsyncGenerator<SpeechStreamItem, void, undefined> {
    if (this.session === null || this.session.id !== input.sessionId) {
      throw new SpeechError(AiErrorCode.SpeechSessionNotFound, `no dictation session ${input.sessionId}`, { session_id: input.sessionId });
    }
    return this.session.follow(input.after ?? 0, input.signal);
  }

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

  private early(session: Session, event: EarlyEvent): readonly EarlyEffect[] {
    const { state, effects } = reduceEarly(session.earlyState, event, { local: session.local, early: session.early });
    session.earlyState = state;
    return effects;
  }

  private earlyFrame(session: Session, wasOpen: boolean, speech: boolean, at: number): readonly EarlyEffect[] {
    if (!session.local || session.early !== SpeechEarly.Auto) {
      return [];
    }
    const cutter = session.cutter;
    if (wasOpen && !cutter.isOpen) {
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
    const decodeBusy = session.queued > 1 || session.working !== null || session.speculation !== null;
    const audio = cutter.peek();
    const audible = audio !== null && hasAudibleWindow(audio) ? audio : null;
    const effects = this.partial(session, { kind: PartialEventKind.Frame, at, openSamples: audible?.length ?? null, decodeBusy });
    const start = effects.find((effect) => effect.kind === PartialEffectKind.StartPartial);
    if (start?.kind === PartialEffectKind.StartPartial && audible !== null) {
      this.decodePartial(session, start.snapshotId, audible);
    }
  }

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
    }
  }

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
      first_call: working?.first ?? false,
      call_ms: working === null ? 0 : this.now() - working.since,
      detail,
    }));
    this.step({ kind: SessionEventKind.Fail, sessionId: session.id, code });
    session.emit({ kind: SpeechEventKind.Error, run: session.run, code, detail });
    this.finish(session, SessionEnd.Failed);
  }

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
