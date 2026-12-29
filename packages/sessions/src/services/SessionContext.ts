
import { TOOL_NAME_SEPARATOR, hiddenIds, summariesOf } from "@agent-harness/agent";
import { HarnessId, ContextKind, aiMessageForModel, roughContextComponents, sumUsd } from "@agent-harness/core";
import type { AiContextComponent, AiContextShares, AiCaller, AiMessage } from "@agent-harness/core";
import { SessionAction } from "../Access";
import type { SessionContextComponent, SessionMessageContext, SessionTurn } from "../records";
import type { Session } from "../records/Session";
import { runtimeOf } from "../RuntimeContext";
import { splitAddress } from "../Usage";
import { compactionTriggerOf } from "./CompactionTrigger";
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
  readonly runtime?: { status: "reported" | "pending"; reasoning: string | null; previous?: { used: number; window: number | null } };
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
  /** The window the running harness reported with the last request; null when unknown or stale. */
  readonly windowTokens: number | null;
  /** The input size over which the next call is compacted; null when compaction is off or it cannot be known. */
  readonly compactionTrigger: number | null;
  /** The model address the harness ran the last request on, for matching the window to the session's selection. */
  readonly route: string | null;
  /** The harness's own session or thread id that served the last request. */
  readonly harnessSessionId: string | null;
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
  last: Pick<SessionMessageContext, "turnId">,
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

/** The model the session is set to run next (its label), when it names one. */
function selectedModelOf(session: Session): string | null {
  const label = session.labels["model"];
  if (typeof label !== "string" || label === "") {
    return null;
  }
  return splitAddress(label)[1];
}

/** A turn after the one that owns the last request changed model, reasoning or harness: the old request no longer describes the selection. */
function settingsChangedAfterLastCall(last: Pick<SessionMessageContext, "turnId">, turns: readonly SessionTurn[], depth: ReadonlyMap<string, number>): boolean {
  const lastDepth = depth.get(last.turnId) ?? -1;
  for (const turn of turns) {
    if (turn.depth <= lastDepth) {
      continue;
    }
    const separators = turn.snapshot["separators"];
    if (!Array.isArray(separators)) {
      continue;
    }
    if (separators.some((entry) => typeof entry === "object" && entry !== null && (entry as { kind?: unknown }).kind === "settings_changed")) {
      return true;
    }
  }
  return false;
}

/** The model the last request ran on differs from the session's selection now (the selection changed before a new turn started). */
function modelChangedSince(session: Session, last: SessionMessageContext, turn: SessionTurn | undefined): boolean {
  const selected = selectedModelOf(session);
  if (selected === null) {
    return false;
  }
  const ranOn = turn?.model ?? null;
  const stored = ranOn !== null && ranOn !== "" ? splitAddress(ranOn)[1] : last.model;
  return stored !== selected;
}

/** A turn that started after the last request: its harness session is new, so the earlier runtime window is not trusted until it reports one. */
function startedAfterLastCall(last: SessionMessageContext, turns: readonly SessionTurn[], depth: ReadonlyMap<string, number>): boolean {
  const lastDepth = depth.get(last.turnId) ?? -1;
  return turns.some((turn) => turn.depth > lastDepth && turn.startedAt !== null);
}

/** The turn owning the last request was resolved (resumed) after it: resuming starts a new harness session with its own window. */
function resumedAfterLastCall(last: Pick<SessionMessageContext, "at">, turn: SessionTurn | undefined): boolean {
  if (turn === undefined || !Array.isArray(turn.resolutions) || turn.resolutions.length === 0) {
    return false;
  }
  for (const entry of turn.resolutions) {
    if (typeof entry !== "object" || entry === null || !("at" in entry)) {
      continue;
    }
    const raw = (entry as { at: unknown }).at;
    const time = raw instanceof Date ? raw.getTime() : typeof raw === "string" ? new Date(raw).getTime() : NaN;
    if (Number.isFinite(time) && time > last.at.getTime()) {
      return true;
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
  const active = recent.findLast(turn => turn.startedAt !== null);
  const native = active && runtimeOf(active);
  const selected = selectedModelOf(session);
  const recentDepth = new Map(recent.map(turn => [turn.id, turn.depth]));
  if (active && native && (!selected || !active.model || selected === splitAddress(active.model)[1]) &&
      !resumedAfterLastCall({ at: new Date(native.at) }, active) &&
      !settingsChangedAfterLastCall({ turnId: active.id }, recent, recentDepth) &&
      !compactedAfterLastCall({ turnId: active.id }, recent, recentDepth)) {
    // A new Codex thread has no current measurement until its first request.
    // Keep only an explicitly labelled reference from the preceding turn.
    const prior = recent.at(-2);
    const reading = native.status === "pending" && !native.awaitingAfter && active === recent.at(-1) &&
      active.harness === HarnessId.Codex && prior?.harness === active.harness && active.model === prior.model &&
      !settingsChangedAfterLastCall({ turnId: prior.id }, recent, recentDepth) && !compactedAfterLastCall({ turnId: prior.id }, recent, recentDepth)
      ? runtimeOf(prior) : undefined;
    const previous = reading?.status === "reported" && reading.model === native.model
      ? { used: reading.used, window: reading.window } : undefined;
    // Some harnesses (Claude Code) report the window only when a turn ends: until then, keep the last one
    // that the same harness reported for the same model.
    const window = native.window ?? recent.slice(0, recent.indexOf(active))
      .filter(turn => turn.harness === active.harness && turn.model === active.model)
      .map(runtimeOf)
      .findLast(reported => reported?.model === native.model && reported.window !== null)?.window ?? null;
    // The provider owns the compacted history. The local transcript cannot describe its components.
    return {
      timelineId: timeline.id, turnId: active.id, messageId: null, source: "last_request",
      runtime: { status: native.status, reasoning: native.reasoning, ...(previous ? { previous } : {}) }, model: native.model,
      totalTokens: native.status === "reported" ? native.used : 0, reported: native.status === "reported",
      windowTokens: window, harnessSessionId: native.sessionId, route: null, compactionTrigger: null,
      estimatedTokens: 0, outputTokens: null, inputCostUsd: null, outputCostUsd: null,
      components: [], notRecorded: Object.values(ContextKind), byKind: sharesOf([]), byServer: [],
    };
  }
  const compactionTrigger = await compactionTriggerOf(env, session, input.caller, active);
  let turns = recent;
  let last = await lastCall(recent);
  if (last === undefined && recent.length === RECENT_TURNS) {
    turns = await env.uow.turns.onTimeline(timeline.id);
    last = await lastCall(turns);
  }
  let depth = new Map(turns.map((turn) => [turn.id, turn.depth]));
  const compacted = last !== undefined && compactedAfterLastCall(last, turns, depth);
  const owner = last === undefined ? undefined : turns.find((turn) => turn.id === last.turnId);
  const contentStale =
    last !== undefined &&
    (settingsChangedAfterLastCall(last, turns, depth) || modelChangedSince(session, last, owner));
  if (last !== undefined && !compacted && !contentStale) {
    const components = [...last.components].sort(largestFirst);
    const runtimeValid = !startedAfterLastCall(last, turns, depth) && !resumedAfterLastCall(last, owner);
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
      compactionTrigger,
      components,
      windowTokens: runtimeValid ? last.windowTokens : null,
      route: runtimeValid ? last.route : null,
      harnessSessionId: runtimeValid ? last.harnessSessionId : null,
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
    compactionTrigger,
    components,
    windowTokens: null,
    route: null,
    harnessSessionId: null,
    notRecorded: compacted ? [] : [ContextKind.System, ContextKind.Skill, ContextKind.ToolDefinition],
    byKind: sharesOf(components),
    byServer: serverSharesOf(components),
  };
}
