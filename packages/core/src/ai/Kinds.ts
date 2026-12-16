/**
 * The kinds table: one row per model-call kind served (or reserved) under `/api/v1/ai`. It drives the routes, the
 * `ai:<category>` scopes, `GET /ai/capabilities`, the model catalogue filter and the `endpoint` field of an executor.
 *
 * Dependency-free except zod: `models/Capabilities` and `operations/Names` import from here, never the reverse.
 * Row fields stay snake_case (`settings_kind`): the table is a wire-shaped object (AGENTS.md).
 */
import { z } from "zod";

export const AiCategory = {
  Generation: "generation",
  Judgement: "judgement",
  Perception: "perception",
  Retrieval: "retrieval",
  Platform: "platform",
} as const;
export type AiCategory = (typeof AiCategory)[keyof typeof AiCategory];
export const AI_CATEGORIES: readonly AiCategory[] = Object.freeze(Object.values(AiCategory));
export const AiCategorySchema = z.enum(["generation", "judgement", "perception", "retrieval", "platform"]);

/** The scope that reaches every category. */
export const AI_SCOPE_ALL = "ai:*";
export type AiScope = `ai:${AiCategory}` | typeof AI_SCOPE_ALL;
export const AI_SCOPES: readonly AiScope[] = Object.freeze([
  ...AI_CATEGORIES.map((category): AiScope => `ai:${category}`),
  AI_SCOPE_ALL,
]);

export interface AiKindRow {
  readonly id: string;
  readonly category: AiCategory;
  /** Suffixes under `/api/v1/ai`: the canonical one first, then the dialect aliases. */
  readonly paths: readonly string[];
  /** The generated OpenRouter schema (or ours) of the request; null for a reserved kind with no schema. */
  readonly schema: string | null;
  readonly stream: boolean;
  /** A job: `202 {id}`, then `GET <resource>/{id}`. */
  readonly async: boolean;
  readonly scope: `ai:${AiCategory}`;
  readonly implemented: boolean;
  /** Protocol names that serve the kind today; empty for a reserved kind. */
  readonly backends: readonly string[];
  /** Why the kind is not implemented; null when it is. */
  readonly blocker: string | null;
  /** The model-card output modality the kind needs (`text`, `image`, `audio`, `video`, `embeddings`, `decisions`, `rerank`); null when undecided. */
  readonly settings_kind: string | null;
}

const TEXT_BACKENDS = ["openrouter", "openai", "anthropic", "gemini", "bedrock", "ollama"] as const;

interface Flags {
  readonly stream?: boolean;
  readonly async?: boolean;
  readonly schema?: string;
}

function served<const I extends string>(
  id: I,
  category: AiCategory,
  paths: readonly string[],
  schema: string,
  settingsKind: string,
  backends: readonly string[],
  flags: Flags = {},
): AiKindRow & { readonly id: I } {
  return {
    id,
    category,
    paths,
    schema,
    stream: flags.stream ?? false,
    async: flags.async ?? false,
    scope: `ai:${category}`,
    implemented: true,
    backends,
    blocker: null,
    settings_kind: settingsKind,
  };
}

function reserved<const I extends string>(
  id: I,
  category: AiCategory,
  paths: readonly string[],
  blocker: string,
  settingsKind: string | null,
  flags: Flags = {},
): AiKindRow & { readonly id: I } {
  return {
    id,
    category,
    paths,
    schema: flags.schema ?? null,
    stream: false,
    async: flags.async ?? false,
    scope: `ai:${category}`,
    implemented: false,
    backends: [],
    blocker,
    settings_kind: settingsKind,
  };
}

export const KINDS = Object.freeze([
  served("chat", AiCategory.Generation, ["chat/completions"], "zChatRequest", "text", TEXT_BACKENDS, { stream: true }),
  served("responses", AiCategory.Generation, ["responses"], "zResponsesRequest", "text", TEXT_BACKENDS, { stream: true }),
  served("messages", AiCategory.Generation, ["messages"], "zMessagesRequest", "text", TEXT_BACKENDS, { stream: true }),
  served("image", AiCategory.Generation, ["images", "images/jobs"], "zImageGenerationRequest", "image", ["openrouter"], { async: true }),
  served("video", AiCategory.Generation, ["videos"], "zVideoGenerationRequest", "video", ["openrouter"], { async: true }),
  served("speech", AiCategory.Generation, ["audio/speech"], "zSpeechRequest", "audio", ["openrouter", "openai"]),
  served("transcription", AiCategory.Perception, ["audio/transcriptions"], "zSTTRequest", "audio", ["openrouter", "openai", "transcribe_cpp"]),
  served("decision", AiCategory.Judgement, ["decisions", "systemone"], "zDecisionsRequest", "decisions", ["openrouter", "ollama"]),
  served("extraction", AiCategory.Judgement, ["extractions"], "zExtractionsRequest", "text", ["openrouter"]),
  served("embedding", AiCategory.Retrieval, ["embeddings"], "zCreateEmbeddingsBody", "embeddings", ["openrouter", "openai", "bedrock", "ollama"]),
  served("rerank", AiCategory.Retrieval, ["rerank"], "zCreateRerankBody", "rerank", ["openrouter"]),
  reserved("ocr", AiCategory.Perception, ["vision/ocr"], "no backend, ours", "image", { schema: "zOcrRequest" }),
  reserved("detection", AiCategory.Perception, ["vision/detections"], "no backend", "image", { schema: "zDetectionsRequest" }),
  reserved("segmentation", AiCategory.Perception, ["vision/segmentations"], "no backend", "image", { schema: "zSegmentationsRequest" }),
  reserved("classification", AiCategory.Perception, ["vision/classifications"], "no backend", "image", { schema: "zClassificationsRequest" }),
  reserved("pose", AiCategory.Perception, ["vision/poses"], "no backend", "image", { schema: "zPosesRequest" }),
  reserved("depth", AiCategory.Perception, ["vision/depth"], "no backend", "image", { schema: "zDepthRequest" }),
  reserved("track", AiCategory.Perception, ["vision/tracks"], "no backend, job pattern", "video", { async: true, schema: "zTracksRequest" }),
  reserved("document", AiCategory.Perception, ["vision/documents"], "no backend, overlaps ocr", "image"),
  reserved("face", AiCategory.Perception, ["vision/faces"], "no backend; privacy decision first", "image"),
  reserved("video_classification", AiCategory.Perception, ["video/classifications"], "no backend, job pattern", "video", { async: true }),
  reserved("diarization", AiCategory.Perception, ["audio/diarization"], "OpenRouter lists it as an endpoint capability; no schema fetched", "audio"),
  reserved("audio_generation", AiCategory.Generation, ["audio/generation"], "no backend, ours", "audio"),
  reserved("voice", AiCategory.Generation, ["audio/voices"], "OpenRouter capability; no schema fetched", "audio"),
  reserved("image_edit", AiCategory.Generation, ["images/edits"], "OpenRouter capability; no schema fetched", "image"),
  reserved("video_extension", AiCategory.Generation, ["videos/extensions"], "no backend", "video"),
  reserved("batch", AiCategory.Platform, ["batches"], "not mounted yet", null),
  reserved("realtime", AiCategory.Generation, ["realtime"], "no schema fetched", "audio"),
  reserved("moderation", AiCategory.Judgement, ["moderations"], "would be a kind over decisions; no decision yet", "decisions"),
]);

export type AiKind = (typeof KINDS)[number]["id"];

export const IMPLEMENTED_KINDS: readonly AiKindRow[] = Object.freeze(KINDS.filter((row) => row.implemented));
export const RESERVED_KINDS: readonly AiKindRow[] = Object.freeze(KINDS.filter((row) => !row.implemented));

/** The model-card output kinds: the distinct non-null `settings_kind` of the rows, in table order. */
export const OUTPUT_KINDS: readonly string[] = Object.freeze([...new Set(KINDS.flatMap((row) => (row.settings_kind === null ? [] : [row.settings_kind])))]);

/** The path a kind has on OpenRouter's own API (a leading slash, the canonical suffix, or the `index`th alias): what a binding appends to its base URL. */
export function kindPath(id: AiKind, index = 0): string {
  const row = KINDS.find((candidate) => candidate.id === id);
  return `/${row?.paths[index] ?? id}`;
}

export function kindById(id: string): AiKindRow | null {
  return KINDS.find((row) => row.id === id) ?? null;
}

/** The row whose canonical or alias path is `suffix` (leading slashes ignored); null when none. */
export function kindByPath(suffix: string): AiKindRow | null {
  const path = suffix.replace(/^\/+/, "");
  return KINDS.find((row) => row.paths.includes(path)) ?? null;
}

export function kindsOfCategory(category: AiCategory): readonly AiKindRow[] {
  return KINDS.filter((row) => row.category === category);
}

export interface AiCapability {
  readonly id: string;
  readonly category: AiCategory;
  readonly paths: readonly string[];
  readonly scope: AiScope;
  readonly implemented: boolean;
  readonly stream: boolean;
  readonly async: boolean;
  readonly backends: readonly string[];
  readonly blocker: string | null;
}

/** The body of `GET /ai/capabilities`, in table order. Pure: no I/O. */
export function capabilities(): { readonly kinds: readonly AiCapability[] } {
  return {
    kinds: KINDS.map((row) => ({
      id: row.id,
      category: row.category,
      paths: row.paths,
      scope: row.scope,
      implemented: row.implemented,
      stream: row.stream,
      async: row.async,
      backends: row.backends,
      blocker: row.blocker,
    })),
  };
}
