/**
 * The vocabularies of dictation on the wire. The contract is browser-safe and imports no other package, so the values are spelled
 * here and `tests/protocol/Speech.test.ts` keeps them equal to the core's tables (`core/src/Speech.ts`).
 */

export const SPEECH_MODEL_STATES = ["not_downloaded", "downloading", "ready", "failed"] as const;
export const SPEECH_EVENT_KINDS = ["phrase", "final", "empty", "error", "ended"] as const;
export const SPEECH_DESTINATIONS = ["local", "remote_needs_consent", "remote"] as const;
