import type { AiErrorCode } from "@agent-harness/core";

import type { EngineBackend } from "./EngineProtocol";


export class SpeechError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly detail: Readonly<Record<string, unknown>> | null = null,
  ) {
    super(message);
    this.name = "SpeechError";
  }
}

export type EngineExit = { readonly code: number | null; readonly reason: string };

export interface SpeechEngine {
  load(modelPath: string, options?: { readonly useGpu?: boolean }): Promise<EngineBackend>;
  transcribe(pcm: Float32Array, language: string | null, prompt?: string | null): Promise<string>;
  unload(): Promise<void>;
  onExit(listener: (exit: EngineExit) => void): void;
}

export type EngineAvailability = { readonly available: true } | { readonly available: false; readonly reason: string };

export interface SpeechEngineDriver {
  readonly name: string;
  availability(): EngineAvailability;
  create(): SpeechEngine;
}
