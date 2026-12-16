import type { AiErrorCode } from "@agent-harness/core";

import type { EngineBackend } from "./EngineProtocol";

/**
 * The engine seam under dictation: a speech engine that loads a model and turns 16 kHz mono Float32 audio into text. It sits behind the
 * `LocalTranscriber` port of core (`DriverTranscriber` adapts a driver to that port). `FakeEngineDriver` is the scripted one the tests use.
 * The engine behind these interfaces may change. The dictation page (docs/DICTATION.md) is written in step t6.
 */

/** A speech refusal or failure: a code of the protocol's error table, spelled by `AiErrorCode` (the API maps any error with a known `code`). */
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
  /** Load the model file on the CPU, or (`useGpu`) on the GPU when the device has one; says which backend it got. Rejects with a `SpeechError` (`speech_engine_failed`) when the engine or the model does not load. */
  load(modelPath: string, options?: { readonly useGpu?: boolean }): Promise<EngineBackend>;
  /** One phrase of 16 kHz mono Float32 audio to text (may be empty). `language` null lets the engine detect it. `prompt`: spelling hints (comma separated terms), used when the model takes them. */
  transcribe(pcm: Float32Array, language: string | null, prompt?: string | null): Promise<string>;
  /** Free the model (and the process that holds it). Safe to call when not loaded. */
  unload(): Promise<void>;
  /** The engine process ended by itself (a crash), not by `unload`. One listener per call; all are told. */
  onExit(listener: (exit: EngineExit) => void): void;
}

/** Whether this device has an engine, and why not. */
export type EngineAvailability = { readonly available: true } | { readonly available: false; readonly reason: string };

export interface SpeechEngineDriver {
  /** The engine's name, shown by `speech.status`. */
  readonly name: string;
  availability(): EngineAvailability;
  create(): SpeechEngine;
}
