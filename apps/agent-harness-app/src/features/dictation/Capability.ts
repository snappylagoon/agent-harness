
export type DictationOs = "windows" | "macos" | "linux" | "other";
export type DictationArch = "x64" | "arm64" | "other";

export interface DictationFacts {
  os: DictationOs;
  arch: DictationArch;
  hasGetUserMedia: boolean;
  hasAudioWorklet: boolean;
  secureContext: boolean;
  webMediaReliable: boolean;
  hasNativeCapture: boolean;
  hasEngineArtifact: boolean;
}

export const CapabilityKind = { Web: "web", Native: "native", Unavailable: "unavailable" } as const;

export const UnavailableReason = {
  UnsupportedPlatform: "unsupported_platform",
  NoEngineArtifact: "no_engine_artifact",
  InsecureContext: "insecure_context",
  NoCapturePath: "no_capture_path",
} as const;
export type UnavailableReason = (typeof UnavailableReason)[keyof typeof UnavailableReason];

export type DictationCapability =
  | { kind: typeof CapabilityKind.Web }
  | { kind: typeof CapabilityKind.Native }
  | { kind: typeof CapabilityKind.Unavailable; reason: UnavailableReason };

export const PermissionGuidance = {
  OpenWindowsPrivacy: "open_windows_privacy",
  OpenMacosPrivacy: "open_macos_privacy",
  ExplainLinuxSoundServer: "explain_linux_sound_server",
} as const;
export type PermissionGuidance = (typeof PermissionGuidance)[keyof typeof PermissionGuidance];

export function defaultWebMediaReliable(os: DictationOs, mediaStreamsEnabled: boolean): boolean {
  return os !== "linux" || mediaStreamsEnabled;
}

const unavailable = (reason: UnavailableReason): DictationCapability => ({ kind: CapabilityKind.Unavailable, reason });

export function decideDictationCapability(facts: DictationFacts): DictationCapability {
  if (facts.os === "other" || facts.arch === "other") return unavailable(UnavailableReason.UnsupportedPlatform);
  if (!facts.hasEngineArtifact) return unavailable(UnavailableReason.NoEngineArtifact);
  const webApis = facts.hasGetUserMedia && facts.hasAudioWorklet;
  if (webApis && facts.secureContext && facts.webMediaReliable) return { kind: CapabilityKind.Web };
  if (facts.hasNativeCapture) return { kind: CapabilityKind.Native };
  if (webApis && !facts.secureContext) return unavailable(UnavailableReason.InsecureContext);
  return unavailable(UnavailableReason.NoCapturePath);
}

export function permissionGuidanceFor(os: DictationOs): PermissionGuidance {
  if (os === "windows") return PermissionGuidance.OpenWindowsPrivacy;
  if (os === "macos") return PermissionGuidance.OpenMacosPrivacy;
  return PermissionGuidance.ExplainLinuxSoundServer;
}
