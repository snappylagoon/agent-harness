
export type LocalAvailability = { available: true } | { available: false; reason: string };

export type LocalTranscribeOptions = {
  readonly model?: string | undefined;
  readonly prompt?: string | undefined;
};

export interface LocalTranscriber {
  availability(model?: string): LocalAvailability;
  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal, options?: LocalTranscribeOptions): Promise<string>;
  warm?(model?: string): Promise<void>;
}
