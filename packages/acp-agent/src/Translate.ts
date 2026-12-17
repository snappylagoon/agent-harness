import {
  AcpContentBlockType,
  AcpSessionUpdateKind,
  AcpToolCallContentType,
  AcpToolCallStatus,
  type AcpSessionUpdate,
  type AcpToolCallContent,
} from "@agent-harness/acp";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { AghaDeltaKind, acpToolKindOf } from "./Constants.ts";

/**
 * A feed event as `turns.follow` carries it (`FeedLine.e`): `kind` plus the envelope (`turnId`, `seq`) and a payload that is
 * read defensively here (the wire schema types most payload fields as `unknown`). Feed fields stay camelCase (exception E2).
 */
export type FeedEvent = {
  readonly kind: string;
  readonly turnId?: string;
  readonly seq?: number;
  readonly [field: string]: unknown;
};

/** The translator's memory: immutable, a new one is returned each time. */
export type TranslateContext = {
  readonly sessionId: string;
  /** The tool call ids (`toolUseId`) already announced to the client as `tool_call`. */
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

/** Announces the calls not announced yet, as `tool_call` with `status`. */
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

/**
 * Feed event to `session/update` payloads (the `update` objects). Pure: the next context comes back with the updates.
 *
 * | feed kind | updates |
 * |---|---|
 * | `model.delta`, delta `text` | `agent_message_chunk` (text block) |
 * | `model.delta`, delta `reasoning` | `agent_thought_chunk` (text block; a redacted or empty one yields nothing) |
 * | `tool.calls_requested` | one `tool_call` (`pending`) per call not announced yet |
 * | `tool.approval_requested` | `tool_call` (`pending`) when not announced; the permission itself is the session machine's job |
 * | `tool.started` | `tool_call` (`in_progress`) when not announced, else `tool_call_update` (`in_progress`) |
 * | `tool.result` | `tool_call` (`pending`) first when not announced, then `tool_call_update` (`completed`, or `failed`) with the output text |
 * | anything else (hooks, context.*, graph.*, model.requested, ask.*, ...) | none |
 *
 * `plan`: agha has no todo or plan tool or event today, so no feed event maps to the ACP `plan` update. A todo-style tool,
 * when one exists, adds its row here.
 */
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
