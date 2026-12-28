import type { z } from "zod";
import { aiToolError, type AiToolError, type AiToolErrorKind } from "./Contract";

export class AiToolFailure extends Error {
  readonly error: AiToolError;

  constructor(kind: AiToolErrorKind, code: string, message: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.name = "AiToolFailure";
    this.error = aiToolError(kind, code, message, options.retryable ?? false);
  }
}

export function validationMessage(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.map(String).join(".") || "input"}: ${issue.message}`).join("; ");
}
