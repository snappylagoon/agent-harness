/**
 * What a CLI said, in a binding-neutral form: the small union every binding parses its lines into.
 *
 * A binding reads one line of its CLI's output and returns zero or more of these. They keep the CLI's facts and none of
 * its spelling, so the normaliser that turns them into harness signals is written once. A line a binding does not
 * understand is `AiCliUnrecognised` and is kept, never dropped: a new kind of line in a CLI's output must show up.
 *
 * Each value carries a `type` tag (the Python code tells them apart by class).
 */

import type { AiStopReason, AiUsage } from "@agent-harness/core/generation/index";
import type { AiContent } from "@agent-harness/core/Messages";

/** The CLI started a session. */
export type AiCliInit = {
  readonly type: "init";
  readonly sessionId: string;
  readonly model?: string | null;
  readonly version?: string | null;
  readonly permissionMode?: string | null;
};

/** A model message began streaming (only when the CLI streams partial messages). */
export type AiCliMessageStart = {
  readonly type: "message_start";
  readonly messageId: string;
  readonly model?: string | null;
};

export type AiCliTextDelta = { readonly type: "text_delta"; readonly text: string };

export type AiCliReasoningDelta = { readonly type: "reasoning_delta"; readonly text: string };

/**
 * A tool call began in the streaming message: its id and name, before its input is whole (only when the CLI streams
 * partial messages). The call itself is the finished block's (`AiCliBlock`), and it starts when its message is whole.
 */
export type AiCliToolUseStart = { readonly type: "tool_use_start"; readonly toolUseId: string; readonly name: string };

/** One finished block of a model message (a CLI may print one message as several blocks). */
export type AiCliBlock = {
  readonly type: "block";
  readonly messageId: string;
  readonly part: AiContent;
  readonly model?: string | null;
  readonly usage?: AiUsage | null;
};

/** Why the message stopped, and what it cost, as a streaming CLI reports them at its end. */
export type AiCliMessageEnd = {
  readonly type: "message_end";
  readonly stopReason?: AiStopReason | null;
  readonly usage?: AiUsage | null;
  /** What the CLI says the message cost: information, never spend. */
  readonly costUsd?: number | null;
};

/** A streamed message is complete: nothing more will be added to it, and its tool calls are about to run. */
export type AiCliMessageStop = { readonly type: "message_stop" };

/** What a tool the CLI ran returned. */
export type AiCliToolResult = {
  readonly type: "tool_result";
  readonly toolUseId: string;
  readonly output: string;
  readonly isError?: boolean;
};

/** The CLI could not reach its model: no credentials, a refusal, a network failure. */
export type AiCliApiError = { readonly type: "api_error"; readonly message: string };

/** The CLI's last word on the turn. */
export type AiCliResult = {
  readonly type: "result";
  readonly isError: boolean;
  /** `completed`, `max_turns`, `budget`, `api_error`, ... in the binding's own words. */
  readonly kind: string;
  readonly text?: string;
  readonly turns?: number | null;
  readonly costUsd?: number | null;
  readonly permissionDenials?: readonly string[];
  /** The models the CLI says it used, by its own names. */
  readonly models?: readonly string[];
  readonly sessionId?: string | null;
};

/** The CLI reported a title for the session/thread. */
export type AiCliSessionTitle = { readonly type: "session_title"; readonly title: string };

/** A line the binding does not read, with why. */
export type AiCliUnrecognised = { readonly type: "unrecognised"; readonly line: string; readonly why: string };

export type AiCliEvent =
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
