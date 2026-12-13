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
import type { OpenAiFailure, OpenAiWire } from "./OpenAiWire";

export * from "./Capabilities";
export * from "./Errors";
export * from "./Request";
export * from "./Response";
export * from "./Stream";
export * from "./OpenAiWire";

export type OpenAiConverter = ProviderConverter<OpenAiChatBody, OpenAiWire, OpenAiWire, OpenAiFailure>;

/** The converter for one OpenAI-shaped provider; its id is its flavour. */
export function createOpenAiConverter(
  options: { readonly flavour?: OpenAiFlavour; readonly factsOf?: OpenAiFactsOf; readonly maxTokensField?: "max_tokens" | "max_completion_tokens" } = {},
): OpenAiConverter {
  const flavour = options.flavour ?? OpenAiFlavour.OpenAi;
  return {
    id: flavour,
    capabilities: (model) => openAiCapabilities(model, flavour, options.factsOf),
    toProviderRequest: (req, ctx) => toOpenAiChatRequest(req, ctx, { flavour, ...(options.factsOf === undefined ? {} : { factsOf: options.factsOf }), ...(options.maxTokensField === undefined ? {} : { maxTokensField: options.maxTokensField }) }),
    fromProviderResponse: (res, ctx) => fromOpenAiResponse(res, ctx, flavour),
    fromProviderStream: (ctx) => createOpenAiStream(ctx, flavour),
    errorMap: openAiErrorMap,
  };
}
