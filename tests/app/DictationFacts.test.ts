import { describe, expect, test } from "bun:test";

import { CapabilityKind, decideDictationCapability } from "@agent-harness/app/features/dictation/Capability";
import { createFakeAudioSource } from "@agent-harness/app/features/dictation/FakeAudioSource";
import { AudioSourceKind } from "@agent-harness/app/features/dictation/AudioSource";
import { archFromEnv, chooseAudioSource, gatherDictationFacts, osFromEnv, resolveDictation, type DictationEnv } from "@agent-harness/app/features/dictation/CaptureFacts";

const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36";
const WIN_ARM = "Mozilla/5.0 (Windows NT 10.0; ARM64) AppleWebKit/537.36 Chrome/120 Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const LINUX_ARM = "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/605.1.15 (KHTML, like Gecko)";

const env = (over: Partial<DictationEnv> = {}): DictationEnv => ({
  userAgent: WIN,
  platform: "Win32",
  hasGetUserMedia: true,
  hasAudioWorklet: true,
  isSecureContext: true,
  speechStatus: async () => ({ availability: { available: true, arch: "x64" } }),
  ...over,
});

test.each([
  ["windows", WIN, "Win32", "windows"],
  ["macos", MAC, "MacIntel", "macos"],
  ["linux", LINUX, "Linux x86_64", "linux"],
  ["android is not supported", "Mozilla/5.0 (Linux; Android 14)", "Linux armv8l", "other"],
  ["empty", "", "", "other"],
])("os: %s", (_n, ua, platform, os) => {
  expect(osFromEnv(ua, platform)).toBe(os as ReturnType<typeof osFromEnv>);
});

test.each([
  ["windows x64", WIN, undefined, "x64"],
  ["windows arm64", WIN_ARM, undefined, "arm64"],
  ["linux arm64", LINUX_ARM, undefined, "arm64"],
  ["mac says intel, the host knows better", MAC, "arm64", "arm64"],
  ["mac with no word from the host", MAC, undefined, "x64"],
  ["unknown", "curl", undefined, "other"],
])("arch: %s", (_n, ua, fallback, arch) => {
  expect(archFromEnv(ua, fallback)).toBe(arch as ReturnType<typeof archFromEnv>);
});

describe("capability from the gathered facts", () => {
  test.each<[string, Partial<DictationEnv>, object]>([
    ["windows x64 uses web", {}, { kind: "web" }],
    ["windows arm64 uses web", { userAgent: WIN_ARM, speechStatus: async () => ({ availability: { available: true } }) }, { kind: "web" }],
    ["macos arm64 uses web", { userAgent: MAC, platform: "MacIntel", speechStatus: async () => ({ availability: { available: true, arch: "arm64" } }) }, { kind: "web" }],
    ["linux with media streams uses web", { userAgent: LINUX, platform: "Linux x86_64", mediaStreamsEnabled: true }, { kind: "web" }],
    ["linux with unreliable web falls back to native", { userAgent: LINUX, platform: "Linux x86_64", mediaStreamsEnabled: false, nativeAvailable: async () => true }, { kind: "native" }],
    ["linux arm64 without getUserMedia falls back to native", { userAgent: LINUX_ARM, platform: "Linux aarch64", hasGetUserMedia: false, nativeAvailable: async () => true }, { kind: "native" }],
    ["linux unreliable and no native has a reason", { userAgent: LINUX, platform: "Linux x86_64", mediaStreamsEnabled: false }, { kind: "unavailable", reason: "no_capture_path" }],
    ["no engine artifact has a reason", { speechStatus: async () => ({ availability: { available: false } }) }, { kind: "unavailable", reason: "no_engine_artifact" }],
    ["the host not answering has a reason", { speechStatus: () => Promise.reject(new Error("down")) }, { kind: "unavailable", reason: "no_engine_artifact" }],
    ["an insecure page has a reason", { isSecureContext: false }, { kind: "unavailable", reason: "insecure_context" }],
    ["an unknown platform has a reason", { userAgent: "curl", platform: "" }, { kind: "unavailable", reason: "unsupported_platform" }],
  ])("%s", async (_n, over, expected) => {
    expect(decideDictationCapability(await gatherDictationFacts(env(over)))).toEqual(expected as never);
  });

  test("a native bridge that throws counts as absent", async () => {
    const facts = await gatherDictationFacts(env({ nativeAvailable: () => Promise.reject(new Error("x")) }));
    expect(facts.hasNativeCapture).toBe(false);
  });
});

describe("chooseAudioSource", () => {
  const web = createFakeAudioSource(AudioSourceKind.Web);
  const native = createFakeAudioSource(AudioSourceKind.Native);
  const factories = { web: () => web, native: () => native };
  test.each([
    ["web", { kind: CapabilityKind.Web }, web],
    ["native", { kind: CapabilityKind.Native }, native],
    ["unavailable", { kind: CapabilityKind.Unavailable, reason: "no_capture_path" }, null],
  ] as const)("%s", (_n, capability, expected) => {
    expect(chooseAudioSource(capability as never, factories)).toBe(expected);
  });

  test("a missing factory gives null", () => {
    expect(chooseAudioSource({ kind: CapabilityKind.Native }, { web: () => web })).toBeNull();
  });

  test("resolveDictation returns the capability with its source", async () => {
    const result = await resolveDictation(env(), factories);
    expect(result.capability.kind).toBe("web");
    expect(result.source).toBe(web);
  });
});
