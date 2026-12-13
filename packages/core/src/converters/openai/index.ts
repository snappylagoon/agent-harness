/** The OpenAI-shaped converters: OpenAI Chat Completions and the servers that copy it, and OpenRouter itself. */

import type { ProviderConverter } from "../Converter";
import { openAiCapabilities } from "./Capabilities";
import type { OpenAiFactsOf } from "./Capabilities";
import { openAiErrorMap } from "./Errors";
import { toOpenAiChatRequest } from "./Request";
import type { OpenAiChatBody } from "./Request";
import { fromOpenAiResponse } from "./Response";
import { createOpenAiStream } from "./Stream";
import { OpenAiFlavour } from "./OpenAiWire";
import { OpenAiDialect, type OpenAiFailure, type OpenAiWire } from "./OpenAiWire";

export * from "./Capabilities";
export * from "./Errors";
export * from "./Request";
export * from "./Response";
export * from "./Stream";
export * from "./OpenAiWire";

export type OpenAiConverter = ProviderConverter<OpenAiChatBody, OpenAiWire, OpenAiWire, OpenAiFailure>;

/** The converter for one OpenAI-shaped provider; its id is its flavour. */
export function createOpenAiConverter(
  options: { readonly flavour?: OpenAiFlavour; readonly factsOf?: OpenAiFactsOf; readonly maxTokensField?: "max_tokens" | "max_completion_tokens"; readonly dialect?: OpenAiDialect } = {},
): OpenAiConverter {
  const flavour = options.flavour ?? OpenAiFlavour.OpenAi;
  const factsOf = options.factsOf ?? (options.dialect === OpenAiDialect.DeepSeek
    ? () => ({ reasoningEfforts: new Set(["none", "low", "high", "max"]) })
    : undefined);
  return {
    id: flavour,
    capabilities: (model) => openAiCapabilities(model, flavour, factsOf),
    toProviderRequest: (req, ctx) => toOpenAiChatRequest(req, ctx, { ...options, flavour, ...(factsOf === undefined ? {} : { factsOf }) }),
    fromProviderResponse: (res, ctx) => fromOpenAiResponse(res, ctx, flavour),
    fromProviderStream: (ctx) => createOpenAiStream(ctx, flavour),
    errorMap: openAiErrorMap,
  };
}

/** The same compatible-server options for catalogue inspection and the HTTP binding. */
export function openAiOptionsOf(connection: Readonly<Record<string, unknown>>) {
  const field = connection["max_tokens_field"];
  return {
    ...(connection["dialect"] === OpenAiDialect.DeepSeek ? { dialect: OpenAiDialect.DeepSeek } : {}),
    ...(field === "max_tokens" || field === "max_completion_tokens" ? { maxTokensField: field } : {}),
  } as { readonly dialect?: OpenAiDialect; readonly maxTokensField?: "max_tokens" | "max_completion_tokens" };
}
