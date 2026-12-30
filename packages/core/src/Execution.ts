
import type {
  DecisionsRequest,
  DecisionsResult,
  ExtractionsRequest,
  ExtractionsResult,
  ImageGenerationJobResponse,
  ImageGenerationRequest,
  ImageGenerationResponse,
  RerankRequest,
  RerankResult,
  SpeechRequest,
  STTResponse,
  VideoGenerationRequest,
  VideoGenerationResponse,
} from "@agent-harness/openrouter";

import type { DecisionCallOptions } from "./decisions/LlmDecider";
import type { MediaAnswer, MediaBytes, TranscribeRequest } from "./MediaKinds";

import { AiCallErrorKind } from "./Errors";
import type { AiCallError } from "./Errors";
import { AiErrorCode } from "./ErrorCodes";
import { aiCallError } from "./generation/Result";
import type { AiTurn } from "./generation/Result";
import { AI_REASONING_EFFORTS, aiReasoningEffortToStandard } from "./generation/Settings";
import { adaptReasoningEffort } from "./reasoning/Choices";
import type {
  AiAudioGenerationSettings,
  AiImageGenerationSettings,
  AiReasoningEffort,
  AiResolvedEmbeddingSettings,
  AiResolvedTextSettings,
  AiVideoGenerationSettings,
} from "./generation/Settings";
import type { AiStreamEvent } from "./generation/Streaming";
import type { AiCaller } from "./Caller";
import { aiBytesSize, aiFileMedium } from "./Messages";
import type { AiContent, AiFile } from "./Messages";
import { AiFileMedium, mediaTypeFor } from "./Media";
import {
  AiOutputModality,
  accepts,
  maxItems,
  mediaLimitViolation,
  mediaLimits,
  produces,
  supportsStructuredOutput,
  supportsTools,
} from "./models/Capabilities";
import type { AiModelCapabilities } from "./models/Capabilities";
import type { AiProvider, AiResolvedModel } from "./models/Catalogue";
import { ChatPartType, StructuredOutputs } from "./converters/Converter";
import type { ChatRequest, ChatResult, ChatStreamChunk, ConversionReport, ConverterCapabilities, ModelRef } from "./converters/Converter";
import { Param, applyPolicy, unsupportedOf } from "./converters/Policy";


type Part = { readonly type?: string; readonly cache_control?: unknown; readonly [key: string]: unknown };

function* partsOf(request: ChatRequest): Generator<{ readonly role: string; readonly part: Part }> {
  for (const message of request.messages) {
    const content = "content" in message ? message.content : undefined;
    if (Array.isArray(content)) {
      for (const part of content) {
        yield { role: message.role, part: part as Part };
      }
    }
  }
}

function hasCacheControl(request: ChatRequest): boolean {
  for (const { part } of partsOf(request)) {
    if (part.cache_control !== undefined) {
      return true;
    }
  }
  return (request.tools ?? []).some((tool) => (tool as { cache_control?: unknown }).cache_control !== undefined);
}

type FileFact = { readonly medium: AiFileMedium; readonly mediaType: string | null; readonly bytes: number | null };

function mediaTypeOfName(name: string): string | null {
  try {
    return mediaTypeFor(name).mediaType;
  } catch {
    return null;
  }
}

function base64Bytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

function urlFact(medium: AiFileMedium, url: string): FileFact {
  if (!url.startsWith("data:")) {
    return { medium, mediaType: null, bytes: null };
  }
  const comma = url.indexOf(",");
  const head = url.slice(5, comma < 0 ? undefined : comma);
  return { medium, mediaType: mediaTypeOfName(head.split(";")[0] ?? ""), bytes: base64Bytes(comma < 0 ? "" : url.slice(comma + 1)) };
}

export function chatFileFacts(request: ChatRequest): readonly FileFact[] {
  const facts: FileFact[] = [];
  for (const { part } of partsOf(request)) {
    if (part.type === ChatPartType.Image) {
      facts.push(urlFact(AiFileMedium.Image, String((part["image_url"] as { url: string }).url)));
    } else if (part.type === ChatPartType.Video) {
      facts.push(urlFact(AiFileMedium.Video, String((part["video_url"] as { url: string }).url)));
    } else if (part.type === ChatPartType.Audio) {
      const audio = part["input_audio"] as { data: string; format: string };
      facts.push({ medium: AiFileMedium.Audio, mediaType: mediaTypeOfName(`audio/${audio.format}`), bytes: base64Bytes(audio.data) });
    } else if (part.type === ChatPartType.File) {
      const file = part["file"] as { file_data?: string };
      facts.push(file.file_data === undefined ? { medium: AiFileMedium.File, mediaType: null, bytes: null } : urlFact(AiFileMedium.File, file.file_data));
    }
  }
  return facts;
}

export function chatOpenToolCallIds(request: ChatRequest): readonly string[] {
  let open: string[] = [];
  for (const message of request.messages) {
    if (message.role === "tool") {
      const id = (message as { tool_call_id: string }).tool_call_id;
      open = open.filter((candidate) => candidate !== id);
    } else if (message.role === "assistant") {
      open = ((message as { tool_calls?: { id: string }[] }).tool_calls ?? []).map((call) => call.id);
    } else {
      open = [];
    }
  }
  return open;
}

function longestText(request: ChatRequest): number {
  let longest = 0;
  for (const message of request.messages) {
    if (message.role === "system") {
      continue;
    }
    const content = "content" in message ? message.content : undefined;
    if (typeof content === "string") {
      longest = Math.max(longest, content.length);
    } else if (Array.isArray(content)) {
      for (const part of content as Part[]) {
        if (part.type === ChatPartType.Text) {
          longest = Math.max(longest, String(part["text"] ?? "").length);
        }
      }
    }
  }
  return longest;
}


const ALWAYS_SUPPORTED: readonly string[] = [
  Param.MaxCompletionTokens,
  Param.MaxTokens,
  Param.Stop,
  Param.Seed,
  Param.ToolChoice,
  Param.ParallelToolCalls,
];

export function converterCapabilitiesOf(capabilities: AiModelCapabilities): ConverterCapabilities {
  const supported = new Set<string>([...capabilities.input.parameters, ...ALWAYS_SUPPORTED]);
  const reasoning = capabilities.input.reasoning;
  const reasons = reasoning.supportedEfforts.size > 0 || reasoning.supportsMaxTokens;
  if (reasons) {
    supported.add(Param.Reasoning);
  }
  if (supportsStructuredOutput(capabilities)) {
    supported.add(Param.ResponseFormat);
    supported.add(Param.StructuredOutputs);
  }
  return {
    supportedParameters: supported,
    detail: {
      structuredOutputs: supportsStructuredOutput(capabilities) ? StructuredOutputs.Native : StructuredOutputs.None,
      ...(reasons ? { reasoning: { budget: reasoning.supportsMaxTokens, canDisable: true, alwaysOn: false } } : {}),
      inputParts: new Set<ChatPartType>([ChatPartType.Text, ChatPartType.Image, ChatPartType.Audio, ChatPartType.Video, ChatPartType.File]),
    },
  };
}

export type ChatChecked = {
  readonly request: ChatRequest;
  readonly report: ConversionReport;
};

function unsupported(modelId: string, refused: readonly string[], code: string = AiErrorCode.UnsupportedSetting): AiCallError {
  return aiCallError({
    kind: AiCallErrorKind.Request,
    code,
    message: `model '${modelId}' does not support: ${refused.join(", ")}`,
    retryable: false,
  });
}

export function checkChat(
  capabilities: AiModelCapabilities,
  request: ChatRequest,
  options: { readonly stream?: boolean; readonly requireParameters?: boolean; readonly modelId?: string } = {},
): ChatChecked | AiCallError {
  const refused: string[] = [];
  const accepted = capabilities.input;
  const produced = capabilities.output;
  const effort = chatReasoningEffort(request);
  const adapted = effort === undefined ? undefined : adaptReasoningEffort(effort, accepted.reasoning);
  if (adapted !== undefined) {
    const { reasoning_effort: _legacy, ...rest } = request;
    request = { ...rest, reasoning: { ...request.reasoning, effort: aiReasoningEffortToStandard(adapted) } } as ChatRequest;
  }
  if (!produces(capabilities, AiOutputModality.Text)) {
    refused.push("output:text");
  }
  if (options.stream === true && !produced.streaming) {
    refused.push("stream");
  }
  if ((request.tools?.length ?? 0) > 0 && !supportsTools(capabilities)) {
    refused.push("tools");
  }
  if (!accepted.cachePoints && hasCacheControl(request)) {
    refused.push("cache_points");
  }
  const refusal = refusedEffort(chatReasoningEffort(request), accepted.reasoning.supportedEfforts);
  if (refusal !== null) {
    refused.push(refusal);
  }
  const budget = request.reasoning?.max_tokens;
  if (budget !== undefined && budget !== null && !accepted.reasoning.supportsMaxTokens) {
    refused.push("reasoning_budget_tokens");
  }
  const cap = request.max_completion_tokens;
  if (produced.maxTokens !== undefined && cap !== undefined && cap !== null && cap > produced.maxTokens) {
    refused.push(`max_output_tokens (above ${produced.maxTokens})`);
  }
  const chars = accepted.limits.text?.maxChars;
  if (chars !== undefined) {
    const longest = longestText(request);
    if (longest > chars) {
      refused.push(`text ${longest} characters (at most ${chars})`);
    }
  }
  refused.push(...refusedMedia(capabilities, chatFileFacts(request)));

  const converter = converterCapabilitiesOf(capabilities);
  const decided = applyPolicy(request, converter, { requireParameters: options.requireParameters === true });
  if (!decided.ok) {
    refused.push(decided.error.field, ...(options.requireParameters === true ? unsupportedOf(request, converter) : []));
  }
  if (refused.length > 0 || !decided.ok) {
    return unsupported(options.modelId ?? request.model ?? "", [...new Set(refused)]);
  }
  const dropped = new Set<string>(decided.value.report.dropped.map((entry) => entry.field));
  const kept = Object.fromEntries(Object.entries(request).filter(([field]) => !dropped.has(field))) as ChatRequest;
  return { request: kept, report: decided.value.report };
}

export function chatReasoningEffort(request: ChatRequest): AiReasoningEffort | undefined {
  const asked = request.reasoning?.effort ?? request.reasoning_effort ?? undefined;
  if (typeof asked !== "string") {
    return undefined;
  }
  const ours = asked === "none" ? "off" : asked;
  return AI_REASONING_EFFORTS.find((candidate) => candidate === ours);
}

function refusedEffort(effort: AiReasoningEffort | undefined, efforts: ReadonlySet<AiReasoningEffort>): string | null {
  if (effort === undefined || efforts.has(effort)) {
    return null;
  }
  if (effort === "off" && efforts.size === 0) {
    return null;
  }
  if (efforts.size === 0) {
    return "reasoning";
  }
  const allowed = AI_REASONING_EFFORTS.filter((candidate) => efforts.has(candidate)).join(", ");
  return `reasoning=${effort} (one of: ${allowed})`;
}

function refusedMedia(capabilities: AiModelCapabilities, files: readonly FileFact[]): string[] {
  const byMedium = new Map<AiFileMedium, FileFact[]>();
  for (const file of files) {
    byMedium.set(file.medium, [...(byMedium.get(file.medium) ?? []), file]);
  }
  const refused: string[] = [];
  for (const medium of [...byMedium.keys()].sort()) {
    if (!accepts(capabilities, medium)) {
      refused.push(`file:${medium}`);
      continue;
    }
    const limits = mediaLimits(capabilities, medium);
    const group = byMedium.get(medium) ?? [];
    const items = maxItems(limits);
    if (items !== undefined && group.length > items) {
      refused.push(`file:${medium} ${group.length} files (at most ${items})`);
    }
    const violations = new Set<string>();
    for (const file of group) {
      const violation = file.mediaType === null && file.bytes === null ? null : mediaLimitViolation(limits, { mediaType: file.mediaType ?? "", bytes: file.bytes });
      if (violation !== null) {
        violations.add(`file:${medium} ${violation}`);
      }
    }
    refused.push(...violations);
  }
  return refused;
}


export type EmbedRequest = {
  readonly settings: AiResolvedEmbeddingSettings;
  readonly inputs: readonly AiContent[];
};

export type MediaRequest = {
  readonly settings: AiImageGenerationSettings | AiAudioGenerationSettings | AiVideoGenerationSettings;
  readonly prompt: string;
};

export function unsupportedEmbedding(capabilities: AiModelCapabilities, request: EmbedRequest): AiCallError | null {
  const settings = request.settings;
  const accepted = capabilities.input;
  const produced = capabilities.output;
  const refused: string[] = [];
  if (!produces(capabilities, AiOutputModality.Embeddings)) {
    refused.push("output:embedding");
  }
  if (settings.dimensions !== undefined && !produced.dimensions.has(settings.dimensions)) {
    const sorted = [...produced.dimensions].sort((a, b) => a - b);
    refused.push(`dimensions=${settings.dimensions} (one of [${sorted.join(", ")}])`);
  }
  if (settings.normalize !== undefined && !produced.normalize) {
    refused.push("normalize");
  }
  if (settings.purpose !== undefined && !accepted.purposes) {
    refused.push("purpose");
  }
  if (request.inputs.length > accepted.inputsPerCall) {
    refused.push(`inputs=${request.inputs.length} (at most ${accepted.inputsPerCall})`);
  }
  const maxChars = accepted.limits.text?.maxChars;
  if (maxChars !== undefined) {
    let longest = 0;
    for (const part of request.inputs) {
      if (part.kind === "text") {
        longest = Math.max(longest, part.text.length);
      }
    }
    if (longest > maxChars) {
      refused.push(`text ${longest} characters (at most ${maxChars})`);
    }
  }
  const others = refused.length;
  const files = request.inputs.filter((part): part is AiFile => part.kind === "file");
  refused.push(
    ...refusedMedia(
      capabilities,
      files.map((file) => ({ medium: aiFileMedium(file), mediaType: file.mediaType, bytes: file.source.kind === "bytes" ? aiBytesSize(file.source) : null })),
    ),
  );
  if (refused.length === 0) {
    return null;
  }
  return unsupported(settings.modelId, refused, others === 0 ? "unsupported_media" : AiErrorCode.UnsupportedSetting);
}

function unsupportedKind(capabilities: AiModelCapabilities, modelId: string, modality: AiOutputModality, label: string): AiCallError | null {
  return produces(capabilities, modality) ? null : unsupported(modelId, [`output:${label}`], AiErrorCode.UnsupportedKind);
}

export function unsupportedDecision(capabilities: AiModelCapabilities, modelId: string): AiCallError | null {
  return unsupportedKind(capabilities, modelId, AiOutputModality.Decisions, "decisions");
}

export function unsupportedExtractions(capabilities: AiModelCapabilities, modelId: string): AiCallError | null {
  return unsupportedKind(capabilities, modelId, AiOutputModality.Decisions, "extractions");
}

export function unsupportedRerank(capabilities: AiModelCapabilities, modelId: string): AiCallError | null {
  return unsupportedKind(capabilities, modelId, AiOutputModality.Rerank, "rerank");
}

export function unsupportedMedia(capabilities: AiModelCapabilities, request: MediaRequest): AiCallError | null {
  const kind = request.settings.kind;
  return produces(capabilities, kind as AiOutputModality) ? null : unsupported(request.settings.modelId, [`output:${kind}`]);
}

export function unsupportedWireMedia(capabilities: AiModelCapabilities, modelId: string, kind: MediaWireKind): AiCallError | null {
  const served =
    kind === "transcription"
      ? capabilities.input.modalities.has(AiFileMedium.Audio) && produces(capabilities, AiOutputModality.Text)
      : produces(capabilities, kind === "image" ? AiOutputModality.Image : kind === "video" ? AiOutputModality.Video : AiOutputModality.Audio);
  return served ? null : unsupported(modelId, [`output:${kind}`], AiErrorCode.UnsupportedKind);
}


export type ChatRoute = {
  readonly model: ModelRef;
  readonly provider: AiProvider;
  readonly resolved: AiResolvedModel;
  readonly requireParameters: boolean;
  readonly onReport?: (report: ConversionReport) => void;
};

/** Normalized snapshot and wire usage describe the same request; never add them. */
export type ChatBindingResult = ChatResult & {
  readonly usageSnapshot?: import("./generation/UsageSnapshot").AiUsageSnapshot;
  readonly providerStopReason?: string;
};

export type ChatStreamPiece = {
  readonly usageSnapshot?: import("./generation/UsageSnapshot").AiUsageSnapshot;
  readonly chunk: ChatStreamChunk;
  readonly providerStop?: string;
  readonly cacheWrite1hTokens?: number;
};

export type ChatStreamItem = ChatStreamPiece | AiCallError;

export const BINDING_SHAPE_CHAT = "chat";

export interface IAiBinding {
  readonly shape: typeof BINDING_SHAPE_CHAT;

  generate?(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): Promise<ChatBindingResult | AiCallError>;

  stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem>;

  embed?(request: EmbedRequest, signal?: AbortSignal): Promise<AiTurn | AiCallError>;

  decide?(request: DecisionsRequest, route: ChatRoute, signal?: AbortSignal, options?: DecisionCallOptions): Promise<DecisionsResult | AiCallError>;

  rerank?(request: RerankRequest, route: ChatRoute, signal?: AbortSignal): Promise<RerankResult | AiCallError>;

  extract?(request: ExtractionsRequest, route: ChatRoute, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError>;


  image?(request: ImageGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationResponse | AiCallError>;
  imageJobCreate?(request: ImageGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationJobResponse | AiCallError>;
  imageJobGet?(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationJobResponse | AiCallError>;
  videoCreate?(request: VideoGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<VideoGenerationResponse | AiCallError>;
  videoGet?(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<VideoGenerationResponse | AiCallError>;
  videoContent?(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<MediaBytes | AiCallError>;
  speech?(request: SpeechRequest, route: ChatRoute, signal?: AbortSignal): Promise<MediaBytes | AiCallError>;
  transcribe?(request: TranscribeRequest, route: ChatRoute, signal?: AbortSignal): Promise<STTResponse | AiCallError>;
}

export type MediaWireKind = "image" | "video" | "speech" | "transcription";

export interface IAiMedia {
  imageWire(request: ImageGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationResponse> | AiCallError>;
  imageJobCreate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationJobResponse> | AiCallError>;
  imageJobGet(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationJobResponse> | AiCallError>;
  videoCreate(request: VideoGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<VideoGenerationResponse> | AiCallError>;
  videoGet(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<VideoGenerationResponse> | AiCallError>;
  videoContent(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<MediaBytes> | AiCallError>;
  speechWire(request: SpeechRequest, signal?: AbortSignal): Promise<MediaAnswer<MediaBytes> | AiCallError>;
  transcribeWire(request: TranscribeRequest, signal?: AbortSignal): Promise<MediaAnswer<STTResponse> | AiCallError>;
}

export interface IAiDecider {
  decide(request: DecisionsRequest, signal?: AbortSignal, options?: DecisionCallOptions): Promise<DecisionsResult | AiCallError>;
  rerank(request: RerankRequest, signal?: AbortSignal): Promise<RerankResult | AiCallError>;
  extract(request: ExtractionsRequest, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError>;
}

export type ChatCallOptions = {
  readonly caller?: AiCaller | null;
};

export interface IAiGenerator {
  capabilities(modelId: string): Promise<AiModelCapabilities | AiCallError>;

  textSettings(address: string, values?: Readonly<Record<string, unknown>>): Promise<AiResolvedTextSettings | AiCallError>;

  generate(request: ChatRequest, options?: ChatCallOptions): PromiseLike<AiTurn | AiCallError>;

  stream(request: ChatRequest, options?: ChatCallOptions): AsyncIterable<AiStreamEvent>;
}
