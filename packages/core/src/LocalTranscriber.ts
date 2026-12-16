/** The port of the local speech-to-text engine. The host provides the adapter; the `transcribe_cpp` binding calls it. Browser-safe: types only. */

export type LocalAvailability = { available: true } | { available: false; reason: string };

export interface LocalTranscriber {
  /** Whether the engine can run here now; `reason` says why not (no engine for this platform, model not downloaded). */
  availability(): LocalAvailability;
  /** Transcribe 16 kHz mono audio (Float32 in [-1, 1]). `language` is an ISO code, or null to detect it. */
  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal): Promise<string>;
}
