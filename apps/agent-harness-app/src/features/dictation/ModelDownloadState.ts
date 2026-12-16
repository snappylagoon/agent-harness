// Speech model download machine, owned by the settings slice (plan: "The session machine", last paragraph).
// Consent: Download is the only way to start; nothing here starts a download by itself.
import { assertNever } from "@agent-harness/client-sdk";

export const ModelDownloadPhase = { NotDownloaded: "not_downloaded", Downloading: "downloading", Ready: "ready", Failed: "failed" } as const;
export const ModelDownloadFailure = { Network: "network", Checksum: "checksum", DiskFull: "disk_full", Unknown: "unknown" } as const;
export type ModelDownloadFailure = (typeof ModelDownloadFailure)[keyof typeof ModelDownloadFailure];

/** `attempt` counts started downloads; late events of an older attempt change nothing. */
export type ModelDownloadState =
  | { phase: typeof ModelDownloadPhase.NotDownloaded; attempt: number }
  | { phase: typeof ModelDownloadPhase.Downloading; attempt: number; percent: number }
  | { phase: typeof ModelDownloadPhase.Ready; attempt: number }
  | { phase: typeof ModelDownloadPhase.Failed; attempt: number; reason: ModelDownloadFailure };

export const ModelDownloadEventKind = {
  Download: "download",
  Progress: "progress",
  Completed: "completed",
  Failed: "failed",
  Cancel: "cancel",
  Retry: "retry",
  Remove: "remove",
} as const;
const K = ModelDownloadEventKind;

export type ModelDownloadEvent =
  | { kind: typeof K.Download | typeof K.Cancel | typeof K.Retry | typeof K.Remove }
  | { kind: typeof K.Progress; attempt: number; percent: number }
  | { kind: typeof K.Completed; attempt: number }
  | { kind: typeof K.Failed; attempt: number; reason: ModelDownloadFailure };

export const initialModelDownload: ModelDownloadState = { phase: ModelDownloadPhase.NotDownloaded, attempt: 0 };

const begin = (state: ModelDownloadState): ModelDownloadState => ({ phase: ModelDownloadPhase.Downloading, attempt: state.attempt + 1, percent: 0 });
const clamp = (percent: number): number => (Number.isNaN(percent) ? 0 : Math.min(100, Math.max(0, percent)));

/** Unlisted (state, event) pairs return the same state object; nothing throws. */
export function reduceModelDownload(state: ModelDownloadState, event: ModelDownloadEvent): ModelDownloadState {
  switch (event.kind) {
    case K.Download: return state.phase === ModelDownloadPhase.NotDownloaded ? begin(state) : state;
    case K.Retry: return state.phase === ModelDownloadPhase.Failed ? begin(state) : state;
    case K.Cancel: return state.phase === ModelDownloadPhase.Downloading ? { phase: ModelDownloadPhase.NotDownloaded, attempt: state.attempt } : state;
    case K.Remove:
      return state.phase === ModelDownloadPhase.Ready || state.phase === ModelDownloadPhase.Failed
        ? { phase: ModelDownloadPhase.NotDownloaded, attempt: state.attempt }
        : state;
    case K.Progress: {
      if (state.phase !== ModelDownloadPhase.Downloading || event.attempt !== state.attempt) return state;
      const percent = Math.max(state.percent, clamp(event.percent));
      return percent === state.percent ? state : { ...state, percent };
    }
    case K.Completed:
      return state.phase === ModelDownloadPhase.Downloading && event.attempt === state.attempt ? { phase: ModelDownloadPhase.Ready, attempt: state.attempt } : state;
    case K.Failed:
      return state.phase === ModelDownloadPhase.Downloading && event.attempt === state.attempt
        ? { phase: ModelDownloadPhase.Failed, attempt: state.attempt, reason: event.reason }
        : state;
    default: return assertNever(event);
  }
}

export const isDownloading = (state: ModelDownloadState): boolean => state.phase === ModelDownloadPhase.Downloading;
export const canDownload = (state: ModelDownloadState): boolean => state.phase === ModelDownloadPhase.NotDownloaded;
export const canCancelDownload = isDownloading;
export const canRetryDownload = (state: ModelDownloadState): boolean => state.phase === ModelDownloadPhase.Failed;
export const canRemoveModel = (state: ModelDownloadState): boolean => state.phase === ModelDownloadPhase.Ready || state.phase === ModelDownloadPhase.Failed;
