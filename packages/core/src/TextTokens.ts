import { countTokens } from "gpt-tokenizer/encoding/o200k_base";

// Literal special-token spellings in user input are ordinary text. Models with
// a different vocabulary may report different usage after the request.
const options = { disallowedSpecial: new Set<string>() };
export function promptTokens(text: string): number {
  return countTokens(text, options);
}

/** Compatibility name for the local counter. */
export const roughTextTokens = promptTokens;

export const TokenCountMethod = { Estimate: "estimate", O200kBase: "o200k_base" } as const;
export type TokenCountMethod = (typeof TokenCountMethod)[keyof typeof TokenCountMethod];

export type TextTokenCounter = (text: string) => number;

export const DEFAULT_TOKEN_COUNT_METHOD: TokenCountMethod = TokenCountMethod.O200kBase;

export function countTexts(texts: readonly string[], counter: TextTokenCounter = promptTokens): number[] {
  return texts.map((text) => counter(text));
}
