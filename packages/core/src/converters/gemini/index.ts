// The Google Gemini converter: `generateContent` and `streamGenerateContent`, from and to the OpenRouter chat shape.
import type { ProviderConverter } from "../Converter";
import { geminiCapabilities } from "./Capabilities";
import { geminiError } from "./Errors";
import type { GeminiFailure } from "./Errors";
import { toGeminiRequest } from "./Request";
import type { GeminiBody } from "./Request";
import { fromGeminiResponse } from "./Response";
import type { GeminiResponse } from "./Response";
import { createGeminiStream } from "./Stream";
import type { GeminiStreamEvent } from "./Stream";

export { DUMMY_THOUGHT_SIGNATURE } from "./Request";
export { GEMINI_FINISH, GEMINI_REASONING_FORMAT, geminiUsage } from "./Response";
export type { GeminiResponseContext } from "./Response";
export { createGeminiSseDecoder } from "./Stream";
export { geminiProfile } from "./Models";
export type { GeminiBody, GeminiFailure, GeminiResponse, GeminiStreamEvent };

export const geminiConverter: ProviderConverter<GeminiBody, GeminiResponse, GeminiStreamEvent, GeminiFailure> = {
  id: "gemini_generate_content",
  capabilities: geminiCapabilities,
  toProviderRequest: toGeminiRequest,
  fromProviderResponse: fromGeminiResponse,
  fromProviderStream: createGeminiStream,
  errorMap: geminiError,
};
