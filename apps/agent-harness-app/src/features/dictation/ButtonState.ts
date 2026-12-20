import { SpeechDestination, SpeechModelState } from "@agent-harness/core/Speech";

import { CapabilityKind, UnavailableReason, type DictationCapability } from "./Capability";

export const DictationButtonKind = {
  Hidden: "hidden",
  Ready: "ready",
  SetupEngine: "setup_engine",
  SetupModel: "setup_model",
  SetupDownloading: "setup_downloading",
  SetupFailed: "setup_failed",
  SetupConsent: "setup_consent",
} as const;
const K = DictationButtonKind;

export type DictationButtonState =
  | { kind: typeof K.Hidden }
  | { kind: typeof K.Ready }
  | { kind: typeof K.SetupEngine }
  | { kind: typeof K.SetupModel }
  | { kind: typeof K.SetupDownloading; percent: number | null }
  | { kind: typeof K.SetupFailed }
  | { kind: typeof K.SetupConsent };

export function isSetup(state: DictationButtonState): boolean {
  return state.kind !== K.Hidden && state.kind !== K.Ready;
}

export interface DestinationFacts {
  availability: { available: boolean; reason?: string | null };
  modelState: { state: string; percent?: number | null };
  destination: { state: string };
}

export const NO_ENGINE_BUILD_REASON = "no speech engine is published for";

const hidden: DictationButtonState = { kind: K.Hidden };

export function decideDictationButton(status: DestinationFacts | undefined, capability: DictationCapability | null): DictationButtonState {
  if (status === undefined || capability === null) return hidden;
  const consent = status.destination.state === SpeechDestination.RemoteNeedsConsent;
  if (capability.kind === CapabilityKind.Unavailable) {
    if (capability.reason !== UnavailableReason.NoEngineArtifact) return hidden;
    if (consent) return { kind: K.SetupConsent };
    return (status.availability.reason ?? "").startsWith(NO_ENGINE_BUILD_REASON) ? hidden : { kind: K.SetupEngine };
  }
  if (consent) return { kind: K.SetupConsent };
  if (status.destination.state === SpeechDestination.Remote) return { kind: K.Ready };
  if (status.destination.state !== SpeechDestination.Local) return hidden;
  if (!status.availability.available) return (status.availability.reason ?? "").startsWith(NO_ENGINE_BUILD_REASON) ? hidden : { kind: K.SetupEngine };
  switch (status.modelState.state) {
    case SpeechModelState.Ready: return { kind: K.Ready };
    case SpeechModelState.Downloading: return { kind: K.SetupDownloading, percent: status.modelState.percent ?? null };
    case SpeechModelState.Failed: return { kind: K.SetupFailed };
    default: return { kind: K.SetupModel };
  }
}
