import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { SelfEditParentMetadata as M, SelfEditParentPolicyState, selfEditCallerOf, selfEditParentRef, sumUsd, SelfEditRunRole, SelfEditUsageRole, selfEditUsageProvenanceSchema, SELF_EDIT_USAGE_MAX_PARENTS, SELF_EDIT_USAGE_MAX_CHILDREN } from "@agent-harness/core";
import type { SelfEditJob, SelfEditUsageParent } from "@agent-harness/core";
import { aiToolCallStateTerminal, AiGeneratedSchema, AiModelPurpose, AiCauseCode } from "@agent-harness/agent";
import type { Session, SessionTurn, SessionOperationRun, SessionOperationAttempt, SessionMessageUsage } from "../records";
import { HELD_TURN_STATES, sessionTurnStateTerminal } from "../records/Turn";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import type { UsageTotals } from "../repositories/Usage";
import { aiUsageOf, attemptMessageId } from "../OperationRuns";
import { splitAddress } from "../Usage";
import { isOperationId, OPERATIONS, selfEditTerminal, SelfEditPhase, OperationAttemptStatus } from "@agent-harness/core";

export const SelfEditUsageState = { Priced: "priced", Unavailable: "unavailable" } as const;
export const SelfEditUsageUnavailable = { Fence: "fence_changed", Parent: "parent_provenance", History: "history_incomplete", Descendant: "descendant_provenance", Unsettled: "descendant_unsettled", Ledger: "ledger_incomplete", Unpriced: "unpriced_usage", Bounds: "enumeration_bound", Read: "read_unavailable" } as const;
type Reason = (typeof SelfEditUsageUnavailable)[keyof typeof SelfEditUsageUnavailable];
/** Actual original binding input and env.worker; never a client-selected/latest-turn scope. */
export interface SelfEditUsageContext { readonly parentTurnId: string; readonly startAttempt: number; readonly worker: string }
export const SelfEditUsageScope = { AsOf: "as_of", Terminal: "terminal" } as const;
export type SelfEditUsageResult = { readonly state: typeof SelfEditUsageState.Priced; readonly costUsd: string; readonly totals: UsageTotals; readonly turnIds: readonly string[]; readonly asOfParentTurnId: string; readonly asOfParentSeq: number }
  | { readonly state: typeof SelfEditUsageState.Unavailable; readonly reason: Reason };
/** Settled database ledger evidence only; never proof that native consumers stopped. */
export type SelfEditTerminalUsageResult = { readonly state: typeof SelfEditUsageState.Priced; readonly scope: typeof SelfEditUsageScope.Terminal; readonly costUsd: string; readonly totals: UsageTotals; readonly turnIds: readonly string[]; readonly turnSequences: readonly { readonly turnId: string; readonly seq: number }[] }
  | { readonly state: typeof SelfEditUsageState.Unavailable; readonly reason: Reason };
type UsageRead = { readonly scope: typeof SelfEditUsageScope.AsOf; readonly context: SelfEditUsageContext } | { readonly scope: typeof SelfEditUsageScope.Terminal };
class Unavailable extends Error { constructor(readonly reason: Reason) { super(reason); } }
function requireProof(value: unknown, reason: Reason): asserts value { if (!value) throw new Unavailable(reason); }
function callerMatches(turn: SessionTurn, job: SelfEditJob): boolean {
  const caller = turn.request["caller"];
  return typeof caller === "object" && caller !== null && "id" in caller && caller.id === job.callerId && "kind" in caller && caller.kind === job.callerKind;
}
function jsonObject(text: unknown): Record<string, unknown> | null {
  if (typeof text !== "string" || text.length > 128 * 1024) return null;
  try { const parsed = z.record(z.string(), z.unknown()).safeParse(JSON.parse(text)); return parsed.success ? parsed.data : null; } catch { return null; }
}

/** Committed ledger snapshot only. Caller owns the short reader UoW; no commit, pricing or budget decisions here. */
export async function readSelfEditUsage(unit: ISessionUnitOfWork, expectedJob: SelfEditJob, context: SelfEditUsageContext): Promise<SelfEditUsageResult> {
  const result = await readUsage(unit, expectedJob, { scope: SelfEditUsageScope.AsOf, context });
  return result.state === SelfEditUsageState.Unavailable || "asOfParentTurnId" in result ? result : { state: SelfEditUsageState.Unavailable, reason: SelfEditUsageUnavailable.Read };
}

/** All canonical parents and descendants, after ledger-settled job completion. Caller owns the short reader UoW. */
export async function readSelfEditTerminalUsage(unit: ISessionUnitOfWork, expectedJob: SelfEditJob): Promise<SelfEditTerminalUsageResult> {
  const result = await readUsage(unit, expectedJob, { scope: SelfEditUsageScope.Terminal });
  return result.state === SelfEditUsageState.Unavailable || "turnSequences" in result ? result : { state: SelfEditUsageState.Unavailable, reason: SelfEditUsageUnavailable.Read };
}

async function readUsage(unit: ISessionUnitOfWork, expectedJob: SelfEditJob, mode: UsageRead): Promise<SelfEditUsageResult | SelfEditTerminalUsageResult> {
  try {
    const job = structuredClone(expectedJob), held = mode.scope === SelfEditUsageScope.AsOf ? { ...mode.context } : null;
    selfEditCallerOf(job);
    requireProof(isDeepStrictEqual(await unit.selfEditJobs.get(job.tenant, job.jobId), job), SelfEditUsageUnavailable.Fence);
    if (!held) requireProof(selfEditTerminal(job.phase) && job.phase !== SelfEditPhase.RecoveryRequired, SelfEditUsageUnavailable.Unsettled);
    requireProof(job.parentPolicy.state === SelfEditParentPolicyState.Captured && Number.isSafeInteger(job.attempt) && job.attempt > 0, SelfEditUsageUnavailable.Parent);
    if (held) requireProof(Number.isSafeInteger(held.startAttempt) && held.startAttempt > 0 && held.startAttempt <= job.attempt, SelfEditUsageUnavailable.Parent);
    const policy = job.parentPolicy;
    const rawHistory = job.usageProvenance;
    requireProof(rawHistory && rawHistory.parents.length > 0, SelfEditUsageUnavailable.History);
    requireProof(job.attempt <= SELF_EDIT_USAGE_MAX_PARENTS && rawHistory.parents.length <= SELF_EDIT_USAGE_MAX_PARENTS && rawHistory.children.length <= SELF_EDIT_USAGE_MAX_CHILDREN, SelfEditUsageUnavailable.Bounds);
    const parsedHistory = selfEditUsageProvenanceSchema.safeParse(rawHistory);
    requireProof(parsedHistory.success, SelfEditUsageUnavailable.History); const history = parsedHistory.data;
    const root = await unit.sessions.get(job.sessionId);
    requireProof(root && root.tenant === job.tenant, SelfEditUsageUnavailable.Parent);
    const selected = new Map<string, SessionTurn>(), sessions = new Set<string>([root.id]);
    const sequences = new Map<string, number>();
    const operations = new Map<string, { runs: SessionOperationRun[]; attempts: Map<string, SessionOperationAttempt[]> }>();
    const recordedGeneration = new Map<string, ReturnType<typeof AiGeneratedSchema.parse>[]>();
    const turnsOf = async (session: Session) => {
      const timelines = await unit.timelines.ofSession(session.id);
      requireProof(timelines.length > 0, SelfEditUsageUnavailable.History);
      requireProof(timelines.length <= 128, SelfEditUsageUnavailable.Bounds);
      const turns = new Map<string, SessionTurn>();
      for (const timeline of timelines) {
        requireProof(timeline.sessionId === session.id, SelfEditUsageUnavailable.Descendant);
        const count = await unit.timelines.turnCount(timeline.id);
        requireProof(count <= 16384, SelfEditUsageUnavailable.Bounds);
        const rows = await unit.turns.onTimeline(timeline.id);
        requireProof(rows.length === count, SelfEditUsageUnavailable.History);
        for (const turn of rows) {
          requireProof(turns.has(turn.id) || turns.size < 16384, SelfEditUsageUnavailable.Bounds);
          const previous = turns.get(turn.id); requireProof(!previous || isDeepStrictEqual(previous, turn), SelfEditUsageUnavailable.History); turns.set(turn.id, turn);
        }
      }
      return [...turns.values()].sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
    };
    const rootTurns = await turnsOf(root), parentRows = new Map<string, SessionTurn>(), associations = new Map<number, SelfEditUsageParent>();
    for (const entry of history.parents) {
      requireProof(Number.isSafeInteger(entry.attempt) && entry.attempt > 0 && entry.attempt <= job.attempt && !associations.has(entry.attempt), SelfEditUsageUnavailable.History);
      requireProof(Number.isSafeInteger(entry.startAttempt) && entry.startAttempt > 0 && entry.startAttempt <= entry.attempt && !!entry.worker && Number.isSafeInteger(entry.process.pid) && entry.process.pid > 0 && /^\d+$/.test(entry.process.createdAt), SelfEditUsageUnavailable.Parent);
      const parent = await unit.turns.get(entry.parentTurnId);
      requireProof(parent && rootTurns.some(turn => turn.id === parent.id) && (await unit.turns.byExternalRef(job.tenant, selfEditParentRef(job.jobId, entry.startAttempt)))?.id === parent.id, SelfEditUsageUnavailable.History);
      requireProof(parent.sessionId === job.sessionId && parent.tenant === job.tenant && callerMatches(parent, job) && parent.metadata[M.JobId] === job.jobId && parent.metadata[M.StartAttempt] === String(entry.startAttempt), SelfEditUsageUnavailable.Parent);
      for (const prior of associations.values()) if (prior.parentTurnId === entry.parentTurnId) requireProof(prior.startAttempt === entry.startAttempt && prior.worker === entry.worker && isDeepStrictEqual(prior.process, entry.process), SelfEditUsageUnavailable.History);
      associations.set(entry.attempt, entry); parentRows.set(parent.id, parent);
    }
    requireProof(associations.size === job.attempt, SelfEditUsageUnavailable.History);
    const currentAssociation = associations.get(job.attempt);
    if (held) requireProof(currentAssociation?.parentTurnId === held.parentTurnId && currentAssociation.startAttempt === held.startAttempt && currentAssociation.worker === held.worker, SelfEditUsageUnavailable.Parent);
    const parents = [...parentRows.values()].sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
    const original = parents.find(turn => turn.id === policy.parentTurnId), active = held ? parents.find(turn => turn.id === held.parentTurnId) : null;
    requireProof(original && original.externalRef === selfEditParentRef(job.jobId, policy.startAttempt), SelfEditUsageUnavailable.Parent);
    const configuration = original.metadata[M.ConfigurationDigest];
    requireProof(typeof configuration === "string" && /^[a-f0-9]{64}$/.test(configuration) && parents.every(turn => turn.metadata[M.ConfigurationDigest] === configuration), SelfEditUsageUnavailable.Parent);
    if (held) {
      requireProof(active && active.externalRef === selfEditParentRef(job.jobId, held.startAttempt) && HELD_TURN_STATES.includes(active.state) && active.cancelRequestedAt === null && await unit.turns.holderOf(active.id) === held.worker, SelfEditUsageUnavailable.Parent);
      requireProof((await unit.turns.current(job.sessionId))?.id === active.id, SelfEditUsageUnavailable.Parent);
      requireProof(parents.every(turn => turn.id === active.id || sessionTurnStateTerminal(turn.state)), SelfEditUsageUnavailable.Parent);
    } else requireProof(parents.every(turn => sessionTurnStateTerminal(turn.state) && turn.endedAt !== null), SelfEditUsageUnavailable.Unsettled);

    const inspect = async (turn: SessionTurn, session: Session, rootParent: boolean, depth = 0): Promise<void> => {
      requireProof(depth < 64 && selected.size < 16384, SelfEditUsageUnavailable.Bounds);
      requireProof(!selected.has(turn.id) && turn.sessionId === session.id && turn.tenant === job.tenant && callerMatches(turn, job), SelfEditUsageUnavailable.Descendant);
      if (!rootParent || !held) requireProof(sessionTurnStateTerminal(turn.state) && turn.endedAt !== null, SelfEditUsageUnavailable.Unsettled);
      // A model failure may have an unreported attempted call. Priced earlier rows
      // prove only a partial amount, never that the failed attempt was free.
      requireProof(turn.causeCode !== AiCauseCode.ModelUnavailable && turn.errorCode !== AiCauseCode.ModelUnavailable, SelfEditUsageUnavailable.Ledger);
      const seq = await unit.events.last(turn.id);
      requireProof(seq > 0, SelfEditUsageUnavailable.History); sequences.set(turn.id, seq);
      selected.set(turn.id, structuredClone(turn));
      const messages = await unit.messages.ofTurns([turn.id]), calls = await unit.toolCalls.ofTurn(turn.id);
      requireProof(messages.length > 0, SelfEditUsageUnavailable.History);
      requireProof(messages.length <= 8192 && calls.length <= 4096, SelfEditUsageUnavailable.Bounds);
      const generated: ReturnType<typeof AiGeneratedSchema.parse>[] = [];
      for (const message of messages) for (const part of message.message.content) { const parsed = AiGeneratedSchema.safeParse(part); if (parsed.success) generated.push(parsed.data); }
      recordedGeneration.set(turn.id, generated);
      const rows = new Map(calls.map(call => [call.toolUseId, call]));
      for (const message of messages) for (const part of message.message.content) if (part.kind === "tool_use") requireProof(rows.has(part.toolUseId), SelfEditUsageUnavailable.History);
      const children = await unit.sessions.childrenOf(session.id, { parentTurnId: turn.id });
      requireProof(children.length <= 4096, SelfEditUsageUnavailable.Bounds);
      for (const call of calls) {
        if (!held) requireProof(aiToolCallStateTerminal(call.state), SelfEditUsageUnavailable.Unsettled);
        const from = messages.find(message => message.id === call.call.sourceMessageId)?.message.content[call.call.sourceContentIndex];
        requireProof(from?.kind === "tool_use" && from.toolUseId === call.toolUseId && from.name === call.call.name && isDeepStrictEqual(from.input, call.call.input), SelfEditUsageUnavailable.History);
        const owned = children.filter(child => child.parentCallId === call.callId);
        if (typeof call.call.input["task"] !== "string" && owned.length === 0) continue;
        requireProof(aiToolCallStateTerminal(call.state) && owned.length === 1 && call.call.resultMessageId && call.call.result, SelfEditUsageUnavailable.Descendant);
        const result = messages.find(message => message.id === call.call.resultMessageId)?.message.content;
        requireProof(result?.some(part => part.kind === "tool_result" && part.toolUseId === call.toolUseId && isDeepStrictEqual(part, call.call.result)), SelfEditUsageUnavailable.History);
        const child = owned[0]!;
        requireProof(sessions.size < 8192, SelfEditUsageUnavailable.Bounds);
        requireProof(child.tenant === job.tenant && child.parentSessionId === session.id && child.parentTurnId === turn.id && child.parentCallId === call.callId && !sessions.has(child.id), SelfEditUsageUnavailable.Descendant);
        if (rootParent) {
          const task = jsonObject(call.call.input["task"]), receipt = jsonObject(call.call.result.output);
          const recorded = history.children.filter(entry => entry.binding.childSessionId === child.id && entry.binding.parentTurnId === turn.id && entry.binding.parentCallId === call.callId);
          requireProof(recorded.length === 1 && recorded[0]!.attempt === task?.["attempt"], SelfEditUsageUnavailable.History);
          const role = recorded[0]!.role;
          requireProof(role === SelfEditUsageRole.Builder || role === SelfEditUsageRole.Reviewer || role === SelfEditUsageRole.FinalReviewer, SelfEditUsageUnavailable.History);
          requireProof(task?.["job_id"] === job.jobId && Number.isSafeInteger(task["attempt"]) && Number(task["attempt"]) >= Number(turn.metadata[M.StartAttempt]) && Number(task["attempt"]) <= job.attempt, SelfEditUsageUnavailable.Descendant);
          if (!call.call.result.isError) requireProof(receipt?.["jobId"] === job.jobId && receipt["attempt"] === task["attempt"] && receipt["childSessionId"] === child.id && receipt["workspaceId"] === recorded[0]!.binding.workspaceId && receipt["sourceMerged"] === false && receipt["role"] === (role === SelfEditRunRole.Builder ? SelfEditRunRole.Builder : SelfEditRunRole.Reviewer), SelfEditUsageUnavailable.Descendant);
        }
        sessions.add(child.id);
        const turns = await turnsOf(child);
        requireProof(turns.length > 0, SelfEditUsageUnavailable.History);
        for (const childTurn of turns) {
          requireProof(childTurn.metadata["origin_session_id"] === session.id && childTurn.metadata["delegated_by_call"] === call.callId && childTurn.metadata["delegate"] === call.call.name, SelfEditUsageUnavailable.Descendant);
          await inspect(childTurn, child, false, depth + 1);
        }
      }
      requireProof(children.every(child => sessions.has(child.id)), SelfEditUsageUnavailable.Descendant);
    };
    for (const parent of parents) await inspect(parent, root, true);
    for (const entry of history.children) {
      const binding = entry.binding, child = await unit.sessions.get(binding.childSessionId), parent = associations.get(entry.attempt);
      requireProof(parent && parent.parentTurnId === binding.parentTurnId && sessions.has(binding.childSessionId) && selected.get(binding.childTurnId)?.sessionId === binding.childSessionId && child && child.parentSessionId === job.sessionId && child.parentTurnId === binding.parentTurnId && child.parentCallId === binding.parentCallId && binding.issueId === job.issueId, SelfEditUsageUnavailable.History);
      const project = await unit.sessionProjects.get(binding.childSessionId);
      requireProof(project && project.projectId === binding.projectId && project.workspace === binding.workspaceId, SelfEditUsageUnavailable.Descendant);
    }
    const rootChildren = [...sessions].filter(id => id !== root.id);
    for (const id of rootChildren) {
      const child = await unit.sessions.get(id);
      if (child?.parentSessionId === root.id) requireProof(history.children.some(entry => entry.binding.childSessionId === id), SelfEditUsageUnavailable.History);
    }
    const ledgerOrder = (a: SessionMessageUsage, b: SessionMessageUsage) => a.turnId === b.turnId ? a.messageId === b.messageId ? 0 : a.messageId < b.messageId ? -1 : 1 : a.turnId < b.turnId ? -1 : 1;
    const turnIds = [...selected.keys()].sort(), totals = await unit.usage.totalsOfTurns(turnIds), ledger = (await unit.usage.callsOfTurns(turnIds)).sort(ledgerOrder);
    requireProof(ledger.length <= 65536, SelfEditUsageUnavailable.Bounds);
    requireProof(ledger.length === totals.messages, SelfEditUsageUnavailable.Ledger);
    requireProof(totals.unpricedMessages === 0 && ledger.every(row => row.priced && row.costUsd !== null), SelfEditUsageUnavailable.Unpriced);
    requireProof(ledger.every(row => row.costUsd !== null && sumUsd([row.costUsd]) === row.costUsd), SelfEditUsageUnavailable.Ledger);
    requireProof(totals.costUsd === sumUsd([totals.costUsd]), SelfEditUsageUnavailable.Ledger);
    for (const turn of selected.values()) {
      const rows = ledger.filter(row => row.turnId === turn.id);
      requireProof(rows.every(row => row.tenant === job.tenant && row.sessionId === turn.sessionId), SelfEditUsageUnavailable.Ledger);
      // Operation attempts have their own journal/ledger identity, including on
      // the live parent whose terminal usage projection does not exist yet.
      const runs = await unit.operationRuns.list({ sessionId: turn.sessionId, turnId: turn.id, limit: 4097 });
      requireProof(runs.length <= 4096, SelfEditUsageUnavailable.Bounds);
      const attemptSnapshots = new Map<string, SessionOperationAttempt[]>();
      operations.set(turn.id, { runs: structuredClone(runs), attempts: attemptSnapshots });
      const operationMessages = new Set<string>(), runIds = new Set<string>();
      for (const run of runs) {
        requireProof(!runIds.has(run.id) && run.tenant === job.tenant && run.sessionId === turn.sessionId && run.turnId === turn.id, SelfEditUsageUnavailable.Ledger);
        runIds.add(run.id);
        if (!held) requireProof(run.finishedAt !== null, SelfEditUsageUnavailable.Unsettled);
        const attempts = await unit.operationRuns.attemptsFor(run.id);
        attemptSnapshots.set(run.id, structuredClone(attempts));
        requireProof(attempts.length <= 4096 && operationMessages.size + attempts.length <= 65536, SelfEditUsageUnavailable.Bounds);
        for (const attempt of attempts) {
          if (!held) requireProof(Object.values(OperationAttemptStatus).includes(attempt.status), SelfEditUsageUnavailable.Unsettled);
          const messageId = attemptMessageId(run.id, attempt.n), usage = aiUsageOf(attempt.usage), [provider, model] = splitAddress(attempt.model);
          requireProof(attempt.runId === run.id && Number.isSafeInteger(attempt.n) && attempt.n > 0 && !operationMessages.has(messageId), SelfEditUsageUnavailable.Ledger);
          const matches = rows.filter(row => row.messageId === messageId);
          requireProof(matches.length === 1, SelfEditUsageUnavailable.Ledger);
          const row = matches[0]!;
          requireProof(row.purpose === OPERATIONS[run.operation].id && row.step === attempt.n && row.node === null && row.provider === provider && row.model === model && row.stopReason === attempt.status && row.latencyMs === attempt.latencyMs && row.inputTokens === usage.inputTokens && row.outputTokens === usage.outputTokens && row.cacheReadTokens === usage.cacheReadTokens && row.cacheWriteTokens === usage.cacheWriteTokens, SelfEditUsageUnavailable.Ledger);
          operationMessages.add(messageId);
        }
      }
      requireProof(rows.every(row => !isOperationId(row.purpose) || operationMessages.has(row.messageId)), SelfEditUsageUnavailable.Ledger);
      const matched = new Set<string>();
      for (const generated of recordedGeneration.get(turn.id) ?? []) {
        const row = rows.find(row => row.purpose === AiModelPurpose.Turn && !matched.has(row.messageId) && row.node === generated.node && (row.model === generated.model || `${row.provider}:${row.model}` === generated.model) &&
          row.inputTokens === generated.usage.inputTokens && row.outputTokens === generated.usage.outputTokens && row.cacheReadTokens === generated.usage.cacheReadTokens && row.cacheWriteTokens === generated.usage.cacheWriteTokens &&
          (generated.costUsd === null || generated.costUsd === row.costUsd));
        requireProof(row, SelfEditUsageUnavailable.Ledger); matched.add(row.messageId);
      }
      if (!sessionTurnStateTerminal(turn.state)) continue;
      const settled = await unit.usage.totalsOfTurns([turn.id]);
      requireProof(turn.costUsd !== null && sumUsd([turn.costUsd]) === settled.costUsd && turn.unpricedMessages === settled.unpricedMessages && turn.inputTokens === settled.inputTokens && turn.outputTokens === settled.outputTokens && turn.cacheReadTokens === settled.cacheReadTokens && turn.cacheWriteTokens === settled.cacheWriteTokens, SelfEditUsageUnavailable.Ledger);
    }
    requireProof(isDeepStrictEqual(await unit.selfEditJobs.get(job.tenant, job.jobId), job), SelfEditUsageUnavailable.Fence);
    if (!held) requireProof(isDeepStrictEqual(await unit.usage.totalsOfTurns(turnIds), totals) && isDeepStrictEqual((await unit.usage.callsOfTurns(turnIds)).sort(ledgerOrder), ledger), SelfEditUsageUnavailable.Fence);
    for (const turn of selected.values()) {
      if (!held) {
        const liveness = await unit.turns.liveness(turn.id);
        requireProof(liveness && liveness.state === turn.state && sessionTurnStateTerminal(liveness.state) && isDeepStrictEqual(await unit.turns.get(turn.id), turn), SelfEditUsageUnavailable.Fence);
        const snapshot = operations.get(turn.id)!;
        requireProof(isDeepStrictEqual(await unit.operationRuns.list({ sessionId: turn.sessionId, turnId: turn.id, limit: 4097 }), snapshot.runs), SelfEditUsageUnavailable.Fence);
        for (const run of snapshot.runs) requireProof(isDeepStrictEqual(await unit.operationRuns.attemptsFor(run.id), snapshot.attempts.get(run.id)), SelfEditUsageUnavailable.Fence);
      }
    }
    for (const turn of selected.values()) requireProof(await unit.events.last(turn.id) === sequences.get(turn.id), SelfEditUsageUnavailable.Fence);
    requireProof(isDeepStrictEqual(await unit.selfEditJobs.get(job.tenant, job.jobId), job), SelfEditUsageUnavailable.Fence);
    const priced = { state: SelfEditUsageState.Priced, costUsd: totals.costUsd, totals: Object.freeze({ ...totals }), turnIds: Object.freeze(turnIds) };
    if (!held) {
      return Object.freeze({ ...priced, scope: SelfEditUsageScope.Terminal, turnSequences: Object.freeze(turnIds.map(turnId => Object.freeze({ turnId, seq: sequences.get(turnId)! }))) });
    }
    requireProof(active, SelfEditUsageUnavailable.Parent);
    const liveness = await unit.turns.liveness(active.id);
    requireProof(await unit.turns.holderOf(active.id) === held.worker && liveness && HELD_TURN_STATES.includes(liveness.state) && liveness.cancelReason === null, SelfEditUsageUnavailable.Fence);
    return Object.freeze({ ...priced, asOfParentTurnId: active.id, asOfParentSeq: sequences.get(active.id)! });
  } catch (error) { return { state: SelfEditUsageState.Unavailable, reason: error instanceof Unavailable ? error.reason : SelfEditUsageUnavailable.Read }; }
}
