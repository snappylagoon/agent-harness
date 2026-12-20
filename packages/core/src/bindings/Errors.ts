
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { aiCallError } from "../generation/Result";

export function requestError(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

export function transportError(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Transport, code, message, retryable: true });
}

export function isContextOverflow(message: string): boolean {
  const lowered = message.toLowerCase();
  return lowered.includes("too long") || (lowered.includes("context") && (lowered.includes("exceed") || lowered.includes("length")));
}
