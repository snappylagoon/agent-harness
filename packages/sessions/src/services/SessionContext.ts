
import { TOOL_NAME_SEPARATOR, hiddenIds, summariesOf } from "@agent-harness/agent";
import { ContextKind, aiMessageForModel, roughContextComponents, sumUsd } from "@agent-harness/core";
import type { AiContextComponent, AiContextShares, AiCaller, AiMessage } from "@agent-harness/core";
import { SessionAction } from "../Access";
import type { SessionContextComponent, SessionMessageContext, SessionTurn } from "../records";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

export type MeasureSessionContextInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
};

export type SessionContextSource = "last_request" | "transcript";

export type MeasureSessionContextOutput = {
  readonly timelineId: string;
  readonly source: SessionContextSource;
  readonly turnId: string | null;
  readonly messageId: string | null;
  readonly model: string | null;
  readonly totalTokens: number;
  readonly reported: boolean;
  readonly estimatedTokens: number;
  readonly outputTokens: number | null;
  readonly inputCostUsd: string | null;
  readonly outputCostUsd: string | null;
  readonly components: readonly SessionContextComponent[];
  readonly notRecorded: readonly ContextKind[];
  readonly byKind: AiContextShares;
  readonly byServer: readonly ToolServerShare[];
};

export type ToolServerShare = { readonly server: string | null; readonly tools: number; readonly tokens: number; readonly costUsd: string | null };

export function toolServerOf(name: string): string | null {
  const cut = name.indexOf(TOOL_NAME_SEPARATOR);
  return cut > 0 ? name.slice(0, cut) : null;
}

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

const RECENT_TURNS = 8;

const STATIC_CONTEXT_KINDS = new Set<string>([
  ContextKind.System,
  ContextKind.Skill,
  ContextKind.Instructions,
  ContextKind.ToolDefinition,
]);

function activeTranscriptMessages(messages: readonly AiMessage[]): AiMessage[] {
  const hidden = hiddenIds(messages);
  const summaries = summariesOf(messages);
  const byId = new Map<string, AiMessage>();
  for (const message of messages) {
    if (message.id !== null) {
      byId.set(message.id, message);
    }
  }
  const anchors = new Map<string, string[]>();
  for (const [summaryId, summary] of summaries) {
    const covered = new Set(summary.covers);
    const first = messages.find((message) => message.id !== null && covered.has(message.id))?.id ?? null;
    if (first !== null && byId.has(summaryId)) {
      anchors.set(first, [...(anchors.get(first) ?? []), summaryId]);
    }
  }
  const shown: AiMessage[] = [];
  for (const message of messages) {
    for (const summaryId of anchors.get(message.id ?? "") ?? []) {
      if (!hidden.has(summaryId)) {
        shown.push(byId.get(summaryId) as AiMessage);
      }
    }
    if (message.id !== null && summaries.has(message.id)) {
      continue;
    }
    if (message.role.sent && !(message.id !== null && hidden.has(message.id))) {
      shown.push(aiMessageForModel(message));
    }
  }
  return shown;
}

function compactedAfterLastCall(
  last: SessionMessageContext,
  turns: readonly SessionTurn[],
  depth: ReadonlyMap<string, number>,
): boolean {
  const lastDepth = depth.get(last.turnId) ?? -1;
  for (const turn of turns) {
    const separators = turn.snapshot["separators"];
    if (!Array.isArray(separators)) {
      continue;
    }
    for (const entry of separators) {
      if (typeof entry !== "object" || entry === null || (entry as { kind?: unknown }).kind !== "compacted") {
        continue;
      }
      const placement = (entry as { placement?: unknown }).placement;
      if (turn.depth > lastDepth) {
        return true;
      }
      if (turn.depth === lastDepth && placement === "after") {
        return true;
      }
    }
  }
  return false;
}

export async function measureSessionContext(env: SessionEnv, input: MeasureSessionContextInput): Promise<MeasureSessionContextOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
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
  let depth = new Map(turns.map((turn) => [turn.id, turn.depth]));
  const compacted = last !== undefined && compactedAfterLastCall(last, turns, depth);
  if (last !== undefined && !compacted) {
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
  if (compacted && turns.length === RECENT_TURNS) {
    turns = await env.uow.turns.onTimeline(timeline.id);
    depth = new Map(turns.map((turn) => [turn.id, turn.depth]));
  }
  const stored = [...(await env.uow.messages.ofTurns(turns.map((turn) => turn.id)))].sort((a, b) => (depth.get(a.turnId) ?? 0) - (depth.get(b.turnId) ?? 0) || a.sequence - b.sequence);
  const shown = activeTranscriptMessages(stored.map((row) => row.message));
  const parts: AiContextComponent[] = roughContextComponents({ system: null, messages: shown, tools: [] });
  const carried = compacted && last !== undefined
    ? last.components
        .filter((part) => STATIC_CONTEXT_KINDS.has(part.kind))
        .map((part) => ({ ...part, costUsd: null }))
    : [];
  const components = [...carried, ...parts.map((part) => ({ ...part, estimatedTokens: part.tokens, costUsd: null }))].sort(largestFirst);
  const total = components.reduce((sum, part) => sum + part.tokens, 0);
  return {
    timelineId: timeline.id,
    source: "transcript",
    turnId: last?.turnId ?? null,
    messageId: null,
    model: last?.model ?? null,
    totalTokens: total,
    reported: false,
    estimatedTokens: total,
    outputTokens: null,
    inputCostUsd: null,
    outputCostUsd: null,
    components,
    notRecorded: compacted ? [] : [ContextKind.System, ContextKind.Skill, ContextKind.ToolDefinition],
    byKind: sharesOf(components),
    byServer: serverSharesOf(components),
  };
}
