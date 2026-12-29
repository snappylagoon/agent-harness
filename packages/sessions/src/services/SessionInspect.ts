import { AiAgentEventKind } from "@agent-harness/agent";
import { AiErrorCode, isOperationId, sumUsd, UsageCategory, usageCallKind, usageSourceOf, type UsageCallKind, type UsagePart } from "@agent-harness/core";
import type { AiCaller, AiMessage } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionNotFound } from "../Errors";
import { attemptMessageId, attemptRefOf } from "../OperationRuns";
import type { SessionContextComponent, SessionMessage, SessionMessageContext, SessionMessageUsage, SessionPromptSnapshot, SessionTurn } from "../records";
import { readTrace } from "../Trace";
import { turnCostBreakdown, type TurnCostBreakdown } from "../TurnCostBreakdown";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

export const InspectCallOutcome = { Ok: "ok", Error: "error", NoResult: "no_result" } as const;
export type InspectCallOutcome = (typeof InspectCallOutcome)[keyof typeof InspectCallOutcome];

/** When a call or turn ran; each end is null when not recorded. */
export type InspectSpan = {
  readonly startedAt: Date | null;
  readonly endedAt: Date | null;
};

/** Independent per-turn facts, null when not known. */
export type InspectTurnFacts = {
  readonly model: string | null;
  readonly costUsd: string | null;
};

export type InspectCall = InspectSpan & {
  readonly toolName: string;
  readonly outcome: InspectCallOutcome;
  readonly argumentBytes: number;
};

export type InspectStep = {
  readonly step: number;
  readonly messageId: string;
  readonly purpose: string;
  /** When the call was recorded. */
  readonly at: Date;
  readonly model: string;
  readonly provider: string | null;
  readonly stopReason: string | null;
  readonly latencyMs: number | null;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly costUsd: string | null;
  readonly components: readonly SessionContextComponent[];
  readonly promptDigest: string | null;
  readonly calls: readonly InspectCall[];
};

/** A call the turn caused beside its own steps. The embeddings of one source and model are one row. */
export type InspectOtherCall = {
  readonly messageId: string;
  readonly purpose: string;
  readonly category: UsageCategory;
  readonly part: UsagePart | null;
  readonly kind: UsageCallKind;
  readonly model: string;
  readonly provider: string | null;
  readonly calls: number;
  readonly unpricedCalls: number;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  /** The sum of the priced calls; null when none has a price. */
  readonly costUsd: string | null;
  readonly at: Date;
  /** Null for a grouped row and for a call whose duration was not recorded. */
  readonly latencyMs: number | null;
};

export type InspectTurn = InspectSpan & InspectTurnFacts & TurnCostBreakdown & {
  readonly id: string;
  readonly state: string;
  readonly durationMs: number;
  readonly tokens: number;
  readonly steps: readonly InspectStep[];
  readonly otherCalls: readonly InspectOtherCall[];
};

export type InspectModelTotal = {
  readonly model: string;
  readonly steps: number;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly costUsd: string;
  readonly unpricedSteps: number;
};

export type InspectToolTotal = {
  readonly toolName: string;
  readonly calls: number;
  readonly errors: number;
  readonly argumentBytes: number;
};

export type InspectSessionInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
};

export type InspectSessionOutput = {
  readonly session: {
    readonly id: string;
    readonly title: string | null;
    readonly agent: string;
    readonly sessionType: string;
    readonly createdAt: Date | null;
    readonly model: string | null;
  };
  readonly timelineId: string;
  readonly turns: readonly InspectTurn[];
  readonly totals: { readonly byModel: readonly InspectModelTotal[]; readonly byTool: readonly InspectToolTotal[] };
};

const byTime = (a: SessionMessageUsage, b: SessionMessageUsage): number => a.at.getTime() - b.at.getTime() || a.step - b.step;

type ToolTiming = { readonly startedAt?: Date; readonly endedAt?: Date; readonly outcome?: InspectCallOutcome };

function asDate(value: unknown): Date | undefined {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
  return undefined;
}

async function timingsOfTurn(env: SessionEnv, turnId: string): Promise<Map<string, ToolTiming>> {
  const timings = new Map<string, ToolTiming>();
  if (env.trace === null) return timings;
  let spans;
  try {
    spans = await env.uow.traces.ofTurn(turnId);
  } catch {
    return timings;
  }
  for (const span of spans) {
    try {
      for await (const line of readTrace(env.trace.store, span.blobRef, { includeDeltas: false })) {
        const event = line.e as Record<string, unknown>;
        const kind = event["kind"];
        const call = event["call"] as Record<string, unknown> | undefined;
        const toolUseId = typeof call?.["toolUseId"] === "string" ? call["toolUseId"] : null;
        if (toolUseId === null) continue;
        const at = asDate(event["at"]);
        if (kind === AiAgentEventKind.ToolStarted) {
          const prev = timings.get(toolUseId);
          const startedAt = at ?? prev?.startedAt;
          timings.set(toolUseId, {
            ...(startedAt === undefined ? {} : { startedAt }),
            ...(prev?.endedAt === undefined ? {} : { endedAt: prev.endedAt }),
            ...(prev?.outcome === undefined ? {} : { outcome: prev.outcome }),
          });
        } else if (kind === AiAgentEventKind.ToolResult) {
          const prev = timings.get(toolUseId);
          const result = call?.["result"] as Record<string, unknown> | null | undefined;
          const isError = result?.["isError"] === true || call?.["state"] !== "succeeded";
          const outcome = isError ? InspectCallOutcome.Error : InspectCallOutcome.Ok;
          timings.set(toolUseId, {
            ...(prev?.startedAt === undefined ? {} : { startedAt: prev.startedAt }),
            ...(at === undefined ? {} : { endedAt: at }),
            outcome,
          });
        }
      }
    } catch {
      continue;
    }
  }
  return timings;
}

/**
 * The calls of one step, read from the stored messages: the `tool_use` parts of the step's assistant message,
 * each matched to its `tool_result` by id. Exact times come from the turn's event trace when present, falling back to message times.
 */
function callsOfStep(
  message: AiMessage | undefined,
  startedAt: Date | null,
  results: ReadonlyMap<string, { readonly isError: boolean; readonly at: Date | null }>,
  timings: ReadonlyMap<string, ToolTiming>,
): InspectCall[] {
  const calls: InspectCall[] = [];
  for (const part of message?.content ?? []) {
    if (part.kind !== "tool_use") {
      continue;
    }
    const result = results.get(part.toolUseId);
    const timed = timings.get(part.toolUseId);
    calls.push({
      toolName: part.name,
      startedAt: timed?.startedAt ?? startedAt,
      endedAt: timed?.endedAt ?? result?.at ?? null,
      outcome: timed?.outcome ?? (result === undefined ? InspectCallOutcome.NoResult : result.isError ? InspectCallOutcome.Error : InspectCallOutcome.Ok),
      argumentBytes: Buffer.byteLength(JSON.stringify(part.input)),
    });
  }
  return calls;
}

function resultsOf(rows: readonly SessionMessage[]): Map<string, { readonly isError: boolean; readonly at: Date | null }> {
  const results = new Map<string, { readonly isError: boolean; readonly at: Date | null }>();
  for (const row of rows) {
    for (const part of row.message.content) {
      if (part.kind === "tool_result") {
        results.set(part.toolUseId, { isError: part.isError, at: row.createdAt });
      }
    }
  }
  return results;
}

function costOf(values: readonly (string | null)[]): string | null {
  return values.some((value) => value === null) ? null : sumUsd(values as string[]);
}

/** The endpoint each operation call went to, by its ledger message id. */
async function endpointsOf(env: SessionEnv, rows: readonly SessionMessageUsage[]): Promise<Map<string, string>> {
  const runs = new Set(rows.flatMap((row) => (isOperationId(row.purpose) ? (attemptRefOf(row.messageId)?.runId ?? []) : [])));
  const endpoints = new Map<string, string>();
  for (const runId of runs) {
    for (const attempt of await env.uow.operationRuns.attemptsFor(runId)) {
      endpoints.set(attemptMessageId(attempt.runId, attempt.n), attempt.endpoint);
    }
  }
  return endpoints;
}

function otherCallsOf(rows: readonly SessionMessageUsage[], endpoints: ReadonlyMap<string, string>): InspectOtherCall[] {
  const groups = new Map<string, SessionMessageUsage[]>();
  for (const row of rows) {
    const { category, part } = usageSourceOf(row.purpose);
    if (category === UsageCategory.Model) continue;
    const key = category === UsageCategory.Embeddings ? [part, row.provider, row.model].join("|") : row.messageId;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].map((members) => {
    const first = members[0]!;
    const sum = (pick: (row: SessionMessageUsage) => number): number => members.reduce((total, row) => total + pick(row), 0);
    const costs = members.flatMap((row) => (row.costUsd === null ? [] : [row.costUsd]));
    return {
      messageId: first.messageId,
      purpose: first.purpose,
      ...usageSourceOf(first.purpose),
      kind: usageCallKind(first.purpose, endpoints.get(first.messageId) ?? null),
      model: first.model,
      provider: first.provider,
      calls: members.length,
      unpricedCalls: members.filter((row) => !row.priced).length,
      inputTokens: sum((row) => row.inputTokens),
      cacheReadTokens: sum((row) => row.cacheReadTokens),
      cacheWriteTokens: sum((row) => row.cacheWriteTokens),
      outputTokens: sum((row) => row.outputTokens),
      costUsd: costs.length === 0 ? null : sumUsd(costs),
      at: first.at,
      latencyMs: members.length === 1 ? first.latencyMs : null,
    };
  });
}

function totalsOf(turns: readonly InspectTurn[]): InspectSessionOutput["totals"] {
  const models = new Map<string, { steps: number; input: number; read: number; write: number; output: number; costs: string[]; unpriced: number }>();
  const tools = new Map<string, { calls: number; errors: number; bytes: number }>();
  const steps = turns.flatMap((turn) => turn.steps);
  // Every call of every turn, so the models add up to the turns' totals.
  const billed = [...steps.map((step) => ({ ...step, calls: 1, unpricedCalls: step.costUsd === null ? 1 : 0 })), ...turns.flatMap((turn) => turn.otherCalls)];
  for (const call of billed) {
    const row = models.get(call.model) ?? { steps: 0, input: 0, read: 0, write: 0, output: 0, costs: [], unpriced: 0 };
    row.steps += call.calls;
    row.input += call.inputTokens;
    row.read += call.cacheReadTokens;
    row.write += call.cacheWriteTokens;
    row.output += call.outputTokens;
    row.unpriced += call.unpricedCalls;
    if (call.costUsd !== null) row.costs.push(call.costUsd);
    models.set(call.model, row);
  }
  for (const step of steps) {
    for (const call of step.calls) {
      const tool = tools.get(call.toolName) ?? { calls: 0, errors: 0, bytes: 0 };
      tool.calls += 1;
      tool.errors += call.outcome === InspectCallOutcome.Error ? 1 : 0;
      tool.bytes += call.argumentBytes;
      tools.set(call.toolName, tool);
    }
  }
  return {
    byModel: [...models.entries()]
      .map(([model, row]) => ({
        model,
        steps: row.steps,
        inputTokens: row.input,
        cacheReadTokens: row.read,
        cacheWriteTokens: row.write,
        outputTokens: row.output,
        costUsd: sumUsd(row.costs),
        unpricedSteps: row.unpriced,
      }))
      .sort((a, b) => b.steps - a.steps || a.model.localeCompare(b.model)),
    byTool: [...tools.entries()]
      .map(([toolName, row]) => ({ toolName, calls: row.calls, errors: row.errors, argumentBytes: row.bytes }))
      .sort((a, b) => b.calls - a.calls || a.toolName.localeCompare(b.toolName)),
  };
}

export async function inspectSession(env: SessionEnv, input: InspectSessionInput): Promise<InspectSessionOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  const turns: readonly SessionTurn[] = await env.uow.turns.onTimeline(timeline.id);
  const ids = turns.map((turn) => turn.id);
  const contexts = new Map<string, SessionMessageContext>((await env.uow.usage.contextsOfTurns(ids)).map((row) => [row.messageId, row]));
  const calls = await env.uow.usage.callsOfTurns(ids);
  const endpoints = await endpointsOf(env, calls);
  const messages = await env.uow.messages.ofTurns(ids);
  const messagesOf = new Map<string, SessionMessage[]>();
  for (const row of messages) {
    messagesOf.set(row.turnId, [...(messagesOf.get(row.turnId) ?? []), row]);
  }
  const timingsByTurn = new Map<string, Map<string, ToolTiming>>(await Promise.all(turns.map(async (turn) => [turn.id, await timingsOfTurn(env, turn.id)] as const)));
  const inspected: InspectTurn[] = turns.map((turn) => {
    const rows = messagesOf.get(turn.id) ?? [];
    const results = resultsOf(rows);
    const timings = timingsByTurn.get(turn.id) ?? new Map<string, ToolTiming>();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ledger = calls.filter((usage) => usage.turnId === turn.id).sort(byTime);
    const steps = ledger
      .filter((usage) => usageSourceOf(usage.purpose).category === UsageCategory.Model)
      .map((usage): InspectStep => {
        const context = contexts.get(usage.messageId);
        const stored = byId.get(usage.messageId);
        return {
          step: usage.step,
          messageId: usage.messageId,
          purpose: usage.purpose,
          at: usage.at,
          model: usage.model,
          provider: usage.provider,
          stopReason: usage.stopReason,
          latencyMs: usage.latencyMs,
          inputTokens: usage.inputTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          outputTokens: usage.outputTokens,
          costUsd: usage.costUsd,
          components: context?.components ?? [],
          promptDigest: context?.promptDigest ?? null,
          calls: callsOfStep(stored?.message, stored?.createdAt ?? null, results, timings),
        };
      });
    return {
      id: turn.id,
      state: turn.state,
      model: steps.length === 0 ? null : (steps[steps.length - 1] as InspectStep).model,
      startedAt: turn.startedAt,
      endedAt: turn.endedAt,
      durationMs: turn.durationMs,
      tokens: turn.inputTokens + turn.outputTokens + turn.cacheReadTokens + turn.cacheWriteTokens,
      costUsd: turn.costUsd,
      ...turnCostBreakdown(ledger),
      steps,
      otherCalls: otherCallsOf(ledger, endpoints),
    };
  });
  const lastModel = [...inspected].reverse().find((turn) => turn.model !== null)?.model ?? null;
  return {
    session: { id: session.id, title: session.title, agent: session.agentRef, sessionType: session.sessionType, createdAt: session.createdAt, model: lastModel },
    timelineId: timeline.id,
    turns: inspected,
    totals: totalsOf(inspected),
  };
}

export type GetPromptSnapshotInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly digest: string;
};

export type GetPromptSnapshotOutput = Pick<SessionPromptSnapshot, "digest" | "systemParts" | "tools" | "createdAt">;

export async function getPromptSnapshot(env: SessionEnv, input: GetPromptSnapshotInput): Promise<GetPromptSnapshotOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const snapshot = await env.uow.usage.promptSnapshot(session.tenant, input.digest);
  if (snapshot === null) {
    throw new SessionNotFound(AiErrorCode.PromptSnapshotNotFound, `no prompt snapshot ${input.digest}`);
  }
  return { digest: snapshot.digest, systemParts: snapshot.systemParts, tools: snapshot.tools, createdAt: snapshot.createdAt };
}
