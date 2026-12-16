import { SPEECH_BYTES_PER_SAMPLE, SPEECH_FRAME_MS, SPEECH_SAMPLE_RATE } from "@agent-harness/core";

/**
 * Where the audio of dictation goes (docs/specs/2026-12-16-dictation-transcription-client-plan.md, States and events). Pure.
 * TODO: these names move to `packages/core/src/Speech.ts` (browser-safe) when the protocol subtask lands them; then this file re-exports them.
 */
export const SpeechDestination = { Local: "local", RemoteNeedsConsent: "remote_needs_consent", Remote: "remote" } as const;
export type SpeechDestination = (typeof SpeechDestination)[keyof typeof SpeechDestination];

/** The address of the default transcription model (the app keeps `dictation.model` and passes it on). */
export const DEFAULT_DICTATION_MODEL = "local:whisper-tiny";

/** One frame: 100 ms of 16 kHz PCM16 = 1600 samples = 3200 bytes. */
export const SPEECH_FRAME_BYTES = (SPEECH_SAMPLE_RATE * SPEECH_FRAME_MS * SPEECH_BYTES_PER_SAMPLE) / 1000;

export function speechDestination(input: { readonly local: boolean; readonly consented: boolean }): SpeechDestination {
  if (input.local) {
    return SpeechDestination.Local;
  }
  return input.consented ? SpeechDestination.Remote : SpeechDestination.RemoteNeedsConsent;
}

/** The provider part of an address is `local` for the on-device engine (the catalogue's `transcribe_cpp` provider is spelled `local`). */
export function isLocalAddress(address: string): boolean {
  return address.split(":", 1)[0] === "local";
}

/** The model id of a local address: `local:parakeet-tdt-v3` is `parakeet-tdt-v3`. */
export function localModelId(address: string): string {
  return address.slice(address.indexOf(":") + 1);
}
