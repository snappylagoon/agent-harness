// The converter registry: a provider's `protocol` names its converter, and a resolved link (`<provider>:<model>` through the
// models catalogue) names the model the converter talks to. No I/O: the catalogue has already answered.
import type { AiResolvedModel } from "../models/Cards";
import { wireId } from "../models/Cards";
import type { AiProvider } from "../models/Catalogue";
import { anthropicConverter } from "./anthropic";
import { createBedrockConverter } from "./bedrock";
import { BEDROCK_CONVERTER_ID } from "./bedrock/Wire";
import type { ModelRef } from "./Converter";
import { geminiConverter } from "./gemini";
import { createOllamaConverter } from "./ollama";
import { OLLAMA_CONVERTER_ID } from "./ollama/OllamaWire";
import { createOpenAiConverter, openAiOptionsOf } from "./openai";
import { OpenAiFlavour } from "./openai/OpenAiWire";

/** The `protocol` values a provider names a converter by, spelled once. */
export const ConverterProtocol = {
  BedrockConverse: BEDROCK_CONVERTER_ID,
  Ollama: OLLAMA_CONVERTER_ID,
  AnthropicMessages: anthropicConverter.id,
  GeminiGenerateContent: geminiConverter.id,
  OpenAi: OpenAiFlavour.OpenAi,
  OpenRouter: OpenAiFlavour.OpenRouter,
} as const;
export type ConverterProtocol = (typeof ConverterProtocol)[keyof typeof ConverterProtocol];

/** Any converter: the registry hands out the family's own typed one, so callers that need its bodies narrow by `protocol`. */
export type AnyConverter = {
  readonly id: string;
  readonly capabilities: (model: ModelRef) => ReturnType<typeof anthropicConverter.capabilities>;
};

/** A converter for a provider, built from its `connection`. */
type Factory = (provider: AiProvider) => AnyConverter;

const FACTORIES: Readonly<Record<string, Factory>> = {
  [ConverterProtocol.BedrockConverse]: (provider) => createBedrockConverter({ reasoningDisplay: String(provider.connection["reasoning_display"] ?? "summarized") }),
  [ConverterProtocol.Ollama]: (provider) => createOllamaConverter({ contextTokens: Number(provider.connection["context_tokens"] ?? 0) || undefined }),
  [ConverterProtocol.AnthropicMessages]: () => anthropicConverter,
  [ConverterProtocol.GeminiGenerateContent]: () => geminiConverter,
  [ConverterProtocol.OpenAi]: (provider) => createOpenAiConverter({ flavour: OpenAiFlavour.OpenAi, ...openAiOptionsOf(provider.connection) }),
  [ConverterProtocol.OpenRouter]: () => createOpenAiConverter({ flavour: OpenAiFlavour.OpenRouter }),
};

/** The converter of `provider`'s protocol. An unknown protocol throws: it is a configuration error, named with the known ones. */
export function converterFor(provider: AiProvider): AnyConverter {
  const factory = Object.hasOwn(FACTORIES, provider.protocol) ? FACTORIES[provider.protocol] : undefined;
  if (factory === undefined) {
    const known = Object.keys(FACTORIES).sort().map((name) => `'${name}'`).join(", ");
    throw new Error(`no converter for protocol '${provider.protocol}'; known: [${known}]`);
  }
  return factory(provider);
}

/** The model a converter is told of, from a resolved link: the provider's own id, never the harness-level address. */
export function modelRefOf(resolved: AiResolvedModel): ModelRef {
  return { provider: resolved.provider.protocol, id: wireId(resolved) };
}

/** The converter and the model of one resolved link: what a transport needs to send a `ChatRequest`. */
export function routeOf(resolved: AiResolvedModel): { readonly converter: AnyConverter; readonly model: ModelRef } {
  return { converter: converterFor(resolved.provider), model: modelRefOf(resolved) };
}
