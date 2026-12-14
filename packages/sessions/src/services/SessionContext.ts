/**
 * `measureSessionContext`: CONTEXT SIZE NOW, how much of a model's window a timeline's context takes, and what it is made of.
 *
 * The truth is what the next request would send, and the closest thing stored is what the last one did send: the composition
 * recorded with the usage of the timeline's last model call of a turn (`SessionMessageContext`: every part named, its tokens
 * and its cost). It is stored per call by the journal, so it does not depend on the optional trace store. The total is the
 * provider's own count of that request (`input_tokens` plus the cache tokens) when it said, and the estimate otherwise
 * (`reported` says which); the components add up to it.
 *
 * A timeline with no stored composition (a session from before it was recorded, or one whose model reported nothing and whose
 * calls had no components) is measured from its stored transcript instead: the messages are real, but the system prompt, the
 * skills and the tool definitions are not stored with them, so they are listed in `notRecorded`, never as a zero
 * (`source: "transcript"`).
 */

import { TOOL_NAME_SEPARATOR } from "@agent-harness/agent";
import { ContextKind, roughContextComponents, sumUsd } from "@agent-harness/core";
import type { AiContextComponent, AiContextShares, AiCaller } from "@agent-harness/core";
import { SessionAction } from "../Access";
import type { SessionContextComponent, SessionTurn } from "../records";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

export type MeasureSessionContextInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The branch; the session's active one when left out. */
  readonly timelineId?: string | null;
};

export type SessionContextSource = "last_request" | "transcript";

export type MeasureSessionContextOutput = {
  readonly timelineId: string;
  /** `last_request`: the composition stored with the last call; `transcript`: none was stored, the messages were measured. */
  readonly source: SessionContextSource;
  /** The turn and message of the call measured; null for `transcript`. */
  readonly turnId: string | null;
  readonly messageId: string | null;
  /** The model that call went to; null for `transcript`. */
  readonly model: string | null;
  /** CONTEXT SIZE NOW: the provider's count of the request when `reported`, else the sum of the estimates. */
  readonly totalTokens: number;
  /** `totalTokens` is the provider's count, not an estimate. */
  readonly reported: boolean;
  /** What the rough count says of the whole request, whatever the provider counted. */
  readonly estimatedTokens: number;
  /** The output tokens of that call; null for `transcript`. */
  readonly outputTokens: number | null;
  /** What the request's input tokens cost (the components' costs add up to it); null while unpriced or for `transcript`. */
  readonly inputCostUsd: string | null;
  /** What that call's output tokens cost; null while unpriced or for `transcript`. */
  readonly outputCostUsd: string | null;
  /** Every part of the request, named, largest first: they add up to `totalTokens`. */
  readonly components: readonly SessionContextComponent[];
  /** The kinds the measure could not see (`transcript`: the system prompt, the skills, the tool definitions); empty otherwise. */
  readonly notRecorded: readonly ContextKind[];
  /** The components added up by who wrote them (system includes skills and instructions; user includes memory recall and files). */
  readonly byKind: AiContextShares;
  /** The tool definitions added up per MCP server, largest first; the tools of no server are one row with a null `server`. */
  readonly byServer: readonly ToolServerShare[];
};

export type ToolServerShare = { readonly server: string | null; readonly tools: number; readonly tokens: number; readonly costUsd: string | null };

/** The MCP server a tool name belongs to (`server___tool`: the id before the separator); null for a name with none. */
export function toolServerOf(name: string): string | null {
  const cut = name.indexOf(TOOL_NAME_SEPARATOR);
  return cut > 0 ? name.slice(0, cut) : null;
}

/** The `tool_definition` components added up per server, largest first (a tie by name); a server with an unpriced tool has no cost. */
export function serverSharesOf(components: readonly { readonly kind: string; readonly name: string | null; readonly tokens: number; readonly costUsd: string | null }[]): ToolServerShare[] {
  const rows = new Map<string | null, { tools: number; tokens: number; costs: (string | null)[] }>();
  for (const part of components) {
    if (part.kind !== ContextKind.ToolDefinition) {
      continue;
    }
    const server = part.name === null ? null : toolServerOf(part.name);
    const row = rows.get(server) ?? { tools: 0, tokens: 0, costs: [] };
    row.tools += 1;
    row.tokens += part.tokens;
    row.costs.push(part.costUsd);
    rows.set(server, row);
  }
  return [...rows.entries()]
    .map(([server, row]) => ({ server, tools: row.tools, tokens: row.tokens, costUsd: row.costs.some((cost) => cost === null) ? null : sumUsd(row.costs as string[]) }))
    .sort((a, b) => b.tokens - a.tokens || (a.server ?? "").localeCompare(b.server ?? ""));
}

/** The components added up by who wrote them. */
export function sharesOf(components: readonly { readonly kind: string; readonly tokens: number }[]): AiContextShares {
  const shares = { system: 0, user: 0, assistant: 0, toolCall: 0, toolResult: 0, toolDefinitions: 0 };
  for (const part of components) {
    switch (part.kind) {
      case ContextKind.System:
      case ContextKind.Skill:
      case ContextKind.Instructions:
        shares.system += part.tokens;
        break;
      case ContextKind.Assistant:
        shares.assistant += part.tokens;
        break;
      case ContextKind.ToolCall:
        shares.toolCall += part.tokens;
        break;
      case ContextKind.ToolResult:
        shares.toolResult += part.tokens;
        break;
      case ContextKind.ToolDefinition:
        shares.toolDefinitions += part.tokens;
        break;
      default:
        shares.user += part.tokens;
    }
  }
  return shares;
}

const largestFirst = (a: { readonly tokens: number }, b: { readonly tokens: number }): number => b.tokens - a.tokens;

/** How many of the latest turns are searched first for the last request of the model. */
const RECENT_TURNS = 8;

export async function measureSessionContext(env: SessionEnv, input: MeasureSessionContextInput): Promise<MeasureSessionContextOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  // The last request is nearly always in the last few turns: read only those (a context row holds the whole request's components, so every
  // turn of a long session costs a read of its size). A timeline whose recent turns have none is read whole, as before.
  const lastCall = async (turns: readonly SessionTurn[]) => {
    const depth = new Map(turns.map((turn) => [turn.id, turn.depth]));
    const calls = (await env.uow.usage.contextsOfTurns(turns.map((turn) => turn.id))).filter((row) => row.purpose === "turn");
    calls.sort((a, b) => (depth.get(a.turnId) ?? 0) - (depth.get(b.turnId) ?? 0) || a.step - b.step || a.at.getTime() - b.at.getTime());
    return calls[calls.length - 1];
  };
  const recent = await env.uow.turns.tailOfTimeline(timeline.id, RECENT_TURNS);
  let turns = recent;
  let last = await lastCall(recent);
  if (last === undefined && recent.length === RECENT_TURNS) {
    turns = await env.uow.turns.onTimeline(timeline.id);
    last = await lastCall(turns);
  }
  const depth = new Map(turns.map((turn) => [turn.id, turn.depth]));
  if (last !== undefined) {
    const components = [...last.components].sort(largestFirst);
    return {
      timelineId: timeline.id,
      source: "last_request",
      turnId: last.turnId,
      messageId: last.messageId,
      model: last.model,
      totalTokens: last.inputTokens,
      reported: last.reported,
      estimatedTokens: last.estimatedTokens,
      outputTokens: last.outputTokens,
      inputCostUsd: last.inputCostUsd,
      outputCostUsd: last.outputCostUsd,
      components,
      notRecorded: [],
      byKind: sharesOf(components),
      byServer: serverSharesOf(components),
    };
  }
  const stored = [...(await env.uow.messages.ofTurns(turns.map((turn) => turn.id)))].sort((a, b) => (depth.get(a.turnId) ?? 0) - (depth.get(b.turnId) ?? 0) || a.sequence - b.sequence);
  const parts: AiContextComponent[] = roughContextComponents({ system: null, messages: stored.map((row) => row.message), tools: [] });
  const components = parts.map((part) => ({ ...part, estimatedTokens: part.tokens, costUsd: null })).sort(largestFirst);
  const total = components.reduce((sum, part) => sum + part.tokens, 0);
  return {
    timelineId: timeline.id,
    source: "transcript",
    turnId: null,
    messageId: null,
    model: null,
    totalTokens: total,
    reported: false,
    estimatedTokens: total,
    outputTokens: null,
    inputCostUsd: null,
    outputCostUsd: null,
    components,
    notRecorded: [ContextKind.System, ContextKind.Skill, ContextKind.ToolDefinition],
    byKind: sharesOf(components),
    byServer: serverSharesOf(components),
  };
}
