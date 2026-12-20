
import type { AiCallError } from "../../Errors";
import { toChatRequest } from "../../converters/Chat";
import type { ChatInput } from "../../converters/Chat";
import { BEDROCK_CONVERTER_ID } from "../../converters/bedrock/Wire";
import type { Wire } from "../../converters/bedrock/Wire";
import { toBedrockRequest } from "../../converters/bedrock/Request";
import { requestError } from "../Errors";
import { AiErrorCode } from "../../ErrorCodes";

export type { Wire };

export function converseRequest(input: ChatInput, options: { readonly reasoningDisplay?: string } = {}): Wire | AiCallError {
  const settings = input.settings;
  const chat = toChatRequest(input);
  if (!chat.ok) {
    return requestError(chat.error.code ?? AiErrorCode.UnsupportedContent, `${chat.error.field}: ${chat.error.message}`);
  }
  const converted = toBedrockRequest(chat.value, { model: { provider: BEDROCK_CONVERTER_ID, id: settings.modelId }, policy: { requireParameters: false }, media: new Map(), ids: { next: (prefix) => prefix } }, options);
  if (!converted.ok) {
    return requestError(converted.error.code ?? AiErrorCode.UnsupportedSetting, converted.error.message);
  }
  return converted.value.body;
}
