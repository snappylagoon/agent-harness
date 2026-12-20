
export const SpeechModelState = { NotDownloaded: "not_downloaded", Downloading: "downloading", Ready: "ready", Failed: "failed" } as const;
export type SpeechModelState = (typeof SpeechModelState)[keyof typeof SpeechModelState];
export const SPEECH_MODEL_STATES = Object.values(SpeechModelState) as [SpeechModelState, ...SpeechModelState[]];

export const SpeechEventKind = { Partial: "partial", Phrase: "phrase", Final: "final", Empty: "empty", Error: "error", Ended: "ended" } as const;
export type SpeechEventKind = (typeof SpeechEventKind)[keyof typeof SpeechEventKind];
export const SPEECH_EVENT_KINDS = Object.values(SpeechEventKind) as [SpeechEventKind, ...SpeechEventKind[]];

export const SpeechVad = { Energy: "energy", Adaptive: "adaptive" } as const;
export type SpeechVad = (typeof SpeechVad)[keyof typeof SpeechVad];
export const SPEECH_VADS = Object.values(SpeechVad) as [SpeechVad, ...SpeechVad[]];

export const SpeechEarly = { Auto: "auto", Off: "off" } as const;
export type SpeechEarly = (typeof SpeechEarly)[keyof typeof SpeechEarly];
export const SPEECH_EARLIES = Object.values(SpeechEarly) as [SpeechEarly, ...SpeechEarly[]];

export const SPEECH_PARTIAL_EVERY_MS = 1000;
export const SPEECH_PARTIAL_MAX_PHRASE_MS = 10000;

export const SPEECH_SAMPLE_RATE = 16000;
export const SPEECH_FRAME_MS = 100;
export const SPEECH_BYTES_PER_SAMPLE = 2;
export const SPEECH_FRAME_BYTES = ((SPEECH_SAMPLE_RATE * SPEECH_FRAME_MS) / 1000) * SPEECH_BYTES_PER_SAMPLE;
export const SPEECH_MAX_QUEUED_FRAMES = 300;
export const SPEECH_MAX_CLIENT_BUFFERED_FRAMES = 300;
export const SPEECH_BACKPRESSURE_RETRY_MS = 100;
export const SPEECH_IDLE_UNLOAD_MS = 15 * 60 * 1000;

export const SpeechDestination = { Local: "local", RemoteNeedsConsent: "remote_needs_consent", Remote: "remote" } as const;
export type SpeechDestination = (typeof SpeechDestination)[keyof typeof SpeechDestination];
export const SPEECH_DESTINATIONS = Object.values(SpeechDestination) as [SpeechDestination, ...SpeechDestination[]];

export const DEFAULT_LOCAL_SPEECH_MODEL_ID = "parakeet-tdt-v3";
export const DEFAULT_DICTATION_MODEL = `local:${DEFAULT_LOCAL_SPEECH_MODEL_ID}`;

export function speechDestination(input: { readonly local: boolean; readonly consented: boolean }): SpeechDestination {
  if (input.local) {
    return SpeechDestination.Local;
  }
  return input.consented ? SpeechDestination.Remote : SpeechDestination.RemoteNeedsConsent;
}

export const SpeechQuality = { Poor: "poor", Fair: "fair", Good: "good" } as const;
export type SpeechQuality = (typeof SpeechQuality)[keyof typeof SpeechQuality];
export const SPEECH_QUALITIES = Object.values(SpeechQuality) as [SpeechQuality, ...SpeechQuality[]];

export const SPEECH_GOOD_MAX_ERROR_PERCENT = 8;
export const SPEECH_FAIR_MAX_ERROR_PERCENT = 20;

export function speechQualityOf(meanErrorPercent: number): SpeechQuality {
  if (meanErrorPercent <= SPEECH_GOOD_MAX_ERROR_PERCENT) {
    return SpeechQuality.Good;
  }
  return meanErrorPercent <= SPEECH_FAIR_MAX_ERROR_PERCENT ? SpeechQuality.Fair : SpeechQuality.Poor;
}

export const SPEECH_ANY_LANGUAGE = "*";
export const SPEECH_AUTO_LANGUAGE = "auto";

export function speechLanguageBase(code: string): string {
  return code.trim().toLowerCase().split(/[-_]/, 1)[0] ?? "";
}

export function speechLanguageSupported(language: string, languages: readonly string[]): boolean {
  if (languages.includes(SPEECH_ANY_LANGUAGE)) {
    return true;
  }
  if (language.trim().toLowerCase() === SPEECH_AUTO_LANGUAGE) {
    return languages.length > 1;
  }
  return languages.includes(speechLanguageBase(language));
}

export const SPEECH_DEFAULT_KEEP_LOADED_S = SPEECH_IDLE_UNLOAD_MS / 1000;
export const SPEECH_MAX_KEEP_LOADED_S = 24 * 60 * 60;

export const SPEECH_MAX_VOCABULARY = 200;
export const SPEECH_MAX_VOCABULARY_TERM = 100;

export const SpeechDownloadFailure = { Network: "network", Checksum: "checksum", DiskFull: "disk_full", Unknown: "unknown" } as const;
export type SpeechDownloadFailure = (typeof SpeechDownloadFailure)[keyof typeof SpeechDownloadFailure];
export const SPEECH_DOWNLOAD_FAILURES = Object.values(SpeechDownloadFailure) as [SpeechDownloadFailure, ...SpeechDownloadFailure[]];

export const SpeechBackend = { Cpu: "cpu", Gpu: "gpu" } as const;
export type SpeechBackend = (typeof SpeechBackend)[keyof typeof SpeechBackend];
export const SPEECH_BACKENDS = Object.values(SpeechBackend) as [SpeechBackend, ...SpeechBackend[]];
