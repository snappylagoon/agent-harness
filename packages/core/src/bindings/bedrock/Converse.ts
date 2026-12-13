/**
 * The Bedrock Converse request of a context: the context as a chat request, then the Bedrock converter's body
 * (`converters/bedrock/Request.ts`, which holds the rules and the byte-for-byte guarantee). Answers, stream events and errors
 * are the converter's too (`converters/bedrock/{Response,Stream,Errors}.ts`); this binding is transport, signing and retry.
 */

import type { AiCallError } from "../../Errors";
import { toChatRequest } from "../../converters/Chat";
import type { ChatInput } from "../../converters/Chat";
import { BEDROCK_CONVERTER_ID } from "../../converters/bedrock/Wire";
import type { Wire } from "../../converters/bedrock/Wire";
import { toBedrockRequest } from "../../converters/bedrock/Request";
import { requestError } from "../Errors";
import { AiErrorCode } from "../../ErrorCodes";

export type { Wire };

/** The input of `converse` / `converseStream`. A refusal is a request error under the code the converter gave it. */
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
