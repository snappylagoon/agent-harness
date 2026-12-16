import { AiErrorCode } from "@agent-harness/core";
import type { LocalAvailability, LocalTranscriber } from "@agent-harness/core";

import { SpeechError } from "./Engine";
import type { SpeechEngine, SpeechEngineDriver } from "./Engine";

const MODEL_MISSING = "the speech model is not downloaded";

function abortError(): Error {
  const error = new Error("the transcription was aborted");
  error.name = "AbortError";
  return error;
}

/**
 * Adapts a `SpeechEngineDriver` to the `LocalTranscriber` port. It creates and loads one engine on the first call (concurrent first calls
 * share the load), drops the engine when it exits by itself so the next call reloads, and maps every failure to a `SpeechError`.
 */
export class DriverTranscriber implements LocalTranscriber {
  private engine: Promise<SpeechEngine> | null = null;

  constructor(
    private readonly driver: SpeechEngineDriver,
    private readonly modelPath: () => string | null,
  ) {}

  availability(): LocalAvailability {
    const state = this.driver.availability();
    if (!state.available) {
      return { available: false, reason: state.reason };
    }
    return this.modelPath() === null ? { available: false, reason: MODEL_MISSING } : { available: true };
  }

  async transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal): Promise<string> {
    if (isAborted(signal)) {
      throw abortError();
    }
    let text: string;
    try {
      const engine = await this.ensure();
      text = await engine.transcribe(pcm, language);
    } catch (error) {
      throw error instanceof SpeechError
        ? error
        : new SpeechError(AiErrorCode.SpeechEngineFailed, error instanceof Error ? error.message : String(error));
    }
    if (isAborted(signal)) {
      throw abortError();
    }
    return text;
  }

  /** Unload the engine, if one was created. The next call loads again. */
  async dispose(): Promise<void> {
    const pending = this.engine;
    this.engine = null;
    if (pending !== null) {
      await (await pending.catch(() => null))?.unload();
    }
  }

  private ensure(): Promise<SpeechEngine> {
    if (this.engine !== null) {
      return this.engine;
    }
    const path = this.modelPath();
    if (path === null) {
      return Promise.reject(new SpeechError(AiErrorCode.SpeechModelMissing, MODEL_MISSING));
    }
    const engine = this.driver.create();
    const loading = engine.load(path).then(() => engine);
    this.engine = loading;
    engine.onExit(() => {
      if (this.engine === loading) {
        this.engine = null;
      }
    });
    loading.catch(() => {
      if (this.engine === loading) {
        this.engine = null;
      }
    });
    return loading;
  }
}

/** A function call, so the type checker does not keep the earlier narrowing of `signal.aborted` across the await. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}
