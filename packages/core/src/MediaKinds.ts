
import type { STTRequest } from "@agent-harness/openrouter";

export type MediaBytes = {
  readonly bytes: Uint8Array;
  readonly contentType: string;
};

export type TranscribeUpload = {
  readonly kind: "multipart";
  readonly model: string;
  readonly provider?: STTRequest["provider"];
  readonly file: MediaBytes & { readonly filename: string };
  readonly fields: Readonly<Record<string, string>>;
};

export type TranscribeRequest = STTRequest | TranscribeUpload;

export function isTranscribeUpload(request: TranscribeRequest): request is TranscribeUpload {
  return (request as { kind?: unknown }).kind === "multipart";
}

export type MediaAnswer<T> = {
  readonly result: T;
  readonly providerId: string;
  readonly model: string;
};
