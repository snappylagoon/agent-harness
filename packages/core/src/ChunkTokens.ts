
import { aiIsDisplayOnlyPart } from "./Messages";
import { MESSAGE_OVERHEAD, roughTokenCounter } from "./Tokens";
import type { AiTokenCounter } from "./Tokens";

export const DIGIT_RUN_MIN = 4;
export const DIGIT_RUN_TOKENS = 0.75;
export const LONG_RUN_MIN = 24;
export const LONG_RUN_TOKENS = 0.5;
export const PUNCT_TOKENS: readonly (readonly [number, number])[] = [
  [0.3, 1.2],
  [0.2, 1.0],
  [0.1, 0.7],
  [0, 0.5],
];

export function denseTextTokens(text: string): number {
  let tokens = 0;
  let punctuation = 0;
  let run = 0;
  let hasDigit = false;
  const endRun = (): void => {
    if (run > 0) {
      tokens += hasDigit && run >= DIGIT_RUN_MIN ? DIGIT_RUN_TOKENS * run : run >= LONG_RUN_MIN ? LONG_RUN_TOKENS * run : 0.25 * run;
    }
    run = 0;
    hasDigit = false;
  };
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x80) {
      const digit = code >= 48 && code <= 57;
      if (digit || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95) {
        run += 1;
        hasDigit = hasDigit || digit;
        continue;
      }
      endRun();
      if (code <= 32) {
        tokens += 0.25;
      } else {
        punctuation += 1;
      }
    } else {
      endRun();
      tokens += code < 0x2e80 ? 0.5 : code <= 0xffff ? 1 : 2;
    }
  }
  endRun();
  const share = punctuation / Math.max(1, text.length);
  const price = (PUNCT_TOKENS.find(([from]) => share >= from) as readonly [number, number])[1];
  return Math.ceil(tokens + punctuation * price);
}

export const denseTokenCounter: AiTokenCounter = (messages) => {
  let total = 0;
  for (const message of messages) {
    if (message.content.every((part) => part.kind === "text")) {
      total += MESSAGE_OVERHEAD + message.content.reduce((sum, part) => sum + (part.kind === "text" && !aiIsDisplayOnlyPart(part) ? denseTextTokens(part.text) : 0), 0);
    } else {
      total += roughTokenCounter([message]);
    }
  }
  return total;
};
