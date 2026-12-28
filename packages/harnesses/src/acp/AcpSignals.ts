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
import { AGHA_MCP_SERVER, AiErrorCode, AiStopReason, type AiContextMeasurement, type AiUsage } from "@agent-harness/core/Authoring";
import { AiApprovalDuration, AiCallErrorKind } from "@agent-harness/core/Authoring";
import { aiCallError } from "@agent-harness/core/Authoring";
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
} from "@agent-harness/agent/Authoring";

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

export const ACP_TOOL_NAMES: readonly string[] = [...new Set(Object.values(AcpToolKind).map((k) => toolNameOfKind(k)))];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type AcpHostedCall = (
  kind: AcpToolKind | null | undefined,
  raw: unknown,
) => { name: string; input: Record<string, unknown> } | null;

// Antigravity tags its MCP relay as an execute call. Identify the hosted tool
// using the server, tool name and argument envelope before applying host policy.
export function readAcpHostedCall(
  kind: AcpToolKind | null | undefined,
  raw: unknown,
  offers: (name: string) => boolean,
): ReturnType<AcpHostedCall> {
  if (kind !== AcpToolKind.Execute || !isRecord(raw) || raw.ServerName !== AGHA_MCP_SERVER) return null;
  const { ToolName: name, Arguments: input } = raw;
  return typeof name === "string" && offers(name) && isRecord(input) ? { name, input } : null;
}

export function toolInputOf(rawInput: unknown, title: string | null | undefined): Record<string, unknown> {
  return isRecord(rawInput) ? rawInput : { title: title ?? "" };
}

function textOfBlock(block: AcpContentBlock): string {
  return block.type === AcpContentBlockType.Text ? block.text : "";
}

export function outputOfCall(content: readonly AcpToolCallContent[] | null | undefined, rawOutput: unknown): string {
  const parts: string[] = [];
  for (const entry of content ?? []) {
    if (entry.type === AcpToolCallContentType.Content) parts.push(textOfBlock(entry.content));
    else if (entry.type === AcpToolCallContentType.Diff) parts.push(`changed ${entry.path}`);
    else parts.push(`terminal ${entry.terminalId}`);
  }
  const text = parts.filter((p) => p !== "").join("\n");
  const raw = rawOutput === undefined || rawOutput === null ? "" : typeof rawOutput === "string" ? rawOutput : JSON.stringify(rawOutput);
  if (text === "") return raw;
  if (raw === "" || text.includes(raw)) return text;
  return `${text}\n${raw}`;
}

export interface AcpTurnSignalsOptions {
  readonly turnId: string;
  readonly address: string;
  readonly hostedCall?: AcpHostedCall;
}

const CallPhase = { Open: "open", Started: "started", Ended: "ended" } as const;
type CallPhase = (typeof CallPhase)[keyof typeof CallPhase];
type CallState = { name: string; phase: CallPhase };

export class AcpTurnSignals implements IAiCallsKnown {
  readonly ignored = new Map<string, number>();

  private readonly normaliser: Normaliser;
  private readonly calls = new Map<string, CallState>();
  private messageNo = 0;
  private currentId: string | null = null;
  private text = "";
  private hasTools = false;
  private pendingThought = "";
  /** The session id the agent opened, once it is known; carried in the context measurement. */
  harnessSessionId: string | null = null;
  private compactionId: string | null = null;
  private readonly closedCompactions = new Set<string>();
  private context: AiContextMeasurement | null = null;

  constructor(private readonly options: AcpTurnSignalsOptions) {
    this.normaliser = new Normaliser({ address: options.address, starts: () => false });
  }

  flushFor(toolUseId: string): AiHarnessSignal[] | null {
    const out = this.normaliser.flushFor(toolUseId);
    if (out === null) return null;
    this.noteStarted(out);
    return out;
  }

  knows(toolUseId: string): boolean {
    return this.calls.has(toolUseId);
  }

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
      case AcpSessionUpdateKind.ConfigOptionUpdate: {
        const settings: { model?: string; reasoning?: string } = {};
        if (!Array.isArray(update.configOptions)) return [];
        for (const raw of update.configOptions) {
          if (!raw || typeof raw !== "object") continue;
          const option = raw as Record<string, unknown>;
          if (typeof option.currentValue !== "string") continue;
          const key = option.category ?? option.id;
          if (key === "model") settings.model = option.currentValue;
          if (key === "thought_level" || key === "reasoning_effort") settings.reasoning = option.currentValue;
        }
        return Object.keys(settings).length ? [{ signal: "runtime", sessionId: this.harnessSessionId, update: { kind: "settings", ...settings } }] : [];
      }
      case AcpSessionUpdateKind.CompactionUpdate: {
        const id = update.compactionId ?? "";
        if (id && this.closedCompactions.has(id)) return [];
        if (update.status === "in_progress") {
          if (this.compactionId === id) return [];
          this.compactionId = id;
          return [{ signal: "runtime", sessionId: this.harnessSessionId, update: { kind: "compacting" } }];
        }
        else if (this.compactionId === null || this.compactionId === id) {
          const wasRunning = this.compactionId !== null;
          if (id) this.closedCompactions.add(id);
          this.compactionId = null;
          if (update.status === "failed" && wasRunning) {
            return [{ signal: "runtime", sessionId: this.harnessSessionId, update: { kind: "compaction_failed" } }];
          }
          if (update.status === "completed") {
            this.context = null;
            return [{ signal: "runtime", sessionId: this.harnessSessionId, update: { kind: "compacted", before: null } }];
          }
        }
        return [];
      }
      case AcpSessionUpdateKind.UsageUpdate: {
        if (this.compactionId !== null) return [];
        const used = typeof update.used === "number" && Number.isSafeInteger(update.used) && update.used >= 0 ? update.used : null;
        if (used === null) return this.ignore(update.sessionUpdate);
        const size = typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0 ? update.size : null;
        this.context = { inputTokens: used, windowTokens: size, route: null, harnessSessionId: this.harnessSessionId };
        return [{ signal: "runtime", sessionId: this.harnessSessionId, update: { kind: "usage", used, window: size } }];
      }
      default:
        return this.ignore(update.sessionUpdate);
    }
  }

  private ignore(kind: string): AiHarnessSignal[] {
    this.ignored.set(kind, (this.ignored.get(kind) ?? 0) + 1);
    return [];
  }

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

  private commitText(): AiHarnessSignal[] {
    if (this.currentId === null || this.text === "") return [];
    const events = this.normaliser.feed([{ type: "block", messageId: this.currentId, part: { kind: "text", text: this.text } }]);
    this.text = "";
    return events;
  }

  private closeMessage(usage?: AiUsage | null): AiHarnessSignal[] {
    const out = this.commitText();
    const context = this.context;
    if ((usage !== undefined && usage !== null) || context !== null) {
      out.push(...this.normaliser.feed([{ type: "message_end", stopReason: AiStopReason.EndTurn, usage: usage ?? null, context }]));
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
      const { name, input } = this.options.hostedCall?.(kind, rawInput) ?? { name: toolNameOfKind(kind), input: toolInputOf(rawInput, title) };
      call = { name, phase: CallPhase.Open };
      this.calls.set(id, call);
      out.push(...this.openMessage(false));
      out.push(...this.commitText());
      this.hasTools = true;
      out.push(
        ...this.normaliser.feed([
          { type: "block", messageId: this.currentId as string, part: { kind: "tool_use", toolUseId: id, name, input } },
        ]),
      );
    }
    if (call.phase === CallPhase.Ended) return out;
    const running = status === AcpToolCallStatus.InProgress;
    const done = status === AcpToolCallStatus.Completed || status === AcpToolCallStatus.Failed;
    if (running || done) {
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

  readonly waitsForPerson = new Set<string>();

  finish(end: AiHarnessEnd, usage?: AiUsage | null): AiHarnessSignal[] {
    const out: AiHarnessSignal[] = [];
    if (((usage !== undefined && usage !== null) || this.context !== null) && this.currentId === null) {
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

export function failedAcpEnd(code: string, message: string): AiHarnessEnd {
  return aiHarnessEnd(AiTurnOutcome.Failed, { error: aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false }) });
}

const ALLOW_ONCE_FIRST = [AcpPermissionOptionKind.AllowOnce, AcpPermissionOptionKind.AllowAlways] as const;
const ALLOW_ALWAYS_FIRST = [AcpPermissionOptionKind.AllowAlways, AcpPermissionOptionKind.AllowOnce] as const;
const REJECT_ORDER = [AcpPermissionOptionKind.RejectOnce, AcpPermissionOptionKind.RejectAlways] as const;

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

export const PERMISSION_CANCELLED: AcpRequestPermissionResult = { outcome: { outcome: AcpPermissionOutcome.Cancelled } };
