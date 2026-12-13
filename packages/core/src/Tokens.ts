/**
 * About how many tokens a conversation is: the estimate that decides when it is compacted.
 *
 * A trigger, not an invoice. The provider's own count of the last call is the base wherever it is known (`Context.ts` in the
 * agent package); this is only what is counted without one: a new conversation, a history loaded from storage, what was
 * appended since the last call. It is a seam: `AiTokenCounter` is what a caller with a real tokenizer gives
 * `Summarize` (`counter`), and `roughTokenCounter` is the default.
 *
 * The rough count is by character class, not a flat four characters a token (which is right for English prose, about 25% low
 * for code and JSON, and far too low for Chinese, Japanese and Korean, which are about a token a character):
 *
 * - letters, digits and white space: a quarter token each;
 * - other ASCII (punctuation, brackets, operators: what JSON and code are full of): half a token each;
 * - other characters below U+2E80 (accented Latin, Cyrillic, Greek, Arabic, Hebrew): half a token;
 * - the rest of the BMP (CJK, Hangul, kana, full width forms): one token;
 * - above the BMP (emoji, rare scripts): two tokens a code point;
 * - an image or other file: `FILE_TOKENS`, whatever it holds (its bytes are never counted as text); a PDF or a long audio
 *   file is dearer, one token for every `FILE_BYTES_PER_TOKEN` bytes above that when its bytes are inline;
 * - each message: `MESSAGE_OVERHEAD` for its role and framing.
 */

import { assertNever } from "@agent-harness/protocol/Never";
import { AiFileMedium } from "./Media";
import { aiFileMedium } from "./Messages";
import type { AiContent, AiMessage } from "./Messages";

/** Counts the tokens `messages` would be, as sent. */
export type AiTokenCounter = (messages: readonly AiMessage[]) => number;

/** What one image costs (providers charge by size; a megapixel is about this much). */
export const FILE_TOKENS = 1_600;
/** Bytes of an inline document, audio or video file that cost one token, above `FILE_TOKENS`. */
export const FILE_BYTES_PER_TOKEN = 40;
/** The framing of a message. */
export const MESSAGE_OVERHEAD = 4;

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

export function partTokens(part: AiContent): number {
  switch (part.kind) {
    case "text":
    case "reasoning":
      return roughTextTokens(part.text);
    case "tool_use":
      return roughTextTokens(part.name) + roughTextTokens(JSON.stringify(part.input));
    case "tool_result":
      return roughTextTokens(part.output);
    case "file": {
      if (aiFileMedium(part) === AiFileMedium.Image || part.source.kind !== "bytes") {
        return FILE_TOKENS;
      }
      return Math.max(FILE_TOKENS, Math.ceil(part.source.data.length / FILE_BYTES_PER_TOKEN));
    }
    case "embedding":
    case "cache_point":
    case "extension":
      // a response, a hint and a record kept in the transcript are not sent as text
      return 0;
    default:
      return assertNever(part, "content part");
  }
}

/** The tokens of one message, as the model would be sent it (a message that is not sent is none). */
export function roughMessageTokens(message: AiMessage): number {
  if (!message.role.sent) {
    return 0;
  }
  let total = MESSAGE_OVERHEAD;
  for (const part of message.content) {
    total += partTokens(part);
  }
  return total;
}

/** The default `AiTokenCounter`. */
export const roughTokenCounter: AiTokenCounter = (messages) => {
  let total = 0;
  for (const message of messages) {
    total += roughMessageTokens(message);
  }
  return total;
};

/** The estimated tokens of a context by who wrote them (`roughContextShares`). */
export type AiContextShares = {
  /** The system prompt. */
  readonly system: number;
  /** What the person wrote (text and files, and the framing of each message). */
  readonly user: number;
  /** What the model said (text and reasoning, and the framing of each message). */
  readonly assistant: number;
  /** The model's tool calls (name and input). */
  readonly toolCall: number;
  /** What the tools answered. */
  readonly toolResult: number;
  /** The tool definitions the request carries. */
  readonly toolDefinitions: number;
};

/**
 * What a request is made of, by kind, with the same rough count as `roughMessageTokens`. A part counts for its own kind (a tool call
 * and a tool result are never a user's or an assistant's text); the rest of a message goes to its role. The total is the sum of the
 * shares, and for a request with no tool definitions and no unsent roles it is `roughTokenCounter` of the messages and the system prompt.
 */
export function roughContextShares(system: AiMessage | null, messages: readonly AiMessage[], tools: readonly unknown[] = []): AiContextShares {
  const shares = { system: 0, user: 0, assistant: 0, toolCall: 0, toolResult: 0, toolDefinitions: 0 };
  const roleKey = (message: AiMessage): "system" | "user" | "assistant" | "toolResult" => {
    switch (message.role.value) {
      case "system":
        return "system";
      case "assistant":
        return "assistant";
      case "tool":
        return "toolResult";
      default:
        // `user`, and any role a binding names that this count has no share for
        return "user";
    }
  };
  for (const message of system === null ? messages : [system, ...messages]) {
    if (!message.role.sent) {
      continue;
    }
    const own = roleKey(message);
    shares[own] += MESSAGE_OVERHEAD;
    for (const part of message.content) {
      const key = part.kind === "tool_use" ? "toolCall" : part.kind === "tool_result" ? "toolResult" : own;
      shares[key] += partTokens(part);
    }
  }
  shares.toolDefinitions = tools.length === 0 ? 0 : roughTextTokens(JSON.stringify(tools));
  return shares;
}
