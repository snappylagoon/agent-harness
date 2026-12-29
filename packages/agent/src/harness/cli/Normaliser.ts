
import { assertNever } from "@agent-harness/protocol/Never";
import type { AiCallError } from "@agent-harness/core/Authoring";
import { AiStopReason, AiTurnSchema, AiUsageSchema } from "@agent-harness/core/Authoring";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Authoring";
import { AiErrorCode } from "@agent-harness/core/Authoring";
import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import { aiCallError } from "@agent-harness/core/Authoring";
import type { AiContextMeasurement, AiReasoningDelta, AiTextDelta, AiToolUseStart, AiUsage } from "@agent-harness/core/Authoring";
import type { AiContent, AiToolUse } from "@agent-harness/core/Authoring";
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
  address: string;

  readonly route: string | null;

  readonly resumeNote: string | null;

  readonly models: string[] = [];

  readonly flushedUses = new Set<string>();

  sessionId: string | null = null;

  version: string | null = null;

  readonly unrecognised: AiCliUnrecognised[] = [];

  result: AiCliResult | null = null;

  private cost: number | null = null;

  private readonly starts: (name: string) => boolean;

  private id: string | null = null;

  private raw: string | null = null;

  private readonly used = new Map<string, number>();

  private parts: AiContent[] = [];

  private usage: AiUsage | null = null;

  private stop: AiStopReason | null = null;

  private apiError: string | null = null;

  private context: AiContextMeasurement | null = null;

  /** The model address the turn asked for, before the harness reports its own model on `init`. */
  private readonly requestedAddress: string;


  constructor(options: { address: string; starts?: (name: string) => boolean; route?: string | null; resumeNote?: string | null }) {
    this.address = options.address;
    this.requestedAddress = options.address;
    this.starts = options.starts ?? ((): boolean => true);
    this.route = options.route ?? null;
    this.resumeNote = options.resumeNote ?? null;
  }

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
        return this.sessionId === null ? [] : [this.report()];
      }
      case "message_start": {
        this.ranOn(event.model);
        const out = this.flush();
        this.begin(event.messageId);
        return [...out, aiModelStarted(this.id ?? event.messageId, event.model || this.address)];
      }
      case "text_delta":
        return this.delta({
          kind: "text",
          index: event.index ?? 0,
          text: event.text,
          ...(event.phase === undefined ? {} : { phase: event.phase }),
        });
      case "reasoning_delta":
        return this.delta({ kind: "reasoning", index: 0, text: event.text, signature: null, redactedData: null });
      case "tool_use_start": {
        if (!event.toolUseId || !event.name) {
          return [];
        }
        return this.delta({ kind: "tool_use_start", index: 0, toolUseId: event.toolUseId, name: event.name });
      }
      case "block": {
        this.ranOn(event.model);
        const out: AiHarnessSignal[] = [];
        if (event.messageId !== this.raw) {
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
        if (event.context !== undefined && event.context !== null) {
          this.context = this.measurement(event.context);
        }
        if (event.costUsd !== undefined && event.costUsd !== null) {
          this.cost = (this.cost ?? 0) + event.costUsd;
        }
        return [];
      }
      case "message_stop":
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
      case "runtime":
        return [{ signal: "runtime", update: event.update, sessionId: this.sessionId }];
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


  private begin(messageId: string): void {
    const seen = this.used.get(messageId) ?? 0;
    this.used.set(messageId, seen + 1);
    this.raw = messageId;
    this.id = seen === 0 ? messageId : `${messageId}#${seen + 1}`;
    this.parts = [];
    this.usage = null;
    this.stop = null;
    this.context = null;
  }

  /** The measurement with the route and harness session that identify it, when the harness gave none of its own. */
  private measurement(context: AiContextMeasurement): AiContextMeasurement {
    return {
      inputTokens: context.inputTokens,
      windowTokens: context.windowTokens ?? null,
      route: context.route ?? (this.requestedAddress !== "" ? this.requestedAddress : this.address !== "" ? this.address : null),
      harnessSessionId: context.harnessSessionId ?? this.sessionId,
    };
  }

  private delta(delta: AiTextDelta | AiReasoningDelta | AiToolUseStart): AiHarnessSignal[] {
    return this.id !== null ? [aiModelDelta(this.id, delta)] : [];
  }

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
      stop = AiStopReason.ToolUse;
    }
    const generation = AiTurnSchema.parse({ message, stopReason: stop, usage: this.usage ?? NO_USAGE });
    const context = this.context;
    this.id = null;
    this.raw = null;
    this.parts = [];
    this.context = null;
    for (const use of uses) {
      this.flushedUses.add(use.toolUseId);
    }
    return [
      aiModelFinished(generation, context),
      ...uses.filter((use) => this.starts(use.name)).map((use) => aiToolStarted(use.toolUseId)),
    ];
  }

  flushFor(toolUseId: string): AiHarnessSignal[] | null {
    if (this.flushedUses.has(toolUseId)) {
      return [];
    }
    if (this.parts.some((part) => part.kind === "tool_use" && part.toolUseId === toolUseId)) {
      return this.flush();
    }
    return null;
  }


  private static toolResult(event: AiCliToolResult): AiHarnessSignal[] {
    if (!event.isError) {
      return [aiToolEnded(event.toolUseId, aiToolCompleted(event.output))];
    }
    const error = aiToolError(AiToolErrorKind.Target, "tool_error", event.output, false);
    return [aiToolEnded(event.toolUseId, aiToolFailed(error))];
  }


  finish(exit: AiCliExit): AiHarnessSignal[] {
    return [...this.flush(), this.report(), this.end(exit)];
  }

  report(): AiHarnessReported {
    const result = this.result;
    return aiHarnessReported({
      resumeNote: this.resumeNote,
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
