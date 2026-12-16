import { SpeechModelState } from "@agent-harness/core";

/**
 * The download machine of the speech model on the host. It mirrors the app's (`features/dictation/ModelDownloadState.ts`): same phases
 * (the wire spellings of `SpeechModelState`), same failure reasons, same events, plus `Found` (the verified file is already on disk at start).
 *
 * | state \ event | Download | Retry | Cancel | Remove | Found | Progress | Completed | Failed |
 * |---|---|---|---|---|---|---|---|---|
 * | NotDownloaded | Downloading(0) | . | . | . | Ready | . | . | . |
 * | Downloading | . | . | NotDownloaded | . | . | raise percent | Ready | Failed |
 * | Ready | . | . | . | NotDownloaded | . | . | . | . |
 * | Failed | . | Downloading(0) | . | NotDownloaded | . | . | . | . |
 *
 * `attempt` counts started downloads; Progress, Completed and Failed of an older attempt change nothing. Unlisted pairs return the same object.
 */
export const DownloadFailure = { Network: "network", Checksum: "checksum", DiskFull: "disk_full", Unknown: "unknown" } as const;
export type DownloadFailure = (typeof DownloadFailure)[keyof typeof DownloadFailure];

export type DownloadState =
  | { readonly phase: typeof SpeechModelState.NotDownloaded; readonly attempt: number }
  | { readonly phase: typeof SpeechModelState.Downloading; readonly attempt: number; readonly percent: number }
  | { readonly phase: typeof SpeechModelState.Ready; readonly attempt: number }
  | { readonly phase: typeof SpeechModelState.Failed; readonly attempt: number; readonly reason: DownloadFailure };

export const DownloadEventKind = { Download: "download", Retry: "retry", Cancel: "cancel", Remove: "remove", Found: "found", Progress: "progress", Completed: "completed", Failed: "failed" } as const;
const K = DownloadEventKind;

export type DownloadEvent =
  | { readonly kind: typeof K.Download | typeof K.Retry | typeof K.Cancel | typeof K.Remove | typeof K.Found }
  | { readonly kind: typeof K.Progress; readonly attempt: number; readonly percent: number }
  | { readonly kind: typeof K.Completed; readonly attempt: number }
  | { readonly kind: typeof K.Failed; readonly attempt: number; readonly reason: DownloadFailure };

export const initialDownload: DownloadState = { phase: SpeechModelState.NotDownloaded, attempt: 0 };

const begin = (state: DownloadState): DownloadState => ({ phase: SpeechModelState.Downloading, attempt: state.attempt + 1, percent: 0 });
const none = (state: DownloadState): DownloadState => ({ phase: SpeechModelState.NotDownloaded, attempt: state.attempt });
const clamp = (percent: number): number => (Number.isNaN(percent) ? 0 : Math.min(100, Math.max(0, percent)));

export function reduceDownload(state: DownloadState, event: DownloadEvent): DownloadState {
  switch (event.kind) {
    case K.Download:
      return state.phase === SpeechModelState.NotDownloaded ? begin(state) : state;
    case K.Retry:
      return state.phase === SpeechModelState.Failed ? begin(state) : state;
    case K.Cancel:
      return state.phase === SpeechModelState.Downloading ? none(state) : state;
    case K.Remove:
      return state.phase === SpeechModelState.Ready || state.phase === SpeechModelState.Failed ? none(state) : state;
    case K.Found:
      return state.phase === SpeechModelState.NotDownloaded ? { phase: SpeechModelState.Ready, attempt: state.attempt } : state;
    case K.Progress: {
      if (state.phase !== SpeechModelState.Downloading || event.attempt !== state.attempt) {
        return state;
      }
      const percent = Math.max(state.percent, clamp(event.percent));
      return percent === state.percent ? state : { ...state, percent };
    }
    case K.Completed:
      return state.phase === SpeechModelState.Downloading && event.attempt === state.attempt ? { phase: SpeechModelState.Ready, attempt: state.attempt } : state;
    case K.Failed:
      return state.phase === SpeechModelState.Downloading && event.attempt === state.attempt ? { phase: SpeechModelState.Failed, attempt: state.attempt, reason: event.reason } : state;
  }
}
