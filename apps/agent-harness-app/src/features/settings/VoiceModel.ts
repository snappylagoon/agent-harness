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

export type HostModelState = Awaited<ReturnType<AgentClient["speech"]["status"]>>["modelState"];

export function failureOfHostError(code: string | null): ModelDownloadFailure {
  switch (code) {
    case AiErrorCode.SpeechDownloadFailed: return ModelDownloadFailure.Network;
    default: return ModelDownloadFailure.Unknown;
  }
}

const apply = (state: ModelDownloadState, events: readonly ModelDownloadEvent[]): ModelDownloadState => events.reduce(reduceModelDownload, state);

const restart = (state: ModelDownloadState): ModelDownloadState => {
  if (state.phase === ModelDownloadPhase.Downloading) return state;
  const clear = state.phase === ModelDownloadPhase.NotDownloaded ? state : apply(state, [{ kind: K.Remove }]);
  return apply(clear, [{ kind: K.Download }]);
};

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

export function sizeText(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

export interface MicrophoneChoice {
  readonly deviceId: string;
  readonly label: string;
}

export function microphoneChoices(devices: readonly { kind: string; deviceId: string; label: string }[]): readonly MicrophoneChoice[] {
  return devices.filter((device) => device.kind === "audioinput" && device.deviceId !== "" && device.deviceId !== "default").map((device) => ({ deviceId: device.deviceId, label: device.label }));
}

export function defaultMicrophoneName(devices: readonly { kind: string; deviceId: string; label: string }[]): string | null {
  const label = devices.find((device) => device.kind === "audioinput" && device.deviceId === "default")?.label.replace(/^default\s*-\s*/i, "").trim() ?? "";
  return label === "" ? null : label;
}

export interface TranscriptionEntry {
  readonly id: string;
  readonly name?: string | null;
}

export interface TranscriptionChoice {
  readonly address: string;
  readonly label: string;
  readonly available: boolean;
}

export const isLocalAddress = (address: string): boolean => address.split(":")[0] === "local";

export const localModelId = (address: string): string => address.slice(address.indexOf(":") + 1);

export const TranscriptionPickerKind = { Loading: "loading", Failed: "failed", None: "none", Ready: "ready" } as const;
export type TranscriptionPickerKind = (typeof TranscriptionPickerKind)[keyof typeof TranscriptionPickerKind];

export type TranscriptionPicker =
  | { readonly kind: typeof TranscriptionPickerKind.Loading | typeof TranscriptionPickerKind.Failed | typeof TranscriptionPickerKind.None }
  | { readonly kind: typeof TranscriptionPickerKind.Ready; readonly choices: readonly TranscriptionChoice[] };

export function transcriptionPicker(request: { readonly listed: readonly TranscriptionEntry[] | undefined; readonly failed: boolean }, defaultAddress: string, chosen: string): TranscriptionPicker {
  if (request.failed) return { kind: TranscriptionPickerKind.Failed };
  if (request.listed === undefined) return { kind: TranscriptionPickerKind.Loading };
  if (request.listed.length === 0) return { kind: TranscriptionPickerKind.None };
  const seen = new Set<string>();
  const all: TranscriptionChoice[] = [];
  for (const entry of request.listed) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    all.push({ address: entry.id, label: entry.name === undefined || entry.name === null || entry.name === "" ? entry.id : entry.name, available: true });
  }
  const rank = (choice: TranscriptionChoice): number => (choice.address === defaultAddress ? 0 : isLocalAddress(choice.address) ? 1 : 2);
  const ordered = all.map((choice, index) => ({ choice, index })).sort((a, b) => rank(a.choice) - rank(b.choice) || a.index - b.index).map(({ choice }) => choice);
  return { kind: TranscriptionPickerKind.Ready, choices: seen.has(chosen) ? ordered : [...ordered, { address: chosen, label: chosen, available: false }] };
}
