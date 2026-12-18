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

/** The name the system gives its default microphone: the entry the browser lists as "default" (labelled "Default - <name>"), or null when it has no label (before permission). */
export function defaultMicrophoneName(devices: readonly { kind: string; deviceId: string; label: string }[]): string | null {
  const label = devices.find((device) => device.kind === "audioinput" && device.deviceId === "default")?.label.replace(/^default\s*-\s*/i, "").trim() ?? "";
  return label === "" ? null : label;
}

/** The part of a listed model the picker reads (`ai.transcriptions.models`). */
export interface TranscriptionEntry {
  readonly id: string;
  readonly name?: string | null;
}

export interface TranscriptionChoice {
  readonly address: string;
  readonly label: string;
  /** The host lists it. A chosen address the host does not list is shown as unavailable. */
  readonly available: boolean;
}

/** A local address (`local:<model>`) runs on this device. */
export const isLocalAddress = (address: string): boolean => address.split(":")[0] === "local";

/** The model id of a local address: `local:parakeet-tdt-v3` is `parakeet-tdt-v3`. */
export const localModelId = (address: string): string => address.slice(address.indexOf(":") + 1);

/** What the picker shows: the request is out, it failed, the host lists nothing, or the host's models. */
export const TranscriptionPickerKind = { Loading: "loading", Failed: "failed", None: "none", Ready: "ready" } as const;
export type TranscriptionPickerKind = (typeof TranscriptionPickerKind)[keyof typeof TranscriptionPickerKind];

export type TranscriptionPicker =
  | { readonly kind: typeof TranscriptionPickerKind.Loading | typeof TranscriptionPickerKind.Failed | typeof TranscriptionPickerKind.None }
  | { readonly kind: typeof TranscriptionPickerKind.Ready; readonly choices: readonly TranscriptionChoice[] };

/**
 * The picker from what the host reported (`ai.transcriptions.models`); it never invents an option. `listed` is `undefined` while the request runs.
 * | request | list | picker |
 * |---|---|---|
 * | running | none yet | loading |
 * | failed | any | failed (no option) |
 * | done | empty | none (no option) |
 * | done | models | the models: local first, the default first among them, each group in the host's order; a chosen address the list lacks is added last, unavailable |
 */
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
