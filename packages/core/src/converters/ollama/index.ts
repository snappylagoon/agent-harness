/** The Ollama converter: `/api/chat` and `/api/embed` against the OpenRouter chat shape. */

import type { ChatResult, ConversionRefusal, ConversionReport, ProviderConverter, Result } from "../Converter";
import { ollamaCapabilities } from "./Capabilities";
import type { OllamaFactsOf } from "./Capabilities";
import { ollamaErrorMap } from "./Errors";
import { toOllamaChatRequest } from "./Request";
import type { OllamaChatBody } from "./Request";
import { fromOllamaChatResponse } from "./Response";
import { createOllamaStream } from "./Stream";
import { OLLAMA_CONVERTER_ID } from "./OllamaWire";
import type { OllamaFailure, OllamaWire } from "./OllamaWire";

export * from "./Capabilities";
export * from "./Embed";
export * from "./Errors";
export * from "./Request";
export * from "./Response";
export * from "./Stream";
export * from "./Systemone";
export * from "./OllamaWire";

export type OllamaConverter = ProviderConverter<OllamaChatBody, OllamaWire, OllamaWire, OllamaFailure>;

/** The converter for one Ollama provider: the window it asks for and what is known of its models come from the binding. */
export function createOllamaConverter(options: { readonly contextTokens?: number; readonly factsOf?: OllamaFactsOf } = {}): OllamaConverter {
  return {
    id: OLLAMA_CONVERTER_ID,
    capabilities: (model) => ollamaCapabilities(model, options.factsOf),
    toProviderRequest(req, ctx): Result<{ readonly body: OllamaChatBody; readonly report: ConversionReport }, ConversionRefusal> {
      return toOllamaChatRequest(req, ctx, options);
    },
    fromProviderResponse: (res, ctx): Result<ChatResult, ReturnType<typeof ollamaErrorMap>> => fromOllamaChatResponse(res, ctx),
    fromProviderStream: createOllamaStream,
    errorMap: ollamaErrorMap,
  };
}
