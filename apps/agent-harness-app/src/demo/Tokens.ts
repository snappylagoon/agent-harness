import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import { AiErrorCode } from "../../../../packages/core/src/ErrorCodes";
import { DEFAULT_TOKEN_COUNT_METHOD, countTexts } from "../../../../packages/core/src/TextTokens";

// `tokens.count` in the demo world: the same counter as the host (`countTexts`), so a count in `?demo` is the number the host would give. An estimate.

const MAX_TEXTS = 100;
const MAX_CHARS = 500_000;

export function createTokens(): { readonly script: Script } {
  return {
    script: {
      "tokens.count": (params) => {
        const { texts } = params as { texts: readonly string[] };
        if (texts.length < 1 || texts.length > MAX_TEXTS || texts.some((text) => text.length > MAX_CHARS)) {
          throw fail(AiErrorCode.InvalidInput, `give 1 to ${MAX_TEXTS} texts of at most ${MAX_CHARS} characters`);
        }
        return { method: DEFAULT_TOKEN_COUNT_METHOD, counts: countTexts(texts) };
      },
    },
  };
}
