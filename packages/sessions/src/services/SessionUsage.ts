/**
 * What sessions have used and what is running, across sessions: `countActiveTurns` and `usageReport`.
 *
 * `turns.usage` is one session's. A cap on a person's active runs, a team's daily quota and an analytics page need totals
 * across sessions, so these are the same numbers over the sessions the caller may view (`SessionEnv.access`), narrowed by
 * what they ask: a platform's quota job calls with a caller whose policy sees everything, and a person asking about their
 * own runs sees their own. They only read. Whether a number is a limit is the platform's to decide.
 */

import { type AiCaller, OPERATIONS, isOperationId } from "@agent-harness/core";
import { visibilityNothing } from "../Access";
import { SessionNotFound } from "../Errors";
import type { SessionMessageContext, SessionMessageUsage, SessionTurnState } from "../records";
import { OperationUsageGroup, UsageGroup } from "../repositories";
import type { SessionUsage, UsageFilter, UsageRow } from "../repositories";
import { attemptRefOf } from "../OperationRuns";
import { loadSession, requireInput, requireNonEmpty } from "./Support";
import type { SessionEnv } from "./Support";

/** Which sessions: the ones the caller may view, narrowed by these. */
export type UsageScope = {
  readonly caller: AiCaller;
  readonly ownerId?: string | null;
  readonly agentRef?: string | null;
  readonly sessionType?: string | null;
  readonly trigger?: string | null;
  readonly source?: string | null;
  /** Every one of them must match. */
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
  /** Pending, running, waiting: the turns that have not ended. */
  readonly byState: ReadonlyMap<SessionTurnState, number>;
  readonly total: number;
};

/** The turns that have not ended, by state, over the sessions the caller may view: what a cap on active runs reads. */
export async function countActiveTurns(env: SessionEnv, input: CountActiveTurnsInput): Promise<CountActiveTurnsOutput> {
  if (visibilityNothing(env.access.visibility(input.caller))) {
    return { byState: new Map(), total: 0 };
  }
  const counted = await env.uow.turns.activeByState(where(env, input));
  return { byState: new Map(counted), total: [...counted.values()].reduce((sum, count) => sum + count, 0) };
}

export type UsageReportInput = UsageScope & {
  /** `none` (one row for the total) when left out. */
  readonly groupBy?: UsageGroup | OperationUsageGroup;
  /** Which label, when `groupBy` is `label`: and only then. */
  readonly labelKey?: string | null;
  /** Inclusive; a turn counts in the window it started in. */
  readonly startedFrom?: Date | null;
  /** Exclusive. */
  readonly startedTo?: Date | null;
};

export type UsageReportOutput = {
  /** Largest cost first; one row for the total when ungrouped (none when nothing was used). Grouped by aspect or operation (the usage ledger's purposes), a row counts calls, one per attempt, in `turns`. */
  readonly rows: readonly UsageRow[];
};

/**
 * Turns, tokens and cost over a window, over the sessions the caller may view, optionally grouped by owner, agent, type,
 * trigger, source or a label. Priced turns only add to the cost: a turn that ended with no price is counted apart.
 */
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

/** What one session has used over every turn on every branch: the session must be viewable by the caller (else `session_not_found`). */
export async function getSessionUsage(env: SessionEnv, input: GetSessionUsageInput): Promise<SessionUsage> {
  const session = await loadSession(env, input.sessionId, input.caller);
  return await env.uow.turns.usage(session.id);
}

export type ListTurnCallsInput = { readonly caller: AiCaller; readonly sessionId: string; readonly turnId: string };

/** One model call of a turn: what it billed and cost (`SessionMessageUsage`) and, when it was recorded, what its request was made of. */
export type TurnCall = {
  readonly usage: SessionMessageUsage;
  readonly context: SessionMessageContext | null;
  /** Which run and attempt of which operation made the call; null for the turn's own calls. */
  readonly operation: { readonly aspect: string; readonly operation: string; readonly runId: string; readonly attempt: number } | null;
};

/** The operation a ledger row belongs to (its purpose is the operation's id, its message id names the run and the attempt), or null. */
function operationOf(usage: SessionMessageUsage): TurnCall["operation"] {
  const ref = isOperationId(usage.purpose) ? attemptRefOf(usage.messageId) : null;
  return ref === null || !isOperationId(usage.purpose) ? null : { aspect: OPERATIONS[usage.purpose].aspect, operation: usage.purpose, runId: ref.runId, attempt: ref.n };
}

/** The calls a turn made, in the order they were made, each with its usage and composition: the turn's tokens are their sum. */
export async function listTurnCalls(env: SessionEnv, input: ListTurnCallsInput): Promise<{ readonly turnId: string; readonly items: readonly TurnCall[] }> {
  const session = await loadSession(env, input.sessionId, input.caller);
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  const contexts = new Map((await env.uow.usage.contextsOfTurns([turn.id])).map((row) => [row.messageId, row]));
  const calls = [...(await env.uow.usage.callsOfTurns([turn.id]))].sort((a, b) => a.at.getTime() - b.at.getTime() || a.step - b.step);
  return { turnId: turn.id, items: calls.map((usage) => ({ usage, context: contexts.get(usage.messageId) ?? null, operation: operationOf(usage) })) };
}
