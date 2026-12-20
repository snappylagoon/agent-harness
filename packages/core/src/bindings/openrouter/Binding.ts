/**
 * `OpenRouterBinding`: `POST {base_url}/chat/completions` on OpenRouter, whose shape is the chat shape, so the converter is near
 * the identity and the request's `provider` routing object, `models` fallbacks and `reasoning` pass through as they are. Built from
 * a provider's `connection`: `{"base_url": "https://openrouter.ai/api/v1", "referer": null, "title": null, "read_timeout": 300,
 * "attempts": 3}`; `referer` and `title` are the optional `HTTP-Referer` and `X-Title` attribution headers. The key is the row's
 * `credentialRef` (required). Errors carry `metadata.error_type` and map as they are. `GET {base_url}/models` is the discovery.
 */

import {
  zDecisionsResult,
  zExtractionsResult,
  zImageGenerationJobResponse,
  zImageGenerationResponse,
  zRerankResult,
  zSTTResponse,
  zVideoGenerationResponse,
} from "@agent-harness/openrouter";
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

import type { AiCallError } from "../../Errors";
import type { ChatRoute } from "../../Execution";
import { kindPath } from "../../ai/Kinds";
import { isTranscribeUpload } from "../../MediaKinds";
import type { MediaBytes, TranscribeRequest } from "../../MediaKinds";
import { OpenAiFlavour } from "../../converters/openai/OpenAiWire";
import type { OpenAiWire } from "../../converters/openai/OpenAiWire";
import type { AiProvider, AiProviderModel, IAiModelDiscovery } from "../../models/Catalogue";
import { HttpChatBinding } from "../http/HttpBinding";
import type { HttpBindingOptions } from "../http/HttpBinding";
import { asList, asRecord, httpOptionsOf, listedModel } from "../http/Deps";
import type { BindingDeps } from "../http/Deps";
import type { ModelMetadata, ModelMetadataLimit } from "../../models/Metadata";
import { openAiSpec } from "../openai/Binding";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
/** Paths of the kinds beside chat: under the base URL, except the alpha one, which sits beside `/v1`. */
const SYSTEMONE_PATH = "/systemone";
const RERANK_PATH = "/rerank";
const EXTRACTIONS_PATH = "/alpha/extractions";
/** Paths of the image, video, speech and transcription kinds, under the base URL (OpenRouter's own). */
const IMAGES_PATH = kindPath("image");
const IMAGE_JOBS_PATH = kindPath("image", 1);
const VIDEOS_PATH = kindPath("video");
const SPEECH_PATH = kindPath("speech");
const TRANSCRIPTIONS_PATH = kindPath("transcription");
const HEADER_REFERER = "http-referer";
const HEADER_TITLE = "x-title";

export class OpenRouterBinding extends HttpChatBinding<unknown, OpenAiWire, OpenAiWire> implements IAiModelDiscovery {
  constructor(options: HttpBindingOptions) {
    super(openAiSpec({ name: "OpenRouter", flavour: OpenAiFlavour.OpenRouter, keyRequired: true }), options);
  }

  static fromProvider(provider: AiProvider, deps: BindingDeps = {}): OpenRouterBinding {
    const base = httpOptionsOf(provider, OPENROUTER_BASE_URL, deps);
    const referer = provider.connection["referer"];
    const title = provider.connection["title"];
    return new OpenRouterBinding({
      ...base,
      headers: {
        ...(typeof referer === "string" && referer !== "" ? { [HEADER_REFERER]: referer } : {}),
        ...(typeof title === "string" && title !== "" ? { [HEADER_TITLE]: title } : {}),
        ...base.headers,
      },
    });
  }

  /** Typed answers to questions: `POST {base_url}/systemone`. The answer is checked with the generated schema. */
  async decide(request: DecisionsRequest, route: ChatRoute, signal?: AbortSignal): Promise<DecisionsResult | AiCallError> {
    return this.postKind(`${this.baseUrl}${SYSTEMONE_PATH}`, request, zDecisionsResult, route.provider.id, signal);
  }

  /** One relevance score per document: `POST {base_url}/rerank`. */
  async rerank(request: RerankRequest, route: ChatRoute, signal?: AbortSignal): Promise<RerankResult | AiCallError> {
    return this.postKind(`${this.baseUrl}${RERANK_PATH}`, request, zRerankResult, route.provider.id, signal);
  }

  /** Typed values from a text: `POST {origin}/api/alpha/extractions`, beside `/api/v1` (an alpha endpoint: the shape may drift, and a drift is an error). */
  async extract(request: ExtractionsRequest, route: ChatRoute, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError> {
    return this.postKind(`${this.baseUrl.replace(/\/v1$/, "")}${EXTRACTIONS_PATH}`, request, zExtractionsResult, route.provider.id, signal);
  }

  // The image, video, speech and transcription kinds: OpenRouter's own endpoints, so the request goes through as the client
  // built it and the answer is checked with the generated schema. A job id is percent-encoded into its path.

  /** Images from a prompt: `POST {base_url}/images`. */
  async image(request: ImageGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationResponse | AiCallError> {
    return this.postKind(`${this.baseUrl}${IMAGES_PATH}`, request, zImageGenerationResponse, route.provider.id, signal);
  }

  /** An image job: `POST {base_url}/images/jobs`. */
  async imageJobCreate(request: ImageGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationJobResponse | AiCallError> {
    return this.postKind(`${this.baseUrl}${IMAGE_JOBS_PATH}`, request, zImageGenerationJobResponse, route.provider.id, signal);
  }

  /** The state of an image job: `GET {base_url}/images/jobs/{jobId}`. */
  async imageJobGet(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<ImageGenerationJobResponse | AiCallError> {
    return this.getKind(`${this.baseUrl}${IMAGE_JOBS_PATH}/${encodeURIComponent(jobId)}`, zImageGenerationJobResponse, route.provider.id, signal);
  }

  /** A video job: `POST {base_url}/videos`. */
  async videoCreate(request: VideoGenerationRequest, route: ChatRoute, signal?: AbortSignal): Promise<VideoGenerationResponse | AiCallError> {
    return this.postKind(`${this.baseUrl}${VIDEOS_PATH}`, request, zVideoGenerationResponse, route.provider.id, signal);
  }

  /** The state of a video job: `GET {base_url}/videos/{jobId}`. */
  async videoGet(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<VideoGenerationResponse | AiCallError> {
    return this.getKind(`${this.baseUrl}${VIDEOS_PATH}/${encodeURIComponent(jobId)}`, zVideoGenerationResponse, route.provider.id, signal);
  }

  /** The file of a finished video job: `GET {base_url}/videos/{jobId}/content`. */
  async videoContent(jobId: string, route: ChatRoute, signal?: AbortSignal): Promise<MediaBytes | AiCallError> {
    return this.getBinary(`${this.baseUrl}${VIDEOS_PATH}/${encodeURIComponent(jobId)}/content`, route.provider.id, signal);
  }

  /** Spoken audio: `POST {base_url}/audio/speech`; the answer is the audio, with the content type of its format. */
  async speech(request: SpeechRequest, route: ChatRoute, signal?: AbortSignal): Promise<MediaBytes | AiCallError> {
    return this.postBinary(`${this.baseUrl}${SPEECH_PATH}`, request, route.provider.id, signal);
  }

  /** Text of an audio file: `POST {base_url}/audio/transcriptions`, as JSON, or as a multipart form when the file is uploaded. */
  async transcribe(request: TranscribeRequest, route: ChatRoute, signal?: AbortSignal): Promise<STTResponse | AiCallError> {
    const url = `${this.baseUrl}${TRANSCRIPTIONS_PATH}`;
    if (!isTranscribeUpload(request)) {
      return this.postKind(url, request, zSTTResponse, route.provider.id, signal);
    }
    const form = new FormData();
    for (const [name, value] of Object.entries(request.fields)) {
      form.set(name, value);
    }
    form.set("model", request.model);
    if (request.provider !== undefined) {
      form.set("provider", JSON.stringify(request.provider));
    }
    form.set("file", new Blob([new Uint8Array(request.file.bytes)], { type: request.file.contentType }), request.file.filename);
    return this.postMultipart(url, form, zSTTResponse, route.provider.id, signal);
  }

  /** Every listed model with its context window and the top provider route's advertised output ceiling. */
  async refreshMetadata(provider: AiProvider, signal: AbortSignal): Promise<readonly ModelMetadata[]> {
    const url = `${this.baseUrl}/models`;
    const body = await this.getJson(url, {}, signal);
    const retrievedAt = this.clock.now().toISOString();
    return asList(body["data"]).flatMap(row => {
      if (typeof row["id"] !== "string") return [];
      const modelId = row["id"];
      const limit = (value: unknown, field: string, scope: "model" | "top_route"): ModelMetadataLimit | undefined =>
        typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? { value, source: { url, field, scope, providerId: provider.id, modelId, retrievedAt } } : undefined;
      return [{ providerId: provider.id, modelId, limits: {
        contextTokens: limit(row["context_length"], "context_length", "model"),
        maxOutputTokens: limit(asRecord(row["top_provider"])["max_completion_tokens"], "top_provider.max_completion_tokens", "top_route"),
      } }];
    });
  }

  async discover(provider: AiProvider): Promise<AiProviderModel[]> {
    const body = await this.getJson(`${this.baseUrl}/models`);
    return asList(body["data"])
      .filter((row) => typeof row["id"] === "string")
      .map((row) => {
        const output = asRecord(row["top_provider"])["max_completion_tokens"];
        return listedModel(
          provider,
          row["id"] as string,
          typeof row["name"] === "string" ? row["name"] : undefined,
          typeof row["context_length"] === "number" ? row["context_length"] : undefined,
          typeof output === "number" ? output : undefined,
        );
      });
  }
}
