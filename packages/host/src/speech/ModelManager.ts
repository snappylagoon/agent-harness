import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

import { AiErrorCode, SpeechModelState, assertNever } from "@agent-harness/core";

import { SpeechError } from "./Engine";
import { WHISPER_TINY } from "./Catalogue";
import type { ModelEntry } from "./Catalogue";
import { DownloadEventKind, DownloadFailure, initialDownload, reduceDownload } from "./ModelDownloadState";
import type { DownloadEvent, DownloadState } from "./ModelDownloadState";

/** The model's state as the wire shows it (`SpeechModelStatus`): `reason` says why a failed download failed. */
export type ModelStatus =
  | { readonly state: typeof SpeechModelState.NotDownloaded | typeof SpeechModelState.Ready; readonly percent: null; readonly error: null; readonly reason: null }
  | { readonly state: typeof SpeechModelState.Downloading; readonly percent: number; readonly error: null; readonly reason: null }
  | { readonly state: typeof SpeechModelState.Failed; readonly percent: null; readonly error: string; readonly reason: DownloadFailure };

export type ModelManagerOptions = {
  /** The data folder; the model lives in `<dataDir>/speech/models/<revision>/<file>`. */
  readonly dataDir: string;
  /** Injected in tests: no real network there. */
  readonly fetch?: typeof fetch;
  readonly entry?: ModelEntry;
};

/**
 * Downloads and keeps one pinned model (the library, `ModelLibrary.ts`, holds one manager per catalogue model). Nothing is fetched without `download(true)` (the person's consent). A download streams to
 * `<file>.part<attempt>`, is checked for size and sha256, then renamed into place (atomic); a cancel or a failure removes the partial file.
 * The state is the pure reducer of `ModelDownloadState.ts`.
 */
export class ModelManager {
  private state: DownloadState = initialDownload;
  private abort: AbortController | null = null;
  private running: Promise<void> = Promise.resolve();
  private readonly entry: ModelEntry;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: ModelManagerOptions) {
    this.entry = options.entry ?? WHISPER_TINY;
    this.fetcher = options.fetch ?? fetch;
    this.apply({ kind: DownloadEventKind.Found }, existsSync(this.modelFile()) && statSync(this.modelFile()).size === this.entry.sizeBytes);
  }

  get model(): ModelEntry {
    return this.entry;
  }

  private folder(): string {
    return join(this.options.dataDir, "speech", "models", this.entry.revision);
  }

  private modelFile(): string {
    return join(this.folder(), this.entry.fileName);
  }

  private apply(event: DownloadEvent, when = true): void {
    if (when) {
      this.state = reduceDownload(this.state, event);
    }
  }

  status(): ModelStatus {
    const state = this.state;
    switch (state.phase) {
      case SpeechModelState.Downloading:
        return { state: state.phase, percent: state.percent, error: null, reason: null };
      case SpeechModelState.Failed:
        return { state: state.phase, percent: null, error: AiErrorCode.SpeechDownloadFailed, reason: state.reason };
      case SpeechModelState.NotDownloaded:
      case SpeechModelState.Ready:
        return { state: state.phase, percent: null, error: null, reason: null };
      default:
        return assertNever(state);
    }
  }

  /** The reason of a failed download, for the report; null otherwise. */
  get failure(): DownloadFailure | null {
    return this.state.phase === SpeechModelState.Failed ? this.state.reason : null;
  }

  /** The path of the verified model, or null while it is not ready. */
  modelPath(): string | null {
    return this.state.phase === SpeechModelState.Ready ? this.modelFile() : null;
  }

  /** Start the download (idempotent while downloading or ready; a failed one is retried). Without consent: `speech_consent_required`, nothing is fetched. */
  download(consent: boolean): ModelStatus {
    if (!consent) {
      throw new SpeechError(AiErrorCode.SpeechConsentRequired, "downloading the speech model needs the person's consent");
    }
    const before = this.state;
    this.apply({ kind: before.phase === SpeechModelState.Failed ? DownloadEventKind.Retry : DownloadEventKind.Download });
    if (this.state !== before && this.state.phase === SpeechModelState.Downloading) {
      const attempt = this.state.attempt;
      this.abort = new AbortController();
      this.running = this.run(attempt, this.abort.signal);
    }
    return this.status();
  }

  cancel(): ModelStatus {
    if (this.state.phase === SpeechModelState.Downloading) {
      this.apply({ kind: DownloadEventKind.Cancel });
      this.abort?.abort();
    }
    return this.status();
  }

  /** Delete the model from disk (a ready or failed model; a running download is cancelled first, so its part file is not pulled from under it). */
  remove(): ModelStatus {
    if (this.state.phase === SpeechModelState.Downloading) {
      return this.status();
    }
    this.apply({ kind: DownloadEventKind.Remove });
    rmSync(this.folder(), { recursive: true, force: true });
    return this.status();
  }

  /** Resolves when the running download has ended (for tests and for a clean stop). */
  idle(): Promise<void> {
    return this.running;
  }

  private async run(attempt: number, signal: AbortSignal): Promise<void> {
    const part = `${this.modelFile()}.part${attempt}`;
    try {
      mkdirSync(this.folder(), { recursive: true });
      const response = await this.fetcher(this.entry.url, { signal });
      if (!response.ok || response.body === null) {
        throw new DownloadError(DownloadFailure.Network);
      }
      const hash = createHash("sha256");
      const file = await open(part, "w");
      let received = 0;
      try {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          received += value.length;
          if (received > this.entry.sizeBytes) {
            throw new DownloadError(DownloadFailure.Checksum);
          }
          hash.update(value);
          await file.write(value);
          this.apply({ kind: DownloadEventKind.Progress, attempt, percent: Math.floor((received / this.entry.sizeBytes) * 100) });
        }
      } finally {
        await file.close();
      }
      if (received !== this.entry.sizeBytes || hash.digest("hex") !== this.entry.sha256) {
        throw new DownloadError(DownloadFailure.Checksum);
      }
      if (signal.aborted) {
        return;
      }
      renameSync(part, this.modelFile());
      this.apply({ kind: DownloadEventKind.Completed, attempt });
    } catch (error) {
      if (!signal.aborted) {
        this.apply({ kind: DownloadEventKind.Failed, attempt, reason: failureOf(error) });
      }
    } finally {
      rmSync(part, { force: true });
    }
  }
}

class DownloadError extends Error {
  constructor(readonly reason: DownloadFailure) {
    super(reason);
  }
}

function failureOf(error: unknown): DownloadFailure {
  if (error instanceof DownloadError) {
    return error.reason;
  }
  const code = (error as { code?: string }).code;
  if (code === "ENOSPC") {
    return DownloadFailure.DiskFull;
  }
  return error instanceof TypeError ? DownloadFailure.Network : DownloadFailure.Unknown;
}
