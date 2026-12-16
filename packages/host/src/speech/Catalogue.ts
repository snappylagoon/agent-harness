import { speechQualityOf } from "@agent-harness/core";
import type { SpeechQuality } from "@agent-harness/core";

/**
 * What dictation can download (docs/DICTATION.md): the local models, each a GGUF file at a pinned immutable Hugging Face revision, with its size and
 * sha256 (checked on download; read from the Hugging Face tree API, which gives the LFS sha256, and equal to Orca's pins). A model is fetched only with
 * the person's consent. The engine is NOT downloaded: it is bundled (pinned dependencies, packaged by `scripts/PackageEngine.ts`), so this file also
 * holds the engine package name per platform and architecture.
 *
 * The quality rating comes from `meanErrorPercent`, the mean of Orca's bench of the same GGUF files (references/orca `speech-model-error-rates.ts`:
 * LibriSpeech for English, FLEURS for the rest; WER, CER for ja, ko, zh) over the languages measured, through `speechQualityOf` of core.
 * Whether transcribe-cpp 0.6.0 loads each file is a device gate (docs/DICTATION.md): the sizes, hashes and licences are verified, a load is not.
 */
export type ModelEntry = {
  readonly id: string;
  readonly name: string;
  /** One line for the model table. */
  readonly description: string;
  readonly quality: SpeechQuality;
  /** Mean measured error rate in percent, the input of `quality`. */
  readonly meanErrorPercent: number;
  /** The model the app suggests (one in the catalogue). */
  readonly recommended: boolean;
  /** BCP-47 base codes the model transcribes, or `["*"]` (`SPEECH_ANY_LANGUAGE`) for any. */
  readonly languages: readonly string[];
  readonly url: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly revision: string;
  readonly licence: string;
  readonly sourceUrl: string;
};

type Pin = { readonly repo: string; readonly revision: string; readonly file: string; readonly sizeBytes: number; readonly sha256: string };

function entry(
  fields: Pick<ModelEntry, "id" | "name" | "description" | "languages" | "licence"> & { readonly meanErrorPercent: number; readonly recommended?: boolean },
  pin: Pin,
): ModelEntry {
  const { recommended = false, ...rest } = fields;
  return {
    ...rest,
    quality: speechQualityOf(fields.meanErrorPercent),
    recommended,
    url: `https://huggingface.co/handy-computer/${pin.repo}/resolve/${pin.revision}/${pin.file}`,
    fileName: pin.file,
    sizeBytes: pin.sizeBytes,
    sha256: pin.sha256,
    revision: pin.revision,
    sourceUrl: `https://huggingface.co/handy-computer/${pin.repo}/tree/${pin.revision}`,
  };
}

// Language lists are the model cards' (base codes).
const WHISPER_LANGUAGES = "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su".split(" ");
const PARAKEET_V3_LANGUAGES = "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro ru sk sl es sv uk".split(" ");
const NEMOTRON_LANGUAGES = "en es fr it pt nl de tr ru ar hi ja ko vi uk pl sv cs nb da bg fi hr sk zh hu ro et".split(" ");

export const WHISPER_TINY: ModelEntry = entry(
  {
    id: "whisper-tiny",
    name: "Whisper Tiny",
    description: "Smallest and fastest. Many languages, but it makes many mistakes.",
    languages: WHISPER_LANGUAGES,
    licence: "Apache-2.0 (model card of the GGUF conversion; the Whisper weights are MIT from OpenAI)",
    meanErrorPercent: 34.9,
  },
  { repo: "whisper-tiny-gguf", revision: "6687f30c99641ee265df421e582354adbc8848fc", file: "whisper-tiny-Q8_0.gguf", sizeBytes: 45_981_088, sha256: "325b9c7997cd1eff81ef709d55766565e71be696130cc3a3d444713798706834" },
);

export const WHISPER_LARGE_V3_TURBO: ModelEntry = entry(
  {
    id: "whisper-large-v3-turbo",
    name: "Whisper Large v3 Turbo",
    description: "Accurate in about 100 languages. Large download; slow on a CPU.",
    languages: [...WHISPER_LANGUAGES, "yue"],
    licence: "Apache-2.0 (model card of the GGUF conversion; the upstream openai/whisper-large-v3-turbo is MIT)",
    meanErrorPercent: 5.2,
  },
  { repo: "whisper-large-v3-turbo-gguf", revision: "5eaf945c7978e564bae5b28a5b1639dd93c2bfb1", file: "whisper-large-v3-turbo-Q8_0.gguf", sizeBytes: 886_381_760, sha256: "b2e30cc286bc9f3aba4db9099fc7403543497c05ce7100d0d83091ddfd25a183" },
);

export const PARAKEET_TDT_V3: ModelEntry = entry(
  {
    id: "parakeet-tdt-v3",
    name: "Parakeet TDT v3",
    description: "Accurate and fast in 25 European languages. The suggested model.",
    languages: PARAKEET_V3_LANGUAGES,
    licence: "CC-BY-4.0 (NVIDIA parakeet-tdt-0.6b-v3; attribution required)",
    meanErrorPercent: 5.1,
    recommended: true,
  },
  { repo: "parakeet-tdt-0.6b-v3-gguf", revision: "85ac09ea12fc4b1112fa76810059364bc6adc9de", file: "parakeet-tdt-0.6b-v3-Q8_0.gguf", sizeBytes: 739_508_576, sha256: "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7" },
);

export const PARAKEET_TDT_V2: ModelEntry = entry(
  {
    id: "parakeet-tdt-v2",
    name: "Parakeet TDT v2",
    description: "Accurate English only.",
    languages: ["en"],
    licence: "CC-BY-4.0 (NVIDIA parakeet-tdt-0.6b-v2; attribution required)",
    meanErrorPercent: 2.8,
  },
  { repo: "parakeet-tdt-0.6b-v2-gguf", revision: "07cee0616125a08ef619729bb47f40ef747e4bc4", file: "parakeet-tdt-0.6b-v2-Q8_0.gguf", sizeBytes: 729_574_912, sha256: "f0d0e99cebb6d3b83f1f7069b82b5d3c2e39a54545b0da039cb4bafd9c4e5caa" },
);

export const PARAKEET_UNIFIED_EN: ModelEntry = entry(
  {
    id: "parakeet-unified-en",
    name: "Parakeet Unified EN",
    description: "Accurate English only, made for live streaming.",
    languages: ["en"],
    licence: "NVIDIA Open Model License (the repository ships the LICENSE and NOTICE)",
    meanErrorPercent: 2.8,
  },
  { repo: "parakeet-unified-en-0.6b-gguf", revision: "843b1b175ace04f5a89d379c79e2518c0d065b25", file: "parakeet-unified-en-0.6b-Q8_0.gguf", sizeBytes: 731_357_568, sha256: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795" },
);

export const NEMOTRON_ASR: ModelEntry = entry(
  {
    id: "nemotron-3.5-asr",
    name: "Nemotron 3.5 ASR",
    description: "Streaming model for about 28 languages, including Japanese, Korean and Chinese.",
    languages: NEMOTRON_LANGUAGES,
    licence: "OpenMDW-1.1 (NVIDIA nemotron-3.5-asr-streaming-0.6b)",
    meanErrorPercent: 11.2,
  },
  { repo: "nemotron-3.5-asr-streaming-0.6b-gguf", revision: "6d44e540bc31b0de1dbe174a3cea87f53a7f22fb", file: "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf", sizeBytes: 751_094_240, sha256: "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c" },
);

/** The models the host offers, in the order the table shows them. */
export const MODEL_CATALOGUE: readonly ModelEntry[] = [PARAKEET_TDT_V3, WHISPER_LARGE_V3_TURBO, PARAKEET_TDT_V2, PARAKEET_UNIFIED_EN, NEMOTRON_ASR, WHISPER_TINY];

export const modelEntry = (id: string): ModelEntry | undefined => MODEL_CATALOGUE.find((candidate) => candidate.id === id);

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
