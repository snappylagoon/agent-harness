/**
 * `IAiGenerator` and `IAiBinding`, the two behaviours in this layer, and the checks a call passes before a binding sees it.
 *
 * `IAiGenerator` is what a caller holds: it takes a `ChatRequest` whose `model` is a `<provider>:<model>` address (or a card
 * id, with `models` and `provider` as OpenRouter's routing) and answers capabilities from the catalogue. `IAiBinding` is one
 * provider protocol's I/O, holding no capabilities of its own. The client is the only thing between them: it resolves the
 * offerings, applies the unsupported-parameter policy (`converters/Policy.ts`) over the model's capabilities, and tells the
 * binding the wire model. The chat shape is the boundary: the stored transcript becomes a `ChatRequest` (`toChatRequest`) and a
 * `ChatResult` becomes an `AiTurn` (`fromChatResult`), both in `converters/Chat.ts`.
 */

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

// ── what a request is checked for ───────────────────────────────────────────────────────────────────────────────────

type Part = { readonly type?: string; readonly cache_control?: unknown; readonly [key: string]: unknown };

/** The content parts of every message of a request (a plain string is no part). */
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

/** Whether any part, or any tool, carries a cache boundary. */
function hasCacheControl(request: ChatRequest): boolean {
  for (const { part } of partsOf(request)) {
    if (part.cache_control !== undefined) {
      return true;
    }
  }
  return (request.tools ?? []).some((tool) => (tool as { cache_control?: unknown }).cache_control !== undefined);
}

/** A file of a request as the limits see it: its medium, its media type when known, its size in bytes when inline. */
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

/** A `data:<type>;base64,<data>` url as its media type and decoded size; any other url has neither size nor (here) a type. */
function urlFact(medium: AiFileMedium, url: string): FileFact {
  if (!url.startsWith("data:")) {
    return { medium, mediaType: null, bytes: null };
  }
  const comma = url.indexOf(",");
  const head = url.slice(5, comma < 0 ? undefined : comma);
  return { medium, mediaType: mediaTypeOfName(head.split(";")[0] ?? ""), bytes: base64Bytes(comma < 0 ? "" : url.slice(comma + 1)) };
}

/** Every file part of a request, in order. */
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

/** The ids of the assistant message's tool calls still waiting for a result at the end of the request, in call order. */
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

/** The longest text of the conversation's messages (the system block is not counted), in characters. */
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

// ── the unsupported-parameter policy over a model's capabilities ───────────────────────────────────────────────────

/** The parameters a harness call may always set and no catalogue entry has to list: they are never dropped. */
const ALWAYS_SUPPORTED: readonly string[] = [
  Param.MaxCompletionTokens,
  Param.MaxTokens,
  Param.Stop,
  Param.Seed,
  Param.ToolChoice,
  Param.ParallelToolCalls,
];

/**
 * A model's capabilities as the converters' policy reads them: the parameters it lists (and the ones a call always sets), the
 * structured-output mode and whether it reasons. What the catalogue says is what the policy judges by, so a call is dropped or
 * refused the same way whichever provider serves it.
 */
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
      // the media check names the medium (`file:<medium>`); the policy never refuses a part
      inputParts: new Set<ChatPartType>([ChatPartType.Text, ChatPartType.Image, ChatPartType.Audio, ChatPartType.Video, ChatPartType.File]),
    },
  };
}

/** What a checked request is: the request with the dropped parameters removed, and what the policy dropped or emulated. */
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

/**
 * The checked request a binding is sent, or the `request` error when it asks for what the model cannot do.
 *
 * Two kinds of unsupported. A parameter the model does not list that is a plain hint (`temperature`, `top_p`, `seed`, a
 * `response_format` it cannot honour) is dropped and reported (`report.dropped`), and refused instead under
 * `options.requireParameters` (OpenRouter's `provider.require_parameters`); a forced tool call, an effort the model does not
 * honour and a strict schema it cannot enforce are refused either way (`alwaysRefused`). What changes the call too much to
 * drop is refused as before: tools the model cannot call, cache points, a stream the model does not give, an output cap
 * above its ceiling, a reasoning budget it has no use for, a file medium it does not read, a set modality limit (a file whose
 * media type is not among the limit's `formats`, an inline file above `maxBytes`, more files of the medium than `maxItems`)
 * and a text above the character limit. The error names every offending setting; a kind the model does not produce is
 * `output:<kind>`, a file medium it does not take is `file:<medium>`. An unset limit is unchecked, and so are `maxSeconds`
 * and `maxPages`, which the bytes do not tell.
 *
 * Whether a provider file belongs to this provider is the binding's check: capabilities describe the model, and the provider
 * key lives on the binding.
 */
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
  // Adapt before the native capability/policy gates; providers never receive a local level they do not declare.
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
    // the policy stops at its first refusal; under `require_parameters` every parameter it would have dropped is named
    refused.push(decided.error.field, ...(options.requireParameters === true ? unsupportedOf(request, converter) : []));
  }
  if (refused.length > 0 || !decided.ok) {
    return unsupported(options.modelId ?? request.model ?? "", [...new Set(refused)]);
  }
  const dropped = new Set<string>(decided.value.report.dropped.map((entry) => entry.field));
  const kept = Object.fromEntries(Object.entries(request).filter(([field]) => !dropped.has(field))) as ChatRequest;
  return { request: kept, report: decided.value.report };
}

/** The effort a request asks for, in the harness's words (`none` is `off`). */
export function chatReasoningEffort(request: ChatRequest): AiReasoningEffort | undefined {
  const asked = request.reasoning?.effort ?? request.reasoning_effort ?? undefined;
  if (typeof asked !== "string") {
    return undefined;
  }
  const ours = asked === "none" ? "off" : asked;
  return AI_REASONING_EFFORTS.find((candidate) => candidate === ours);
}

/**
 * An effort the model does not honour. Unset asks for the model's own default and always passes; `off` passes on a model
 * that does not reason at all, and is refused by one that cannot stop.
 */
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

/**
 * What of the files the model refuses: a medium it does not take, then, for a medium it takes, whatever exceeds a limit that is
 * set.
 */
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
      // a url the chat shape carries by reference has neither a known type nor a size: nothing to judge
      const violation = file.mediaType === null && file.bytes === null ? null : mediaLimitViolation(limits, { mediaType: file.mediaType ?? "", bytes: file.bytes });
      if (violation !== null) {
        violations.add(`file:${medium} ${violation}`);
      }
    }
    refused.push(...violations);
  }
  return refused;
}

// ── embeddings, images, audio and video: their own inputs ───────────────────────────────────────────────────────────

/** One embedding call: the settings (`modelId` is the provider's wire id once the client has routed it) and the batch, embedded in order. */
export type EmbedRequest = {
  readonly settings: AiResolvedEmbeddingSettings;
  /** Text and file parts only; one vector per part. */
  readonly inputs: readonly AiContent[];
};

/** One image, audio or video call: the settings and the prompt (the text to speak, for audio). */
export type MediaRequest = {
  readonly settings: AiImageGenerationSettings | AiAudioGenerationSettings | AiVideoGenerationSettings;
  readonly prompt: string;
};

/**
 * The `request` error the client returns when an embedding call asks for what the model cannot do, or `null` when it fits:
 * dimensions it does not offer, `normalize` or `purpose` it does not take, more inputs than one call takes, a text above the
 * character limit, a file medium it does not read. An embedding call refused only for a file medium is `unsupported_media`:
 * the caller can skip that input and embed the rest.
 */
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
  // An embedding call refused only for a file medium is `unsupported_media`: the caller can skip that input and embed the rest.
  return unsupported(settings.modelId, refused, others === 0 ? "unsupported_media" : AiErrorCode.UnsupportedSetting);
}

/** The `request` error for a decision, rerank or extractions call to a model that does not produce what the kind needs, or `null`. */
function unsupportedKind(capabilities: AiModelCapabilities, modelId: string, modality: AiOutputModality, label: string): AiCallError | null {
  return produces(capabilities, modality) ? null : unsupported(modelId, [`output:${label}`], AiErrorCode.UnsupportedKind);
}

/** A decision call (`/systemone`) needs a model that produces `decisions`. */
export function unsupportedDecision(capabilities: AiModelCapabilities, modelId: string): AiCallError | null {
  return unsupportedKind(capabilities, modelId, AiOutputModality.Decisions, "decisions");
}

/** An extractions call is served by the models that produce `decisions`: it has no modality of its own. */
export function unsupportedExtractions(capabilities: AiModelCapabilities, modelId: string): AiCallError | null {
  return unsupportedKind(capabilities, modelId, AiOutputModality.Decisions, "extractions");
}

/** A rerank call needs a model that produces `rerank`. */
export function unsupportedRerank(capabilities: AiModelCapabilities, modelId: string): AiCallError | null {
  return unsupportedKind(capabilities, modelId, AiOutputModality.Rerank, "rerank");
}

/** The `request` error for an image, audio or video call to a model that does not produce the kind, or `null`. */
export function unsupportedMedia(capabilities: AiModelCapabilities, request: MediaRequest): AiCallError | null {
  const kind = request.settings.kind;
  return produces(capabilities, kind as AiOutputModality) ? null : unsupported(request.settings.modelId, [`output:${kind}`]);
}

/**
 * The `request` error for an image, video, speech or transcription call to a model that does not serve the kind, or `null`.
 * Transcription reads audio in and writes text; the others produce their modality.
 */
export function unsupportedWireMedia(capabilities: AiModelCapabilities, modelId: string, kind: MediaWireKind): AiCallError | null {
  const served =
    kind === "transcription"
      ? capabilities.input.modalities.has(AiFileMedium.Audio) && produces(capabilities, AiOutputModality.Text)
      : produces(capabilities, kind === "image" ? AiOutputModality.Image : kind === "video" ? AiOutputModality.Video : AiOutputModality.Audio);
  return served ? null : unsupported(modelId, [`output:${kind}`], AiErrorCode.UnsupportedKind);
}

// ── the binding ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The model one call goes to, as a binding is told of it: the converter's `ModelRef` (the provider's own wire id, never the
 * harness-level address), the provider with its connection, and the resolved link (for the few things a transport reads from
 * the catalogue). `requireParameters` is the request's `provider.require_parameters`; `onReport` receives what the
 * converter dropped, emulated or adjusted, for the run record.
 */
export type ChatRoute = {
  readonly model: ModelRef;
  readonly provider: AiProvider;
  readonly resolved: AiResolvedModel;
  readonly requireParameters: boolean;
  readonly onReport?: (report: ConversionReport) => void;
};

/**
 * One piece of a streamed chat answer: the converter's chunk, with what only the raw frame knows. `providerStop` is the
 * provider's own stop reason of that frame (it tells a full window from a full output cap), `cacheWrite1hTokens` the 1-hour
 * cache writes the chat usage has no slot for.
 */
export type ChatStreamPiece = {
  readonly chunk: ChatStreamChunk;
  readonly providerStop?: string;
  readonly cacheWrite1hTokens?: number;
};

/** What a binding's stream yields: a piece, or the error that ends the stream (a retryable one is retried by the binding first). */
export type ChatStreamItem = ChatStreamPiece | AiCallError;

/** The value of `IAiBinding.shape`. */
export const BINDING_SHAPE_CHAT = "chat";

/**
 * One provider protocol's I/O, behind the chat shape: transport, signing and retry around that provider's `ProviderConverter`.
 * Nothing else: it holds no capability table, sees no stored message and builds no `AiTurn` for chat; the client maps both ways
 * (`ChatCall.ts`).
 *
 * Built once per provider from its `connection` and `credentialRef`: endpoint, region, timeouts, retry budget. It receives a
 * `ChatRequest` the client has already checked, and a `route` naming the provider's wire model.
 *
 * Canceling is one rule: when `signal` is aborted, or the generator of `stream` is closed, the provider stops: abort the
 * request, close the stream, in a `finally`. `signal` is optional so a binding written without it still works, though
 * a canceled call then waits out `CANCEL_GRACE_MS` for it. A binding never blocks on a whole generation that cannot be
 * stopped; it streams on the wire.
 */
export interface IAiBinding {
  /** The brand of the chat shape. */
  readonly shape: typeof BINDING_SHAPE_CHAT;

  /**
   * One non-streamed call, for a binding whose protocol answers in one piece and can be stopped. Transport and throttle
   * failures are retried here; what comes back is the result or the error that exhausted the attempts. Left out by a binding
   * that always streams on the wire (Bedrock): the client then folds `stream`.
   */
  generate?(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): Promise<ChatResult | AiCallError>;

  /** The same call, in pieces. The stream ends with its last chunk, or with the error; the client assembles the terminal value. */
  stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem>;

  /**
   * Embeddings are not a chat call: they take an `EmbedRequest` and answer a turn whose message holds one `embedding` part per
   * input. Absent: the provider serves no embeddings.
   */
  embed?(request: EmbedRequest, signal?: AbortSignal): Promise<AiTurn | AiCallError>;

  /** Typed answers to questions about a state (`/systemone`), in the OpenRouter shape. Absent: the provider serves none. */
  decide?(request: DecisionsRequest, route: ChatRoute, signal?: AbortSignal, options?: DecisionCallOptions): Promise<DecisionsResult | AiCallError>;

  /** One relevance score per document for a query, in the OpenRouter shape. Absent: the provider serves none. */
  rerank?(request: RerankRequest, route: ChatRoute, signal?: AbortSignal): Promise<RerankResult | AiCallError>;

  /** Typed values extracted from a text, in the OpenRouter shape. Absent: the provider serves none. */
  extract?(request: ExtractionsRequest, route: ChatRoute, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError>;

  // The image, video, speech and transcription kinds: the OpenRouter wire objects, passed through (`MediaKinds.ts`). Each is
  // absent when the provider serves no such call. `request.model` is the provider's wire id. Images are not streamed: a
  // `stream` request for an image is answered 400 by the API; only the whole answer and the job pattern are served.

  /** Images from a prompt, answered whole. */
  image?(request: ImageGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationResponse | AiCallError>;
  /** Starts an image job; the provider's own job object comes back as is. */
  imageJobCreate?(request: ImageGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationJobResponse | AiCallError>;
  /** The state of an image job the provider owns. */
  imageJobGet?(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationJobResponse | AiCallError>;
  /** Starts a video job; the provider's own job object comes back as is. */
  videoCreate?(request: VideoGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<VideoGenerationResponse | AiCallError>;
  /** The state of a video job the provider owns. */
  videoGet?(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<VideoGenerationResponse | AiCallError>;
  /** The file of a finished video job, read whole. */
  videoContent?(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<MediaBytes | AiCallError>;
  /** Spoken audio of a text, read whole, with the provider's content type. */
  speech?(request: SpeechRequest, route: ChatRoute, signal?: AbortSignal): Promise<MediaBytes | AiCallError>;
  /** The text of an audio file; the request is JSON or a multipart upload. */
  transcribe?(request: TranscribeRequest, route: ChatRoute, signal?: AbortSignal): Promise<STTResponse | AiCallError>;
}

/** The kinds of the wire-shaped media calls. */
export type MediaWireKind = "image" | "video" | "speech" | "transcription";

/**
 * What a caller holds to run the image, video, speech and transcription kinds in the OpenRouter shape. `AiClient` implements
 * it. `request.model` is an address or a card id; a job's `get` and `content` take the address that created it
 * (`<provider>:<model>`), so the poll goes to the same provider. Every answer names the provider it came from.
 */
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

/**
 * What a caller holds to run the decision, rerank and extractions kinds. `AiClient` implements it beside `IAiGenerator`; it is
 * a separate interface so a fake generator that serves chat only still compiles. `request.model` is an address or a card id.
 */
export interface IAiDecider {
  decide(request: DecisionsRequest, signal?: AbortSignal, options?: DecisionCallOptions): Promise<DecisionsResult | AiCallError>;
  rerank(request: RerankRequest, signal?: AbortSignal): Promise<RerankResult | AiCallError>;
  extract(request: ExtractionsRequest, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError>;
}

/** What a caller says of a call beside its request. */
export type ChatCallOptions = {
  /** Whom the call is for: put on the answer, and what the call used is attributed to it (never sent to the provider). */
  readonly caller?: AiCaller | null;
};

/**
 * What callers hold: chat calls for any model the catalogue can resolve.
 *
 * `AiClient` is the implementation. `request.model` is a `<provider>:<model>` address or a card id here; only the client turns
 * it into a provider's wire id.
 */
export interface IAiGenerator {
  /**
   * What the model at this address accepts and produces, as this provider serves it; or the `request` error that says
   * the address resolves to nothing.
   */
  capabilities(modelId: string): Promise<AiModelCapabilities | AiCallError>;

  /**
   * Text settings for the model at `address`, with the knobs the caller leaves out filled from the catalogue's defaults;
   * or the `request` error that refuses them. What `text()` builds before a call, so a caller holding only an
   * `IAiGenerator` (the loop) builds the same.
   */
  textSettings(address: string, values?: Readonly<Record<string, unknown>>): Promise<AiResolvedTextSettings | AiCallError>;

  /**
   * One chat call. An awaitable, not necessarily a promise: `AiClient` returns an `AiCall`, which also takes hooks and can be
   * canceled. Transport and throttle failures are retried here, invisibly; what comes back is the turn or the error that
   * exhausted the attempts.
   */
  generate(request: ChatRequest, options?: ChatCallOptions): PromiseLike<AiTurn | AiCallError>;

  /**
   * The same call, delivered in pieces; the last event is the terminal value `generate` would have returned. A partially
   * assembled message is discarded.
   */
  stream(request: ChatRequest, options?: ChatCallOptions): AsyncIterable<AiStreamEvent>;
}
