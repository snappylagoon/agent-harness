/** What the provider bindings share of their errors: the caller's mistake, the wire's, and what a size refusal reads like. */

import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { aiCallError } from "../generation/Result";

export function requestError(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

export function transportError(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Transport, code, message, retryable: true });
}

/**
 * Whether a provider's refusal says the input was too big for the model's window ("Input is too long for this model",
 * "the context length of 4096 was exceeded"). The agent's overflow recovery acts on `context_overflow`, so every binding
 * classifies with this one reading.
 */
export function isContextOverflow(message: string): boolean {
  const lowered = message.toLowerCase();
  return lowered.includes("too long") || (lowered.includes("context") && (lowered.includes("exceed") || lowered.includes("length")));
}
