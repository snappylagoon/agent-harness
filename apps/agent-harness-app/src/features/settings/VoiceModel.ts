// The pure parts of Settings > Voice: what the host's model status means for the download machine, the host's error codes as download failures,
// the size of the model in words and the list of microphones.
import type { AgentClient } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SpeechModelState } from "@agent-harness/core/Speech";

import {
  ModelDownloadEventKind as K,
  ModelDownloadFailure,
  ModelDownloadPhase,
  initialModelDownload,
  reduceModelDownload,
  type ModelDownloadEvent,
  type ModelDownloadState,
} from "../dictation/ModelDownloadState";

/** The model part of `speech.status`, as the page reads it. */
export type HostModelState = Awaited<ReturnType<AgentClient["speech"]["status"]>>["modelState"];

/** The host names a failed download by its error code; the code does not say why, so only the known ones are more than unknown. */
export function failureOfHostError(code: string | null): ModelDownloadFailure {
  switch (code) {
    case AiErrorCode.SpeechDownloadFailed: return ModelDownloadFailure.Network;
    default: return ModelDownloadFailure.Unknown;
  }
}

const apply = (state: ModelDownloadState, events: readonly ModelDownloadEvent[]): ModelDownloadState => events.reduce(reduceModelDownload, state);

/** Back to not downloaded from any phase, then a started download: a new attempt. */
const restart = (state: ModelDownloadState): ModelDownloadState => {
  if (state.phase === ModelDownloadPhase.Downloading) return state;
  const clear = state.phase === ModelDownloadPhase.NotDownloaded ? state : apply(state, [{ kind: K.Remove }]);
  return apply(clear, [{ kind: K.Download }]);
};

/**
 * The download machine moved to what the host says now: every status answer is turned into the events that got there, so the machine's own rules
 * (late events of an older attempt change nothing) hold. The same status twice changes nothing.
 */
export function syncModelDownload(state: ModelDownloadState, host: HostModelState): ModelDownloadState {
  switch (host.state) {
    case SpeechModelState.NotDownloaded:
      if (state.phase === ModelDownloadPhase.Downloading) return apply(state, [{ kind: K.Cancel }]);
      return state.phase === ModelDownloadPhase.NotDownloaded ? state : apply(state, [{ kind: K.Remove }]);
    case SpeechModelState.Downloading: {
      const started = restart(state);
      return apply(started, [{ kind: K.Progress, attempt: started.attempt, percent: host.percent ?? 0 }]);
    }
    case SpeechModelState.Ready: {
      if (state.phase === ModelDownloadPhase.Ready) return state;
      const started = restart(state);
      return apply(started, [{ kind: K.Completed, attempt: started.attempt }]);
    }
    case SpeechModelState.Failed: {
      if (state.phase === ModelDownloadPhase.Failed) return state;
      const started = restart(state);
      return apply(started, [{ kind: K.Failed, attempt: started.attempt, reason: failureOfHostError(host.error) }]);
    }
    default:
      return state;
  }
}

export { initialModelDownload };

/** The size of the model in words: "44 MB" (decimal megabytes, like the file managers of the three systems). */
export function sizeText(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

export interface MicrophoneChoice {
  readonly deviceId: string;
  /** Empty until the browser allowed the microphone: the page numbers those. */
  readonly label: string;
}

/** The microphones for the select: the empty and the default entries are dropped (System default stands for them), labels may be empty before permission. */
export function microphoneChoices(devices: readonly { kind: string; deviceId: string; label: string }[]): readonly MicrophoneChoice[] {
  return devices.filter((device) => device.kind === "audioinput" && device.deviceId !== "" && device.deviceId !== "default").map((device) => ({ deviceId: device.deviceId, label: device.label }));
}

/** The part of a listed model the picker reads (`ai.transcriptions.models`). */
export interface TranscriptionEntry {
  readonly id: string;
  readonly name?: string | null;
}

export interface TranscriptionChoice {
  readonly address: string;
  readonly label: string;
}

/** A local address (`local:<model>`) runs on this device. */
export const isLocalAddress = (address: string): boolean => address.split(":")[0] === "local";

/**
 * The transcription models for the select: local ones first, then the others, each group in the host's order. The default model and the chosen
 * one are always there (the list may fail or not hold them), the default first among the locals.
 */
export function transcriptionChoices(listed: readonly TranscriptionEntry[], defaultAddress: string, chosen: string): readonly TranscriptionChoice[] {
  const seen = new Set<string>();
  const all: TranscriptionChoice[] = [];
  const add = (address: string, label?: string | null): void => {
    if (seen.has(address)) return;
    seen.add(address);
    all.push({ address, label: label === undefined || label === null || label === "" ? address : label });
  };
  for (const entry of listed) add(entry.id, entry.name);
  add(defaultAddress);
  add(chosen);
  const rank = (choice: TranscriptionChoice): number => (choice.address === defaultAddress ? 0 : isLocalAddress(choice.address) ? 1 : 2);
  return all.map((choice, index) => ({ choice, index })).sort((a, b) => rank(a.choice) - rank(b.choice) || a.index - b.index).map(({ choice }) => choice);
}
