// The Anthropic Messages converter: `POST /v1/messages` and its stream, from and to the OpenRouter chat shape.
import type { ProviderConverter } from "../Converter";
import { anthropicCapabilities } from "./Capabilities";
import { anthropicError } from "./Errors";
import type { AnthropicFailure } from "./Errors";
import { toAnthropicRequest } from "./Request";
import type { AnthropicBody } from "./Request";
import { fromAnthropicResponse } from "./Response";
import type { AnthropicResponse } from "./Response";
import { createAnthropicStream } from "./Stream";
import type { AnthropicStreamEvent } from "./Stream";

export { ANTHROPIC_VERSION } from "./Request";
export { ANTHROPIC_FINISH, ANTHROPIC_REASONING_FORMAT, anthropicUsage } from "./Response";
export { createAnthropicSseDecoder } from "./Stream";
export { anthropicProfile } from "./Models";
export type { AnthropicBody, AnthropicFailure, AnthropicResponse, AnthropicStreamEvent };

export const anthropicConverter: ProviderConverter<AnthropicBody, AnthropicResponse, AnthropicStreamEvent, AnthropicFailure> = {
  id: "anthropic_messages",
  capabilities: anthropicCapabilities,
  toProviderRequest: toAnthropicRequest,
  fromProviderResponse: fromAnthropicResponse,
  fromProviderStream: createAnthropicStream,
  errorMap: anthropicError,
};
