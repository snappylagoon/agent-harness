/**
 * The engine side of the speech catalogue. The models themselves (pins, sizes, licences, quality) live in core (`SpeechCatalogue.ts`), the single
 * source the model catalogue also builds its `local` provider from; they are re-exported here so the host's imports stay.
 */
export { MODEL_CATALOGUE, NEMOTRON_ASR, PARAKEET_TDT_V2, PARAKEET_TDT_V3, PARAKEET_UNIFIED_EN, WHISPER_LARGE_V3_TURBO, WHISPER_TINY, modelEntry } from "@agent-harness/core";
export type { ModelEntry } from "@agent-harness/core";

export type EngineTarget = { readonly package: string };

/** `<process.platform>-<process.arch>` to the engine package. No `win32-arm64`: no engine is published for it, so the driver reports unavailable. */
export const ENGINE_TARGETS: Readonly<Record<string, EngineTarget>> = {
  "win32-x64": { package: "@transcribe-cpp/win32-x64-cpu-vulkan" },
  "darwin-arm64": { package: "@transcribe-cpp/darwin-arm64-metal" },
  "darwin-x64": { package: "@transcribe-cpp/darwin-x64-cpu" },
  "linux-x64": { package: "@transcribe-cpp/linux-x64-cpu-vulkan" },
  "linux-arm64": { package: "@transcribe-cpp/linux-arm64-cpu-vulkan" },
};

export const targetKey = (platform: string, arch: string): string => `${platform}-${arch}`;
