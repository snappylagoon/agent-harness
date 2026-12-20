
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

export const TokenCountMethod = { Estimate: "estimate" } as const;
export type TokenCountMethod = (typeof TokenCountMethod)[keyof typeof TokenCountMethod];

export type TextTokenCounter = (text: string) => number;

export const DEFAULT_TOKEN_COUNT_METHOD: TokenCountMethod = TokenCountMethod.Estimate;

export function countTexts(texts: readonly string[], counter: TextTokenCounter = roughTextTokens): number[] {
  return texts.map((text) => counter(text));
}
