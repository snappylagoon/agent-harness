/**
 * The one shared text counter: the tokens of a text by character class (the rule is in the comment of `Tokens.ts`). It is an ESTIMATE: the app has no real
 * tokenizer. This file has no imports so that the app's demo world can use the same counter as the host.
 */

/** The tokens of `text`, by character class (see the module comment). */
export function roughTextTokens(text: string): number {
  let quarters = 0;
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x80) {
      const word = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code <= 32;
      quarters += word ? 1 : 2;
    } else if (code < 0x2e80) {
      quarters += 2;
    } else if (code <= 0xffff) {
      quarters += 4;
    } else {
      quarters += 8;
    }
  }
  return Math.ceil(quarters / 4);
}

/**
 * How a count of tokens was made. Only `estimate` exists: the app has no real tokenizer. A real counter adds a member here (for example
 * `exact`) and replaces `roughTextTokens` behind `countTexts`; the `tokens.count` operation and the rows that carry a count keep their shape.
 */
export const TokenCountMethod = { Estimate: "estimate" } as const;
export type TokenCountMethod = (typeof TokenCountMethod)[keyof typeof TokenCountMethod];

/** Counts one text. The seam for a real tokenizer: a caller gives `countTexts` its own. */
export type TextTokenCounter = (text: string) => number;

/** The method of the counter `countTexts` uses by default. */
export const DEFAULT_TOKEN_COUNT_METHOD: TokenCountMethod = TokenCountMethod.Estimate;

/** The tokens of each text, in order: the one shared counter for skills, tools and the `tokens.count` operation. An ESTIMATE unless `counter` is a real tokenizer. */
export function countTexts(texts: readonly string[], counter: TextTokenCounter = roughTextTokens): number[] {
  return texts.map((text) => counter(text));
}
