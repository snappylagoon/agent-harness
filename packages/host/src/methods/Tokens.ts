import { AiErrorCode, DEFAULT_TOKEN_COUNT_METHOD, countTexts } from "@agent-harness/core";
import type { TokenCountMethod } from "@agent-harness/core";
import { TOKENS_COUNT_MAX_CHARS, TOKENS_COUNT_MAX_TEXTS } from "@agent-harness/protocol/methods";
import { SessionRefused } from "@agent-harness/sessions/services";

export type TokensCounted = { readonly method: TokenCountMethod; readonly counts: readonly number[] };

export function countTokens(input: { readonly texts: readonly string[] }): TokensCounted {
  const { texts } = input;
  if (texts.length < 1 || texts.length > TOKENS_COUNT_MAX_TEXTS) {
    throw new SessionRefused(AiErrorCode.InvalidInput, `give 1 to ${TOKENS_COUNT_MAX_TEXTS} texts, not ${texts.length}`);
  }
  const long = texts.findIndex((text) => text.length > TOKENS_COUNT_MAX_CHARS);
  if (long >= 0) {
    throw new SessionRefused(AiErrorCode.InvalidInput, `text ${long} is longer than ${TOKENS_COUNT_MAX_CHARS} characters`);
  }
  return { method: DEFAULT_TOKEN_COUNT_METHOD, counts: countTexts(texts) };
}
