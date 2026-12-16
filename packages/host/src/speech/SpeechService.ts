import { AiErrorCode, SPEECH_IDLE_UNLOAD_MS, SPEECH_MAX_FRAMES_IN_FLIGHT, SpeechEventKind, newId } from "@agent-harness/core";

import { SpeechError } from "./Engine";
import type { SpeechEngine, SpeechEngineDriver } from "./Engine";
import { pcmFromB64 } from "./EngineProtocol";
import type { ModelManager } from "./ModelManager";
import { SessionEventKind, SessionPhase, idleSession, isBusy, reduceSession } from "./SessionState";
import type { SessionEvent, SessionState } from "./SessionState";
import { EnergyVad, VadCutter } from "./Vad";
import type { Vad } from "./Vad";

/** What `speech.follow` sends, each carrying the client's `run`. */
export type SpeechEvent =
  | { readonly kind: typeof SpeechEventKind.Phrase | typeof SpeechEventKind.Final; readonly run: number; readonly text: string }
  | { readonly kind: typeof SpeechEventKind.Empty | typeof SpeechEventKind.Ended; readonly run: number }
  | { readonly kind: typeof SpeechEventKind.Error; readonly run: number; readonly code: string };

export type SpeechStreamItem = { readonly seq: number; readonly event: SpeechEvent };

export type SpeechServiceOptions = {
  readonly driver: SpeechEngineDriver;
  readonly models: ModelManager;
  /** Makes the voice activity detector of a session (default: `EnergyVad`). */
  readonly vad?: () => Vad;
  readonly idleUnloadMs?: number;
  /** Events kept per session for a late `speech.follow` (default 100). */
  readonly backlog?: number;
};

/** How a session ended: with the engine failing, or otherwise (stopped, cancelled, closed). */
const SessionEnd = { Failed: "failed", Over: "over" } as const;
type SessionEnd = (typeof SessionEnd)[keyof typeof SessionEnd];

/** One dictation session: its run, its phrase cutter, the audio still to be processed (a chain), the events and the followers. */
class Session {
  readonly events: SpeechStreamItem[] = [];
  readonly texts: string[] = [];
  readonly cutter: VadCutter;
  expectedSeq = 0;
  inFlight = 0;
  discarded = false;
  /** `null` while the session is open: one value, so "failed" and "ended" cannot contradict each other. */
  end: SessionEnd | null = null;
  chain: Promise<void> = Promise.resolve();
  private nextSeq = 1;
  private readonly wake = new Set<() => void>();

  constructor(
    readonly id: string,
    readonly run: number,
    readonly language: string | null,
    vad: Vad,
    private readonly backlog: number,
  ) {
    this.cutter = new VadCutter(vad);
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
 * a chain: each goes through the phrase cutter, and a closed phrase is transcribed by the engine before the next frame is looked at, so
 * at most `SPEECH_MAX_FRAMES_IN_FLIGHT` unprocessed frames are accepted. An engine failure ends the session with an `error` event; it never throws out of the chain.
 */
export class SpeechService {
  private state: SessionState = idleSession;
  private session: Session | null = null;
  private engine: SpeechEngine | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: SpeechServiceOptions) {}

  get phase(): SessionState["phase"] {
    return this.state.phase;
  }

  private step(event: SessionEvent): void {
    this.state = reduceSession(this.state, event);
  }

  async start(input: { readonly language?: string | undefined; readonly run: number }): Promise<{ readonly sessionId: string; readonly run: number }> {
    const availability = this.options.driver.availability();
    if (!availability.available) {
      throw new SpeechError(AiErrorCode.SpeechNotAvailable, availability.reason);
    }
    if (isBusy(this.state)) {
      throw new SpeechError(AiErrorCode.SpeechSessionBusy, "a dictation session is already open");
    }
    const modelPath = this.options.models.modelPath();
    if (modelPath === null) {
      throw new SpeechError(AiErrorCode.SpeechModelMissing, "the speech model is not downloaded");
    }
    const sessionId = newId();
    // the slot is taken before the (slow) load, so a second start is refused as busy
    this.step({ kind: SessionEventKind.Start, sessionId, run: input.run });
    this.cancelIdleUnload();
    try {
      if (this.engine === null) {
        this.engine = this.options.driver.create();
        this.engine.onExit(() => this.engineExited());
      }
      await this.engine.load(modelPath);
    } catch (error) {
      this.step({ kind: SessionEventKind.Cancel, sessionId });
      this.engine = null;
      throw error instanceof SpeechError ? error : new SpeechError(AiErrorCode.SpeechEngineFailed, error instanceof Error ? error.message : String(error));
    }
    this.session = new Session(sessionId, input.run, input.language ?? null, (this.options.vad ?? (() => new EnergyVad()))(), this.options.backlog ?? 100);
    return { sessionId, run: input.run };
  }

  /** One frame in: refused unless it is the next `seq` of this session and run, and at most `SPEECH_MAX_FRAMES_IN_FLIGHT` are unprocessed. */
  audio(input: { readonly sessionId: string; readonly run: number; readonly seq: number; readonly pcmB64: string }): { readonly acceptedSeq: number } {
    const session = this.known(input.sessionId, input.run);
    if (session.failed) {
      throw new SpeechError(AiErrorCode.SpeechEngineFailed, "the engine failed; the session ended");
    }
    if (this.state.phase !== SessionPhase.Listening) {
      throw new SpeechError(AiErrorCode.SpeechSessionNotFound, "the session is not listening", { session_id: input.sessionId });
    }
    if (input.seq !== session.expectedSeq) {
      throw new SpeechError(AiErrorCode.InvalidInput, `expected frame ${session.expectedSeq}, got ${input.seq}`);
    }
    if (session.inFlight >= SPEECH_MAX_FRAMES_IN_FLIGHT) {
      throw new SpeechError(AiErrorCode.InvalidInput, `at most ${SPEECH_MAX_FRAMES_IN_FLIGHT} frames may be unacked`);
    }
    const frame = pcmFromB64(input.pcmB64);
    session.expectedSeq += 1;
    session.inFlight += 1;
    this.enqueue(session, async () => {
      const phrase = session.cutter.push(frame);
      if (phrase !== null) {
        await this.transcribe(session, phrase);
      }
    }, () => {
      session.inFlight -= 1;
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
      this.step({ kind: SessionEventKind.Cancel, sessionId: session.id });
      this.finish(session);
      return { stopped: true };
    }
    if (this.state.phase !== SessionPhase.Listening) {
      return { stopped: true };
    }
    this.step({ kind: SessionEventKind.Stop, sessionId: session.id });
    this.enqueue(session, async () => {
      const rest = session.cutter.flush();
      if (rest !== null) {
        await this.transcribe(session, rest);
      }
      const text = session.texts.join(" ");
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

  /** Stop the engine process (host stop). An open session is cancelled. */
  async close(): Promise<void> {
    this.cancelIdleUnload();
    const session = this.session;
    if (session !== null && !session.ended) {
      session.discarded = true;
      this.step({ kind: SessionEventKind.Cancel, sessionId: session.id });
      this.finish(session);
    }
    await this.unloadEngine();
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

  private async transcribe(session: Session, phrase: Float32Array): Promise<void> {
    if (this.engine === null) {
      throw new SpeechError(AiErrorCode.SpeechEngineFailed, "the engine is not loaded");
    }
    const text = (await this.engine.transcribe(phrase, session.language)).trim();
    if (session.discarded || text === "") {
      return;
    }
    session.texts.push(text);
    session.emit({ kind: SpeechEventKind.Phrase, run: session.run, text });
  }

  /** The engine failed: an `error` event, then `ended`; the session is over and the host goes on. */
  private fail(session: Session, error: unknown): void {
    if (session.ended) {
      return;
    }
    const code = error instanceof SpeechError ? error.code : AiErrorCode.SpeechEngineFailed;
    this.step({ kind: SessionEventKind.Fail, sessionId: session.id, code });
    session.emit({ kind: SpeechEventKind.Error, run: session.run, code });
    this.finish(session, SessionEnd.Failed);
    void this.unloadEngine();
  }

  private engineExited(): void {
    // a crash is seen by the request that was running; with none running the next start loads again
    this.engine = null;
  }

  private finish(session: Session, end: SessionEnd = SessionEnd.Over): void {
    if (session.ended) {
      return;
    }
    session.end = end;
    session.emit({ kind: SpeechEventKind.Ended, run: session.run });
    this.scheduleIdleUnload();
  }

  private scheduleIdleUnload(): void {
    this.cancelIdleUnload();
    this.idleTimer = setTimeout(() => void this.unloadEngine(), this.options.idleUnloadMs ?? SPEECH_IDLE_UNLOAD_MS);
    this.idleTimer.unref?.();
  }

  private cancelIdleUnload(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private async unloadEngine(): Promise<void> {
    const engine = this.engine;
    this.engine = null;
    try {
      await engine?.unload();
    } catch {
      // the process is gone or is being killed
    }
  }
}
