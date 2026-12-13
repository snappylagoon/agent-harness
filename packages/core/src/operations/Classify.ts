import { z } from "zod";

import { repr } from "../Base";
import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import { neutral } from "./Inputs";
import type { AiOperationInput, TranscriptOptions } from "./Inputs";
import { CLASSIFY_PROMPT, DECIDE_PROMPT, systemOf } from "./Prompts";
import { AiClassificationSchema, AiDecisionSchema } from "./Results";
import type { AiClassification, AiDecision } from "./Results";
import { OPERATIONS } from "./Names";
import { backgroundOf, callerOf, conversationOf, readingOf, refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";

/** `classify` and `decide`: choose one label for a text, or answer a yes/no question. */

const LabelSchema = z.object({ label: z.string(), reason: z.string().default("") });

const YesSchema = z.object({
  answer: z.preprocess((value) => {
    if (typeof value === "boolean") {
      return value ? "yes" : "no";
    }
    return typeof value === "string" ? value.trim().toLowerCase() : value;
  }, z.enum(["yes", "no"])),
  reason: z.string().default(""),
});

export type ClassifyOptions = AiOperationOptions & {
  /** One or more distinct, non-empty strings. */
  readonly labels: readonly string[];
  /** The label to give when none fits (it must be one of `labels`). */
  readonly fallback?: string | null;
  /** What `input` is about, if it needs it. */
  readonly context?: AiOperationInput | null;
  /** Extra instruction for the model. */
  readonly guidance?: string;
};

/** The one of `labels` that fits `input` (text, messages or a context), and why. */
export async function classify(
  address: string,
  input: AiOperationInput,
  options: ClassifyOptions,
): Promise<AiClassification | AiCallError> {
  const names = [...options.labels];
  const fallback = options.fallback ?? null;
  if (
    names.length === 0 ||
    names.some((name) => typeof name !== "string" || !name.trim()) ||
    new Set(names).size !== names.length
  ) {
    return refused(AiErrorCode.InvalidRequest, "labels are one or more distinct, non-empty strings");
  }
  if (fallback !== null && !names.includes(fallback)) {
    return refused(AiErrorCode.InvalidRequest, `the fallback ${repr(fallback)} is not one of the labels`);
  }
  const guidance = options.guidance ?? "";
  const system = systemOf(options.prompt, CLASSIFY_PROMPT, {
    labels: names.map((name) => `"${name}"`).join(", "),
    fallback_rule: fallback !== null ? ` If none fits, choose "${fallback}".` : "",
    guidance: guidance ? ` ${guidance}` : "",
  });
  if (isAiCallError(system)) {
    return system;
  }
  const background = backgroundOf(options.context, readingOf(options));
  if (isAiCallError(background)) {
    return background;
  }
  const text = textOf(input, readingOf(options));
  if (isAiCallError(text)) {
    return text;
  }
  const who = callerOf([input, options.context], options.caller);
  const answered = await structured(address, `${background}<text>\n${text}\n</text>`, LabelSchema, {
    system,
    defaults: OPERATIONS["decisions.classify"].defaults,
    client: options.client,
    check: (found) =>
      names.includes(found.label) ? null : `label must be one of ${repr(names)}, not ${repr(found.label)}`,
    caller: who,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) {
    return answered;
  }
  return AiClassificationSchema.parse({
    label: answered.value.label,
    reason: answered.value.reason,
    usage: answered.usage,
    address: answered.address,
    caller: who,
  });
}

export type DecideOptions = AiOperationOptions & {
  /** What the question is about, if it is about something. */
  readonly context?: AiOperationInput | null;
  readonly guidance?: string;
};

/** Whether the answer to `question` is yes, given `context` if it is about something. Read `result.yes`. */
export async function decide(
  address: string,
  question: string,
  options: DecideOptions = {},
): Promise<AiDecision | AiCallError> {
  if (typeof question !== "string" || !question.trim()) {
    return refused(AiErrorCode.InvalidRequest, "a decision needs a question");
  }
  const guidance = options.guidance ?? "";
  const system = systemOf(options.prompt, DECIDE_PROMPT, { guidance: guidance ? ` ${guidance}` : "" });
  if (isAiCallError(system)) {
    return system;
  }
  const background = backgroundOf(options.context, readingOf(options));
  if (isAiCallError(background)) {
    return background;
  }
  const who = callerOf([options.context], options.caller);
  const asked = neutral(options.redact ? options.redact(question) : question);
  const answered = await structured(address, `${background}<question>\n${asked}\n</question>`, YesSchema, {
    system,
    defaults: OPERATIONS["decisions.decide"].defaults,
    client: options.client,
    caller: who,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) {
    return answered;
  }
  return AiDecisionSchema.parse({
    yes: answered.value.answer === "yes",
    reason: answered.value.reason,
    usage: answered.usage,
    address: answered.address,
    caller: who,
  });
}

/** Free text as it is; messages or a context as the transcript. */
function textOf(input: AiOperationInput, reading: TranscriptOptions): string | AiCallError {
  if (typeof input === "string") {
    return neutral(reading.redact ? reading.redact(input) : input);
  }
  const read = conversationOf(input, reading);
  return isAiCallError(read) ? read : read.text;
}
