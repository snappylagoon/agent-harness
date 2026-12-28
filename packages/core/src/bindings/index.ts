
import { AiClient } from "../Client";
import { systemClock } from "../Clock";
import type { Clock } from "../Clock";
import type { IAiBinding } from "../Execution";
import {
  AiModelSource,
  InMemoryCatalogue,
} from "../models/Catalogue";
import type {
  AiLab,
  AiLabModel,
  AiProvider,
  AiProviderModel,
  Describe,
  Discover,
  IAiModelDiscovery,
} from "../models/Catalogue";
import { ConverterProtocol } from "../converters/Registry";
import type { MetadataRefresh, ModelMetadataDiscovery } from "../models/Metadata";
import { AnthropicBinding } from "./anthropic/Binding";
import { BedrockConverseBinding } from "./bedrock/Binding";
import { describeModel } from "./bedrock/Describe";
import { GoogleBinding } from "./google/Binding";
import type { BindingDeps } from "./http/Deps";
import { OllamaBinding } from "./ollama/Binding";
import { OpenAiBinding } from "./openai/Binding";
import { OpenRouterBinding } from "./openrouter/Binding";
import { TranscribeCppBinding } from "./transcribe-cpp/Binding";

export const OLLAMA = ConverterProtocol.Ollama;
export const BEDROCK_CONVERSE = ConverterProtocol.BedrockConverse;
export const OPENAI = ConverterProtocol.OpenAi;
export const OPENROUTER = ConverterProtocol.OpenRouter;
export const ANTHROPIC_MESSAGES = ConverterProtocol.AnthropicMessages;
export const GEMINI_GENERATE_CONTENT = ConverterProtocol.GeminiGenerateContent;
import { TRANSCRIBE_CPP } from "./Names";
export { TRANSCRIBE_CPP };

export type BindingFactory = (provider: AiProvider, clock: Clock, deps?: BindingDeps) => IAiBinding;

function buildOllama(provider: AiProvider, clock: Clock): IAiBinding {
  return OllamaBinding.fromProvider(provider, { clock });
}

function buildBedrockConverse(provider: AiProvider, clock: Clock): IAiBinding {
  return BedrockConverseBinding.fromProvider(provider, { clock });
}

export const PROTOCOLS: Readonly<Record<string, BindingFactory>> = {
  [OLLAMA]: buildOllama,
  [BEDROCK_CONVERSE]: buildBedrockConverse,
  [OPENAI]: (provider, clock, deps) => OpenAiBinding.fromProvider(provider, { clock, ...deps }),
  [OPENROUTER]: (provider, clock, deps) => OpenRouterBinding.fromProvider(provider, { clock, ...deps }),
  [ANTHROPIC_MESSAGES]: (provider, clock, deps) => AnthropicBinding.fromProvider(provider, { clock, ...deps }),
  [GEMINI_GENERATE_CONTENT]: (provider, clock, deps) => GoogleBinding.fromProvider(provider, { clock, ...deps }),
  [TRANSCRIBE_CPP]: (provider, _clock, deps) => TranscribeCppBinding.fromProvider(provider, deps),
};

function describeBedrock(provider: AiProvider, modelId: string): AiProviderModel | null {
  return describeModel(provider, modelId);
}

export const DESCRIBERS: Readonly<Record<string, Describe>> = { [BEDROCK_CONVERSE]: describeBedrock };

export function bindingFor(
  provider: AiProvider,
  options: { readonly clock?: Clock; readonly protocols?: Readonly<Record<string, BindingFactory>>; readonly deps?: BindingDeps } = {},
): IAiBinding {
  const table = options.protocols ?? PROTOCOLS;
  const factory = Object.hasOwn(table, provider.protocol) ? table[provider.protocol] : undefined;
  if (factory === undefined) {
    const known = Object.keys(table).sort().map((name) => `'${name}'`).join(", ");
    throw new Error(`no binding for protocol '${provider.protocol}'; known: [${known}]`);
  }
  return factory(provider, options.clock ?? systemClock, options.deps);
}

function isDiscovery(binding: IAiBinding): binding is IAiBinding & IAiModelDiscovery {
  return typeof (binding as Partial<IAiModelDiscovery>).discover === "function";
}

function discoverer(provider: AiProvider, binding: (provider: AiProvider) => IAiBinding): Discover {
  return async (p: AiProvider): Promise<AiProviderModel[]> => {
    const target = binding(p);
    if (!isDiscovery(target)) {
      throw new TypeError(`provider '${p.id}' is discovered, but its '${p.protocol}' binding cannot discover`);
    }
    return target.discover(p);
  };
}

export function buildClient(options: {
  readonly providers: Iterable<AiProvider>;
  readonly providerModels?: Iterable<AiProviderModel>;
  readonly labs?: Iterable<AiLab>;
  readonly labModels?: Iterable<AiLabModel>;
  readonly clock?: Clock;
  readonly discoveryTtlSeconds?: number;
  readonly protocols?: Readonly<Record<string, BindingFactory>>;
  readonly deps?: BindingDeps;
}): AiClient {
  const providers = [...options.providers];
  const clock = options.clock ?? systemClock;
  const bindings = new Map<string, IAiBinding>();
  const binding = (provider: AiProvider): IAiBinding => {
    let existing = bindings.get(provider.id);
    if (existing === undefined) {
      existing = bindingFor(provider, {
        clock,
        ...(options.protocols !== undefined ? { protocols: options.protocols } : {}),
        ...(options.deps !== undefined ? { deps: options.deps } : {}),
      });
      bindings.set(provider.id, existing);
    }
    return existing;
  };
  const discoverers: Record<string, Discover> = {};
  const describers: Record<string, Describe> = {};
  const metadataRefreshers: Record<string, MetadataRefresh> = {};
  for (const provider of providers) {
    if (provider.protocol === ConverterProtocol.OpenRouter || provider.protocol === ConverterProtocol.GeminiGenerateContent) {
      metadataRefreshers[provider.id] = (p, signal) => {
        const target = binding(p) as IAiBinding & Partial<ModelMetadataDiscovery>;
        return typeof target.refreshMetadata === "function" ? target.refreshMetadata(p, signal) : Promise.resolve([]);
      };
    }
    if (provider.modelSource === AiModelSource.Discovered) {
      discoverers[provider.id] = discoverer(provider, binding);
    }
    const describe = Object.hasOwn(DESCRIBERS, provider.protocol) ? DESCRIBERS[provider.protocol] : undefined;
    if (describe !== undefined) {
      describers[provider.id] = describe;
    }
  }
  const catalogue = new InMemoryCatalogue({
    providers,
    providerModels: options.providerModels ?? [],
    labs: options.labs ?? [],
    labModels: options.labModels ?? [],
    discoverers,
    describers,
    metadataRefreshers,
    clock,
    ttlSeconds: options.discoveryTtlSeconds ?? 60,
  });
  return new AiClient(catalogue, binding);
}

export { AnthropicAuth, AnthropicBinding, parseAnthropicModels } from "./anthropic/Binding";
export type { AnthropicBindingOptions, DiscoveredAnthropicModel, DiscoveredModelCache } from "./anthropic/Binding";
export { BedrockConverseBinding } from "./bedrock/Binding";
export { GoogleBinding } from "./google/Binding";
export { OllamaBinding } from "./ollama/Binding";
export { OPENAI_BASE_URL, OpenAiBinding } from "./openai/Binding";
export { OpenRouterBinding } from "./openrouter/Binding";
export { TranscribeCppBinding } from "./transcribe-cpp/Binding";
export { envSecretResolver, keySourceOf } from "./Credentials";
export type { ApiKeySource, SecretResolver } from "./Credentials";
export type { BindingDeps } from "./http/Deps";
export type { FetchFunction } from "./http/HttpBinding";
export { defaultClient, defaultProviders } from "./Defaults";
