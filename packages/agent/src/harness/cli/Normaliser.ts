/**
 * The normaliser: what a CLI said (`AiCliEvent`s) becomes what a harness reports (`AiHarnessSignal`s).
 *
 * Written once for every binding. It builds one assistant message from the blocks a CLI prints for it (a CLI may print one
 * message as several lines), streams deltas without adding them to a message twice (a tool call beginning is one too,
 * `tool_use_start`, so a reader shows it before its input is whole), starts a tool call when its message is complete and
 * ends it from the result the CLI printed, and decides how the turn ended from the CLI's last word, the
 * exit of the process and what it said on stderr. It never invents a stop reason the CLI did not report.
 *
 * The end is held until the process has exited (`finish`), because an exit code that disagrees with a clean result is a
 * failure, and only the exit says so. Just before it, what the CLI said of the run as a whole (its session id, its version,
 * the models it used, its cost) is reported once (`AiHarnessReported`). A CLI stopped at its deadline before it printed a
 * result ends the turn `exhausted` (seconds): the turn's time ran out, whichever clock saw it first.
 */

import {
  assertNever,
  type AiCallError,
  AiStopReason,
  AiTurnSchema,
  AiUsageSchema,
  AiMessageSchema,
  AiRole,
  AiErrorCode,
} from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { AiReasoningDelta, AiTextDelta, AiToolUseStart, AiUsage } from "@agent-harness/core/generation/index";
import type { AiContent, AiToolUse } from "@agent-harness/core/Messages";
import { AiToolErrorKind, aiToolCompleted, aiToolFailed, aiToolError } from "../../tools/Contract";
import { AiBudgetDimension } from "../../records/Context";
import { AiCauseCode, turnCause } from "../../records/Cause";
import { AiTurnOutcome } from "../../records/Outcome";
import {
  aiHarnessEnd,
  aiHarnessReported,
  aiModelDelta,
  aiModelFailure,
  aiModelFinished,
  aiModelStarted,
  aiSessionTitled,
  aiToolEnded,
  aiToolStarted,
} from "../Signals";
import type { AiHarnessEnd, AiHarnessReported, AiHarnessSignal } from "../Signals";
import type { AiCliEvent, AiCliResult, AiCliToolResult, AiCliUnrecognised } from "./Events";
import type { AiCliExit } from "./Process";

const NO_USAGE: AiUsage = AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 });

function failure(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

export class Normaliser {
  /** Where the CLI's answers are said to run (updated by what the CLI reports). */
  address: string;

  /** Where the CLI was started to run, as its route describes it. */
  readonly route: string | null;

  /** What the CLI said each of its messages ran on, first seen first. */
  readonly models: string[] = [];

  readonly flushedUses = new Set<string>();

  sessionId: string | null = null;

  version: string | null = null;

  readonly unrecognised: AiCliUnrecognised[] = [];

  result: AiCliResult | null = null;

  // what its messages said they cost, when its result does not say
  private cost: number | null = null;

  // whether a call to this tool starts when its message is whole (not: it waits for a person)
  private readonly starts: (name: string) => boolean;

  // the id this message has in the transcript: unique within the turn
  private id: string | null = null;

  // the id the CLI gave it, which a CLI may give to more than one message
  private raw: string | null = null;

  private readonly used = new Map<string, number>();

  private parts: AiContent[] = [];

  private usage: AiUsage | null = null;

  private stop: AiStopReason | null = null;

  private apiError: string | null = null;

  private index = 0;

  constructor(options: { address: string; starts?: (name: string) => boolean; route?: string | null }) {
    this.address = options.address;
    this.starts = options.starts ?? ((): boolean => true);
    this.route = options.route ?? null;
  }

  /** The signals these events are, in order. */
  feed(events: readonly AiCliEvent[]): AiHarnessSignal[] {
    const out: AiHarnessSignal[] = [];
    for (const event of events) {
      out.push(...this.one(event));
    }
    return out;
  }

  private one(event: AiCliEvent): AiHarnessSignal[] {
    switch (event.type) {
      case "init": {
        this.sessionId = event.sessionId || this.sessionId;
        this.version = event.version || this.version;
        this.address = event.model || this.address;
        this.ranOn(event.model);
        return [];
      }
      case "message_start": {
        this.ranOn(event.model);
        const out = this.flush();
        this.begin(event.messageId);
        return [...out, aiModelStarted(this.id ?? event.messageId, event.model || this.address)];
      }
      case "text_delta":
        return this.delta({ kind: "text", index: this.index, text: event.text });
      case "reasoning_delta":
        return this.delta({ kind: "reasoning", index: this.index, text: event.text, signature: null, redactedData: null });
      case "tool_use_start": {
        // shown as it begins; the call is made from the finished block
        if (!event.toolUseId || !event.name) {
          return [];
        }
        return this.delta({ kind: "tool_use_start", index: this.index, toolUseId: event.toolUseId, name: event.name });
      }
      case "block": {
        this.ranOn(event.model);
        const out: AiHarnessSignal[] = [];
        if (event.messageId !== this.raw) {
          // a CLI that streams nothing: the first block starts the message
          out.push(...this.flush());
          this.begin(event.messageId);
          out.push(aiModelStarted(this.id ?? event.messageId, event.model || this.address));
        }
        this.parts.push(event.part);
        this.usage = event.usage ?? this.usage;
        return out;
      }
      case "message_end": {
        this.stop = event.stopReason ?? this.stop;
        this.usage = event.usage ?? this.usage;
        if (event.costUsd !== undefined && event.costUsd !== null) {
          this.cost = (this.cost ?? 0) + event.costUsd;
        }
        return [];
      }
      case "message_stop":
        // whole: its tool calls are about to run, and a person may be asked first
        return this.flush();
      case "tool_result":
        return [...this.flush(), ...Normaliser.toolResult(event)];
      case "api_error": {
        this.apiError = event.message;
        return [
          ...this.flush(),
          aiModelFailure(failure(AiErrorCode.CliApiError, event.message)),
        ];
      }
      case "result": {
        this.result = event;
        this.sessionId = event.sessionId || this.sessionId;
        for (const model of event.models ?? []) {
          this.ranOn(model);
        }
        return this.flush();
      }
      case "session_title": {
        const title = event.title.trim();
        return title === "" ? [] : [aiSessionTitled(title)];
      }
      case "unrecognised": {
        this.unrecognised.push(event);
        return [];
      }
      default:
        return assertNever(event, "cli event");
    }
  }

  private ranOn(model: string | null | undefined): void {
    if (model && !this.models.includes(model)) {
      this.models.push(model);
    }
  }

  // ── a message ──────────────────────────────────────────────────────────────

  /**
   * A new message. A CLI may give the same id to the messages before and after a tool ran (Claude Code did, with
   * Sonnet 5.5), and a transcript holds each id once: the later ones are numbered.
   */
  private begin(messageId: string): void {
    const seen = this.used.get(messageId) ?? 0;
    this.used.set(messageId, seen + 1);
    this.raw = messageId;
    this.id = seen === 0 ? messageId : `${messageId}#${seen + 1}`;
    this.parts = [];
    this.usage = null;
    this.stop = null;
    this.index = 0;
  }

  private delta(delta: AiTextDelta | AiReasoningDelta | AiToolUseStart): AiHarnessSignal[] {
    return this.id !== null ? [aiModelDelta(this.id, delta)] : [];
  }

  /** The message built so far as a finished call, and its tool calls started. */
  private flush(): AiHarnessSignal[] {
    if (this.id === null || this.parts.length === 0) {
      this.id = null;
      this.raw = null;
      return [];
    }
    const message = AiMessageSchema.parse({ id: this.id, role: AiRole.ASSISTANT, content: this.parts });
    const uses = this.parts.filter((part): part is AiToolUse => part.kind === "tool_use");
    let stop = this.stop ?? (uses.length > 0 ? AiStopReason.ToolUse : AiStopReason.EndTurn);
    if (uses.length > 0 && stop !== AiStopReason.ToolUse) {
      // a message that asks for tools stopped to ask
      stop = AiStopReason.ToolUse;
    }
    const generation = AiTurnSchema.parse({ message, stopReason: stop, usage: this.usage ?? NO_USAGE });
    this.id = null;
    this.raw = null;
    this.parts = [];
    for (const use of uses) {
      this.flushedUses.add(use.toolUseId);
    }
    return [
      aiModelFinished(generation),
      ...uses.filter((use) => this.starts(use.name)).map((use) => aiToolStarted(use.toolUseId)),
    ];
  }

  /**
   * The signals that make the call `toolUseId` exist: none when it already does, the message it is in when that is
   * still being built, and `null` when the CLI has not printed it yet.
   */
  flushFor(toolUseId: string): AiHarnessSignal[] | null {
    if (this.flushedUses.has(toolUseId)) {
      return [];
    }
    if (this.parts.some((part) => part.kind === "tool_use" && part.toolUseId === toolUseId)) {
      return this.flush();
    }
    return null;
  }

  // ── a tool ─────────────────────────────────────────────────────────────────

  private static toolResult(event: AiCliToolResult): AiHarnessSignal[] {
    if (!event.isError) {
      return [aiToolEnded(event.toolUseId, aiToolCompleted(event.output))];
    }
    const error = aiToolError(AiToolErrorKind.Target, "tool_error", event.output, false);
    return [aiToolEnded(event.toolUseId, aiToolFailed(error))];
  }

  // ── the end ────────────────────────────────────────────────────────────────

  /** What is left when the process has exited: any message still open, what the CLI said of the run, and how the turn ended. */
  finish(exit: AiCliExit): AiHarnessSignal[] {
    return [...this.flush(), this.report(), this.end(exit)];
  }

  /** What the CLI said of the run as a whole, so far. */
  report(): AiHarnessReported {
    const result = this.result;
    return aiHarnessReported({
      sessionId: this.sessionId,
      version: this.version,
      models: [...this.models],
      route: this.route,
      turns: result?.turns ?? null,
      costUsd: result !== null && result.costUsd !== undefined && result.costUsd !== null ? result.costUsd : this.cost,
    });
  }

  private end(exit: AiCliExit): AiHarnessEnd {
    if (exit.timedOut && this.result === null) {
      // a result already printed is the answer, whatever the process did after
      return aiHarnessEnd(AiTurnOutcome.Exhausted, {
        exhaustedBy: AiBudgetDimension.Seconds,
        reason: "the CLI did not finish in time and was stopped",
        cause: turnCause(
          AiCauseCode.BudgetSeconds,
          "The CLI did not finish in time and was stopped: raise max_seconds, or ask for less at once.",
          { source: "harness.cli", detail: { dimension: "seconds", exit_code: exit.code } },
        ),
      });
    }
    const result = this.result;
    if (result === null) {
      const tail = exit.stderr.trim();
      return aiHarnessEnd(AiTurnOutcome.Failed, {
        error: failure(AiErrorCode.CliNoResult,
          `the CLI ended (exit code ${exit.code}) without a result${tail ? `: ${tail}` : ""}`,
        ),
      });
    }
    if (result.kind === "max_turns") {
      // the CLI's own turn limit: the steps, as the graph's
      return aiHarnessEnd(AiTurnOutcome.Exhausted, {
        exhaustedBy: AiBudgetDimension.Steps,
        cause: turnCause(
          AiCauseCode.BudgetSteps,
          `Out of steps: the CLI used its ${result.turns || "allowed"} turns. Raise max_steps, or ask for less.`,
          {
            source: "harness.cli",
            detail: { dimension: "steps", spent: result.turns ?? null, cli_result: "error_max_turns" },
          },
        ),
      });
    }
    if (result.kind === "budget") {
      // its `max_budget_usd`: the cost, exhausted as the graph's is
      return aiHarnessEnd(AiTurnOutcome.Exhausted, {
        exhaustedBy: AiBudgetDimension.Cost,
        cause: turnCause(
          AiCauseCode.BudgetCost,
          "Out of budget: the CLI reached its cost limit. Raise max_cost_usd.",
          {
            source: "harness.cli",
            detail: { dimension: "cost", spent: result.costUsd ?? null, cli_result: "error_max_budget_usd" },
          },
        ),
      });
    }
    if (result.isError) {
      const message = this.apiError || result.text || result.kind;
      return aiHarnessEnd(AiTurnOutcome.Failed, { error: failure(`cli_${result.kind}`, message) });
    }
    if (exit.code !== 0 && exit.code !== null) {
      return aiHarnessEnd(AiTurnOutcome.Failed, {
        error: failure(AiErrorCode.CliExitCode, `the CLI reported success and exited with ${exit.code}`),
      });
    }
    return aiHarnessEnd(AiTurnOutcome.Completed);
  }
}
