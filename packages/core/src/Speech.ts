/**
 * The closed vocabularies and limits of dictation (docs/specs/2026-12-16-composer-dictation-plan.md), spelled once. The host cuts the audio into
 * phrases and sends each one to a transcription client (local or remote); the wire is `speech.*`. The wire value is the string; producers and readers import the tables.
 */

/** Where the speech model stands on the device. Same spellings as the app's `ModelDownloadPhase` (`features/dictation/ModelDownloadState.ts`). */
export const SpeechModelState = { NotDownloaded: "not_downloaded", Downloading: "downloading", Ready: "ready", Failed: "failed" } as const;
export type SpeechModelState = (typeof SpeechModelState)[keyof typeof SpeechModelState];
export const SPEECH_MODEL_STATES = Object.values(SpeechModelState) as [SpeechModelState, ...SpeechModelState[]];

/** What `speech.follow` sends (besides the gap marker): a phrase done, the final text, nothing heard, an error, the end of the session. */
export const SpeechEventKind = { Phrase: "phrase", Final: "final", Empty: "empty", Error: "error", Ended: "ended" } as const;
export type SpeechEventKind = (typeof SpeechEventKind)[keyof typeof SpeechEventKind];
export const SPEECH_EVENT_KINDS = Object.values(SpeechEventKind) as [SpeechEventKind, ...SpeechEventKind[]];

/** The audio of dictation: 16 kHz mono PCM16 (little-endian Int16) on the wire, sent in frames of 100 ms. The host decodes it and sends each phrase as a WAV (`Wav.ts`). */
export const SPEECH_SAMPLE_RATE = 16000;
export const SPEECH_FRAME_MS = 100;
/** PCM16: two bytes per sample. */
export const SPEECH_BYTES_PER_SAMPLE = 2;
/** One frame: 100 ms = 1600 samples = 3200 bytes. */
export const SPEECH_FRAME_BYTES = ((SPEECH_SAMPLE_RATE * SPEECH_FRAME_MS) / 1000) * SPEECH_BYTES_PER_SAMPLE;
/** Frames the client may have sent without an ack of `speech.audio`. */
export const SPEECH_MAX_FRAMES_IN_FLIGHT = 2;
/** The local engine child process is stopped after this long without a session (15 minutes). */
export const SPEECH_IDLE_UNLOAD_MS = 15 * 60 * 1000;

/** Where the audio of a dictation goes: this device, a remote service that needs the person's consent first, or a remote service that has it. */
export const SpeechDestination = { Local: "local", RemoteNeedsConsent: "remote_needs_consent", Remote: "remote" } as const;
export type SpeechDestination = (typeof SpeechDestination)[keyof typeof SpeechDestination];
export const SPEECH_DESTINATIONS = Object.values(SpeechDestination) as [SpeechDestination, ...SpeechDestination[]];

/** The address of the transcription model dictation uses unless the app names another. */
export const DEFAULT_DICTATION_MODEL = "local:whisper-tiny";

/** The destination of a dictation: local audio never leaves the device; remote audio needs a consent for that address. */
export function speechDestination(input: { readonly local: boolean; readonly consented: boolean }): SpeechDestination {
  if (input.local) {
    return SpeechDestination.Local;
  }
  return input.consented ? SpeechDestination.Remote : SpeechDestination.RemoteNeedsConsent;
}
