/**
 * The mapping from what an ACP agent says to what a harness reports (`AiHarnessSignal`s).
 *
 * `AcpTurnSignals` is a small stateful mapper for one turn. It turns each `session/update` into binding-neutral
 * CLI events and lets the shared `Normaliser` build the messages and signals (so ids, ordering and the commit rule are
 * the same as for every other harness). It adds what ACP needs on top:
 *
 * | session/update            | becomes                                                          |
 * |---------------------------|------------------------------------------------------------------|
 * | agent_message_chunk       | model_started (first chunk), model_delta text                    |
 * | agent_thought_chunk       | model_delta reasoning (held until a message is open)             |
 * | tool_call                 | the call in the open message; tool_started when it is running    |
 * | tool_call_update          | tool_started when running; tool_ended when completed or failed   |
 * | plan, usage_update, other | no signal; counted in `ignored`                                  |
 *
 * A tool call that asks permission is started only after a person said yes (`AiHost` puts the ask and the answer
 * in the turn's inbox and releases them once the call exists). Stop reasons end the turn (`endOfStopReason`).
 * The answer to `session/request_permission` is chosen by option kind (`permissionOutcome`).
 */
import {
  AcpPermissionOptionKind,
  AcpPermissionOutcome,
  AcpSessionUpdateKind,
  AcpStopReason,
  AcpToolCallContentType,
  AcpToolCallStatus,
  AcpToolKind,
  AcpContentBlockType,
  type AcpContentBlock,
  type AcpPermissionOption,
  type AcpRequestPermissionResult,
  type AcpSessionUpdate,
  type AcpToolCallContent,
} from "@agent-harness/acp";
import { AiErrorCode, AiStopReason, type AiUsage } from "@agent-harness/core";
import { AiApprovalDuration, AiCallErrorKind } from "@agent-harness/core";
import { aiCallError } from "@agent-harness/core/generation/index";
import {
  aiHarnessEnd,
  aiSessionTitled,
  aiToolStarted,
  type AiHarnessEnd,
  type AiHarnessSignal,
  AiBudgetDimension,
  AiTurnOutcome,
  Normaliser,
  type IAiCallsKnown,
} from "@agent-harness/agent";

/** The name a tool of ACP kind `kind` has in our records: read-only kinds use the names the host pre-allows. */
export function toolNameOfKind(kind: AcpToolKind | null | undefined): string {
  switch (kind) {
    case AcpToolKind.Read:
      return "read";
    case AcpToolKind.Search:
      return "grep";
    case undefined:
    case null:
      return AcpToolKind.Other;
    default:
      return kind;
  }
}

/** Every tool name `toolNameOfKind` can give: the built-ins the host is told about. */
export const ACP_TOOL_NAMES: readonly string[] = [...new Set(Object.values(AcpToolKind).map((k) => toolNameOfKind(k)))];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The input of a call: the agent's raw input when it is an object, else the title. */
export function toolInputOf(rawInput: unknown, title: string | null | undefined): Record<string, unknown> {
  return isRecord(rawInput) ? rawInput : { title: title ?? "" };
}

function textOfBlock(block: AcpContentBlock): string {
  return block.type === AcpContentBlockType.Text ? block.text : "";
}

/** What a finished call printed, as text: its text content, a note for a diff or a terminal, else its raw output. */
export function outputOfCall(content: readonly AcpToolCallContent[] | null | undefined, rawOutput: unknown): string {
  const parts: string[] = [];
  for (const entry of content ?? []) {
    if (entry.type === AcpToolCallContentType.Content) parts.push(textOfBlock(entry.content));
    else if (entry.type === AcpToolCallContentType.Diff) parts.push(`changed ${entry.path}`);
    else parts.push(`terminal ${entry.terminalId}`);
  }
  const text = parts.filter((p) => p !== "").join("\n");
  if (text !== "") return text;
  if (rawOutput === undefined || rawOutput === null) return "";
  return typeof rawOutput === "string" ? rawOutput : JSON.stringify(rawOutput);
}

export interface AcpTurnSignalsOptions {
  readonly turnId: string;
  readonly address: string;
}

/** Where a tool call is: seen, started (running, or approved by a person), ended (its result is in). */
const CallPhase = { Open: "open", Started: "started", Ended: "ended" } as const;
type CallPhase = (typeof CallPhase)[keyof typeof CallPhase];
type CallState = { name: string; phase: CallPhase };

export class AcpTurnSignals implements IAiCallsKnown {
  /** Updates this mapper had no signal for (plan, usage, commands, modes, ...), by kind. */
  readonly ignored = new Map<string, number>();

  private readonly normaliser: Normaliser;
  private readonly calls = new Map<string, CallState>();
  private messageNo = 0;
  private currentId: string | null = null;
  private text = "";
  private hasTools = false;
  private pendingThought = "";

  constructor(private readonly options: AcpTurnSignalsOptions) {
    this.normaliser = new Normaliser({ address: options.address, starts: () => false });
  }

  /** The call exists (its message is built): the host may release what a person was asked about it. */
  flushFor(toolUseId: string): AiHarnessSignal[] | null {
    const out = this.normaliser.flushFor(toolUseId);
    if (out === null) return null;
    this.noteStarted(out);
    return out;
  }

  /** Whether a call with this id was seen. */
  knows(toolUseId: string): boolean {
    return this.calls.has(toolUseId);
  }

  /** Note that signals the host made (an approved call starts, a denied call ends) already transitioned calls. */
  noteStarted(signals: readonly AiHarnessSignal[]): void {
    for (const s of signals) {
      if (s.signal === "tool_started") {
        const call = this.calls.get(s.toolUseId);
        if (call && call.phase === CallPhase.Open) call.phase = CallPhase.Started;
      } else if (s.signal === "approval_decided" && !s.approved && s.toolUseId !== null && s.toolUseId !== undefined) {
        const call = this.calls.get(s.toolUseId);
        if (call) call.phase = CallPhase.Ended;
      }
    }
  }

  /** The signals for one `session/update`. */
  update(update: AcpSessionUpdate): AiHarnessSignal[] {
    switch (update.sessionUpdate) {
      case AcpSessionUpdateKind.AgentMessageChunk: {
        const text = textOfBlock(update.content);
        if (text === "") return this.ignore(`${update.sessionUpdate}:${update.content.type}`);
        const out = this.openMessage(true);
        this.text += text;
        out.push(...this.normaliser.feed([{ type: "text_delta", text }]));
        return out;
      }
      case AcpSessionUpdateKind.AgentThoughtChunk: {
        const text = textOfBlock(update.content);
        if (text === "") return this.ignore(update.sessionUpdate);
        if (this.currentId === null) {
          this.pendingThought += text;
          return [];
        }
        return this.normaliser.feed([{ type: "reasoning_delta", text }]);
      }
      case AcpSessionUpdateKind.ToolCall:
        return this.toolCall(update.toolCallId, update.title, update.kind, update.status, update.rawInput, update.content, update.rawOutput);
      case AcpSessionUpdateKind.ToolCallUpdate:
        return this.toolCall(update.toolCallId, update.title, update.kind, update.status, update.rawInput, update.content, update.rawOutput);
      case AcpSessionUpdateKind.SessionInfoUpdate: {
        const title = typeof update.title === "string" ? update.title.trim() : "";
        return title === "" ? [] : [aiSessionTitled(title)];
      }
      default:
        return this.ignore(update.sessionUpdate);
    }
  }

  private ignore(kind: string): AiHarnessSignal[] {
    this.ignored.set(kind, (this.ignored.get(kind) ?? 0) + 1);
    return [];
  }

  /** Open an assistant message (a new one after tool calls, when `afterTools` says text starts one). */
  private openMessage(isText: boolean): AiHarnessSignal[] {
    const out: AiHarnessSignal[] = [];
    if (this.currentId !== null && !(isText && this.hasTools)) return out;
    if (this.currentId !== null) out.push(...this.closeMessage());
    this.messageNo += 1;
    this.currentId = `${this.options.turnId}:m${this.messageNo}`;
    this.text = "";
    this.hasTools = false;
    out.push(...this.normaliser.feed([{ type: "message_start", messageId: this.currentId, model: this.options.address }]));
    if (this.pendingThought !== "") {
      out.push(...this.normaliser.feed([{ type: "reasoning_delta", text: this.pendingThought }]));
      this.pendingThought = "";
    }
    return out;
  }

  /** Put the buffered text into the message as a block. */
  private commitText(): AiHarnessSignal[] {
    if (this.currentId === null || this.text === "") return [];
    const events = this.normaliser.feed([{ type: "block", messageId: this.currentId, part: { kind: "text", text: this.text } }]);
    this.text = "";
    return events;
  }

  private closeMessage(usage?: AiUsage | null): AiHarnessSignal[] {
    const out = this.commitText();
    if (usage !== undefined && usage !== null) {
      out.push(...this.normaliser.feed([{ type: "message_end", stopReason: AiStopReason.EndTurn, usage }]));
    }
    out.push(...this.normaliser.feed([{ type: "message_stop" }]));
    this.currentId = null;
    this.hasTools = false;
    this.noteStarted(out);
    return out;
  }

  private toolCall(
    id: string,
    title: string | null | undefined,
    kind: AcpToolKind | null | undefined,
    status: AcpToolCallStatus | null | undefined,
    rawInput: unknown,
    content: readonly AcpToolCallContent[] | null | undefined,
    rawOutput: unknown,
  ): AiHarnessSignal[] {
    const out: AiHarnessSignal[] = [];
    let call = this.calls.get(id);
    if (call === undefined) {
      const name = toolNameOfKind(kind);
      call = { name, phase: CallPhase.Open };
      this.calls.set(id, call);
      out.push(...this.openMessage(false));
      out.push(...this.commitText());
      this.hasTools = true;
      out.push(
        ...this.normaliser.feed([
          { type: "block", messageId: this.currentId as string, part: { kind: "tool_use", toolUseId: id, name, input: toolInputOf(rawInput, title) } },
        ]),
      );
    }
    if (call.phase === CallPhase.Ended) return out;
    const running = status === AcpToolCallStatus.InProgress;
    const done = status === AcpToolCallStatus.Completed || status === AcpToolCallStatus.Failed;
    if (running || done) {
      // Flush the tool_use message as soon as the call progresses so the UI renders it,
      // but defer `tool_started` until `done` (or host approval): ACP agents like Antigravity
      // can send `in_progress` BEFORE `session/request_permission`, and moving a call to
      // `running` early would break `running -> awaiting_reply`.
      const made = this.normaliser.flushFor(id) ?? [];
      out.push(...made);
    }
    if (done) {
      if (call.phase === CallPhase.Open) {
        call.phase = CallPhase.Started;
        out.push(aiToolStarted(id));
      }
      call.phase = CallPhase.Ended;
      out.push(
        ...this.normaliser.feed([
          { type: "tool_result", toolUseId: id, output: outputOfCall(content, rawOutput), isError: status === AcpToolCallStatus.Failed },
        ]),
      );
      this.currentId = null;
      this.hasTools = false;
    }
    return out;
  }

  /** Call ids a person is being asked about: they start only after a yes. */
  readonly waitsForPerson = new Set<string>();

  /** Everything still open, then the report and `end`: the last signals of the turn. */
  finish(end: AiHarnessEnd, usage?: AiUsage | null): AiHarnessSignal[] {
    const out: AiHarnessSignal[] = [];
    if (usage !== undefined && usage !== null && this.currentId === null) {
      out.push(...this.openMessage(false));
    }
    out.push(...this.closeMessage(usage));
    out.push(this.normaliser.report(), end);
    return out;
  }

  get sessionId(): string | null {
    return this.normaliser.sessionId;
  }
}

/** How a stop reason ends the turn. */
export function endOfStopReason(stopReason: AcpStopReason): AiHarnessEnd {
  switch (stopReason) {
    case AcpStopReason.EndTurn:
      return aiHarnessEnd(AiTurnOutcome.Completed);
    case AcpStopReason.MaxTokens:
      return aiHarnessEnd(AiTurnOutcome.Exhausted, { exhaustedBy: AiBudgetDimension.Tokens, reason: "the agent reached its output token limit" });
    case AcpStopReason.MaxTurnRequests:
      return aiHarnessEnd(AiTurnOutcome.Exhausted, { exhaustedBy: AiBudgetDimension.Steps, reason: "the agent reached its limit of model requests" });
    case AcpStopReason.Refusal:
      return aiHarnessEnd(AiTurnOutcome.Failed, {
        error: aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.ContentFilter, message: "the agent refused the request", retryable: false }),
      });
    case AcpStopReason.Cancelled:
      return aiHarnessEnd(AiTurnOutcome.Canceled, { reason: "the agent confirmed the cancel" });
    default:
      return aiHarnessEnd(AiTurnOutcome.Failed, {
        error: aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.CliApiError, message: `unknown stop reason: ${String(stopReason)}`, retryable: false }),
      });
  }
}

/** A failed end with a code and a message. */
export function failedAcpEnd(code: string, message: string): AiHarnessEnd {
  return aiHarnessEnd(AiTurnOutcome.Failed, { error: aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false }) });
}

const ALLOW_ONCE_FIRST = [AcpPermissionOptionKind.AllowOnce, AcpPermissionOptionKind.AllowAlways] as const;
const ALLOW_ALWAYS_FIRST = [AcpPermissionOptionKind.AllowAlways, AcpPermissionOptionKind.AllowOnce] as const;
const REJECT_ORDER = [AcpPermissionOptionKind.RejectOnce, AcpPermissionOptionKind.RejectAlways] as const;

/**
 * The answer to `session/request_permission`. A yes picks `allow_once` (or `allow_always` when the person's yes holds
 * for the turn or the session, and as a fallback); a no picks `reject_once` then `reject_always`. When the agent
 * offered no option of the wanted family, the outcome is `cancelled`: never a wrong option.
 */
export function permissionOutcome(
  options: readonly AcpPermissionOption[],
  approved: boolean,
  duration: AiApprovalDuration | null = null,
): AcpRequestPermissionResult {
  const order = approved
    ? duration === AiApprovalDuration.Turn || duration === AiApprovalDuration.Session
      ? ALLOW_ALWAYS_FIRST
      : ALLOW_ONCE_FIRST
    : REJECT_ORDER;
  for (const kind of order) {
    const found = options.find((o) => o.kind === kind);
    if (found) return { outcome: { outcome: AcpPermissionOutcome.Selected, optionId: found.optionId } };
  }
  return { outcome: { outcome: AcpPermissionOutcome.Cancelled } };
}

/** The answer when the turn is over or the request is stale: the agent is told it was cancelled. */
export const PERMISSION_CANCELLED: AcpRequestPermissionResult = { outcome: { outcome: AcpPermissionOutcome.Cancelled } };
