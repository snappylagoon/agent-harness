import type { AiCaller } from "../Caller";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { aiCallError, isAiCallError } from "../generation/Result";
import { AiOperationInputError, answering, messagesOf, transcript } from "./Inputs";
import type { AiOperationInput, AiRedact, TranscriptOptions } from "./Inputs";
import { AiErrorCode } from "../ErrorCodes";

/** What every operation shares: refusing in words, and the data it sends as the user message. */

/** A mistake in what the caller gave, as an error value. */
export function refused(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

/** The input as the transcript a model reads, and the ids of its messages, or why it cannot be read. */
export function conversationOf(
  input: AiOperationInput,
  reading: TranscriptOptions = {},
): { readonly text: string; readonly ids: readonly string[] } | AiCallError {
  try {
    const messages = messagesOf(input);
    return {
      text: transcript(messages, reading),
      ids: messages.map((message) => message.id).filter((id): id is string => id !== null),
    };
  } catch (error) {
    if (error instanceof AiOperationInputError) {
      return refused(AiErrorCode.InvalidRequest, error.message);
    }
    throw error;
  }
}

/** Whom an operation is for: the `caller` it was given, else whom the first of `inputs` that says is answering. */
export function callerOf(
  inputs: readonly (AiOperationInput | null | undefined)[],
  caller?: AiCaller | null,
): AiCaller | null {
  if (caller !== undefined && caller !== null) {
    return caller;
  }
  for (const given of inputs) {
    if (given === null || given === undefined) {
      continue;
    }
    try {
      const found = answering(messagesOf(given));
      if (found !== null) {
        return found;
      }
    } catch (error) {
      if (!(error instanceof AiOperationInputError)) {
        throw error;
      }
    }
  }
  return null;
}

/** What the question is about, as a block of the user message: nothing when there is no context. */
export function backgroundOf(
  context: AiOperationInput | null | undefined,
  reading: TranscriptOptions = {},
): string | AiCallError {
  if (context === null || context === undefined || (Array.isArray(context) && context.length === 0)) {
    return "";
  }
  const read = conversationOf(context, reading);
  if (isAiCallError(read)) {
    return read;
  }
  return `<background>\n${read.text}\n</background>\n\n`;
}

/** How an operation reads its input: its `redact` and `toolResultChars`. */
export function readingOf(options: { readonly redact?: AiRedact | null; readonly toolResultChars?: number }): TranscriptOptions {
  return { redact: options.redact, toolResultChars: options.toolResultChars };
}
