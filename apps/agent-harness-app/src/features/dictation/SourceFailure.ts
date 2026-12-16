// What a capture source's `start()` rejects with, so the owner can map it to a session event without knowing which source it is.
import { AudioSourceErrorKind, type AudioSourceError } from "./AudioSource";

export class AudioSourceFailure extends Error {
  readonly kind: AudioSourceErrorKind;

  constructor(kind: AudioSourceErrorKind, message: string) {
    super(message);
    this.name = "AudioSourceFailure";
    this.kind = kind;
  }
}

const KINDS: readonly string[] = Object.values(AudioSourceErrorKind);

/** Any thrown value as a source error: a failure keeps its kind, anything else is `failed`. */
export function toSourceError(caught: unknown): AudioSourceError {
  if (caught instanceof AudioSourceFailure) return { kind: caught.kind, message: caught.message };
  const kind = (caught as { kind?: unknown } | null)?.kind;
  const message = caught instanceof Error ? caught.message : String(caught);
  return { kind: typeof kind === "string" && KINDS.includes(kind) ? (kind as AudioSourceErrorKind) : AudioSourceErrorKind.Failed, message };
}

/** The browser names a refused microphone `NotAllowedError` (or `SecurityError` when the page may not ask). */
export function mapMediaError(caught: unknown): AudioSourceError {
  const name = (caught as { name?: unknown } | null)?.name;
  const message = caught instanceof Error ? caught.message : String(caught);
  const denied = name === "NotAllowedError" || name === "SecurityError";
  return { kind: denied ? AudioSourceErrorKind.PermissionDenied : AudioSourceErrorKind.Failed, message };
}
