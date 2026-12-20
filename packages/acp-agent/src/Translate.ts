import {
  AcpContentBlockType,
  AcpSessionUpdateKind,
  AcpToolCallContentType,
  AcpToolCallStatus,
  type AcpSessionUpdate,
  type AcpToolCallContent,
} from "@agent-harness/acp";
import { AiAgentEventKind } from "@agent-harness/agent";
import { AiToolCallState } from "@agent-harness/agent/ToolAuthorization";
import { AghaDeltaKind, acpToolKindOf } from "./Constants.ts";

export type FeedEvent = {
  readonly kind: string;
  readonly turnId?: string;
  readonly seq?: number;
  readonly [field: string]: unknown;
};

export type TranslateContext = {
  readonly sessionId: string;
  readonly announced: ReadonlySet<string>;
};

export type Translation = { readonly updates: readonly AcpSessionUpdate[]; readonly ctx: TranslateContext };

export function newTranslateContext(sessionId: string): TranslateContext {
  return { sessionId, announced: new Set() };
}

type ToolCallView = { readonly toolUseId: string; readonly name: string; readonly input: unknown; readonly state: string; readonly outputText: string | null };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

function callOf(value: unknown): ToolCallView | null {
  if (!isRecord(value)) {
    return null;
  }
  const toolUseId = text(value.toolUseId);
  const name = text(value.name);
  if (toolUseId === null || name === null) {
    return null;
  }
  const result = isRecord(value.result) ? text(value.result.output) : null;
  const error = isRecord(value.error) ? text(value.error.message) : null;
  return { toolUseId, name, input: value.input, state: text(value.state) ?? "", outputText: result ?? error };
}

function textContent(value: string): AcpToolCallContent[] {
  return [{ type: AcpToolCallContentType.Content, content: { type: AcpContentBlockType.Text, text: value } }];
}

const toolCallUpdate = (call: ToolCallView, status: AcpToolCallStatus): AcpSessionUpdate => ({
  sessionUpdate: AcpSessionUpdateKind.ToolCall,
  toolCallId: call.toolUseId,
  title: call.name,
  kind: acpToolKindOf(call.name),
  status,
  rawInput: call.input,
});

function announce(ctx: TranslateContext, calls: readonly ToolCallView[], status: AcpToolCallStatus): Translation {
  const updates: AcpSessionUpdate[] = [];
  const announced = new Set(ctx.announced);
  for (const call of calls) {
    if (!announced.has(call.toolUseId)) {
      announced.add(call.toolUseId);
      updates.push(toolCallUpdate(call, status));
    }
  }
  return { updates, ctx: announced.size === ctx.announced.size ? ctx : { ...ctx, announced } };
}

const NONE = (ctx: TranslateContext): Translation => ({ updates: [], ctx });

export function translateFeedEvent(event: FeedEvent, ctx: TranslateContext): Translation {
  switch (event.kind) {
    case AiAgentEventKind.ModelDelta:
      return { updates: deltaUpdates(event.delta), ctx };
    case AiAgentEventKind.ToolCallsRequested: {
      const calls = Array.isArray(event.calls) ? event.calls.map(callOf).filter((c): c is ToolCallView => c !== null) : [];
      return announce(ctx, calls, AcpToolCallStatus.Pending);
    }
    case AiAgentEventKind.ToolApprovalRequested: {
      const call = callOf(event.call);
      return call ? announce(ctx, [call], AcpToolCallStatus.Pending) : NONE(ctx);
    }
    case AiAgentEventKind.ToolStarted: {
      const call = callOf(event.call);
      if (!call) {
        return NONE(ctx);
      }
      if (!ctx.announced.has(call.toolUseId)) {
        return announce(ctx, [call], AcpToolCallStatus.InProgress);
      }
      return { updates: [{ sessionUpdate: AcpSessionUpdateKind.ToolCallUpdate, toolCallId: call.toolUseId, status: AcpToolCallStatus.InProgress }], ctx };
    }
    case AiAgentEventKind.ToolResult: {
      const call = callOf(event.call);
      if (!call) {
        return NONE(ctx);
      }
      const first = announce(ctx, [call], AcpToolCallStatus.Pending);
      const status = call.state === AiToolCallState.Succeeded ? AcpToolCallStatus.Completed : AcpToolCallStatus.Failed;
      const update: AcpSessionUpdate = {
        sessionUpdate: AcpSessionUpdateKind.ToolCallUpdate,
        toolCallId: call.toolUseId,
        status,
        ...(call.outputText !== null ? { content: textContent(call.outputText) } : {}),
      };
      return { updates: [...first.updates, update], ctx: first.ctx };
    }
    default:
      return NONE(ctx);
  }
}

function deltaUpdates(delta: unknown): readonly AcpSessionUpdate[] {
  if (!isRecord(delta)) {
    return [];
  }
  const chunk = text(delta.text);
  if (chunk === null || chunk === "") {
    return [];
  }
  const content = { type: AcpContentBlockType.Text, text: chunk } as const;
  switch (delta.kind) {
    case AghaDeltaKind.Text:
      return [{ sessionUpdate: AcpSessionUpdateKind.AgentMessageChunk, content }];
    case AghaDeltaKind.Reasoning:
      return [{ sessionUpdate: AcpSessionUpdateKind.AgentThoughtChunk, content }];
    default:
      return [];
  }
}
