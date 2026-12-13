/**
 * The image, video, speech and transcription kinds, as the client and the bindings see them: the OpenRouter wire objects
 * (generated in `@agent-harness/openrouter`, snake_case) pass through unchanged; only the small shapes around them (bytes
 * with a content type, a multipart upload, the provider an answer came from) are ours.
 *
 * A binary answer (a video file, spoken audio) is held whole as `bytes`: the binding reads the provider's body to the end,
 * and the API app writes it back with `contentType`.
 */

import type { STTRequest } from "@agent-harness/openrouter";

/** A binary body with its media type: the content of a video job, or spoken audio. */
export type MediaBytes = {
  readonly bytes: Uint8Array;
  /** The provider's `Content-Type` (`video/mp4`, `audio/mpeg`, ...). */
  readonly contentType: string;
};

/**
 * A transcription call sent as `multipart/form-data`: the audio file plus the form fields of the OpenRouter schema as text.
 * `model` is the address or card id; the client rewrites it to the provider's wire id (in `fields.model` as well).
 */
export type TranscribeUpload = {
  readonly kind: "multipart";
  readonly model: string;
  readonly provider?: STTRequest["provider"];
  readonly file: MediaBytes & { readonly filename: string };
  readonly fields: Readonly<Record<string, string>>;
};

/** A transcription request: the JSON body, or the multipart upload. */
export type TranscribeRequest = STTRequest | TranscribeUpload;

/** Whether a transcription request is the multipart upload. */
export function isTranscribeUpload(request: TranscribeRequest): request is TranscribeUpload {
  return (request as { kind?: unknown }).kind === "multipart";
}

/**
 * What a media call answers: the provider's result as is, with where it came from, so the host can pin a job to the provider
 * that created it (`providerId`) and know the wire model (`model`).
 */
export type MediaAnswer<T> = {
  readonly result: T;
  readonly providerId: string;
  readonly model: string;
};
