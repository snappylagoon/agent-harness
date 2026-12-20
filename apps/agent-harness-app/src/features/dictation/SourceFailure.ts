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

export function toSourceError(caught: unknown): AudioSourceError {
  if (caught instanceof AudioSourceFailure) return { kind: caught.kind, message: caught.message };
  const kind = (caught as { kind?: unknown } | null)?.kind;
  const message = caught instanceof Error ? caught.message : String(caught);
  return { kind: typeof kind === "string" && KINDS.includes(kind) ? (kind as AudioSourceErrorKind) : AudioSourceErrorKind.Failed, message };
}

export function mapMediaError(caught: unknown): AudioSourceError {
  const name = (caught as { name?: unknown } | null)?.name;
  const message = caught instanceof Error ? caught.message : String(caught);
  const denied = name === "NotAllowedError" || name === "SecurityError";
  return { kind: denied ? AudioSourceErrorKind.PermissionDenied : AudioSourceErrorKind.Failed, message };
}
