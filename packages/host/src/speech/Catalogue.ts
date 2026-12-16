/**
 * What the host may download for dictation, pinned (docs/DICTATION.md). The model is Whisper tiny Q8_0 at a fixed revision, with its size and
 * sha256 (checked on download). The engine artifact is per OS and architecture: the package names below are the ones the spike measured
 * (Windows x64) or read from the registry; the pinned archive URL, size and sha256 of each are NOT filled in (no hash was measured), so the
 * entry fails closed: `engineArchive` is null and the engine is found only as an installed `@transcribe-cpp/<target>` package or in
 * `<data>/speech/engine/<target>/`.
 */
export type ModelEntry = {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly revision: string;
  readonly licence: string;
  readonly sourceUrl: string;
};

const MODEL_REPO = "handy-computer/whisper-tiny-gguf";
const MODEL_REVISION = "6687f30c99641ee265df421e582354adbc8848fc";
const MODEL_FILE = "whisper-tiny-Q8_0.gguf";

export const WHISPER_TINY: ModelEntry = {
  id: "whisper-tiny",
  name: "Whisper tiny (Q8_0, multilingual)",
  url: `https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REVISION}/${MODEL_FILE}`,
  fileName: MODEL_FILE,
  sizeBytes: 45_981_088,
  sha256: "325b9c7997cd1eff81ef709d55766565e71be696130cc3a3d444713798706834",
  revision: MODEL_REVISION,
  licence: "Apache-2.0 (model card of the GGUF conversion; the Whisper weights are MIT from OpenAI)",
  sourceUrl: `https://huggingface.co/${MODEL_REPO}/tree/${MODEL_REVISION}`,
};

export const MODEL_CATALOGUE: readonly ModelEntry[] = [WHISPER_TINY];

export type EngineTarget = {
  readonly package: string;
  /** The pinned archive to download. TODO(dictation): null until a size and sha256 are measured per target; the entry then fails closed. */
  readonly engineArchive: { readonly url: string; readonly sizeBytes: number; readonly sha256: string } | null;
};

/** `<process.platform>-<process.arch>` to the engine package. No `win32-arm64`: no engine is published for it. */
export const ENGINE_TARGETS: Readonly<Record<string, EngineTarget>> = {
  "win32-x64": { package: "@transcribe-cpp/win32-x64-cpu-vulkan", engineArchive: null },
  "darwin-arm64": { package: "@transcribe-cpp/darwin-arm64-metal", engineArchive: null },
  "darwin-x64": { package: "@transcribe-cpp/darwin-x64-cpu", engineArchive: null },
  "linux-x64": { package: "@transcribe-cpp/linux-x64-cpu-vulkan", engineArchive: null },
  "linux-arm64": { package: "@transcribe-cpp/linux-arm64-cpu-vulkan", engineArchive: null },
};

export const targetKey = (platform: string, arch: string): string => `${platform}-${arch}`;
