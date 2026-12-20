import { AiErrorCode, DEFAULT_LOCAL_SPEECH_MODEL_ID, SPEECH_DEFAULT_KEEP_LOADED_S } from "@agent-harness/core";
import type { LocalAvailability, LocalTranscribeOptions, LocalTranscriber } from "@agent-harness/core";

import { SpeechError } from "./Engine";
import type { EngineAvailability, SpeechEngine, SpeechEngineDriver } from "./Engine";
import type { EngineBackend } from "./EngineProtocol";

const MODEL_MISSING = "the speech model is not downloaded";

export type EngineSettings = { readonly useGpu?: boolean | undefined; readonly keepLoadedS?: number | undefined };

export type BackendReport = {
  readonly useGpu: boolean;
  readonly active: EngineBackend | null;
  readonly gpuFallback: string | null;
};

export interface EngineControl {
  engineAvailability(): EngineAvailability;
  configure(settings: EngineSettings): void;
  backend(): BackendReport;
  release(modelId: string): Promise<void>;
}

export type DriverTranscriberOptions = {
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
};

type Loaded = { readonly engine: SpeechEngine; readonly modelId: string; readonly useGpu: boolean; backend: EngineBackend };

function abortError(): Error {
  const error = new Error("the transcription was aborted");
  error.name = "AbortError";
  return error;
}

export class DriverTranscriber implements LocalTranscriber, EngineControl {
  private loaded: Promise<Loaded> | null = null;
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

  warm(model: string = DEFAULT_LOCAL_SPEECH_MODEL_ID): Promise<void> {
    const run = this.tail.then(async () => {
      this.disarmIdle();
      try {
        await this.ensure(model);
      } catch {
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
        await engine.unload().catch(() => undefined);
        throw error;
      }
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

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

