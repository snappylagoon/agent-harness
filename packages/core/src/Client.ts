/**
 * `AiClient`: the one object callers hold to call any model, of any kind, by its address.
 *
 * Text, embeddings, images, audio and video all go through it. It resolves a `<provider>:<model>` address (or a card id, with
 * `models` and `provider` as OpenRouter's routing) through the catalogue, fills the knobs the call left unset from the model's
 * defaults, applies the unsupported-parameter policy over the model's capabilities (`checkChat`: a hint the model does not list
 * is dropped and reported, refused under `provider.require_parameters`), rewrites `model` to the provider's wire id, and
 * forwards to that provider's binding. It is the only place an address becomes a wire id.
 *
 * Two ways to call it, both returning an `AiCall` (see `generation/Call.ts`):
 *
 * - `generate(request)` and `stream(request)`: a `ChatRequest` (`toChatRequest` builds one from the stored transcript), for a
 *   caller that grows a conversation across many calls, as the loop does. `AiClient` implements `IAiGenerator`: an `AiCall` is
 *   both the awaitable `generate` promises and the async iterable `stream` promises, so the loop's fakes need nothing new.
 * - `text`, `embed`, `image`, `audio`, `video`: one call of one kind, the settings and the request built for you. All but
 *   `embed` take `stream: true`. An embedding call has its own input (`EmbedRequest`), so does a media call (`MediaRequest`):
 *   neither is a chat request.
 *
 * Await a call for `AiTurn | AiCallError`, iterate it for the deltas and then that value, attach hooks to observe it, and
 * cancel it to stop the provider's stream. No call throws for a provider failure or a bad argument. A kind no bound model
 * produces yet is refused as `output:<kind>`.
 *
 * Python takes the knobs of a call as `**settings`; here they are the same-named options beside `stream`, `system`,
 * `tools` and `caller`, and a key that is no knob is refused as `invalid_request` exactly as an unknown keyword was.
 */

import { z } from "zod";

import type { AiCaller } from "./Caller";
import { systemClock } from "./Clock";
import type { IClock } from "./Clock";
import { AiCallErrorKind } from "./Errors";
import type { AiCallError } from "./Errors";
import { chatEvents, chatRoute, chatTurn, embedTurn } from "./ChatCall";
import type { DroppedField } from "./ChatCall";
import type { DecisionsRequest, DecisionsResult, ExtractionsRequest, ExtractionsResult, RerankRequest, RerankResult } from "@agent-harness/openrouter";
import { decideOver, extractOver, rerankOver } from "./DecisionCall";
import type {
  ImageGenerationJobResponse,
  ImageGenerationRequest,
  ImageGenerationResponse,
  SpeechRequest,
  STTResponse,
  VideoGenerationRequest,
  VideoGenerationResponse,
} from "@agent-harness/openrouter";
import {
  imageJobCreateOver,
  imageJobGetOver,
  imageOver,
  speechOver,
  transcribeOver,
  videoContentOver,
  videoCreateOver,
  videoGetOver,
} from "./MediaCall";
import type { MediaAnswer, MediaBytes, TranscribeRequest } from "./MediaKinds";
import { decisionEligibility, DecisionEligibilityKind } from "./decisions/Eligibility";
import { llmDecisionBackend } from "./decisions/LlmDecider";
import type { DecisionCallOptions } from "./decisions/LlmDecider";
import type { KindOffering } from "./DecisionCall";
import {
  chatOpenToolCallIds,
  checkChat,
  unsupportedDecision,
  unsupportedEmbedding,
  unsupportedExtractions,
  unsupportedMedia,
  unsupportedRerank,
  unsupportedWireMedia,
} from "./Execution";
import type { ChatCallOptions, ChatRoute, EmbedRequest, IAiBinding, IAiDecider, IAiGenerator, IAiMedia, MediaRequest, MediaWireKind } from "./Execution";
import { toChatRequest } from "./converters/Chat";
import type { ChatRequest } from "./converters/Converter";
import { AiCall } from "./generation/Call";
import type { AiCallStarted } from "./generation/Call";
import { aiConversationIssue } from "./generation/Transcript";
import { AiTurnSchema, aiCallError, isAiCallError, isAiTurn } from "./generation/Result";
import { selectionKnobs } from "./generation/Selection";
import type { AiEmbeddingSelection, AiTextSelection } from "./generation/Selection";
import {
  AiAudioGenerationSettingsSchema,
  AiImageGenerationSettingsSchema,
  AiResolvedEmbeddingSettingsSchema,
  AiResolvedTextSettingsSchema,
  AiTextGenerationSettingsObject,
  AiEmbeddingGenerationSettingsObject,
  AiVideoGenerationSettingsSchema,
  aiReasoningEffortToStandard,
} from "./generation/Settings";
import type { AiResolvedEmbeddingSettings, AiResolvedTextSettings, AiRoute } from "./generation/Settings";
import type { AiStreamEvent } from "./generation/Streaming";
import type { IdFactory } from "./Ids";
import { newId } from "./Ids";
import { AiFileSchema, AiRole, AiTextSchema, aiMessageFromText, aiMessageWithCaller, aiMessageWithId, aiMessageWithOrigin } from "./Messages";
import type { AiContent, AiFile, AiMessage } from "./Messages";
import { resolveAddress, resolveRoutes, resolvedAddress, wireId } from "./models/Catalogue";
import type { AiProvider, AiResolvedModel, IAiCatalogue } from "./models/Catalogue";
import type { AiModelCapabilities } from "./models/Capabilities";
import type { AiReasoningAdapter } from "./reasoning/Adapter";
import { adapterFor } from "./reasoning/Registry";
import { chatWithoutReasoning, replayableRequest } from "./reasoning/Replay";
import type { AiTool } from "./ToolDefinition";
import { AiErrorCode } from "./ErrorCodes";

/** Builds a provider's binding: the client builds each once and keeps it. */
export type BindingFor = (provider: AiProvider) => IAiBinding;

/** A prompt, one user message, or a conversation. */
export type AiInput = string | AiMessage | readonly AiMessage[];

type Values = Record<string, unknown>;

/** The options of `text()` beside its knobs. */
export type TextCallOptions = {
  readonly stream?: boolean;
  readonly system?: string | null;
  readonly tools?: readonly AiTool[];
  /** Whom it is for: put on the messages that have none, and what the call used is attributed to it. */
  readonly caller?: AiCaller | null;
  /** Further cards, tried in order after every offering of the first when it fails after its retries (OpenRouter's `models`). */
  readonly models?: AiRoute["models"];
  /** Which offerings may answer, in what order (OpenRouter's `provider`): `only`, `order`, `ignore`, `allow_fallbacks`, `require_parameters`. */
  readonly provider?: AiRoute["provider"];
} & z.input<typeof AiTextGenerationSettingsObject>;

/** One embedding input: a text, or a file with its bytes (an image, for a model whose capabilities list the medium). */
export type EmbedInput = string | AiFile;

/** The knobs of `embed()`: `dimensions`, `normalize`, `purpose`. */
export type EmbedCallOptions = z.input<typeof AiEmbeddingGenerationSettingsObject>;

type MediaOptions<S extends z.ZodType> = Omit<z.input<S>, "modelId" | "kind">;

export type ImageCallOptions = { readonly stream?: boolean } & MediaOptions<typeof AiImageGenerationSettingsSchema>;
export type AudioCallOptions = { readonly stream?: boolean } & MediaOptions<typeof AiAudioGenerationSettingsSchema>;
export type VideoCallOptions = { readonly stream?: boolean } & MediaOptions<typeof AiVideoGenerationSettingsSchema>;

/** What one call asks for: a chat request, an embedding batch, or an image, audio or video prompt. */
type Work =
  | { readonly kind: "text"; readonly request: ChatRequest }
  | { readonly kind: "embedding"; readonly request: EmbedRequest }
  | { readonly kind: "media"; readonly request: MediaRequest };

/** What a call is built from: the work, and whom it is for. */
type Built = { readonly work: Work; readonly caller: AiCaller | null };

/** One offering a call may go to: its binding, the work with the wire id, and the route the binding is told of. */
type Prepared = {
  readonly binding: IAiBinding;
  readonly work: Work;
  readonly resolved: AiResolvedModel;
  readonly route: ChatRoute;
  /** What the policy dropped from the request before the binding saw it. */
  readonly dropped: readonly DroppedField[];
};

/**
 * Calls any model by address. `bindingFor` builds a provider's binding; the client builds each once and keeps it (until its
 * `bindingVersion` changes), so a provider's connection and retry state are shared across calls.
 */
export class AiClient implements IAiGenerator, IAiDecider, IAiMedia {
  private readonly clock: IClock;
  private readonly ids: IdFactory;
  private readonly bindings = new Map<string, { readonly binding: IAiBinding; readonly version: unknown }>();
  private readonly bindingVersion: ((provider: AiProvider) => unknown) | null;

  /**
   * `options.bindingVersion` names what a provider's binding was built from (the registered entry, say): a binding is reused
   * only while the version is the same value, so a replaced provider is rebuilt at its next call. Left out: kept for good.
   */
  constructor(
    private readonly catalogueSource: IAiCatalogue,
    private readonly bindingFor: BindingFor,
    options: { readonly clock?: IClock; readonly ids?: IdFactory; readonly bindingVersion?: (provider: AiProvider) => unknown } = {},
  ) {
    this.bindingVersion = options.bindingVersion ?? null;
    this.clock = options.clock ?? systemClock;
    this.ids = options.ids ?? newId;
  }

  get catalogue(): IAiCatalogue {
    return this.catalogueSource;
  }

  // ── what an address means ──────────────────────────────────────────────────

  /**
   * What `address` means now: a link for `<provider>:<model>`, the first offering of a card (`vendor/slug`) otherwise. A
   * catalogue that cannot answer is a `transport` error.
   */
  async resolve(address: string): Promise<AiResolvedModel | AiCallError> {
    try {
      if (!address.includes(":")) {
        const routes = await resolveRoutes(this.catalogueSource, { model: address });
        return isAiCallError(routes) ? routes : (routes[0] as AiResolvedModel);
      }
      return await resolveAddress(this.catalogueSource, address);
    } catch (error) {
      // A registry or a discovering provider that is down.
      const name = error instanceof Error ? error.name : "Error";
      const message = error instanceof Error ? error.message : String(error);
      return aiCallError({
        kind: AiCallErrorKind.Transport,
        code: AiErrorCode.CatalogueUnavailable,
        message: `could not resolve ${quote(address)}: ${name}: ${message}`,
        retryable: true,
      });
    }
  }

  async capabilities(modelId: string): Promise<AiModelCapabilities | AiCallError> {
    const resolved = await this.resolve(modelId);
    return isAiCallError(resolved) ? resolved : resolved.capabilities;
  }

  /**
   * Text settings for `address`, with `maxOutputTokens` taken from the model's defaults, or its output ceiling, when the
   * caller does not give one.
   */
  async textSettings(address: string, values: Readonly<Values> = {}): Promise<AiResolvedTextSettings | AiCallError> {
    const resolved = await this.resolve(address);
    if (isAiCallError(resolved)) {
      return resolved;
    }
    const given: Values = { ...values };
    if (given.maxOutputTokens === undefined || given.maxOutputTokens === null) {
      const ceiling = resolved.defaults.maxOutputTokens || resolved.capabilities.output.maxTokens;
      if (ceiling === undefined) {
        return refused(`${address} declares no output ceiling; give max_output_tokens`);
      }
      given.maxOutputTokens = ceiling;
    }
    return build("AiResolvedTextSettings", AiResolvedTextSettingsSchema, { modelId: address, ...given });
  }

  /** Embedding settings for `address`, which must resolve: the same refusal a call would give, before it is made. */
  async embeddingSettings(
    address: string,
    values: Readonly<Values> = {},
  ): Promise<AiResolvedEmbeddingSettings | AiCallError> {
    const resolved = await this.resolve(address);
    if (isAiCallError(resolved)) {
      return resolved;
    }
    return build("AiResolvedEmbeddingSettings", AiResolvedEmbeddingSettingsSchema, { modelId: address, ...values });
  }

  /**
   * The settings a call runs with, from a selection: the model it names (or `options.model`, the caller's own, when the
   * selection names none), resolved, with the settings it sets and every other knob taken from the model's defaults.
   *
   * This is where settings meet a model. What only a whole call can answer, such as whether a model takes the tools or
   * the files the request carries, is still checked when the call is prepared.
   */
  async bind(
    selection: AiTextSelection | AiEmbeddingSelection,
    options: { readonly model?: string | null } = {},
  ): Promise<AiResolvedTextSettings | AiResolvedEmbeddingSettings | AiCallError> {
    const address = selection.model || options.model;
    if (!address) {
      return refused("no model is selected: name one in the settings or give a default", "no_model");
    }
    const values = selectionKnobs(selection);
    let built: AiResolvedTextSettings | AiResolvedEmbeddingSettings | AiCallError;
    if (selection.kind === "text") {
      built = await this.textSettings(address, values);
    } else if (selection.kind === "embedding") {
      built = await this.embeddingSettings(address, values);
    } else {
      return refused("cannot bind that selection: no such kind of selection is known");
    }
    if (isAiCallError(built)) {
      return built;
    }
    const resolved = await this.resolve(address);
    return isAiCallError(resolved) ? built : filled(built, resolved);
  }

  // ── one call of one kind ───────────────────────────────────────────────────
  //
  // Each returns an `AiCall`: `await` it for the `AiTurn | AiCallError`, `for await` over it for the deltas and then that
  // value, or attach hooks first. `stream: true` streams on the wire; `embed` takes no `stream`, since a vector arrives
  // whole. Image, audio and video yield only their terminal value until a provider reports progress worth surfacing.

  /**
   * Text from a prompt, one user message or a conversation. `caller` is whom it is for: it is put on the messages that
   * have none, and what the call used is attributed to it (never sent to the provider). The rest of `options` is any
   * text knob: `maxOutputTokens`, `temperature`, `reasoning`, `stopSequences`, and so on.
   */
  text(address: string, input: AiInput, options: TextCallOptions = {}): AiCall {
    const { stream, system, tools, caller, models, provider, ...knobs } = options;
    const route = models === undefined && provider === undefined ? undefined : { ...(models === undefined ? {} : { models: [...models] }), ...(provider === undefined ? {} : { provider }) };
    const settings = route === undefined ? knobs : { ...knobs, route };
    return this.call(
      () => this.textWork(address, input, { system: system ?? null, tools: tools ?? [], settings, caller: caller ?? null }),
      stream ?? false,
    );
  }

  /**
   * One vector per input, in order, as `embedding` parts of the answer; a lone string or file is one input, not one per
   * character. An input is a text or a file with bytes; a file whose medium the model does not take is refused as
   * `unsupported_media`. `settings`: `dimensions`, `normalize`, `purpose`. Not streamed: a vector arrives whole.
   */
  embed(address: string, inputs: EmbedInput | readonly EmbedInput[], settings: EmbedCallOptions = {}): AiCall {
    return this.call(this.embedWork(address, inputs, settings), false);
  }

  /**
   * Typed answers to the questions of `request`, from the first offering of `request.model` that answers. A box question is
   * refused; a model that does not produce `decisions` is refused as `unsupported_kind`; an offering that fails with a
   * retryable error falls to the next. Never throws.
   */
  async decide(request: DecisionsRequest, signal?: AbortSignal, options?: DecisionCallOptions): Promise<DecisionsResult | AiCallError> {
    return this.kindCall(request, "decisions", (offerings) => decideOver(offerings, request, signal, options));
  }

  /** Relevance scores of `request.documents` for `request.query`, from the first offering that answers. */
  async rerank(request: RerankRequest, signal?: AbortSignal): Promise<RerankResult | AiCallError> {
    return this.kindCall(request, "rerank", (offerings) => rerankOver(offerings, request, signal));
  }

  /** Typed values of `request.fields` read from `request.state`, from the first offering that answers. */
  async extract(request: ExtractionsRequest, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError> {
    return this.kindCall(request, "extractions", (offerings) => extractOver(offerings, request, signal));
  }

  // ── image, video, speech and transcription in the OpenRouter shape ─────────
  // Passed through to the provider (`MediaCall.ts`); the answer names the provider, so a job can be pinned to it. The
  // `image`, `audio` and `video` entry points below are the settings-shaped ones and stay as they are.

  /** Images of `request.prompt`, answered whole, from the first offering of `request.model` that answers. */
  async imageWire(request: ImageGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationResponse> | AiCallError> {
    return this.kindCall(request, "image", (offerings) => imageOver(offerings, request, signal));
  }

  /** Starts an image job; the provider's job object, with the provider it belongs to. */
  async imageJobCreate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationJobResponse> | AiCallError> {
    return this.kindCall(request, "image", (offerings) => imageJobCreateOver(offerings, request, signal));
  }

  /** The state of an image job, asked of the provider of `address` (`<provider>:<model>`, as the job was created with). */
  async imageJobGet(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationJobResponse> | AiCallError> {
    return this.jobCall(address, "image", (offerings) => imageJobGetOver(offerings, jobId, signal));
  }

  /** Starts a video job; the provider's job object, with the provider it belongs to. */
  async videoCreate(request: VideoGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<VideoGenerationResponse> | AiCallError> {
    return this.kindCall(request, "video", (offerings) => videoCreateOver(offerings, request, signal));
  }

  /** The state of a video job, asked of the provider of `address`. */
  async videoGet(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<VideoGenerationResponse> | AiCallError> {
    return this.jobCall(address, "video", (offerings) => videoGetOver(offerings, jobId, signal));
  }

  /** The file of a finished video job, from the provider of `address`. */
  async videoContent(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<MediaBytes> | AiCallError> {
    return this.jobCall(address, "video", (offerings) => videoContentOver(offerings, jobId, signal));
  }

  /** Spoken audio of `request.input`, with its content type. */
  async speechWire(request: SpeechRequest, signal?: AbortSignal): Promise<MediaAnswer<MediaBytes> | AiCallError> {
    return this.kindCall(request, "speech", (offerings) => speechOver(offerings, request, signal));
  }

  /** The text of an audio file, sent as JSON or as a multipart upload. */
  async transcribeWire(request: TranscribeRequest, signal?: AbortSignal): Promise<MediaAnswer<STTResponse> | AiCallError> {
    return this.kindCall(request, "transcription", (offerings) => transcribeOver(offerings, request, signal));
  }

  /** Images from a prompt, as `file` parts. Options: `count`, `size` or `aspectRatio`, `quality`, `outputMediaType`, `seed`, `negativePrompt`. */
  image(address: string, prompt: string, options: ImageCallOptions = {}): AiCall {
    const { stream, ...settings } = options;
    return this.call(this.mediaWork(address, "AiImageGenerationSettings", AiImageGenerationSettingsSchema, prompt, settings), stream ?? false);
  }

  /** Speech from text, as a `file` part. Options: `voice` (required), `outputMediaType`, `speed`. */
  audio(address: string, text: string, options: AudioCallOptions): AiCall {
    const { stream, ...settings } = options;
    return this.call(this.mediaWork(address, "AiAudioGenerationSettings", AiAudioGenerationSettingsSchema, text, settings), stream ?? false);
  }

  /** Video from a prompt, as `file` parts. Options: `durationSeconds` (required), `aspectRatio`, `resolution`, `count`, `seed`, `negativePrompt`, `outputUri`. */
  video(address: string, prompt: string, options: VideoCallOptions): AiCall {
    const { stream, ...settings } = options;
    return this.call(this.mediaWork(address, "AiVideoGenerationSettings", AiVideoGenerationSettingsSchema, prompt, settings), stream ?? false);
  }

  // ── the whole request ──────────────────────────────────────────────────────

  /**
   * One chat call. Await it for the value; with `stream: true` the provider streams and the deltas reach `onDelta` and
   * iteration. `request.model` is an address or a card; `request.models` and `request.provider` route it (the catalogue honours
   * `only`, `order`, `ignore` and `allow_fallbacks`; `require_parameters` turns every dropped parameter into a refusal).
   * `options.caller` is whom the call is for: the usage is attributed to it and the answer carries it.
   */
  generate(request: ChatRequest, options: ChatCallOptions & { readonly stream?: boolean } = {}): AiCall {
    return this.call(async () => ({ work: { kind: "text", request }, caller: options.caller ?? null }), options.stream ?? false);
  }

  /** `generate(request, { stream: true })`: iterate it for the deltas, then the value, last. */
  stream(request: ChatRequest, options: ChatCallOptions = {}): AiCall {
    return this.generate(request, { ...options, stream: true });
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private call(built: () => Promise<Built | AiCallError>, stream: boolean): AiCall {
    const run = async function* (
      this: AiClient,
      started: (notice: AiCallStarted) => Promise<void>,
      signal: AbortSignal,
    ): AsyncGenerator<AiStreamEvent> {
      const made = await built();
      if (isAiCallError(made)) {
        yield made;
        return;
      }
      const candidates = await this.prepare(made.work, stream);
      if (isAiCallError(candidates)) {
        // Refused before any request: `error` fires without `started`.
        yield candidates;
        return;
      }
      // Drawn before the request, so `started` can name the answer to come.
      const messageId = this.ids();
      const caller = made.caller;
      for (const [at, prepared] of candidates.entries()) {
        const { binding, work, resolved, route, dropped } = prepared;
        // a failed offering falls to the next only when its retries are spent and nothing was delivered
        const more = at < candidates.length - 1;
        const family = reasoningFamily(resolved);
        await started({
          address: resolvedAddress(resolved),
          providerId: resolved.provider.id,
          wireId: wireId(resolved),
          kind: work.kind === "media" ? work.request.settings.kind : work.kind,
          stream,
          request: work.kind === "text" ? work.request : null,
          at: this.clock.now(),
          messageId,
          caller,
        });
        if (work.kind !== "text") {
          // A vector arrives whole; a media kind is not bound yet. Either yields its terminal value alone.
          const answer =
            work.kind === "embedding"
              ? await embedTurn(binding, work.request, route, signal)
              : refused(`a ${work.request.settings.kind} call is not bound yet`, AiErrorCode.UnsupportedKind);
          if (more && isAiCallError(answer) && answer.retryable) {
            continue;
          }
          yield named(answer, messageId, caller, family);
          return;
        }
        if (!stream) {
          const answer = await chatTurn(binding, work.request, route, { signal, dropped });
          if (more && isAiCallError(answer) && answer.retryable) {
            continue;
          }
          yield named(answer, messageId, caller, family);
          return;
        }
        let delivered = false;
        let failure: AiCallError | null = null;
        // Leaving the loop closes the provider's stream too.
        for await (const event of chatEvents(binding, work.request, route, { signal, dropped })) {
          if (more && !delivered && isAiCallError(event) && event.retryable) {
            failure = event;
            break;
          }
          delivered = true;
          yield named(event, messageId, caller, family);
        }
        if (failure === null) {
          return;
        }
      }
    };
    return new AiCall((started, signal) => run.call(this, started, signal));
  }

  private async textWork(
    address: string,
    input: AiInput,
    options: {
      readonly system: string | null;
      readonly tools: readonly AiTool[];
      readonly settings: Values;
      readonly caller: AiCaller | null;
    },
  ): Promise<Built | AiCallError> {
    const settings = await this.textSettings(address, options.settings);
    if (isAiCallError(settings)) {
      return settings;
    }
    let messages: readonly AiMessage[];
    let prompt: AiMessage | null;
    try {
      // A bad argument is the caller's, refused like any other: never a binding's bug.
      if (typeof input === "string") {
        messages = [aiMessageFromText(AiRole.USER, input)];
      } else if (Array.isArray(input)) {
        messages = [...(input as readonly AiMessage[])];
      } else {
        messages = [input as AiMessage];
      }
      // A message given without an id gets one; anything else is left for the rules to refuse.
      messages = messages.map((message) => (message.id === null ? aiMessageWithId(message, this.ids()) : message));
      const last = messages[messages.length - 1];
      // The message this call is about (the last, when it is a person's) is `caller`'s; the rest of the history stays as
      // it was: nothing is guessed about who said it.
      if (options.caller !== null && last !== undefined && last.role === AiRole.USER && last.caller === null) {
        messages = [...messages.slice(0, -1), aiMessageWithCaller(last, options.caller)];
      }
      prompt = options.system ? aiMessageFromText(AiRole.SYSTEM, options.system, { id: this.ids() }) : null;
      const issue = aiConversationIssue({ system: prompt, messages, tools: options.tools });
      if (issue !== null) {
        return refused(`conversation: ${issue}`, "invalid_request");
      }
    } catch (error) {
      return refused(`conversation: ${describeError(error)}`, "invalid_request");
    }
    const request = toChatRequest({ system: prompt, messages, tools: options.tools, settings });
    if (!request.ok) {
      return refused(`${request.error.field}: ${request.error.message}`, request.error.code ?? AiErrorCode.UnsupportedContent);
    }
    return { work: { kind: "text", request: request.value }, caller: options.caller };
  }

  /** How to build an embedding batch. The parts are built when the call runs, so a badly typed input is refused, never thrown. */
  private embedWork(address: string, inputs: EmbedInput | readonly EmbedInput[], settings: Readonly<Values>): () => Promise<Built | AiCallError> {
    return async () => {
      const built = build("AiResolvedEmbeddingSettings", AiResolvedEmbeddingSettingsSchema, { modelId: address, ...settings });
      if (isAiCallError(built)) {
        return built;
      }
      let parts: AiContent[];
      try {
        // A lone string is one input, not one per character.
        const items: readonly EmbedInput[] = Array.isArray(inputs) ? (inputs as readonly EmbedInput[]) : [inputs as EmbedInput];
        parts = items.map((item): AiContent => {
          if (typeof item === "string") {
            return AiTextSchema.parse({ text: item });
          }
          const file = AiFileSchema.parse(item);
          if (file.source.kind !== "bytes") {
            throw new Error("an embedding file carries its bytes (source.kind 'bytes'), not a uri or a provider file");
          }
          return file;
        });
      } catch (error) {
        return refused(`inputs: ${describeError(error)}`, "invalid_request");
      }
      if (parts.length === 0) {
        return refused("nothing to send: give at least one input", "invalid_request");
      }
      return { work: { kind: "embedding", request: { settings: built, inputs: parts } }, caller: null };
    };
  }

  /** How to build an image, audio or video prompt. */
  private mediaWork(
    address: string,
    shape: string,
    schema: z.ZodType,
    prompt: string,
    settings: Readonly<Values>,
  ): () => Promise<Built | AiCallError> {
    return async () => {
      const built = build(shape, schema, { modelId: address, ...settings });
      if (isAiCallError(built)) {
        return built;
      }
      return { work: { kind: "media", request: { settings: built as MediaRequest["settings"], prompt } }, caller: null };
    };
  }

  /**
   * The offerings a call may go to, in order, each checked and bound. The work names one model: an address
   * (`<provider>:<model>`) is one link, anything else a card, whose links the catalogue lists (`resolveRoutes`), narrowed by
   * the request's `provider` and `models`. An offering the model's capabilities refuse is left out; when none is left, the
   * first refusal is the answer.
   */
  private async prepare(work: Work, stream: boolean): Promise<Prepared[] | AiCallError> {
    if (work.kind === "text") {
      const openCalls = chatOpenToolCallIds(work.request);
      if (openCalls.length > 0) {
        // A turn mid-batch: no provider takes it.
        return refused(`tool_use [${openCalls.map(quote).join(", ")}] unanswered before generate`, "invalid_request");
      }
    }
    const resolved = await this.candidates(work);
    if (isAiCallError(resolved)) {
      return resolved;
    }
    const prepared: Prepared[] = [];
    let firstRefusal: AiCallError | null = null;
    for (const offering of resolved) {
      const one = this.offering(work, offering, stream);
      if (isAiCallError(one)) {
        firstRefusal ??= one;
      } else {
        prepared.push(one);
      }
    }
    return prepared.length > 0 ? prepared : (firstRefusal ?? refused("no offering can answer this call", AiErrorCode.NoRoute));
  }

  /** The resolved offerings of the work's model: one link for an address, the card's links, narrowed by the routing, otherwise. */
  private async candidates(work: Work): Promise<AiResolvedModel[] | AiCallError> {
    const model = work.kind === "text" ? (work.request.model ?? "") : work.request.settings.modelId;
    const request = work.kind === "text" ? work.request : undefined;
    const hasRoute = request !== undefined && ((request.provider ?? undefined) !== undefined || (request.models?.length ?? 0) > 0);
    if (!hasRoute && model.includes(":")) {
      const one = await this.resolve(model);
      return isAiCallError(one) ? one : [one];
    }
    try {
      const provider = request?.provider === undefined || request.provider === null ? {} : { provider: routing(request.provider) };
      const models = request?.models == null ? {} : { models: [...request.models] };
      return await resolveRoutes(this.catalogueSource, { model, ...models, ...provider });
    } catch (error) {
      return aiCallError({
        kind: AiCallErrorKind.Transport,
        code: AiErrorCode.CatalogueUnavailable,
        message: `could not resolve ${quote(model)}: ${describeError(error)}`,
        retryable: true,
      });
    }
  }

  /** One offering made ready: reasoning the model cannot take back dropped, defaults filled, the policy applied, its binding built. */
  private offering(work: Work, resolved: AiResolvedModel, stream: boolean): Prepared | AiCallError {
    if (work.kind === "embedding") {
      return this.embeddingOffering(work.request, resolved);
    }
    if (work.kind === "media") {
      const refusal = unsupportedMedia(resolved.capabilities, work.request);
      const binding = refusal === null ? this.binding(resolved.provider) : refusal;
      return isAiCallError(binding) ? binding : { binding, work, resolved, route: chatRoute(resolved), dropped: [] };
    }
    let current = work.request;
    if (!resolved.capabilities.input.reasoningReplay) {
      current = chatWithoutReasoning(current);
    }
    current = filledRequest(current, resolved);
    // Only what the model's family takes back of the history's reasoning (reasoning/Adapter.ts).
    const replayed = replayableRequest(current, adapterOf(resolved));
    if (isAiCallError(replayed)) {
      return replayed;
    }
    const requireParameters = replayed.provider?.require_parameters === true;
    const checked = checkChat(resolved.capabilities, replayed, { stream, requireParameters, modelId: work.request.model ?? "" });
    if (isAiCallError(checked)) {
      return checked;
    }
    const binding = this.binding(resolved.provider);
    if (isAiCallError(binding)) {
      return binding;
    }
    // The routing was the client's: the converter is told only the wire model, and `require_parameters` through the route.
    const { models: _models, provider: _provider, stream: _stream, ...rest } = checked.request;
    const wire = { ...rest, model: wireId(resolved), ...(stream ? { stream: true } : {}) } as ChatRequest;
    return {
      binding,
      work: { kind: "text", request: Object.freeze(wire) },
      resolved,
      route: chatRoute(resolved, { requireParameters }),
      dropped: checked.report.dropped.map((entry) => ({ field: entry.field, reason: entry.reason })),
    };
  }

  private embeddingOffering(request: EmbedRequest, resolved: AiResolvedModel): Prepared | AiCallError {
    const settings = filled(request.settings, resolved);
    const refusal = unsupportedEmbedding(resolved.capabilities, { ...request, settings });
    if (refusal !== null) {
      return refusal;
    }
    const binding = this.binding(resolved.provider);
    if (isAiCallError(binding)) {
      return binding;
    }
    const wire: EmbedRequest = { ...request, settings: Object.freeze({ ...settings, modelId: wireId(resolved) }) };
    return { binding, work: { kind: "embedding", request: wire }, resolved, route: chatRoute(resolved), dropped: [] };
  }

  /** The offerings of a decision, rerank or extractions call, each checked and bound, in routing order; then `run` over them. */
  private async kindCall<T>(
    request: { readonly model: string; readonly provider?: unknown },
    kind: "decisions" | "rerank" | "extractions" | MediaWireKind,
    run: (offerings: readonly KindOffering[]) => Promise<T | AiCallError>,
  ): Promise<T | AiCallError> {
    let resolved: AiResolvedModel[] | AiCallError;
    if (request.model.includes(":")) {
      const one = await this.resolve(request.model);
      resolved = isAiCallError(one) ? one : [one];
    } else {
      try {
        const provider = request.provider == null ? {} : { provider: routing(request.provider as NonNullable<ChatRequest["provider"]>) };
        resolved = await resolveRoutes(this.catalogueSource, { model: request.model, ...provider });
      } catch (error) {
        resolved = refused(`could not resolve ${quote(request.model)}: ${describeError(error)}`, AiErrorCode.CatalogueUnavailable);
      }
    }
    if (isAiCallError(resolved)) {
      return resolved;
    }
    const offerings: KindOffering[] = [];
    let firstRefusal: AiCallError | null = null;
    for (const offering of resolved) {
      const modelId = resolvedAddress(offering);
      const refusal =
        kind === "rerank"
          ? unsupportedRerank(offering.capabilities, modelId)
          : kind === "extractions"
            ? unsupportedExtractions(offering.capabilities, modelId)
            : kind === "decisions"
              ? unsupportedDecision(offering.capabilities, modelId)
              : unsupportedWireMedia(offering.capabilities, modelId, kind);
      // A decision request to a text model is answered by the LLM backend: one chat call, structured or plain by the card.
      const eligibility = kind === "decisions" ? decisionEligibility(offering.capabilities).kind : DecisionEligibilityKind.None;
      const viaChat = eligibility === DecisionEligibilityKind.Structured || eligibility === DecisionEligibilityKind.Plain;
      const bound = refusal === null || viaChat ? this.binding(offering.provider) : refusal;
      // A binding that streams only (Bedrock) is asked through its folded stream.
      const binding = viaChat && !isAiCallError(bound) ? llmDecisionBackend(bound, offering.capabilities) : bound;
      if (isAiCallError(binding)) {
        firstRefusal ??= binding;
      } else {
        offerings.push({ binding, resolved: offering, route: chatRoute(offering), wireId: wireId(offering) });
      }
    }
    if (offerings.length === 0) {
      return firstRefusal ?? refused("no offering can answer this call", AiErrorCode.NoRoute);
    }
    return run(offerings);
  }

  /**
   * The one offering that holds a job: `address` is `<provider>:<model>`, as the job was created with, checked for the kind
   * and bound. A poll never falls to another provider (it does not know the job); `run` over this one offering is the answer.
   */
  private async jobCall<T>(
    address: string,
    kind: "image" | "video",
    run: (offerings: readonly KindOffering[]) => Promise<T | AiCallError>,
  ): Promise<T | AiCallError> {
    if (!address.includes(":")) {
      return refused(`a job is read at the address it was created with (<provider>:<model>), not ${quote(address)}`, AiErrorCode.InvalidRequest);
    }
    return this.kindCall({ model: address }, kind, run);
  }

  private binding(provider: AiProvider): IAiBinding | AiCallError {
    const version = this.bindingVersion?.(provider);
    const known = this.bindings.get(provider.id);
    if (known !== undefined && known.version === version) {
      return known.binding;
    }
    try {
      const built = this.bindingFor(provider);
      this.bindings.set(provider.id, { binding: built, version });
      return built;
    } catch (error) {
      // Configuration: a bad value, a missing AWS profile, an unknown protocol.
      return refused(`provider ${quote(provider.id)} has no usable binding: ${describeError(error)}`, "binding_unavailable");
    }
  }
}

/** The provider preferences the catalogue routes by: `require_parameters` is the converter's, not the router's. */
function routing(provider: NonNullable<ChatRequest["provider"]>): NonNullable<AiRoute["provider"]> {
  const names = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.map(String) : undefined);
  const only = names(provider.only);
  const order = names(provider.order);
  const ignore = names(provider.ignore);
  const allow = provider.allow_fallbacks;
  return {
    ...(only === undefined ? {} : { only }),
    ...(order === undefined ? {} : { order }),
    ...(ignore === undefined ? {} : { ignore }),
    ...(typeof allow === "boolean" ? { allow_fallbacks: allow } : {}),
  };
}

/**
 * A turn's message under the id drawn for its call, and the turn and its message for the caller the call answered; any other
 * event as it came. A binding never sets either: they are ours.
 */
function named(event: AiStreamEvent, messageId: string, caller: AiCaller | null, family: string): AiStreamEvent {
  if (!isAiTurn(event)) {
    return event;
  }
  const message = aiMessageWithOrigin(aiMessageWithCaller(aiMessageWithId(event.message, messageId), caller), family);
  return AiTurnSchema.parse({ ...event, message, caller });
}

/** The reasoning adapter of an offering: by its card's lab, else its wire id, else its protocol. */
function adapterOf(resolved: AiResolvedModel): AiReasoningAdapter {
  return adapterFor({ labModelId: resolved.model.labModelId, modelId: wireId(resolved), protocol: resolved.provider.protocol, dialect: resolved.provider.connection["dialect"] });
}

/** The family that wrote what this offering answers: the origin of its reasoning blocks. */
function reasoningFamily(resolved: AiResolvedModel): string {
  return adapterOf(resolved).family;
}

/** The request with every knob left unset filled from the model's defaults. Idempotent: a knob that is set stays. */
function filledRequest(request: ChatRequest, resolved: AiResolvedModel): ChatRequest {
  const defaults = resolved.defaults;
  const fill: Record<string, unknown> = {};
  if ((request.temperature === undefined || request.temperature === null) && defaults.temperature !== undefined) {
    fill.temperature = defaults.temperature;
  }
  if ((request.top_p === undefined || request.top_p === null) && defaults.topP !== undefined) {
    fill.top_p = defaults.topP;
  }
  if (request.reasoning === undefined && request.reasoning_effort === undefined && defaults.reasoning !== undefined) {
    fill.reasoning = { effort: aiReasoningEffortToStandard(defaults.reasoning) };
  }
  return Object.keys(fill).length > 0 ? ({ ...request, ...fill } as ChatRequest) : request;
}

/** `settings` with every knob left unset filled from the model's defaults. Idempotent: a knob that is set stays. */
function filled<S extends AiResolvedTextSettings | AiResolvedEmbeddingSettings>(settings: S, resolved: AiResolvedModel): S {
  const defaults = resolved.defaults;
  const fill: Values = {};
  if (settings.kind === "text") {
    if (settings.temperature === undefined && defaults.temperature !== undefined) {
      fill.temperature = defaults.temperature;
    }
    if (settings.topP === undefined && defaults.topP !== undefined) {
      fill.topP = defaults.topP;
    }
    if (settings.reasoning === undefined && defaults.reasoning !== undefined) {
      fill.reasoning = defaults.reasoning;
    }
  } else if (settings.kind === "embedding" && settings.dimensions === undefined && defaults.dimensions) {
    fill.dimensions = defaults.dimensions;
  }
  return Object.keys(fill).length > 0 ? (Object.freeze({ ...settings, ...fill }) as S) : settings;
}

/** `schema.parse(values)`, or the `request` error saying why the values do not make one. */
function build<S extends z.ZodType>(shape: string, schema: S, values: unknown): z.output<S> | AiCallError {
  const parsed = schema.safeParse(values);
  if (parsed.success) {
    return parsed.data;
  }
  return refused(`${shape}: ${describeError(parsed.error)}`, "invalid_request");
}

function describeError(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues
      .map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
      .join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}

function quote(text: string): string {
  return `'${text}'`;
}

function refused(message: string, code: string = AiErrorCode.UnsupportedSetting): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}
