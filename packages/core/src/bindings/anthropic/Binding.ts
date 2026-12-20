
import { ANTHROPIC_VERSION, anthropicConverter, createAnthropicSseDecoder } from "../../converters/anthropic";
import type { AnthropicBody, AnthropicResponse, AnthropicStreamEvent } from "../../converters/anthropic";
import type { AiProvider, AiProviderModel, IAiModelDiscovery } from "../../models/Catalogue";
import { HttpChatBinding } from "../http/HttpBinding";
import type { HttpBindingOptions, HttpProtocolSpec } from "../http/HttpBinding";
import { asList, httpOptionsOf, listedModel } from "../http/Deps";
import type { BindingDeps } from "../http/Deps";

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;

const SPEC: HttpProtocolSpec<AnthropicBody, AnthropicResponse, AnthropicStreamEvent> = {
  name: "Anthropic",
  converter: anthropicConverter,
  keyRequired: true,
  url: (base) => `${base}/v1/messages`,
  authHeaders: (key) => ({ "x-api-key": key }),
  decoder: createAnthropicSseDecoder,
};

export class AnthropicBinding extends HttpChatBinding<AnthropicBody, AnthropicResponse, AnthropicStreamEvent> implements IAiModelDiscovery {
  constructor(options: HttpBindingOptions) {
    super(SPEC, options);
  }

  static fromProvider(provider: AiProvider, deps: BindingDeps = {}): AnthropicBinding {
    return new AnthropicBinding(httpOptionsOf(provider, ANTHROPIC_BASE_URL, deps));
  }

  async discover(provider: AiProvider): Promise<AiProviderModel[]> {
    const models: AiProviderModel[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = `limit=${PAGE_SIZE}${after === undefined ? "" : `&after_id=${encodeURIComponent(after)}`}`;
      const body = await this.getJson(`${this.baseUrl}/v1/models?${query}`, { "anthropic-version": ANTHROPIC_VERSION });
      for (const row of asList(body["data"])) {
        if (typeof row["id"] === "string") {
          models.push(listedModel(provider, row["id"], typeof row["display_name"] === "string" ? row["display_name"] : undefined, typeof row["max_input_tokens"] === "number" ? row["max_input_tokens"] : undefined));
        }
      }
      if (body["has_more"] !== true || typeof body["last_id"] !== "string") {
        break;
      }
      after = body["last_id"];
    }
    return models;
  }
}
