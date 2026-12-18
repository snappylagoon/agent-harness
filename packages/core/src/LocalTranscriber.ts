/** The port of the local speech-to-text engine. The host provides the adapter; the `transcribe_cpp` binding calls it. Browser-safe: types only. */

export type LocalAvailability = { available: true } | { available: false; reason: string };

/** What one call says beyond the audio: which model (the id after `local:`), and the person's spelling hints. */
export type LocalTranscribeOptions = {
  /** The catalogue model id (for example `parakeet-tdt-v3`); absent: the default model. */
  readonly model?: string | undefined;
  /** Comma separated terms the engine should spell right, when the loaded model takes hints; else ignored. */
  readonly prompt?: string | undefined;
};

export interface LocalTranscriber {
  /** Whether the engine can run here now for the model (default: the default model); `reason` says why not (no engine for this platform, model not downloaded). */
  availability(model?: string): LocalAvailability;
  /** Transcribe 16 kHz mono audio (Float32 in [-1, 1]). `language` is an ISO code, or null to detect it. */
  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal, options?: LocalTranscribeOptions): Promise<string>;
  /**
   * Load the model (default: the default model) and run the warm-up, so the first `transcribe` does not wait for it. Never rejects the session:
   * a failure resolves and the first `transcribe` reloads and reports it. Absent on an engine that cannot warm.
   */
  warm?(model?: string): Promise<void>;
}
