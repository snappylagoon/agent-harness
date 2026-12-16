import { expect, test } from "bun:test";
import { AudioSourceErrorKind, AudioSourceKind } from "@agent-harness/app/features/dictation/AudioSource";
import { createFakeAudioSource } from "@agent-harness/app/features/dictation/FakeAudioSource";
import { decideDictationCapability, defaultWebMediaReliable, permissionGuidanceFor, type DictationCapability, type DictationFacts } from "@agent-harness/app/features/dictation/Capability";

const good: DictationFacts = {
  os: "windows",
  arch: "x64",
  hasGetUserMedia: true,
  hasAudioWorklet: true,
  secureContext: true,
  webMediaReliable: true,
  hasNativeCapture: true,
  hasEngineArtifact: true,
};
const unavailable = (reason: string) => ({ kind: "unavailable", reason }) as DictationCapability;

test.each<[string, Partial<DictationFacts>, DictationCapability]>([
  ["windows x64 prefers web", {}, { kind: "web" }],
  ["windows arm64 prefers web", { arch: "arm64" }, { kind: "web" }],
  ["macos arm64 prefers web", { os: "macos", arch: "arm64" }, { kind: "web" }],
  ["macos x64 prefers web", { os: "macos" }, { kind: "web" }],
  ["linux x64 with reliable web", { os: "linux" }, { kind: "web" }],
  ["linux with unreliable web goes native", { os: "linux", webMediaReliable: false }, { kind: "native" }],
  ["linux arm64 with unreliable web goes native", { os: "linux", arch: "arm64", webMediaReliable: false }, { kind: "native" }],
  ["no getUserMedia goes native", { hasGetUserMedia: false }, { kind: "native" }],
  ["no AudioWorklet goes native", { hasAudioWorklet: false }, { kind: "native" }],
  ["insecure context goes native", { secureContext: false }, { kind: "native" }],
  ["unknown os", { os: "other" }, unavailable("unsupported_platform")],
  ["unknown arch", { arch: "other" }, unavailable("unsupported_platform")],
  ["no engine artifact wins over a working capture", { hasEngineArtifact: false }, unavailable("no_engine_artifact")],
  ["insecure context without native", { secureContext: false, hasNativeCapture: false }, unavailable("insecure_context")],
  ["no web apis and no native", { hasGetUserMedia: false, hasNativeCapture: false }, unavailable("no_capture_path")],
  ["unreliable web and no native", { os: "linux", webMediaReliable: false, hasNativeCapture: false }, unavailable("no_capture_path")],
])("capability: %s", (_name, patch, expected) => {
  expect(decideDictationCapability({ ...good, ...patch })).toEqual(expected);
});

test.each([
  ["windows", "open_windows_privacy"],
  ["macos", "open_macos_privacy"],
  ["linux", "explain_linux_sound_server"],
  ["other", "explain_linux_sound_server"],
] as const)("permission guidance on %s", (os, guidance) => {
  expect(permissionGuidanceFor(os)).toBe(guidance);
});

test.each([
  ["linux", false, false],
  ["linux", true, true],
  ["windows", false, true],
  ["macos", false, true],
] as const)("web media reliable on %s with streams enabled=%p", (os, enabled, reliable) => {
  expect(defaultWebMediaReliable(os, enabled)).toBe(reliable);
});

test("fake source delivers frames and levels only while running", async () => {
  const source = createFakeAudioSource();
  const frames: Int16Array[] = [];
  const levels: number[] = [];
  const off = source.onFrame((f) => frames.push(f));
  source.onLevel((l) => levels.push(l));
  source.emitFrame(new Int16Array(4).fill(1));
  await source.start({ deviceId: "d" });
  source.emitFrame(new Int16Array(4).fill(16384));
  off();
  source.emitFrame(new Int16Array(4));
  expect([source.kind, source.startCalls, frames.length, levels.length, levels[0]]).toEqual([AudioSourceKind.Web, [{ deviceId: "d" }], 1, 2, 0.5]);
});

test("fake source error stops it and reaches subscribers", async () => {
  const source = createFakeAudioSource(AudioSourceKind.Native);
  const seen: unknown[] = [];
  source.onError((e) => seen.push(e));
  await source.start({});
  source.emitError({ kind: AudioSourceErrorKind.DeviceLost, message: "gone" });
  expect([source.running, seen]).toEqual([false, [{ kind: "device_lost", message: "gone" }]]);
});
