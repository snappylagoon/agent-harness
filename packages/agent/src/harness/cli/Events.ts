
import type { AiRuntimeUpdate, AiContextMeasurement, AiStopReason, AiUsage } from "@agent-harness/core/generation/index";
import type { TextDeltaPhase } from "@agent-harness/core/TextDeltaPhase";
import type { AiContent } from "@agent-harness/core/Messages";

export type AiCliInit = {
  readonly type: "init";
  readonly sessionId: string;
  readonly model?: string | null;
  readonly version?: string | null;
  readonly permissionMode?: string | null;
};

export type AiCliMessageStart = {
  readonly type: "message_start";
  readonly messageId: string;
  readonly model?: string | null;
};

export type AiCliTextDelta = {
  readonly type: "text_delta";
  readonly text: string;
  readonly index?: number;
  /** The shared wire phase the harness reported for this text; absent keeps the legacy reading (final answer). */
  readonly phase?: TextDeltaPhase;
};

export type AiCliReasoningDelta = { readonly type: "reasoning_delta"; readonly text: string };

export type AiCliToolUseStart = { readonly type: "tool_use_start"; readonly toolUseId: string; readonly name: string };

export type AiCliBlock = {
  readonly type: "block";
  readonly messageId: string;
  readonly part: AiContent;
  readonly model?: string | null;
  readonly usage?: AiUsage | null;
};

export type AiCliMessageEnd = {
  readonly type: "message_end";
  readonly stopReason?: AiStopReason | null;
  readonly usage?: AiUsage | null;
  readonly costUsd?: number | null;
  /** The latest request's prompt size and reported window, when the harness observed them apart from the billed usage. */
  readonly context?: AiContextMeasurement | null;
};

export type AiCliMessageStop = { readonly type: "message_stop" };

export type AiCliToolResult = {
  readonly type: "tool_result";
  readonly toolUseId: string;
  readonly output: string;
  readonly isError?: boolean;
};

export type AiCliApiError = { readonly type: "api_error"; readonly message: string };

export type AiCliResult = {
  readonly type: "result";
  readonly isError: boolean;
  readonly kind: string;
  readonly text?: string;
  readonly turns?: number | null;
  readonly costUsd?: number | null;
  readonly permissionDenials?: readonly string[];
  readonly models?: readonly string[];
  readonly sessionId?: string | null;
};

export type AiCliSessionTitle = { readonly type: "session_title"; readonly title: string };

export type AiCliUnrecognised = { readonly type: "unrecognised"; readonly line: string; readonly why: string };

export type AiCliEvent =
  | { readonly type: "runtime"; readonly update: AiRuntimeUpdate }
  | AiCliInit
  | AiCliMessageStart
  | AiCliTextDelta
  | AiCliReasoningDelta
  | AiCliToolUseStart
  | AiCliBlock
  | AiCliMessageEnd
  | AiCliMessageStop
  | AiCliToolResult
  | AiCliApiError
  | AiCliResult
  | AiCliSessionTitle
  | AiCliUnrecognised;
