/**
 * The token estimate the chunker uses by default: `roughTextTokens`' by-character-class count, corrected upward for the text that
 * a model's tokenizer splits finer than prose. A chunk that overflows the model's window is never embedded, so the chunker
 * must not under-count what is dense.
 *
 * Calibrated against `nomic-embed-text` (a WordPiece tokenizer, window 2,048) through Ollama's own `prompt_eval_count`, on
 * 1,000 to 1,500 character samples (real tokens per character, and the estimate against the real count):
 *
 *     kind           real/char    old rough / real    this estimate / real
 *     prose (docs)   0.32-0.34    0.85-0.93           0.92-1.00
 *     code (TS)      0.31-0.32    0.90-0.93           1.00-1.02
 *     JSON           0.52-0.67    0.54-0.72           0.94-1.07
 *     hex            0.72         0.35                1.05
 *     digits         0.63         0.40                1.19
 *     base64         0.72         0.36                1.02
 *     log lines      0.46         0.63                0.96
 *     CJK            1.00         1.00                1.00
 *
 * What is added to the rough count, and why (the constants are named so the calibration can be redone):
 *
 * - an ASCII run of letters and digits that holds a digit and is at least `DIGIT_RUN_MIN` long (an id, a hash, a number, a
 *   timestamp) costs `DIGIT_RUN_TOKENS` a character, not 0.25: tokenizers split them into one to three characters a token;
 * - a letters-only run of at least `LONG_RUN_MIN` characters (a blob, a long path, camelCase chains) costs `LONG_RUN_TOKENS`;
 * - ASCII punctuation costs by how much of the text it is: `PUNCT_TOKENS` is `[share of the characters, tokens a mark]`,
 *   tried from the top. Prose is under a tenth punctuation and keeps 0.5; code is 14 to 20 per cent; JSON 25 to 45.
 *
 * Prose without digit runs and with under a tenth punctuation costs exactly what `roughTextTokens` says. English is *not*
 * discounted: the same prose measures 1.14-1.18 real tokens per rough token on WordPiece, and about 0.8 on a byte-pair
 * tokenizer (qwen3-embedding, a repeated sentence), so no one factor fits both; the 20 per cent margin covers the second,
 * and the drain's adaptive split (`SessionEmbedding.ts`) covers whatever is still over.
 */

import { aiIsDisplayOnlyPart } from "./Messages";
import { MESSAGE_OVERHEAD, roughTokenCounter } from "./Tokens";
import type { AiTokenCounter } from "./Tokens";

/** The shortest run of letters and digits with a digit in it that is priced as an identifier. */
export const DIGIT_RUN_MIN = 4;
/** The tokens a character of such a run costs. */
export const DIGIT_RUN_TOKENS = 0.75;
/** The shortest letters-only run priced as a blob. */
export const LONG_RUN_MIN = 24;
/** The tokens a character of such a run costs. */
export const LONG_RUN_TOKENS = 0.5;
/** `[at least this share of the characters is ASCII punctuation, tokens a mark]`, the first row that holds is used. */
export const PUNCT_TOKENS: readonly (readonly [number, number])[] = [
  [0.3, 1.2],
  [0.2, 1.0],
  [0.1, 0.7],
  [0, 0.5],
];

/** The tokens of `text`, by character class, dearer for identifiers, blobs and punctuation-heavy text. Linear in the text. */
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

/** The chunker's default counter: `denseTextTokens` for a message of text, the rough counter for anything else. */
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
