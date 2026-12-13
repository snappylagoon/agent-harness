import type { AiErrorCode } from "@agent-harness/core";

/** A terminal refusal: a code of the protocol's error table, spelled by `AiErrorCode` (the API maps any error with a known `code`). */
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
