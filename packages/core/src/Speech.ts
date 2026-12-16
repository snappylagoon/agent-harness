/**
 * The closed vocabularies and limits of dictation (docs/specs/2026-12-16-composer-dictation-plan.md), spelled once. The host runs the
 * speech engine on the device; the wire is `speech.*`. The wire value is the string; producers and readers import the tables.
 */

/** Where the speech model stands on the device. Same spellings as the app's `ModelDownloadPhase` (`features/dictation/ModelDownloadState.ts`). */
export const SpeechModelState = { NotDownloaded: "not_downloaded", Downloading: "downloading", Ready: "ready", Failed: "failed" } as const;
export type SpeechModelState = (typeof SpeechModelState)[keyof typeof SpeechModelState];
export const SPEECH_MODEL_STATES = Object.values(SpeechModelState) as [SpeechModelState, ...SpeechModelState[]];

/** What `speech.follow` sends (besides the gap marker): a phrase done, the final text, nothing heard, an error, the end of the session. */
export const SpeechEventKind = { Phrase: "phrase", Final: "final", Empty: "empty", Error: "error", Ended: "ended" } as const;
export type SpeechEventKind = (typeof SpeechEventKind)[keyof typeof SpeechEventKind];
export const SPEECH_EVENT_KINDS = Object.values(SpeechEventKind) as [SpeechEventKind, ...SpeechEventKind[]];

/** The audio of dictation: 16 kHz mono PCM16 (little-endian Int16) on the wire, sent in frames of 100 ms; the engine takes it as Float32. */
export const SPEECH_SAMPLE_RATE = 16000;
export const SPEECH_FRAME_MS = 100;
/** PCM16: two bytes per sample. */
export const SPEECH_BYTES_PER_SAMPLE = 2;
/** Frames the client may have sent without an ack of `speech.audio`. */
export const SPEECH_MAX_FRAMES_IN_FLIGHT = 2;
/** The engine child process is stopped after this long without a session (15 minutes). */
export const SPEECH_IDLE_UNLOAD_MS = 15 * 60 * 1000;
