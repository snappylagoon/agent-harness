// What the composer's microphone button is: one named state, decided by a pure function from the host's `speech.status` and the capability check.
// The dictation session machine (DictationState.ts) is not involved: it runs only in the Ready state. A setup state draws the button quietly and a click opens
// Settings > Voice instead of recording, so a person who has the engine but not the model can find out why dictation is not on.
//
// | status           | capability                  | destination          | engine           | model                | state                  |
// |------------------|-----------------------------|----------------------|------------------|----------------------|------------------------|
// | not answered     | any                         | any                  | any              | any                  | Hidden                 |
// | answered         | not resolved                | any                  | any              | any                  | Hidden                 |
// | answered         | unavailable, not the engine | any                  | any              | any                  | Hidden                 |
// | answered         | unavailable (engine)        | remote_needs_consent | any              | any                  | SetupConsent           |
// | answered         | unavailable (engine)        | local, remote        | no build for OS  | any                  | Hidden                 |
// | answered         | unavailable (engine)        | local, remote        | not installed    | any                  | SetupEngine            |
// | answered         | usable                      | remote_needs_consent | any              | any                  | SetupConsent           |
// | answered         | usable                      | remote               | any              | any                  | Ready                  |
// | answered         | usable                      | local                | available        | ready                | Ready                  |
// | answered         | usable                      | local                | available        | not_downloaded       | SetupModel             |
// | answered         | usable                      | local                | available        | downloading          | SetupDownloading       |
// | answered         | usable                      | local                | available        | failed               | SetupFailed            |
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

/** A state that draws the quiet button and sends the click to Settings > Voice. */
export function isSetup(state: DictationButtonState): boolean {
  return state.kind !== K.Hidden && state.kind !== K.Ready;
}

/** The part of `speech.status` the button depends on. */
export interface DestinationFacts {
  availability: { available: boolean; reason?: string | null };
  modelState: { state: string; percent?: number | null };
  destination: { state: string };
}

/** The host's reason text when the platform has no engine build at all (`ChildEngine.availability`); any other reason means the engine is missing from this install. */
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
