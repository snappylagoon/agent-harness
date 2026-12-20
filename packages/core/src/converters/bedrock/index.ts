import type { ChatResult, ConversionRefusal, ConversionReport, ProviderConverter, Result } from "../Converter";
import { bedrockCapabilities } from "./Capabilities";
import { bedrockError } from "./Errors";
import type { BedrockFailure } from "./Errors";
import { toBedrockRequest } from "./Request";
import type { BedrockBody } from "./Request";
import { fromBedrockResponse } from "./Response";
import { createBedrockStream } from "./Stream";
import { BEDROCK_CONVERTER_ID } from "./Wire";
import type { Wire } from "./Wire";

export * from "./Capabilities";
export * from "./Errors";
export * from "./Request";
export * from "./Response";
export * from "./Stream";
export { BEDROCK_CONVERTER_ID, FORMATS, SCHEMA_BOUND_LIMIT, boundedSchema, wireToolId } from "./Wire";
export type { Wire } from "./Wire";

export type BedrockConverter = ProviderConverter<BedrockBody, Wire, Wire, BedrockFailure>;

export function createBedrockConverter(options: { readonly reasoningDisplay?: string } = {}): BedrockConverter {
  return {
    id: BEDROCK_CONVERTER_ID,
    capabilities: bedrockCapabilities,
    toProviderRequest(req, ctx): Result<{ readonly body: BedrockBody; readonly report: ConversionReport }, ConversionRefusal> {
      return toBedrockRequest(req, ctx, options);
    },
    fromProviderResponse: (res, ctx): Result<ChatResult, ReturnType<typeof bedrockError>> => fromBedrockResponse(res, ctx),
    fromProviderStream: createBedrockStream,
    errorMap: bedrockError,
  };
}
