
import { ANTHROPIC_VERSION, anthropicConverter, createAnthropicSseDecoder } from "../../converters/anthropic";
import type { AnthropicBody, AnthropicResponse, AnthropicStreamEvent } from "../../converters/anthropic";
import { ClaudeGeneration, anthropicProfile } from "../../converters/anthropic/Models";
import { AiParameter } from "../../models/Capabilities";
import type { AiProvider, AiProviderModel, IAiModelDiscovery } from "../../models/Catalogue";
import { ProbeVerdict } from "./Probe";
import type { ProbedCapabilities } from "./Probe";
import { HttpChatBinding } from "../http/HttpBinding";
import type { HttpBindingOptions, HttpProtocolSpec } from "../http/HttpBinding";
import { asList, httpOptionsOf, listedModel } from "../http/Deps";
import type { BindingDeps } from "../http/Deps";

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;

export const AnthropicAuth = {
  XApiKey: "x-api-key",
  Bearer: "bearer",
} as const;
export type AnthropicAuth = (typeof AnthropicAuth)[keyof typeof AnthropicAuth];

export type DiscoveredAnthropicModel = {
  readonly id: string;
  readonly displayName?: string;
  readonly maxInputTokens?: number;
  readonly maxOutputTokens?: number;
  readonly capabilities?: ProbedCapabilities;
};

const VERDICTS: readonly string[] = Object.values(ProbeVerdict);
const verdictOf = (value: unknown): ProbeVerdict => (typeof value === "string" && VERDICTS.includes(value) ? (value as ProbeVerdict) : ProbeVerdict.Unknown);

export function parseProbedCapabilities(value: unknown): ProbedCapabilities | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const row = value as Record<string, unknown>;
  return { reasoning: verdictOf(row["reasoning"]), tools: verdictOf(row["tools"]), image: verdictOf(row["image"]) };
}

const PROBED_EFFORTS = ["off", "low", "medium", "high"] as const;

export interface DiscoveredModelCache {
  read(providerId: string): readonly DiscoveredAnthropicModel[];
  write(providerId: string, models: readonly DiscoveredAnthropicModel[]): void;
}

export type AnthropicBindingOptions = HttpBindingOptions & {
  readonly auth?: AnthropicAuth;
  readonly modelsCache?: DiscoveredModelCache;
};

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function parseAnthropicModels(payload: unknown): DiscoveredAnthropicModel[] {
  const rows = Array.isArray(payload)
    ? asList(payload)
    : typeof payload === "object" && payload !== null
      ? asList((payload as Record<string, unknown>)["data"])
      : [];
  const seen = new Set<string>();
  const models: DiscoveredAnthropicModel[] = [];
  for (const row of rows) {
    const id = typeof row["id"] === "string" ? row["id"].trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName = typeof row["display_name"] === "string" && row["display_name"].trim() !== "" ? row["display_name"].trim() : undefined;
    const maxInputTokens = positiveInt(row["max_input_tokens"]);
    const maxOutputTokens = positiveInt(row["max_tokens"]) ?? positiveInt(row["max_output_tokens"]);
    const capabilities = parseProbedCapabilities(row["capabilities"]);
    models.push({
      id,
      ...(capabilities === undefined ? {} : { capabilities }),
      ...(displayName === undefined ? {} : { displayName }),
      ...(maxInputTokens === undefined ? {} : { maxInputTokens }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    });
  }
  return models;
}

/** A model's own parameter set replaces the provider's defaults when settings are resolved, so it starts from them and adds reasoning. */
function withReasoning(provider: AiProvider, base: AiProviderModel): Set<AiParameter> {
  return new Set([...(base.settings.input.parameters ?? provider.modelDefaults.input.parameters ?? []), AiParameter.Reasoning]);
}

function toProviderModel(provider: AiProvider, row: DiscoveredAnthropicModel): AiProviderModel {
  const base = listedModel(provider, row.id, row.displayName, row.maxInputTokens, row.maxOutputTokens);
  if (row.capabilities !== undefined) {
    return withProbed(provider, base, row.capabilities);
  }
  const profile = anthropicProfile(row.id);
  if (profile === null || profile.generation === ClaudeGeneration.Retired) {
    return base;
  }
  return {
    ...base,
    settings: {
      ...base.settings,
      input: {
        ...base.settings.input,
        parameters: withReasoning(provider, base),
        reasoning: {
          mandatory: profile.generation === ClaudeGeneration.Always,
          supportedEfforts: new Set(profile.reasoningEfforts),
          supportsMaxTokens: profile.reasoningBudget,
        },
      },
    },
  };
}

function withProbed(provider: AiProvider, base: AiProviderModel, probed: ProbedCapabilities): AiProviderModel {
  if (probed.reasoning !== ProbeVerdict.Supported) {
    return base;
  }
  return {
    ...base,
    settings: {
      ...base.settings,
      input: {
        ...base.settings.input,
        parameters: withReasoning(provider, base),
        reasoning: { mandatory: false, supportedEfforts: new Set(PROBED_EFFORTS), supportsMaxTokens: true },
      },
    },
  };
}

function anthropicAuthOf(connection: Readonly<Record<string, unknown>>): AnthropicAuth {
  return connection["auth"] === AnthropicAuth.Bearer ? AnthropicAuth.Bearer : AnthropicAuth.XApiKey;
}

function specOf(auth: AnthropicAuth): HttpProtocolSpec<AnthropicBody, AnthropicResponse, AnthropicStreamEvent> {
  return {
    name: "Anthropic",
    converter: anthropicConverter,
    keyRequired: true,
    url: (base) => `${base}/v1/messages`,
    authHeaders: auth === AnthropicAuth.Bearer ? (key) => ({ authorization: `Bearer ${key}` }) : (key) => ({ "x-api-key": key }),
    decoder: createAnthropicSseDecoder,
  };
}

export class AnthropicBinding extends HttpChatBinding<AnthropicBody, AnthropicResponse, AnthropicStreamEvent> implements IAiModelDiscovery {
  private readonly modelsCache: DiscoveredModelCache | undefined;

  constructor(options: AnthropicBindingOptions) {
    super(specOf(options.auth ?? AnthropicAuth.XApiKey), options);
    this.modelsCache = options.modelsCache;
  }

  static fromProvider(provider: AiProvider, deps: BindingDeps = {}): AnthropicBinding {
    return new AnthropicBinding({
      ...httpOptionsOf(provider, ANTHROPIC_BASE_URL, deps),
      auth: anthropicAuthOf(provider.connection),
      modelsCache: deps.modelsCache,
    });
  }

  async discover(provider: AiProvider): Promise<AiProviderModel[]> {
    try {
      const known = new Map(this.readCachedModels(provider.id).map((row) => [row.id, row.capabilities] as const));
      const discovered = (await this.fetchDiscoveredModels()).map((row) => {
        const capabilities = row.capabilities ?? known.get(row.id);
        return capabilities === undefined ? row : { ...row, capabilities };
      });
      if (discovered.length > 0 && this.modelsCache !== undefined) {
        try {
          this.modelsCache.write(provider.id, discovered);
        } catch {
          // Cache write failure must not fail live model discovery.
        }
      }
      return discovered.map((row) => toProviderModel(provider, row));
    } catch (error) {
      const cached = this.readCachedModels(provider.id);
      if (cached.length > 0) {
        return cached.map((row) => toProviderModel(provider, row));
      }
      throw error;
    }
  }

  private async fetchDiscoveredModels(): Promise<DiscoveredAnthropicModel[]> {
    const discovered: DiscoveredAnthropicModel[] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = `limit=${PAGE_SIZE}${after === undefined ? "" : `&after_id=${encodeURIComponent(after)}`}`;
      const body = await this.getJson(`${this.baseUrl}/v1/models?${query}`, { "anthropic-version": ANTHROPIC_VERSION });
      for (const row of parseAnthropicModels(body)) {
        if (!seen.has(row.id)) {
          seen.add(row.id);
          discovered.push(row);
        }
      }
      if (Array.isArray(body) || body["has_more"] !== true || typeof body["last_id"] !== "string") {
        break;
      }
      after = body["last_id"];
    }
    return discovered;
  }

  private readCachedModels(providerId: string): readonly DiscoveredAnthropicModel[] {
    if (this.modelsCache === undefined) return [];
    try {
      return this.modelsCache.read(providerId);
    } catch {
      return [];
    }
  }
}
