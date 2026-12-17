import { AiErrorCode, DEFAULT_LOCAL_SPEECH_MODEL_ID, SPEECH_DEFAULT_KEEP_LOADED_S } from "@agent-harness/core";
import type { LocalAvailability, LocalTranscribeOptions, LocalTranscriber } from "@agent-harness/core";

import { SpeechError } from "./Engine";
import type { EngineAvailability, SpeechEngine, SpeechEngineDriver } from "./Engine";
import type { EngineBackend } from "./EngineProtocol";

const MODEL_MISSING = "the speech model is not downloaded";

/** The engine settings the host sets (each session may set them; the last value wins). */
export type EngineSettings = { readonly useGpu?: boolean | undefined; readonly keepLoadedS?: number | undefined };

/** Where the loaded model runs, for `speech.status`. */
export type BackendReport = {
  /** The last `use_gpu` setting. */
  readonly useGpu: boolean;
  /** The backend of the loaded model; null while no engine is loaded. */
  readonly active: EngineBackend | null;
  /** Why the GPU was not used though asked (the message of the failed GPU load); null otherwise. */
  readonly gpuFallback: string | null;
};

/** What the host calls on the local engine besides transcribing: the settings, the backend report and the release of a model file before it is deleted. */
export interface EngineControl {
  /** Whether this device has an engine at all (independent of any model). */
  engineAvailability(): EngineAvailability;
  configure(settings: EngineSettings): void;
  backend(): BackendReport;
  /** Unload the engine when it holds this model (Windows cannot delete a file the engine maps). */
  release(modelId: string): Promise<void>;
}

export type DriverTranscriberOptions = {
  /** Timer functions; tests give a fake clock. */
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
};

type Loaded = { readonly engine: SpeechEngine; readonly modelId: string; readonly useGpu: boolean; backend: EngineBackend };

function abortError(): Error {
  const error = new Error("the transcription was aborted");
  error.name = "AbortError";
  return error;
}

/**
 * Adapts a `SpeechEngineDriver` to the `LocalTranscriber` port. One engine at a time: it is created and loads a model on the first call (concurrent
 * calls queue behind one another and share the load), is replaced when a call asks for another model or the GPU setting changed, and is dropped
 * when it exits by itself so the next call reloads. Every failure is a `SpeechError`. The engine unloads after `keepLoadedS` seconds without a call
 * (default 15 minutes, `SPEECH_DEFAULT_KEEP_LOADED_S`). With `useGpu` the load tries the GPU first and on any failure loads on the CPU and keeps the reason
 * (`backend().gpuFallback`); the GPU is not tried again until the setting is turned off and on.
 *
 * `warm(model)` is a call that only loads (it queues behind the other calls, and a failure resolves: the next call reloads and reports it).
 *
 * | state \ event | call, same model and setting | call, other model or setting | warm, same model and setting | warm, other model or setting | idle timer | crash | release(model) | dispose |
 * |---|---|---|---|---|---|---|---|---|
 * | no engine | load, run | load, run | load | load | . | . | . | . |
 * | loaded | run | unload, load, run | . | unload, load | unload, no engine | no engine | unload if same model | unload |
 */
export class DriverTranscriber implements LocalTranscriber, EngineControl {
  private loaded: Promise<Loaded> | null = null;
  /** The engine of `loaded` once its load finished; null when it exited or was dropped. */
  private current: Loaded | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private useGpu = false;
  private gpuBlocked = false;
  private gpuFallback: string | null = null;
  private keepLoadedMs = SPEECH_DEFAULT_KEEP_LOADED_S * 1000;
  private active: EngineBackend | null = null;
  private idleTimer: unknown = null;

  constructor(
    private readonly driver: SpeechEngineDriver,
    private readonly modelPath: (modelId: string) => string | null,
    private readonly options: DriverTranscriberOptions = {},
  ) {}

  availability(model: string = DEFAULT_LOCAL_SPEECH_MODEL_ID): LocalAvailability {
    const state = this.driver.availability();
    if (!state.available) {
      return { available: false, reason: state.reason };
    }
    return this.modelPath(model) === null ? { available: false, reason: MODEL_MISSING } : { available: true };
  }

  engineAvailability(): EngineAvailability {
    return this.driver.availability();
  }

  configure(settings: EngineSettings): void {
    if (settings.useGpu !== undefined) {
      if (settings.useGpu && !this.useGpu) {
        this.gpuBlocked = false;
        this.gpuFallback = null;
      }
      this.useGpu = settings.useGpu;
    }
    if (settings.keepLoadedS !== undefined) {
      this.keepLoadedMs = settings.keepLoadedS * 1000;
      if (this.active !== null) {
        this.armIdle();
      }
    }
  }

  backend(): BackendReport {
    return { useGpu: this.useGpu, active: this.active, gpuFallback: this.gpuFallback };
  }

  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal, options: LocalTranscribeOptions = {}): Promise<string> {
    const run = this.tail.then(() => this.runOne(pcm, language, signal, options));
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Load the model now, without decoding, so the first call finds it ready. Never rejects: a missing model file or a failed load is left to the first call. */
  warm(model: string = DEFAULT_LOCAL_SPEECH_MODEL_ID): Promise<void> {
    const run = this.tail.then(async () => {
      this.disarmIdle();
      try {
        await this.ensure(model);
      } catch {
        // the failed load cleared `loaded`; the first call retries and reports the SpeechError
      } finally {
        if (this.loaded !== null) {
          this.armIdle();
        }
      }
    });
    this.tail = run;
    return run;
  }

  async release(modelId: string): Promise<void> {
    const pending = this.loaded;
    if (pending !== null && (await pending.catch(() => null))?.modelId === modelId) {
      await this.drop();
    }
  }

  /** Unload the engine, if one was created. The next call loads again. */
  async dispose(): Promise<void> {
    await this.drop();
  }

  private async runOne(pcm: Float32Array, language: string | null, signal: AbortSignal | undefined, options: LocalTranscribeOptions): Promise<string> {
    if (isAborted(signal)) {
      throw abortError();
    }
    this.disarmIdle();
    let text: string;
    try {
      const loaded = await this.ensure(options.model ?? DEFAULT_LOCAL_SPEECH_MODEL_ID);
      text = await loaded.engine.transcribe(pcm, language, options.prompt ?? null);
    } catch (error) {
      throw error instanceof SpeechError ? error : new SpeechError(AiErrorCode.SpeechEngineFailed, error instanceof Error ? error.message : String(error));
    } finally {
      if (this.loaded !== null) {
        this.armIdle();
      }
    }
    if (isAborted(signal)) {
      throw abortError();
    }
    return text;
  }

  private async drop(): Promise<void> {
    this.disarmIdle();
    const pending = this.loaded;
    this.loaded = null;
    this.current = null;
    this.active = null;
    if (pending !== null) {
      await (await pending.catch(() => null))?.engine.unload();
    }
  }

  private armIdle(): void {
    this.disarmIdle();
    this.idleTimer = (this.options.setTimer ?? ((run, ms) => setTimeout(run, ms).unref()))(() => void this.drop(), this.keepLoadedMs);
  }

  private disarmIdle(): void {
    if (this.idleTimer !== null) {
      (this.options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)))(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private async ensure(modelId: string): Promise<Loaded> {
    const wantGpu = this.useGpu && !this.gpuBlocked;
    if (this.loaded !== null) {
      const current = await this.loaded.catch(() => null);
      if (current !== null && current.modelId === modelId && current.useGpu === wantGpu) {
        return current;
      }
      await this.drop();
    }
    const path = this.modelPath(modelId);
    if (path === null) {
      throw new SpeechError(AiErrorCode.SpeechModelMissing, MODEL_MISSING);
    }
    const loading = this.load(modelId, path, wantGpu);
    this.loaded = loading;
    loading.catch(() => {
      if (this.loaded === loading) {
        this.loaded = null;
        this.current = null;
        this.active = null;
      }
    });
    return loading;
  }

  private async load(modelId: string, path: string, wantGpu: boolean): Promise<Loaded> {
    let useGpu = wantGpu;
    let engine = this.driver.create();
    let backend: EngineBackend;
    try {
      backend = await engine.load(path, { useGpu });
    } catch (error) {
      if (!wantGpu) {
        // a failed load leaves its child running (the engine is dropped, not used again): end it, so a failure does not leak a process and its memory
        await engine.unload().catch(() => undefined);
        throw error;
      }
      // the GPU did not load: the CPU does, and the reason is kept for the status
      this.gpuBlocked = true;
      this.gpuFallback = error instanceof Error ? error.message : String(error);
      await engine.unload().catch(() => undefined);
      useGpu = false;
      engine = this.driver.create();
      backend = await engine.load(path, { useGpu });
    }
    const loaded: Loaded = { engine, modelId, useGpu, backend };
    this.active = backend;
    this.current = loaded;
    engine.onExit(() => {
      if (this.current === loaded) {
        this.loaded = null;
        this.current = null;
        this.active = null;
      }
    });
    return loaded;
  }
}

/** A function call, so the type checker does not keep the earlier narrowing of `signal.aborted` across the await. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

