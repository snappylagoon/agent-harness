import type { AiCaller } from "../Caller";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { aiCallError, isAiCallError } from "../generation/Result";
import { AiOperationInputError, answering, messagesOf, transcript } from "./Inputs";
import type { AiOperationInput, AiRedact, TranscriptOptions } from "./Inputs";
import { AiErrorCode } from "../ErrorCodes";


export function refused(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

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

export function readingOf(options: { readonly redact?: AiRedact | null; readonly toolResultChars?: number }): TranscriptOptions {
  return { redact: options.redact, toolResultChars: options.toolResultChars };
}
