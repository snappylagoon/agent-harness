
import { type AiCaller, OPERATIONS, isOperationId, usageSourceOf, type UsageSource } from "@agent-harness/core";
import { turnCostBreakdown, type TurnCostBreakdown } from "../TurnCostBreakdown";
import { visibilityNothing } from "../Access";
import { SessionNotFound } from "../Errors";
import type { SessionMessageContext, SessionMessageUsage, SessionTurnState } from "../records";
import { OperationUsageGroup, UsageGroup } from "../repositories";
import type { SessionUsage, UsageFilter, UsageRow } from "../repositories";
import { attemptRefOf } from "../OperationRuns";
import { loadSession, requireInput, requireNonEmpty } from "./Support";
import type { SessionEnv } from "./Support";

export type UsageScope = {
  readonly caller: AiCaller;
  readonly ownerId?: string | null;
  readonly agentRef?: string | null;
  readonly sessionType?: string | null;
  readonly trigger?: string | null;
  readonly source?: string | null;
  readonly labels?: Readonly<Record<string, string>>;
};

function where(env: SessionEnv, scope: UsageScope): UsageFilter {
  return {
    visible: env.access.visibility(scope.caller),
    ownerId: scope.ownerId ?? null,
    agentRef: scope.agentRef ?? null,
    sessionType: scope.sessionType ?? null,
    trigger: scope.trigger ?? null,
    source: scope.source ?? null,
    labels: scope.labels ?? {},
  };
}

export type CountActiveTurnsInput = UsageScope;

export type CountActiveTurnsOutput = {
  readonly byState: ReadonlyMap<SessionTurnState, number>;
  readonly total: number;
};

export async function countActiveTurns(env: SessionEnv, input: CountActiveTurnsInput): Promise<CountActiveTurnsOutput> {
  if (visibilityNothing(env.access.visibility(input.caller))) {
    return { byState: new Map(), total: 0 };
  }
  const counted = await env.uow.turns.activeByState(where(env, input));
  return { byState: new Map(counted), total: [...counted.values()].reduce((sum, count) => sum + count, 0) };
}

export type UsageReportInput = UsageScope & {
  readonly groupBy?: UsageGroup | OperationUsageGroup;
  readonly labelKey?: string | null;
  readonly startedFrom?: Date | null;
  readonly startedTo?: Date | null;
};

export type UsageReportOutput = {
  readonly rows: readonly UsageRow[];
};

export async function usageReport(env: SessionEnv, input: UsageReportInput): Promise<UsageReportOutput> {
  const group = input.groupBy ?? UsageGroup.None;
  const labelKey = input.labelKey ?? null;
  if (group === OperationUsageGroup.Aspect || group === OperationUsageGroup.Operation) {
    requireInput(labelKey === null, "labelKey goes with groupBy=label, and only with it");
    if (visibilityNothing(env.access.visibility(input.caller))) {
      return { rows: [] };
    }
    return { rows: await env.uow.usage.reportByOperation(where(env, input), { group, startedFrom: input.startedFrom ?? null, startedTo: input.startedTo ?? null }) };
  }
  requireNonEmpty("labelKey", labelKey);
  requireInput((group === UsageGroup.Label) === (labelKey !== null), "labelKey goes with groupBy=label, and only with it");
  if (visibilityNothing(env.access.visibility(input.caller))) {
    return { rows: [] };
  }
  const rows = await env.uow.turns.usageReport(where(env, input), {
    group,
    labelKey,
    startedFrom: input.startedFrom ?? null,
    startedTo: input.startedTo ?? null,
  });
  return { rows };
}

export type GetSessionUsageInput = { readonly caller: AiCaller; readonly sessionId: string };

export async function getSessionUsage(env: SessionEnv, input: GetSessionUsageInput): Promise<SessionUsage> {
  const session = await loadSession(env, input.sessionId, input.caller);
  return await env.uow.turns.usage(session.id);
}

export type ListTurnCallsInput = { readonly caller: AiCaller; readonly sessionId: string; readonly turnId: string };

export type TurnCall = {
  readonly usage: SessionMessageUsage;
  readonly context: SessionMessageContext | null;
  readonly source: UsageSource;
  readonly operation: { readonly aspect: string; readonly operation: string; readonly runId: string; readonly attempt: number } | null;
};

function operationOf(usage: SessionMessageUsage): TurnCall["operation"] {
  const ref = isOperationId(usage.purpose) ? attemptRefOf(usage.messageId) : null;
  return ref === null || !isOperationId(usage.purpose) ? null : { aspect: OPERATIONS[usage.purpose].aspect, operation: usage.purpose, runId: ref.runId, attempt: ref.n };
}

export async function listTurnCalls(env: SessionEnv, input: ListTurnCallsInput): Promise<{ readonly turnId: string; readonly items: readonly TurnCall[] } & TurnCostBreakdown> {
  const session = await loadSession(env, input.sessionId, input.caller);
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  const contexts = new Map((await env.uow.usage.contextsOfTurns([turn.id])).map((row) => [row.messageId, row]));
  const calls = [...(await env.uow.usage.callsOfTurns([turn.id]))].sort((a, b) => a.at.getTime() - b.at.getTime() || a.step - b.step);
  const items = calls.map((usage) => ({ usage, context: contexts.get(usage.messageId) ?? null, source: usageSourceOf(usage.purpose), operation: operationOf(usage) }));
  return { turnId: turn.id, items, ...turnCostBreakdown(calls) };
}
