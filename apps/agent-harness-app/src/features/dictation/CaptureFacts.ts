import { CapabilityKind, decideDictationCapability, defaultWebMediaReliable, type DictationArch, type DictationCapability, type DictationFacts, type DictationOs } from "./Capability";
import type { AudioSource } from "./AudioSource";

export interface DictationEnv {
  userAgent: string;
  platform: string;
  hasGetUserMedia: boolean;
  hasAudioWorklet: boolean;
  isSecureContext: boolean;
  mediaStreamsEnabled?: boolean;
  nativeAvailable?: () => Promise<boolean>;
  speechStatus: () => Promise<{ availability: { available: boolean; arch?: string } }>;
}

export function osFromEnv(userAgent: string, platform: string): DictationOs {
  const text = `${platform} ${userAgent}`;
  if (/android|iphone|ipad/i.test(text)) return "other";
  if (/win/i.test(platform) || /windows/i.test(userAgent)) return "windows";
  if (/mac/i.test(platform) || /macintosh|mac os x/i.test(userAgent)) return "macos";
  if (/linux|x11|cros/i.test(text)) return "linux";
  return "other";
}

export function archFromEnv(userAgent: string, fallback: string | undefined): DictationArch {
  if (/arm64|aarch64|\barm\b/i.test(userAgent)) return "arm64";
  if (/x86_64|x64|win64|amd64|wow64/i.test(userAgent) && !/macintosh/i.test(userAgent)) return "x64";
  if (fallback === "arm64" || fallback === "x64") return fallback;
  return /macintosh|x86|intel/i.test(userAgent) ? "x64" : "other";
}

export function browserDictationEnv(speechStatus: DictationEnv["speechStatus"], nativeAvailable?: DictationEnv["nativeAvailable"]): DictationEnv {
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  return {
    userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    platform: typeof navigator === "undefined" ? "" : navigator.platform,
    hasGetUserMedia: typeof media?.getUserMedia === "function",
    hasAudioWorklet: typeof AudioWorkletNode !== "undefined" && typeof AudioContext !== "undefined",
    isSecureContext: typeof isSecureContext === "boolean" && isSecureContext,
    speechStatus,
    ...(nativeAvailable === undefined ? {} : { nativeAvailable }),
  };
}

export async function gatherDictationFacts(env: DictationEnv): Promise<DictationFacts> {
  const os = osFromEnv(env.userAgent, env.platform);
  const [status, hasNativeCapture] = await Promise.all([
    env.speechStatus().catch(() => null),
    env.nativeAvailable === undefined ? Promise.resolve(false) : env.nativeAvailable().catch(() => false),
  ]);
  return {
    os,
    arch: archFromEnv(env.userAgent, status?.availability.arch),
    hasGetUserMedia: env.hasGetUserMedia,
    hasAudioWorklet: env.hasAudioWorklet,
    secureContext: env.isSecureContext,
    webMediaReliable: defaultWebMediaReliable(os, env.mediaStreamsEnabled ?? env.hasGetUserMedia),
    hasNativeCapture,
    hasEngineArtifact: status?.availability.available === true,
  };
}

export interface SourceFactories {
  web?: () => AudioSource;
  native?: () => AudioSource;
}

export function chooseAudioSource(capability: DictationCapability, factories: SourceFactories): AudioSource | null {
  if (capability.kind === CapabilityKind.Web) return factories.web?.() ?? null;
  if (capability.kind === CapabilityKind.Native) return factories.native?.() ?? null;
  return null;
}

export async function resolveDictation(env: DictationEnv, factories: SourceFactories): Promise<{ capability: DictationCapability; source: AudioSource | null }> {
  const capability = decideDictationCapability(await gatherDictationFacts(env));
  return { capability, source: chooseAudioSource(capability, factories) };
}
