
export const SPEECH_MODEL_STATES = ["not_downloaded", "downloading", "ready", "failed"] as const;
export const SPEECH_EVENT_KINDS = ["partial", "phrase", "final", "empty", "error", "ended"] as const;
export const SPEECH_DESTINATIONS = ["local", "remote_needs_consent", "remote"] as const;
export const SPEECH_QUALITIES = ["poor", "fair", "good"] as const;
export const SPEECH_DOWNLOAD_FAILURES = ["network", "checksum", "disk_full", "unknown"] as const;
export const SPEECH_BACKENDS = ["cpu", "gpu"] as const;
export const SPEECH_VADS = ["energy", "adaptive"] as const;
export const SPEECH_EARLIES = ["auto", "off"] as const;
export const SPEECH_ANY_LANGUAGE = "*";
