// The words of the composer's dictation: one place for the label of each button state, the text of each error and the reason dictation is not available.
// `unavailableReasonText` is exported for the Settings page (the Voice page shows why the button is not drawn).
import type { Localization } from "@agent-harness/i18n";

import { PermissionGuidance, UnavailableReason, permissionGuidanceFor, type DictationOs } from "./Capability";
import { DictationErrorReason, DictationPhase } from "./DictationState";

export type Translate = Localization["t"];

/** Why dictation is not available here, in words. */
export function unavailableReasonText(t: Translate, reason: UnavailableReason): string {
  switch (reason) {
    case UnavailableReason.UnsupportedPlatform: return t("app.composer.dictationUnavailableUnsupportedPlatform");
    case UnavailableReason.NoEngineArtifact: return t("app.composer.dictationUnavailableNoEngine");
    case UnavailableReason.InsecureContext: return t("app.composer.dictationUnavailableInsecure");
    case UnavailableReason.NoCapturePath: return t("app.composer.dictationUnavailableNoCapture");
    default: return t("app.composer.dictationUnavailableNoCapture");
  }
}

/** The accessible name of the microphone button in a phase. */
export function dictationLabel(t: Translate, phase: DictationPhase): string {
  switch (phase) {
    case DictationPhase.Preparing: return t("app.composer.dictationPreparing");
    case DictationPhase.Listening: return t("app.composer.dictationStop");
    case DictationPhase.Stopping: return t("app.composer.dictationStopping");
    default: return t("app.composer.dictationStart");
  }
}

/** The text of a failure; the microphone one carries the guidance of the person's OS. */
export function dictationErrorText(t: Translate, reason: DictationErrorReason, os: DictationOs, detail: string | null = null): string {
  switch (reason) {
    case DictationErrorReason.Microphone: {
      const guidance = permissionGuidanceFor(os);
      if (guidance === PermissionGuidance.OpenWindowsPrivacy) return t("app.composer.dictationMicDeniedWindows");
      if (guidance === PermissionGuidance.OpenMacosPrivacy) return t("app.composer.dictationMicDeniedMacos");
      return t("app.composer.dictationMicDeniedLinux");
    }
    case DictationErrorReason.ModelMissing: return t("app.composer.dictationModelMissing");
    case DictationErrorReason.Engine: return t("app.composer.dictationEngineFailed");
    case DictationErrorReason.Interrupted: return t("app.composer.dictationInterrupted");
    case DictationErrorReason.DeviceLost: return t("app.composer.dictationDeviceLost");
    case DictationErrorReason.EngineStopped: return detail === null ? t("app.composer.dictationEngineStopped") : t("app.composer.dictationEngineStoppedCause", { cause: detail });
    case DictationErrorReason.Backpressure: return t("app.composer.dictationBackpressure");
    case DictationErrorReason.Remote: return t("app.composer.dictationRemoteFailed");
    case DictationErrorReason.NoSpeech: return t("app.composer.dictationNoSpeech");
    case DictationErrorReason.Transcription: return t("app.composer.dictationTranscriptionFailed");
    default: return t("app.composer.dictationEngineFailed");
  }
}
