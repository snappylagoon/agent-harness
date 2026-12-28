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


const TitleShape = z.object({ title: z.string() });

export { FIRST_SENTENCE, firstSentence } from "./Text";

export const ABOUT_CHARS = 4000;

export type TitleOptions = AiOperationOptions & {
  readonly maxWords?: number;
  readonly language?: string | null;
  readonly about?: string | null;
  readonly aboutChars?: number;
};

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
    return refused(AiErrorCode.InvalidOutput, "the title is empty once its quotes and full stop are removed");
  }
  return AiTitleSchema.parse({ text, usage: answered.usage, address: answered.address, caller: who });
}
