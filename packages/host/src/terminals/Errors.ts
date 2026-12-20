import type { AiErrorCode } from "@agent-harness/core";

export class TerminalError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly detail: Readonly<Record<string, unknown>> | null = null,
  ) {
    super(message);
    this.name = "TerminalError";
  }
}
