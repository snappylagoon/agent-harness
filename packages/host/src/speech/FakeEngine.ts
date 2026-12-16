import { AiErrorCode } from "@agent-harness/core";

import { SpeechError } from "./Engine";
import type { EngineAvailability, EngineExit, SpeechEngine, SpeechEngineDriver } from "./Engine";
import { EngineBackend } from "./EngineProtocol";

/** What the next `transcribe` does: say a text (empty string = nothing heard), crash the engine, or never answer. */
export type FakeStep = string | { readonly crash: true } | { readonly hang: true };

/**
 * A scripted engine for the tests: it answers the scripted steps in order (then the empty text), records what it was given, and can be told to
 * fail the load. It starts no process.
 */
export class FakeEngine implements SpeechEngine {
  readonly script: FakeStep[] = [];
  readonly calls: { readonly samples: number; readonly language: string | null; readonly prompt: string | null }[] = [];
  /** The `useGpu` of each load. */
  readonly loadOptions: boolean[] = [];
  loadError: string | null = null;
  /** A load that asks for the GPU fails with this message (a load on the CPU works). */
  gpuError: string | null = null;
  loadedPath: string | null = null;
  loads = 0;
  unloads = 0;
  private readonly listeners: ((exit: EngineExit) => void)[] = [];

  constructor(script: readonly FakeStep[] = []) {
    this.script.push(...script);
  }

  get loaded(): boolean {
    return this.loadedPath !== null;
  }

  async load(modelPath: string, options: { readonly useGpu?: boolean } = {}): Promise<EngineBackend> {
    const useGpu = options.useGpu === true;
    this.loadOptions.push(useGpu);
    if (this.loadError !== null || (useGpu && this.gpuError !== null)) {
      throw new SpeechError(AiErrorCode.SpeechEngineFailed, (useGpu ? this.gpuError : null) ?? this.loadError ?? "load failed");
    }
    this.loads += 1;
    this.loadedPath = modelPath;
    return useGpu ? EngineBackend.Gpu : EngineBackend.Cpu;
  }

  transcribe(pcm: Float32Array, language: string | null, prompt: string | null = null): Promise<string> {
    this.calls.push({ samples: pcm.length, language, prompt });
    const step = this.script.shift() ?? "";
    if (typeof step === "string") {
      return Promise.resolve(step);
    }
    if ("crash" in step) {
      this.loadedPath = null;
      const exit = { code: 3, reason: "the engine process crashed" };
      for (const listener of this.listeners) {
        listener(exit);
      }
      return Promise.reject(new SpeechError(AiErrorCode.SpeechEngineFailed, exit.reason));
    }
    return new Promise<string>(() => undefined);
  }

  async unload(): Promise<void> {
    this.unloads += 1;
    this.loadedPath = null;
  }

  onExit(listener: (exit: EngineExit) => void): void {
    this.listeners.push(listener);
  }
}

/** A driver that hands out one `FakeEngine` (the test keeps the reference), or says it is not available. */
export class FakeEngineDriver implements SpeechEngineDriver {
  readonly name = "fake";
  constructor(
    readonly engine: FakeEngine = new FakeEngine(),
    private readonly state: EngineAvailability = { available: true },
  ) {}

  availability(): EngineAvailability {
    return this.state;
  }

  create(): SpeechEngine {
    return this.engine;
  }
}
