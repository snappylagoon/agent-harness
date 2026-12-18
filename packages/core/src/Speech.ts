/**
 * The closed vocabularies and limits of dictation (docs/specs/2026-12-16-composer-dictation-plan.md), spelled once. The host cuts the audio into
 * phrases and sends each one to a transcription client (local or remote); the wire is `speech.*`. The wire value is the string; producers and readers import the tables.
 */

/** Where the speech model stands on the device. Same spellings as the app's `ModelDownloadPhase` (`features/dictation/ModelDownloadState.ts`). */
export const SpeechModelState = { NotDownloaded: "not_downloaded", Downloading: "downloading", Ready: "ready", Failed: "failed" } as const;
export type SpeechModelState = (typeof SpeechModelState)[keyof typeof SpeechModelState];
export const SPEECH_MODEL_STATES = Object.values(SpeechModelState) as [SpeechModelState, ...SpeechModelState[]];

/** What `speech.follow` sends (besides the gap marker): a draft of the open phrase (`partial`, replaced by the `phrase` of the same `phrase_seq`), a phrase done, the final text, nothing heard, an error, the end of the session. */
export const SpeechEventKind = { Partial: "partial", Phrase: "phrase", Final: "final", Empty: "empty", Error: "error", Ended: "ended" } as const;
export type SpeechEventKind = (typeof SpeechEventKind)[keyof typeof SpeechEventKind];
export const SPEECH_EVENT_KINDS = Object.values(SpeechEventKind) as [SpeechEventKind, ...SpeechEventKind[]];

/** The voice activity detector of a dictation session: the fixed RMS threshold (default) or the adaptive one that follows the noise floor. */
export const SpeechVad = { Energy: "energy", Adaptive: "adaptive" } as const;
export type SpeechVad = (typeof SpeechVad)[keyof typeof SpeechVad];
export const SPEECH_VADS = Object.values(SpeechVad) as [SpeechVad, ...SpeechVad[]];

/** The session option `early`: whether a quiet phrase end may start a speculative transcription (local models only); absent means `auto`. */
export const SpeechEarly = { Auto: "auto", Off: "off" } as const;
export type SpeechEarly = (typeof SpeechEarly)[keyof typeof SpeechEarly];
export const SPEECH_EARLIES = Object.values(SpeechEarly) as [SpeechEarly, ...SpeechEarly[]];

/** Partial drafts (docs/DICTATION.md): the open phrase is decoded again at most this often, and only while it is at most this long. */
export const SPEECH_PARTIAL_EVERY_MS = 1000;
export const SPEECH_PARTIAL_MAX_PHRASE_MS = 10000;

/** The audio of dictation: 16 kHz mono PCM16 (little-endian Int16) on the wire, sent in frames of 100 ms. The host decodes it and sends each phrase as a WAV (`Wav.ts`). */
export const SPEECH_SAMPLE_RATE = 16000;
export const SPEECH_FRAME_MS = 100;
/** PCM16: two bytes per sample. */
export const SPEECH_BYTES_PER_SAMPLE = 2;
/** One frame: 100 ms = 1600 samples = 3200 bytes. */
export const SPEECH_FRAME_BYTES = ((SPEECH_SAMPLE_RATE * SPEECH_FRAME_MS) / 1000) * SPEECH_BYTES_PER_SAMPLE;
/**
 * The backpressure contract of `speech.audio` (docs/DICTATION.md, "Backpressure"). The ack of a frame (`accepted_seq`) means "the host holds it in its queue",
 * not "it was processed". The host queue is measured in audio time: at most this many accepted frames wait for the phrase cutter and the transcription
 * (300 frames = 30 s, the longest phrase). A frame past that is refused with `speech_backpressure`; the client waits and sends the same frame again.
 */
export const SPEECH_MAX_QUEUED_FRAMES = 300;
/** The client keeps at most this many frames (30 s) that the host has not accepted; past that the recording ends with a clear error. */
export const SPEECH_MAX_CLIENT_BUFFERED_FRAMES = 300;
/** How long the client waits before it sends a refused frame again. */
export const SPEECH_BACKPRESSURE_RETRY_MS = 100;
/** The local engine child process is stopped after this long without a session (15 minutes). */
export const SPEECH_IDLE_UNLOAD_MS = 15 * 60 * 1000;

/** Where the audio of a dictation goes: this device, a remote service that needs the person's consent first, or a remote service that has it. */
export const SpeechDestination = { Local: "local", RemoteNeedsConsent: "remote_needs_consent", Remote: "remote" } as const;
export type SpeechDestination = (typeof SpeechDestination)[keyof typeof SpeechDestination];
export const SPEECH_DESTINATIONS = Object.values(SpeechDestination) as [SpeechDestination, ...SpeechDestination[]];

/**
 * The id of the local model dictation uses unless the app names another, and its address (`local:<id>`): Parakeet TDT v3, the catalogue's `recommended` model
 * (a test keeps the two equal). Whisper Tiny stays in the catalogue as the small option.
 */
export const DEFAULT_LOCAL_SPEECH_MODEL_ID = "parakeet-tdt-v3";
export const DEFAULT_DICTATION_MODEL = `local:${DEFAULT_LOCAL_SPEECH_MODEL_ID}`;

/** The destination of a dictation: local audio never leaves the device; remote audio needs a consent for that address. */
export function speechDestination(input: { readonly local: boolean; readonly consented: boolean }): SpeechDestination {
  if (input.local) {
    return SpeechDestination.Local;
  }
  return input.consented ? SpeechDestination.Remote : SpeechDestination.RemoteNeedsConsent;
}

/** How well a local model transcribes, from Orca's bench (`speechQualityOf`). The wire spelling is the string. */
export const SpeechQuality = { Poor: "poor", Fair: "fair", Good: "good" } as const;
export type SpeechQuality = (typeof SpeechQuality)[keyof typeof SpeechQuality];
export const SPEECH_QUALITIES = Object.values(SpeechQuality) as [SpeechQuality, ...SpeechQuality[]];

/** Mean error rate (percent, WER or CER, over the languages a model was measured on) up to which a model is `good`, and up to which it is `fair`. */
export const SPEECH_GOOD_MAX_ERROR_PERCENT = 8;
export const SPEECH_FAIR_MAX_ERROR_PERCENT = 20;

/** The quality rating of a model from its mean measured error rate: up to 8 good, up to 20 fair, above that poor. */
export function speechQualityOf(meanErrorPercent: number): SpeechQuality {
  if (meanErrorPercent <= SPEECH_GOOD_MAX_ERROR_PERCENT) {
    return SpeechQuality.Good;
  }
  return meanErrorPercent <= SPEECH_FAIR_MAX_ERROR_PERCENT ? SpeechQuality.Fair : SpeechQuality.Poor;
}

/** In a model's language list: the model takes any language. */
export const SPEECH_ANY_LANGUAGE = "*";
/** The language setting that asks the engine to detect the language. */
export const SPEECH_AUTO_LANGUAGE = "auto";

/** The base code of a BCP-47 tag: `pt-BR` and `pt_br` are `pt`. */
export function speechLanguageBase(code: string): string {
  return code.trim().toLowerCase().split(/[-_]/, 1)[0] ?? "";
}

/**
 * Whether a model can transcribe a language (the app greys the model out otherwise). Pure, browser-safe.
 * `languages` is the model's list of base codes, or `["*"]` for any language.
 * | language | model | answer |
 * |---|---|---|
 * | any | `["*"]` | supported |
 * | `auto` | two or more languages | supported (the model is multilingual) |
 * | `auto` | one language | not supported (an English-only model cannot detect another language) |
 * | a code or tag | its base code is in the list | supported |
 * | a code or tag | its base code is not in the list | not supported |
 */
export function speechLanguageSupported(language: string, languages: readonly string[]): boolean {
  if (languages.includes(SPEECH_ANY_LANGUAGE)) {
    return true;
  }
  if (language.trim().toLowerCase() === SPEECH_AUTO_LANGUAGE) {
    return languages.length > 1;
  }
  return languages.includes(speechLanguageBase(language));
}

/** The seconds a loaded local engine waits idle before it unloads: the default, and the most a session may ask for (24 hours). */
export const SPEECH_DEFAULT_KEEP_LOADED_S = SPEECH_IDLE_UNLOAD_MS / 1000;
export const SPEECH_MAX_KEEP_LOADED_S = 24 * 60 * 60;

/** The most vocabulary entries a session takes, and the longest term or phrase in one (characters). */
export const SPEECH_MAX_VOCABULARY = 200;
export const SPEECH_MAX_VOCABULARY_TERM = 100;

/** Why a model download failed (`speech.status` shows it on a failed model). */
export const SpeechDownloadFailure = { Network: "network", Checksum: "checksum", DiskFull: "disk_full", Unknown: "unknown" } as const;
export type SpeechDownloadFailure = (typeof SpeechDownloadFailure)[keyof typeof SpeechDownloadFailure];
export const SPEECH_DOWNLOAD_FAILURES = Object.values(SpeechDownloadFailure) as [SpeechDownloadFailure, ...SpeechDownloadFailure[]];

/** The backend a loaded local model runs on. */
export const SpeechBackend = { Cpu: "cpu", Gpu: "gpu" } as const;
export type SpeechBackend = (typeof SpeechBackend)[keyof typeof SpeechBackend];
export const SPEECH_BACKENDS = Object.values(SpeechBackend) as [SpeechBackend, ...SpeechBackend[]];
