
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
  chatReasoningEffort,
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

export type BindingFor = (provider: AiProvider) => IAiBinding;

export type AiInput = string | AiMessage | readonly AiMessage[];

type Values = Record<string, unknown>;

export type TextCallOptions = {
  readonly stream?: boolean;
  readonly system?: string | null;
  readonly tools?: readonly AiTool[];
  readonly caller?: AiCaller | null;
  readonly models?: AiRoute["models"];
  readonly provider?: AiRoute["provider"];
} & z.input<typeof AiTextGenerationSettingsObject>;

export type EmbedInput = string | AiFile;

export type EmbedCallOptions = z.input<typeof AiEmbeddingGenerationSettingsObject>;

type MediaOptions<S extends z.ZodType> = Omit<z.input<S>, "modelId" | "kind">;

export type ImageCallOptions = { readonly stream?: boolean } & MediaOptions<typeof AiImageGenerationSettingsSchema>;
export type AudioCallOptions = { readonly stream?: boolean } & MediaOptions<typeof AiAudioGenerationSettingsSchema>;
export type VideoCallOptions = { readonly stream?: boolean } & MediaOptions<typeof AiVideoGenerationSettingsSchema>;

type Work =
  | { readonly kind: "text"; readonly request: ChatRequest }
  | { readonly kind: "embedding"; readonly request: EmbedRequest }
  | { readonly kind: "media"; readonly request: MediaRequest };

type Built = { readonly work: Work; readonly caller: AiCaller | null };

type Prepared = {
  readonly binding: IAiBinding;
  readonly work: Work;
  readonly resolved: AiResolvedModel;
  readonly route: ChatRoute;
  readonly dropped: readonly DroppedField[];
};

export class AiClient implements IAiGenerator, IAiDecider, IAiMedia {
  private readonly clock: IClock;
  private readonly ids: IdFactory;
  private readonly bindings = new Map<string, { readonly binding: IAiBinding; readonly version: unknown }>();
  private readonly bindingVersion: ((provider: AiProvider) => unknown) | null;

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


  async resolve(address: string): Promise<AiResolvedModel | AiCallError> {
    try {
      if (!address.includes(":")) {
        const routes = await resolveRoutes(this.catalogueSource, { model: address });
        return isAiCallError(routes) ? routes : (routes[0] as AiResolvedModel);
      }
      return await resolveAddress(this.catalogueSource, address);
    } catch (error) {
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

  async textSettings(address: string, values: Readonly<Values> = {}): Promise<AiResolvedTextSettings | AiCallError> {
    const resolved = await this.resolve(address);
    if (isAiCallError(resolved)) {
      return resolved;
    }
    const { useModelMaxOutput, maxOutputPercent, ...given }: Values = { ...values };
    const modelMax = resolved.capabilities.output.maxTokens;
    if (useModelMaxOutput === true && modelMax !== undefined) {
      given.maxOutputTokens = modelMax;
    } else if (typeof maxOutputPercent === "number" && modelMax !== undefined) {
      given.maxOutputTokens = Math.max(1, Math.floor((modelMax * maxOutputPercent) / 100));
    }
    if (given.maxOutputTokens === undefined || given.maxOutputTokens === null) {
      const ceiling = resolved.defaults.maxOutputTokens || modelMax;
      if (ceiling === undefined) {
        return refused(`${address} declares no output ceiling; give max_output_tokens`);
      }
      given.maxOutputTokens = modelMax !== undefined ? Math.min(ceiling, modelMax) : ceiling;
    }
    return build("AiResolvedTextSettings", AiResolvedTextSettingsSchema, { modelId: address, ...given });
  }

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


  text(address: string, input: AiInput, options: TextCallOptions = {}): AiCall {
    const { stream, system, tools, caller, models, provider, ...knobs } = options;
    const route = models === undefined && provider === undefined ? undefined : { ...(models === undefined ? {} : { models: [...models] }), ...(provider === undefined ? {} : { provider }) };
    const settings = route === undefined ? knobs : { ...knobs, route };
    return this.call(
      () => this.textWork(address, input, { system: system ?? null, tools: tools ?? [], settings, caller: caller ?? null }),
      stream ?? false,
    );
  }

  embed(address: string, inputs: EmbedInput | readonly EmbedInput[], settings: EmbedCallOptions = {}): AiCall {
    return this.call(this.embedWork(address, inputs, settings), false);
  }

  async decide(request: DecisionsRequest, signal?: AbortSignal, options?: DecisionCallOptions): Promise<DecisionsResult | AiCallError> {
    return this.kindCall(request, "decisions", (offerings) => decideOver(offerings, request, signal, options));
  }

  async rerank(request: RerankRequest, signal?: AbortSignal): Promise<RerankResult | AiCallError> {
    return this.kindCall(request, "rerank", (offerings) => rerankOver(offerings, request, signal));
  }

  async extract(request: ExtractionsRequest, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError> {
    return this.kindCall(request, "extractions", (offerings) => extractOver(offerings, request, signal));
  }


  async imageWire(request: ImageGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationResponse> | AiCallError> {
    return this.kindCall(request, "image", (offerings) => imageOver(offerings, request, signal));
  }

  async imageJobCreate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationJobResponse> | AiCallError> {
    return this.kindCall(request, "image", (offerings) => imageJobCreateOver(offerings, request, signal));
  }

  async imageJobGet(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationJobResponse> | AiCallError> {
    return this.jobCall(address, "image", (offerings) => imageJobGetOver(offerings, jobId, signal));
  }

  async videoCreate(request: VideoGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<VideoGenerationResponse> | AiCallError> {
    return this.kindCall(request, "video", (offerings) => videoCreateOver(offerings, request, signal));
  }

  async videoGet(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<VideoGenerationResponse> | AiCallError> {
    return this.jobCall(address, "video", (offerings) => videoGetOver(offerings, jobId, signal));
  }

  async videoContent(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<MediaBytes> | AiCallError> {
    return this.jobCall(address, "video", (offerings) => videoContentOver(offerings, jobId, signal));
  }

  async speechWire(request: SpeechRequest, signal?: AbortSignal): Promise<MediaAnswer<MediaBytes> | AiCallError> {
    return this.kindCall(request, "speech", (offerings) => speechOver(offerings, request, signal));
  }

  async transcribeWire(request: TranscribeRequest, signal?: AbortSignal): Promise<MediaAnswer<STTResponse> | AiCallError> {
    return this.kindCall(request, "transcription", (offerings) => transcribeOver(offerings, request, signal));
  }

  image(address: string, prompt: string, options: ImageCallOptions = {}): AiCall {
    const { stream, ...settings } = options;
    return this.call(this.mediaWork(address, "AiImageGenerationSettings", AiImageGenerationSettingsSchema, prompt, settings), stream ?? false);
  }

  audio(address: string, text: string, options: AudioCallOptions): AiCall {
    const { stream, ...settings } = options;
    return this.call(this.mediaWork(address, "AiAudioGenerationSettings", AiAudioGenerationSettingsSchema, text, settings), stream ?? false);
  }

  video(address: string, prompt: string, options: VideoCallOptions): AiCall {
    const { stream, ...settings } = options;
    return this.call(this.mediaWork(address, "AiVideoGenerationSettings", AiVideoGenerationSettingsSchema, prompt, settings), stream ?? false);
  }


  generate(request: ChatRequest, options: ChatCallOptions & { readonly stream?: boolean } = {}): AiCall {
    return this.call(async () => ({ work: { kind: "text", request }, caller: options.caller ?? null }), options.stream ?? false);
  }

  stream(request: ChatRequest, options: ChatCallOptions = {}): AiCall {
    return this.generate(request, { ...options, stream: true });
  }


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
        yield candidates;
        return;
      }
      const messageId = this.ids();
      const caller = made.caller;
      for (const [at, prepared] of candidates.entries()) {
        const { binding, work, resolved, route, dropped } = prepared;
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
          if (more && isAiCallError(answer) && canFallBack(answer)) {
            continue;
          }
          yield named(answer, messageId, caller, family, { request: work.request, model: resolvedAddress(resolved) });
          return;
        }
        let delivered = false;
        let failure: AiCallError | null = null;
        for await (const event of chatEvents(binding, work.request, route, { signal, dropped })) {
          if (more && !delivered && isAiCallError(event) && canFallBack(event)) {
            failure = event;
            break;
          }
          delivered = true;
          yield named(event, messageId, caller, family, { request: work.request, model: resolvedAddress(resolved) });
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
      if (typeof input === "string") {
        messages = [aiMessageFromText(AiRole.USER, input)];
      } else if (Array.isArray(input)) {
        messages = [...(input as readonly AiMessage[])];
      } else {
        messages = [input as AiMessage];
      }
      messages = messages.map((message) => (message.id === null ? aiMessageWithId(message, this.ids()) : message));
      const last = messages[messages.length - 1];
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

  private embedWork(address: string, inputs: EmbedInput | readonly EmbedInput[], settings: Readonly<Values>): () => Promise<Built | AiCallError> {
    return async () => {
      const built = build("AiResolvedEmbeddingSettings", AiResolvedEmbeddingSettingsSchema, { modelId: address, ...settings });
      if (isAiCallError(built)) {
        return built;
      }
      let parts: AiContent[];
      try {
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

  private async prepare(work: Work, stream: boolean): Promise<Prepared[] | AiCallError> {
    if (work.kind === "text") {
      const openCalls = chatOpenToolCallIds(work.request);
      if (openCalls.length > 0) {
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
    const requireAll = current.provider?.require_parameters === true;
    const staleReasoning = requireAll ? null : withoutStaleReasoning(current, resolved.capabilities);
    if (staleReasoning !== null) {
      current = staleReasoning;
    }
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
    const { models: _models, provider: _provider, stream: _stream, ...rest } = checked.request;
    const wire = { ...rest, model: wireId(resolved), ...(stream ? { stream: true } : {}) } as ChatRequest;
    return {
      binding,
      work: { kind: "text", request: Object.freeze(wire) },
      resolved,
      route: chatRoute(resolved, { requireParameters }),
      dropped: [
        ...(staleReasoning === null ? [] : [{ field: "reasoning", reason: STALE_REASONING_REASON }]),
        ...checked.report.dropped.map((entry) => ({ field: entry.field, reason: entry.reason })),
      ],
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
      const eligibility = kind === "decisions" ? decisionEligibility(offering.capabilities).kind : DecisionEligibilityKind.None;
      const viaChat = eligibility === DecisionEligibilityKind.Structured || eligibility === DecisionEligibilityKind.Plain;
      const bound = refusal === null || viaChat ? this.binding(offering.provider) : refusal;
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
      return refused(`provider ${quote(provider.id)} has no usable binding: ${describeError(error)}`, "binding_unavailable");
    }
  }
}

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

function named(event: AiStreamEvent, messageId: string, caller: AiCaller | null, family: string, dispatch?: { readonly request: ChatRequest; readonly model: string }): AiStreamEvent {
  if (!isAiTurn(event)) {
    return event;
  }
  const message = aiMessageWithOrigin(aiMessageWithCaller(aiMessageWithId(event.message, messageId), caller), family);
  return AiTurnSchema.parse({
    ...event, message, caller,
    ...(dispatch === undefined ? {} : { dispatchedRequest: { model: dispatch.model, reasoning: chatReasoningEffort(dispatch.request) ?? null } }),
  });
}

function adapterOf(resolved: AiResolvedModel): AiReasoningAdapter {
  return adapterFor({ labModelId: resolved.model.labModelId, modelId: wireId(resolved), protocol: resolved.provider.protocol, dialect: resolved.provider.connection["dialect"] });
}

function reasoningFamily(resolved: AiResolvedModel): string {
  return adapterOf(resolved).family;
}

const STALE_REASONING_REASON = "this model has no reasoning levels, so the effort kept from an earlier model was left out";

function withoutStaleReasoning(request: ChatRequest, capabilities: AiModelCapabilities): ChatRequest | null {
  const effort = chatReasoningEffort(request);
  const reasoning = capabilities.input.reasoning;
  if (effort === undefined || effort === "off" || reasoning.supportedEfforts.size > 0 || reasoning.supportsMaxTokens) {
    return null;
  }
  const { reasoning: _reasoning, reasoning_effort: _effort, ...rest } = request;
  return rest as ChatRequest;
}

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

/** A retryable failure permits another offering only before observable work. */
function canFallBack(error: AiCallError): boolean {
  return error.retryable && error.partial === null && error.usageSnapshot === undefined;
}
