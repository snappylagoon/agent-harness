/**
 * `GoogleBinding`: the Gemini API over HTTP (`generateContent`, and `streamGenerateContent?alt=sse` for a stream). The key goes
 * as `x-goog-api-key`, never in the URL. Built from a provider's `connection`: `{"base_url":
 * "https://generativelanguage.googleapis.com/v1beta", "read_timeout": 300, "attempts": 3}`; the key is the row's `credentialRef`
 * (required). `GET /models` is the discovery (the models that can `generateContent`).
 */

import { createGeminiSseDecoder, geminiConverter } from "../../converters/gemini";
import type { GeminiBody, GeminiResponse, GeminiStreamEvent } from "../../converters/gemini";
import type { AiProvider, AiProviderModel, IAiModelDiscovery } from "../../models/Catalogue";
import { HttpChatBinding } from "../http/HttpBinding";
import type { HttpBindingOptions, HttpProtocolSpec } from "../http/HttpBinding";
import { asList, httpOptionsOf, listedModel } from "../http/Deps";
import type { BindingDeps } from "../http/Deps";
import type { ModelMetadata, ModelMetadataLimit } from "../../models/Metadata";

export const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const MODEL_PREFIX = "models/";
const GENERATE = "generateContent";
const STREAM_GENERATE = "streamGenerateContent?alt=sse";
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;

/** `models/gemini-2.5-pro` and `gemini-2.5-pro` are one model. */
function bareId(id: string): string {
  return id.startsWith(MODEL_PREFIX) ? id.slice(MODEL_PREFIX.length) : id;
}

const SPEC: HttpProtocolSpec<GeminiBody, GeminiResponse, GeminiStreamEvent> = {
  name: "Google",
  converter: geminiConverter,
  keyRequired: true,
  url: (base, route, stream) => `${base}/${MODEL_PREFIX}${encodeURIComponent(bareId(route.model.id))}:${stream ? STREAM_GENERATE : GENERATE}`,
  authHeaders: (key) => ({ "x-goog-api-key": key }),
  decoder: createGeminiSseDecoder,
};

export class GoogleBinding extends HttpChatBinding<GeminiBody, GeminiResponse, GeminiStreamEvent> implements IAiModelDiscovery {
  constructor(options: HttpBindingOptions) {
    super(SPEC, options);
  }

  static fromProvider(provider: AiProvider, deps: BindingDeps = {}): GoogleBinding {
    return new GoogleBinding(httpOptionsOf(provider, GOOGLE_BASE_URL, deps));
  }

  /** The models that generate content, page by page. */
  async refreshMetadata(provider: AiProvider, signal: AbortSignal): Promise<readonly ModelMetadata[]> {
    const url = `${this.baseUrl}/models`;
    const models: ModelMetadata[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const body = await this.getJson(`${url}?pageSize=${PAGE_SIZE}${token === undefined ? "" : `&pageToken=${encodeURIComponent(token)}`}`, {}, signal);
      const retrievedAt = this.clock.now().toISOString();
      for (const row of asList(body["models"])) {
        if (typeof row["name"] !== "string" || !Array.isArray(row["supportedGenerationMethods"]) || !row["supportedGenerationMethods"].includes(GENERATE)) continue;
        const modelId = bareId(row["name"]);
        const limit = (value: unknown, field: string): ModelMetadataLimit | undefined =>
          typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? { value, source: { url, field, scope: "model", providerId: provider.id, modelId, retrievedAt } } : undefined;
        models.push({ providerId: provider.id, modelId, limits: {
          maxPromptTokens: limit(row["inputTokenLimit"], "inputTokenLimit"),
          maxOutputTokens: limit(row["outputTokenLimit"], "outputTokenLimit"),
        } });
      }
      if (typeof body["nextPageToken"] !== "string" || body["nextPageToken"] === "") return models;
      token = body["nextPageToken"];
    }
    throw new Error("Google metadata pagination limit exceeded");
  }

  async discover(provider: AiProvider): Promise<AiProviderModel[]> {
    const models: AiProviderModel[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = `pageSize=${PAGE_SIZE}${token === undefined ? "" : `&pageToken=${encodeURIComponent(token)}`}`;
      const body = await this.getJson(`${this.baseUrl}/models?${query}`);
      for (const row of asList(body["models"])) {
        const methods = Array.isArray(row["supportedGenerationMethods"]) ? row["supportedGenerationMethods"] : [];
        if (typeof row["name"] === "string" && methods.includes(GENERATE)) {
          models.push(listedModel(
            provider,
            bareId(row["name"]),
            typeof row["displayName"] === "string" ? row["displayName"] : undefined,
            undefined, // inputTokenLimit is a prompt ceiling, not a combined context window.
            typeof row["outputTokenLimit"] === "number" ? row["outputTokenLimit"] : undefined,
            typeof row["inputTokenLimit"] === "number" ? row["inputTokenLimit"] : undefined,
          ));
        }
      }
      if (typeof body["nextPageToken"] !== "string" || body["nextPageToken"] === "") {
        break;
      }
      token = body["nextPageToken"];
    }
    return models;
  }
}
