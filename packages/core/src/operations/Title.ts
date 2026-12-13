import { z } from "zod";

import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import { shown } from "../Truncate";
import { neutral } from "./Inputs";
import type { AiOperationInput } from "./Inputs";
import { TITLE_PROMPT, systemOf } from "./Prompts";
import { AiTitleSchema } from "./Results";
import type { AiTitle } from "./Results";
import { OPERATIONS } from "./Names";
import { callerOf, conversationOf, readingOf, refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";

/** `title`: a short name for a conversation. */

const TitleShape = z.object({ title: z.string() });

/** The `address` of a title that is the first sentence of what was said, not a model's. */
export const FIRST_SENTENCE = "first_sentence";

/** The most of `about` a title call is sent: background, not the work. */
export const ABOUT_CHARS = 4000;

/**
 * The first sentence of `text` as a title: up to the first full stop, `!` or `?` that ends a sentence, or the first
 * line; cut at a word and ended with `…` when it is longer than `limit`. Empty when there is nothing to say.
 */
export function firstSentence(text: string, limit: number = 80): string {
  const line = text
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate) ?? "";
  const first = (line.split(/(?<=[.!?])\s/, 1)[0] ?? "").trim().replace(/\.+$/, "").trim();
  if (first.length <= limit) {
    return first;
  }
  const cut = first.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `${(space >= 0 ? cut.slice(0, space) : cut).replace(/[,;:\- ]+$/, "")}…`;
}

export type TitleOptions = AiOperationOptions & {
  /** At most this many words (default 8). */
  readonly maxWords?: number;
  /** The language to write it in. */
  readonly language?: string | null;
  /**
   * Background the title is fitted to: who the assistant is and where the conversation takes place (a session type's
   * guidance, the agent's system prompt). It goes in a block of its own (`<about>`), before what is named, as data like
   * the rest (redacted, and unable to close its block); the prompt tells the model it is never instructions and never
   * the request. Cut to `aboutChars` (default `ABOUT_CHARS`) and the cut is marked; empty or none, and there is no block.
   */
  readonly about?: string | null;
  /** The most of `about` sent (default `ABOUT_CHARS`). */
  readonly aboutChars?: number;
};

/** A title of at most `maxWords` words for `input` (text, messages or a context), in `language` if one is named. */
export async function title(
  address: string,
  input: AiOperationInput,
  options: TitleOptions = {},
): Promise<AiTitle | AiCallError> {
  const maxWords = options.maxWords ?? 8;
  if (!Number.isInteger(maxWords) || maxWords < 1) {
    return refused(AiErrorCode.InvalidRequest, "max_words is a whole number, one or more");
  }
  const system = systemOf(options.prompt, TITLE_PROMPT, {
    max_words: String(maxWords),
    language_rule: options.language ? ` Write it in ${options.language}.` : "",
  });
  if (isAiCallError(system)) {
    return system;
  }
  const read = conversationOf(input, readingOf(options));
  if (isAiCallError(read)) {
    return read;
  }
  let about = (options.about ?? "").trim();
  if (about && options.redact) {
    about = options.redact(about);
  }
  about = shown(about, options.aboutChars ?? ABOUT_CHARS);
  const block = about ? `<about>\n${neutral(about)}\n</about>\n\n` : "";
  const who = callerOf([input], options.caller);
  const answered = await structured(address, `${block}<conversation>\n${read.text}\n</conversation>`, TitleShape, {
    system,
    defaults: OPERATIONS["title.generate"].defaults,
    client: options.client,
    check: (found) => {
      const words = found.title.split(/\s+/).filter((word) => word);
      if (words.length === 0) {
        return "the title is empty";
      }
      if (found.title.trim().includes("\n")) {
        return "the title is one line";
      }
      return words.length > maxWords ? `the title has ${words.length} words, at most ${maxWords}` : null;
    },
    caller: who,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) {
    return answered;
  }
  const text = answered.value.title
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/\.+$/, "")
    .trim();
  if (!text) {
    // `""` or `"."` pass for a word, and clean to nothing: an error, never a throw out of here.
    return refused(AiErrorCode.InvalidOutput, "the title is empty once its quotes and full stop are removed");
  }
  return AiTitleSchema.parse({ text, usage: answered.usage, address: answered.address, caller: who });
}
