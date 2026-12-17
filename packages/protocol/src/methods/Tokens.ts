import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Count } from "../wire/Primitives";
import { TokenCountMethodWire } from "../wire/Views";

/** The most texts one call counts, and the longest one text (characters). */
export const TOKENS_COUNT_MAX_TEXTS = 100;
export const TOKENS_COUNT_MAX_CHARS = 500_000;

/**
 * Counting tokens. There is no real tokenizer yet: the answer is an ESTIMATE (`method: "estimate"`). A real counter replaces the estimator behind this
 * method (`countTexts` in `packages/core/src/Tokens.ts`) and the shape stays.
 */
export const tokens = methodsOf([
  defineMethod({
    method: "tokens.count",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/tokens/count`, status: 200 },
    summary: "Count the tokens of some texts with the host's one counter: an estimate, never exact. The counts have the order and the length of the texts. No model is called",
    params: z.strictObject({
      texts: z.array(z.string().max(TOKENS_COUNT_MAX_CHARS)).min(1).max(TOKENS_COUNT_MAX_TEXTS).meta({ description: `1 to ${TOKENS_COUNT_MAX_TEXTS} texts, each at most ${TOKENS_COUNT_MAX_CHARS} characters` }),
    }),
    result: z.object({
      method: TokenCountMethodWire,
      counts: z.array(Count).meta({ description: "The tokens of each text, in the order of `texts`" }),
    }),
    errors: ["invalid_input"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
