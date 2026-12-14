import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { AiCallerKind, AiErrorCode, AiMessageSchema, AiRole, AiStopReason, SelfEditParentMetadata as M, SelfEditParentPolicyState, SelfEditPhase, SelfEditChildState, SelfEditUsageRole, selfEditUsageProvenanceSchema } from "@agent-harness/core";
import { AiToolErrorKind, AiCauseCode } from "@agent-harness/agent";
import { categoryOf } from "@agent-harness/agent/records/Cause";
import type { SelfEditJob, SelfEditUsageParent, SelfEditUsageChild } from "@agent-harness/core";
import { AiMessageAppendedEvent, AiMessageSource, AiModelGeneratedEvent, AiModelPurpose, AiToolResultEvent } from "@agent-harness/agent/events/Kinds";
import { AiToolCallSchema, AiToolCallState } from "@agent-harness/agent/tools/Call";
import { AiGeneratedSchema, stepMessage } from "@agent-harness/agent/records/Messages";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { SessionTurnState, TurnEventKind, newProject, newSessionProject } from "@agent-harness/sessions/records";
import type { Session, SessionTimeline, SessionTurn } from "@agent-harness/sessions/records";
import { settleTurn } from "@agent-harness/sessions/Usage";
import { readSelfEditUsage, readSelfEditTerminalUsage, SelfEditUsageScope, SelfEditUsageState, SelfEditUsageUnavailable } from "@agent-harness/sessions/selfedit/Usage";
import { selfEditParentRef } from "@agent-harness/sessions/selfedit/Bindings";
import { openTestStore } from "../event-bus/StoreSupport";
import { seedSession, seedTurn, START } from "../db/support";
import { currentSelfEditTestProcess } from "../support/SelfEditProcessSupport";
import { AiOperationCompletedEvent } from "@agent-harness/agent";
import { OPERATIONS, ENDPOINT_KINDS } from "@agent-harness/core";
import { newRunId, OperationRunStatus, OperationTrigger, OperationAttemptStatus } from "@agent-harness/core/operations/Run";
import { attemptMessageId } from "@agent-harness/sessions/OperationRuns";

const caller = { id: "ann", kind: AiCallerKind.User, name: null }, worker = "ledger-worker";
async function world(rootPrice = "0.1") {
  const store = await openTestStore(), unit = await store.storage.unitOfWork(), root = await seedSession(unit);
  const project = newProject({ tenant: root.session.tenant, name: "synthetic-ledger", slug: "synthetic-ledger", rootPath: "/synthetic-ledger" }); await unit.projects.create(project);
  await unit.sessionProjects.bind(newSessionProject({ sessionId: root.session.id, projectId: project.id }));
  const process = currentSelfEditTestProcess();
  const make = async (session: Session, timeline: SessionTimeline, init: Partial<SessionTurn>, price: string | null) => {
    const depth = await unit.timelines.turnCount(timeline.id) + 1;
    const turn = await seedTurn(unit, session, timeline, depth, { request: { caller }, model: "synthetic:m", state: SessionTurnState.Pending, ...init });
    expect(await unit.turns.claim(turn.id, worker, START)).toBe(true); await unit.turns.reload(turn); await unit.commit();
    const journal = new SessionJournal(unit, session, turn, newJournalPolicy({ timelineId: timeline.id }), { offering: async (address) => price === null || address === "unpriced:m" ? null : { pricing: { prompt: price, completion: "0", overrides: [] }, discount: undefined } });
    let seq = 0, index = 0;
    const envelope = () => ({ id: randomUUID(), agentId: "synthetic", turnId: turn.id, seq: ++seq, at: START });
    const append = async (role: typeof AiRole[keyof typeof AiRole], content: unknown[]) => {
      const message = AiMessageSchema.parse({ id: randomUUID(), role, content });
      await journal.commit(AiMessageAppendedEvent.schema.parse({ ...envelope(), message, index: index++, producedBy: role === AiRole.TOOL ? AiMessageSource.Tools : AiMessageSource.Model })); return message;
    };
    const answer = await append(AiRole.ASSISTANT, [{ kind: "text", text: "synthetic priced response" }]);
    const generated = AiModelGeneratedEvent.schema.parse({ ...envelope(), step: 1, purpose: AiModelPurpose.Turn, node: null, address: "synthetic:m", generation: { message: answer, stopReason: AiStopReason.EndTurn, usage: { inputTokens: 1, outputTokens: 0 } } });
    await journal.commit(generated); await journal.commit(generated);
    const recorded = stepMessage([AiGeneratedSchema.parse({ stopReason: AiStopReason.EndTurn, usage: generated.generation.usage, model: "synthetic:m", node: null, costUsd: await journal.cost("synthetic:m", generated.generation.usage, START) })], { id: randomUUID() });
    await journal.commit(AiMessageAppendedEvent.schema.parse({ ...envelope(), message: recorded, index: index++, producedBy: AiMessageSource.Step }));
    const close = async (to: SessionTurnState = SessionTurnState.FinalAnswer, unknownModelUsage = false) => {
      const totals = await unit.usage.totalsOfTurns([turn.id]); await settleTurn(unit, turn, { spent: null, at: START });
      Object.assign(turn, { inputTokens: totals.inputTokens, outputTokens: totals.outputTokens, cacheReadTokens: totals.cacheReadTokens, cacheWriteTokens: totals.cacheWriteTokens, endedAt: START });
      if (unknownModelUsage) Object.assign(turn, { causeCategory: categoryOf(AiCauseCode.ModelUnavailable), causeCode: AiCauseCode.ModelUnavailable, errorCode: AiCauseCode.ModelUnavailable, causeMessage: "synthetic unreported model attempt", errorMessage: "synthetic unreported model attempt" });
      await unit.turns.move(turn, { kind: TurnEventKind.End, to }); await unit.commit();
    };
    const operation = async (unpriced = false) => {
      const id = newRunId(), spec = OPERATIONS["permission.check"];
      const event = AiOperationCompletedEvent.schema.parse({ ...envelope(), node: "synthetic-operation",
        run: { id, tenant: session.tenant, sessionId: session.id, timelineId: timeline.id, turnId: turn.id, aspect: spec.aspect, operation: spec.id, trigger: OperationTrigger.Turn, status: OperationRunStatus.Ok, settingsDigest: "synthetic", inputDigest: "synthetic", startedAt: START, finishedAt: START },
        attempts: [{ runId: id, n: 1, endpoint: ENDPOINT_KINDS.Chat, model: unpriced ? "unpriced:m" : "synthetic:m", status: OperationAttemptStatus.Ok, usage: { prompt_tokens: 4, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 1, cache_write_tokens: 1 } }, latencyMs: 7 }] });
      await journal.commit(event); await journal.commit(event);
      return { id, messageId: attemptMessageId(id, 1) };
    };
    return { session, timeline, turn, journal, envelope, append, answer, close, operation };
  };
  const unrelated = await make(root.session, root.timeline, { externalRef: "unrelated-root-work" }, "9007199254740993"); await unrelated.close();
  const jobId = randomUUID(), parent = await make(root.session, root.timeline, { externalRef: selfEditParentRef(jobId, 1), metadata: { [M.JobId]: jobId, [M.StartAttempt]: "1", [M.ConfigurationDigest]: "c".repeat(64) } }, rootPrice);
  const job: SelfEditJob = { jobId, requestId: randomUUID(), tenant: "default", callerId: caller.id, callerKind: caller.kind, sessionId: root.session.id, issueId: "synthetic-issue", parentPolicy: { state: SelfEditParentPolicyState.Captured, parentTurnId: parent.turn.id, startAttempt: 1, policyDigest: "d".repeat(64) },
    target: { repoIdentity: "synthetic", baseCheckout: "/synthetic", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "synthetic", deployedBuildId: "synthetic" }, authorization: { executionMode: "trusted_same_user", commands: [{ purpose: "gate", argv: ["synthetic"], timeoutMs: 1 }], worktree: true, envCopy: true, localMerge: true, restart: false }, deadline: "2099-01-01T00:00:00.000Z", attempt: 1, revision: 1, leaseGeneration: 1, leaseReceiptId: null, appliedEventIds: [], phase: SelfEditPhase.Editing, workspace: { workspaceId: "synthetic-workspace", rootPath: "/synthetic-workspace", branch: "synthetic", receiptId: "synthetic" }, builder: { state: "unbound" } };
  const history: { parents: SelfEditUsageParent[]; children: SelfEditUsageChild[] } = { parents: [{ attempt: 1, parentTurnId: parent.turn.id, startAttempt: 1, worker, process: { pid: process.processId, createdAt: process.creationTime } }], children: [] };
  Object.assign(job, { usageProvenance: history });
  const delegate = async (from: typeof parent, price: string | null, rootChild: boolean, role: SelfEditUsageRole = SelfEditUsageRole.Builder, failed = false) => {
    const callId = randomUUID(), name = role === SelfEditUsageRole.Builder ? "agent_builder" : "agent_reviewer", task = rootChild ? JSON.stringify({ job_id: jobId, attempt: job.attempt }) : "nested synthetic work";
    const input = { task }, asked = await from.append(AiRole.ASSISTANT, [{ kind: "tool_use", toolUseId: callId, name, input }]);
    const made = await seedSession(unit, { trigger: "subagent", parentSessionId: from.session.id, parentTurnId: from.turn.id, parentCallId: callId });
    await unit.sessionProjects.bind(newSessionProject({ sessionId: made.session.id, projectId: project.id, workspace: "synthetic-workspace" }));
    const child = await make(made.session, made.timeline, { metadata: { delegate: name, delegated_by_call: callId, origin_session_id: from.session.id } }, price);
    const output = rootChild ? JSON.stringify({ jobId, attempt: job.attempt, childSessionId: child.session.id, workspaceId: "synthetic-workspace", candidateSha: "b".repeat(40), sourceMerged: false, role: role === SelfEditUsageRole.Builder ? SelfEditUsageRole.Builder : SelfEditUsageRole.Reviewer, output: "synthetic", executionMode: "trusted_same_user" }) : "nested finished";
    const result = { kind: "tool_result", toolUseId: callId, output: failed ? "synthetic owned child failed" : output, isError: failed }, returned = await from.append(AiRole.TOOL, [result]);
    await from.journal.commit(AiToolResultEvent.schema.parse({ ...from.envelope(), why: null, call: AiToolCallSchema.parse({ callId, toolUseId: callId, step: 1, name, input, caller, sourceMessageId: asked.id, sourceContentIndex: 0, resultMessageId: returned.id, result,
      state: failed ? AiToolCallState.Failed : AiToolCallState.Succeeded, error: failed ? { kind: AiToolErrorKind.Target, code: AiErrorCode.SelfEditConflict, message: "synthetic owned child failed", retryable: false } : null }) }));
    if (rootChild) history.children.push({ attempt: job.attempt, role, binding: { childSessionId: child.session.id, childTurnId: child.turn.id, parentTurnId: from.turn.id, parentCallId: callId, projectId: project.id, workspaceId: "synthetic-workspace", issueId: "synthetic-issue" } });
    return child;
  };
  const child = await delegate(parent, "0.2", true), nested = await delegate(child, "0.000000000000000001", false); await nested.close(); await child.close();
  Object.assign(job, { builder: { state: SelfEditChildState.Bound, binding: history.children[0]!.binding } });
  expect(selfEditUsageProvenanceSchema.safeParse(history).success).toBe(true);
  await unit.selfEditJobs.add(job); await unit.commit();
  const read = (held = parent) => readSelfEditUsage(unit, job, { parentTurnId: held.turn.id, startAttempt: Number(held.turn.metadata[M.StartAttempt]), worker });
  return { store, unit, root, parent, child, nested, job, history, make, delegate, read, async close() { await unit[Symbol.asyncDispose](); await store.close(); } };
}

test("job ledger uses exact journal prices, nested lineage and deterministic replay/timeline dedup, excluding unrelated root turns", async () => {
  const w = await world();
  try {
    expect((await w.read()).state).toBe(SelfEditUsageState.Priced);
    const branch = { ...w.child.timeline, id: randomUUID(), parentTimelineId: w.child.timeline.id }; await w.unit.timelines.add(branch); await w.unit.timelines.copyMembership(w.child.timeline.id, branch.id, { throughDepth: w.child.turn.depth }); await w.unit.commit();
    expect(await w.unit.turns.holderOf(w.parent.turn.id)).toBe(worker);
    expect(await w.unit.turns.get(w.parent.turn.id)).toMatchObject({ state: SessionTurnState.Running, cancelRequestedAt: null, request: { caller }, metadata: w.parent.turn.metadata });
    const first = await w.read(); expect(first.state).toBe(SelfEditUsageState.Priced);
    if (first.state !== SelfEditUsageState.Priced) throw new Error(first.reason);
    expect(first.costUsd).toBe("0.300000000000000001"); expect(first.totals.messages).toBe(3); expect(first.turnIds).toEqual([w.parent.turn.id, w.child.turn.id, w.nested.turn.id].sort()); expect(first.asOfParentTurnId).toBe(w.parent.turn.id); expect(await w.read()).toEqual(first);
  } finally { await w.close(); }
});

const refusals = {
  unpriced: SelfEditUsageUnavailable.Unpriced, unknown_model_attempt: SelfEditUsageUnavailable.Ledger, missing_usage: SelfEditUsageUnavailable.Ledger, missing_active_usage: SelfEditUsageUnavailable.Ledger, deleted_child: SelfEditUsageUnavailable.Descendant, deleted_nested: SelfEditUsageUnavailable.Descendant,
  wrong_caller: SelfEditUsageUnavailable.Parent, wrong_worker: SelfEditUsageUnavailable.Parent, legacy: SelfEditUsageUnavailable.History, ambiguous_gap: SelfEditUsageUnavailable.History,
  stale_fence: SelfEditUsageUnavailable.Fence, unsettled: SelfEditUsageUnavailable.Unsettled, missing_binding: SelfEditUsageUnavailable.History, wrong_binding_turn: SelfEditUsageUnavailable.History,
  wrong_workspace: SelfEditUsageUnavailable.Descendant, wrong_role: SelfEditUsageUnavailable.Descendant, cancelled: SelfEditUsageUnavailable.Parent, bounds: SelfEditUsageUnavailable.Bounds,
} as const;
test.each(Object.entries(refusals))("job ledger refuses unavailable ownership or pricing: %s", async (kind, expectedReason) => {
  const w = await world();
  try {
    expect((await w.read()).state).toBe(SelfEditUsageState.Priced);
    if (kind === "unpriced") { const extra = await w.delegate(w.parent, null, true); await extra.close(); }
    if (kind === "unknown_model_attempt") { const extra = await w.delegate(w.parent, "0.1", true, SelfEditUsageRole.Builder, true); await extra.close(SessionTurnState.Failed, true); }
    if (kind === "missing_usage") await w.unit.usage.remove(w.child.turn.id, w.child.answer.id!);
    if (kind === "missing_active_usage") await w.unit.usage.remove(w.parent.turn.id, w.parent.answer.id!);
    if (kind === "deleted_child") await w.unit.sessions.delete(w.child.session.id);
    if (kind === "deleted_nested") await w.unit.sessions.delete(w.nested.session.id);
    if (kind === "wrong_caller") { w.parent.turn.request = { caller: { ...caller, kind: AiCallerKind.Service } }; await w.unit.turns.save(w.parent.turn); }
    if (kind === "legacy") Reflect.deleteProperty(w.job, "usageProvenance");
    if (kind === "ambiguous_gap") Object.assign(w.job, { attempt: 2 });
    if (kind === "unsettled") { const extra = await w.delegate(w.parent, "0.1", true); expect(extra.turn.state).toBe(SessionTurnState.Running); }
    if (kind === "missing_binding") w.history.children.splice(0);
    if (kind === "wrong_binding_turn") w.history.children[0] = { ...w.history.children[0]!, binding: { ...w.history.children[0]!.binding, childTurnId: w.nested.turn.id } };
    if (kind === "wrong_workspace") await w.unit.sessionProjects.bind(newSessionProject({ sessionId: w.child.session.id, projectId: w.history.children[0]!.binding.projectId, workspace: "foreign-workspace" }));
    if (kind === "wrong_role") w.history.children[0] = { ...w.history.children[0]!, role: SelfEditUsageRole.Reviewer };
    if (kind === "cancelled") await w.unit.turns.markCancel(w.parent.turn.id, START, "synthetic cancellation");
    if (kind === "bounds") w.history.parents.push(...Array.from({ length: 1024 }, () => ({ ...w.history.parents[0]! })));
    await w.unit.selfEditJobs.update(w.job, w.job.revision); await w.unit.commit();
    const result = kind === "wrong_worker" ? await readSelfEditUsage(w.unit, w.job, { parentTurnId: w.parent.turn.id, startAttempt: 1, worker: "foreign-worker" }) : kind === "stale_fence" ? await readSelfEditUsage(w.unit, { ...w.job, revision: w.job.revision + 1 }, { parentTurnId: w.parent.turn.id, startAttempt: 1, worker }) : await w.read();
    expect(result).toEqual({ state: SelfEditUsageState.Unavailable, reason: expectedReason }); expect(Object.hasOwn(result, "costUsd")).toBe(false);
  } finally { await w.close(); }
});

test("retry ledger includes retained prior parent and replaced builder spend exactly once", async () => {
  const w = await world();
  try {
    await w.parent.close();
    const retry = await w.make(w.root.session, w.root.timeline, { externalRef: selfEditParentRef(w.job.jobId, 2), metadata: { [M.JobId]: w.job.jobId, [M.StartAttempt]: "2", [M.ConfigurationDigest]: "c".repeat(64) } }, "0.1");
    Object.assign(w.job, { attempt: 2, revision: 2, leaseGeneration: 2 });
    w.history.parents.push({ ...w.history.parents[0]!, attempt: 2, startAttempt: 2, parentTurnId: retry.turn.id });
    const child = await w.delegate(retry, "0.4", true); await child.close();
    Object.assign(w.job, { builder: { state: SelfEditChildState.Bound, binding: w.history.children.at(-1)!.binding } });
    await w.unit.selfEditJobs.update(w.job, 1); await w.unit.commit();
    const result = await w.read(retry); expect(result).toMatchObject({ state: SelfEditUsageState.Priced, costUsd: "0.800000000000000001", asOfParentTurnId: retry.turn.id });
    if (result.state === SelfEditUsageState.Priced) expect(result.turnIds).toHaveLength(5);
  } finally { await w.close(); }
});

test("base advance reuses a canonically recorded held parent without dropping or doubling spend", async () => {
  const w = await world();
  try {
    Object.assign(w.job, { attempt: 2, revision: 2, leaseGeneration: 2 }); w.history.parents.push({ ...w.history.parents[0]!, attempt: 2 });
    await w.unit.selfEditJobs.update(w.job, 1); await w.unit.commit();
    const result = await w.read(); expect(result).toMatchObject({ state: SelfEditUsageState.Priced, costUsd: "0.300000000000000001" });
    if (result.state === SelfEditUsageState.Priced) expect(result.turnIds).toHaveLength(3);
  } finally { await w.close(); }
});

test("ledger cost remains a decimal string beyond the JavaScript integer range", async () => {
  const w = await world("9007199254740993.000000000000000001");
  try { expect(await w.read()).toMatchObject({ state: SelfEditUsageState.Priced, costUsd: "9007199254740993.200000000000000002" }); }
  finally { await w.close(); }
});

test("recorded candidate and final reviewer roles use their real journal child spend", async () => {
  const w = await world();
  try {
    const reviewer = await w.delegate(w.parent, "0.3", true, SelfEditUsageRole.Reviewer); await reviewer.close();
    const finalReviewer = await w.delegate(w.parent, "0.4", true, SelfEditUsageRole.FinalReviewer); await finalReviewer.close();
    await w.unit.selfEditJobs.update(w.job, w.job.revision); await w.unit.commit();
    expect(await w.read()).toMatchObject({ state: SelfEditUsageState.Priced, costUsd: "1.000000000000000001", totals: { messages: 5 } });
  } finally { await w.close(); }
});

test("failed recorded delegate calls retain the actual child's priced spend", async () => {
  const w = await world();
  try {
    const failed = await w.delegate(w.parent, "0.3", true, SelfEditUsageRole.Builder, true); await failed.close();
    await w.unit.selfEditJobs.update(w.job, w.job.revision); await w.unit.commit();
    expect(await w.read()).toMatchObject({ state: SelfEditUsageState.Priced, costUsd: "0.600000000000000001", totals: { messages: 4 } });
  } finally { await w.close(); }
});

test.each(["intact", "deleted", "inconsistent", "unpriced"] as const)("held parent reconciles persisted operation attempt usage: %s", async (control) => {
  const w = await world();
  try {
    expect(await w.read()).toMatchObject({ state: SelfEditUsageState.Priced, costUsd: "0.300000000000000001" });
    const operation = await w.parent.operation(control === "unpriced");
    expect(await w.unit.operationRuns.attemptsFor(operation.id)).toHaveLength(1);
    expect(await w.unit.turns.holderOf(w.parent.turn.id)).toBe(worker);
    if (control !== "unpriced") expect(await w.read()).toMatchObject({ state: SelfEditUsageState.Priced, costUsd: "0.700000000000000001", totals: { messages: 4 } });
    if (control === "deleted") await w.unit.usage.remove(w.parent.turn.id, operation.messageId);
    if (control === "inconsistent") {
      const row = (await w.unit.usage.callsOfTurns([w.parent.turn.id])).find(row => row.messageId === operation.messageId)!;
      await w.unit.usage.remove(row.turnId, row.messageId);
      await w.unit.usage.record({ ...row, inputTokens: row.inputTokens + 1 }, []);
    }
    await w.unit.commit();
    const result = await w.read();
    if (control === "intact") expect(result).toMatchObject({ state: SelfEditUsageState.Priced, costUsd: "0.700000000000000001", totals: { messages: 4 } });
    else { expect(result).toEqual({ state: SelfEditUsageState.Unavailable, reason: control === "unpriced" ? SelfEditUsageUnavailable.Unpriced : SelfEditUsageUnavailable.Ledger }); expect(Object.hasOwn(result, "costUsd")).toBe(false); }
  } finally { await w.close(); }
});

type SettledPhase = typeof SelfEditPhase.Completed | typeof SelfEditPhase.Cancelled | typeof SelfEditPhase.RolledBack;
async function terminalJob(w: Awaited<ReturnType<typeof world>>, phase: SettledPhase = SelfEditPhase.Completed) {
  const job: Extract<SelfEditJob, { phase: SettledPhase }> = { ...w.job, phase, sourceMerged: true, resultReceiptId: "synthetic-terminal-receipt", revision: w.job.revision + 1 };
  await w.unit.selfEditJobs.update(job, w.job.revision); await w.unit.commit();
  return job;
}

test.each([SelfEditPhase.Completed, SelfEditPhase.Cancelled, SelfEditPhase.RolledBack] as const)("terminal ledger reports settled lifetime usage without selecting latest root work: %s", async (phase) => {
  const w = await world();
  const calls = w.unit.usage.callsOfTurns.bind(w.unit.usage);
  try {
    await w.parent.operation(); await w.parent.close(); const job = await terminalJob(w, phase);
    const unrelated = await w.make(w.root.session, w.root.timeline, { externalRef: "unrelated-new-root-work" }, "999");
    expect(await w.unit.turns.current(w.root.session.id)).toMatchObject({ id: unrelated.turn.id });
    // Repository rows have no order contract: equivalent reads must remain priced.
    let reads = 0;
    w.unit.usage.callsOfTurns = async ids => { const rows = await calls(ids); return ++reads % 2 ? rows : rows.reverse(); };
    const result = await readSelfEditTerminalUsage(w.unit, job);
    expect(result).toMatchObject({ state: SelfEditUsageState.Priced, scope: SelfEditUsageScope.Terminal, costUsd: "0.700000000000000001", totals: { messages: 4 } });
    if (result.state !== SelfEditUsageState.Priced) throw new Error(result.reason);
    expect(result.turnIds).toEqual([w.parent.turn.id, w.child.turn.id, w.nested.turn.id].sort());
    expect(result.turnSequences).toEqual(await Promise.all(result.turnIds.map(async turnId => ({ turnId, seq: await w.unit.events.last(turnId) }))));
    expect(Object.hasOwn(result, "asOfParentTurnId")).toBe(false); expect(await readSelfEditTerminalUsage(w.unit, job)).toEqual(result);
    await unrelated.close();
  } finally { w.unit.usage.callsOfTurns = calls; await w.close(); }
});

test("terminal lifetime ledger deduplicates base advance and timeline replay across retained retry parents", async () => {
  const w = await world();
  try {
    await w.parent.operation(); await w.parent.close();
    w.history.parents.push({ ...w.history.parents[0]!, attempt: 2 });
    const retry = await w.make(w.root.session, w.root.timeline, { externalRef: selfEditParentRef(w.job.jobId, 3), metadata: { [M.JobId]: w.job.jobId, [M.StartAttempt]: "3", [M.ConfigurationDigest]: "c".repeat(64) } }, "0.1");
    Object.assign(w.job, { attempt: 3, revision: 3, leaseGeneration: 3 });
    w.history.parents.push({ ...w.history.parents[0]!, attempt: 3, startAttempt: 3, parentTurnId: retry.turn.id });
    const replacement = await w.delegate(retry, "0.4", true); await replacement.close(); await retry.close();
    const branch = { ...w.child.timeline, id: randomUUID(), parentTimelineId: w.child.timeline.id }; await w.unit.timelines.add(branch); await w.unit.timelines.copyMembership(w.child.timeline.id, branch.id, { throughDepth: w.child.turn.depth });
    await w.unit.selfEditJobs.update(w.job, 1); await w.unit.commit();
    const result = await readSelfEditTerminalUsage(w.unit, await terminalJob(w));
    expect(result).toMatchObject({ state: SelfEditUsageState.Priced, scope: SelfEditUsageScope.Terminal, costUsd: "1.200000000000000001", totals: { messages: 6 } });
    if (result.state === SelfEditUsageState.Priced) { expect(result.turnIds).toHaveLength(5); expect(result.turnSequences).toHaveLength(5); }
  } finally { await w.close(); }
});

const terminalRefusals = {
  parent_inflight: SelfEditUsageUnavailable.Unsettled, operation_inflight: SelfEditUsageUnavailable.Unsettled,
  missing_operation: SelfEditUsageUnavailable.Ledger, unpriced_operation: SelfEditUsageUnavailable.Unpriced,
  missing_history: SelfEditUsageUnavailable.History, deleted_parent_session: SelfEditUsageUnavailable.Parent,
  revision_changed: SelfEditUsageUnavailable.Fence, sequence_changed: SelfEditUsageUnavailable.Fence,
  ledger_changed: SelfEditUsageUnavailable.Ledger, terminal_revoked: SelfEditUsageUnavailable.Fence,
} as const;
test.each(Object.entries(terminalRefusals))("terminal lifetime ledger refuses incomplete or changed evidence: %s", async (control, reason) => {
  const w = await world();
  const calls = w.unit.usage.callsOfTurns.bind(w.unit.usage);
  try {
    const operation = await w.parent.operation(control === "unpriced_operation");
    if (control !== "parent_inflight") await w.parent.close();
    const job = await terminalJob(w);
    if (control !== "parent_inflight" && control !== "unpriced_operation") expect((await readSelfEditTerminalUsage(w.unit, job)).state).toBe(SelfEditUsageState.Priced);
    if (control === "missing_operation") await w.unit.usage.remove(w.parent.turn.id, operation.messageId);
    if (control === "missing_history") { Reflect.deleteProperty(job, "usageProvenance"); await w.unit.selfEditJobs.update(job, job.revision); }
    if (control === "deleted_parent_session") await w.unit.sessions.delete(w.root.session.id);
    if (control === "operation_inflight") {
      const run = await w.unit.operationRuns.get(operation.id); if (!run) throw new Error("fixture operation missing");
      await w.unit.operationRuns.insertRun({ ...run, id: newRunId(), finishedAt: null }, []);
    }
    await w.unit.commit();
    let injected = false;
    w.unit.usage.callsOfTurns = async ids => {
      const rows = await calls(ids);
      if (!injected) {
        injected = true;
        if (control === "revision_changed") await w.unit.selfEditJobs.update({ ...job, revision: job.revision + 1 }, job.revision);
        if (control === "terminal_revoked") await w.unit.selfEditJobs.update({ ...job, revision: job.revision + 1, phase: SelfEditPhase.RecoveryRequired, sourceMerged: null }, job.revision);
        if (control === "sequence_changed") await w.nested.append(AiRole.ASSISTANT, [{ kind: "text", text: "synthetic late journal event" }]);
        if (control === "ledger_changed") await w.unit.usage.remove(w.parent.turn.id, operation.messageId);
        await w.unit.commit();
      }
      return rows;
    };
    const result = await readSelfEditTerminalUsage(w.unit, job);
    expect(result).toEqual({ state: SelfEditUsageState.Unavailable, reason }); expect(Object.hasOwn(result, "costUsd")).toBe(false);
  } finally { w.unit.usage.callsOfTurns = calls; await w.close(); }
});

test.each([SelfEditPhase.Requested, SelfEditPhase.Blocked, SelfEditPhase.Handoff, SelfEditPhase.RecoveryRequired] as const)("terminal ledger refuses unsettled canonical job phase: %s", async phase => {
  const w = await world();
  try {
    await w.parent.close(); const job = await terminalJob(w);
    Object.assign(job, { phase }); await w.unit.selfEditJobs.update(job, job.revision); await w.unit.commit();
    expect(await readSelfEditTerminalUsage(w.unit, job)).toEqual({ state: SelfEditUsageState.Unavailable, reason: SelfEditUsageUnavailable.Unsettled });
  } finally { await w.close(); }
});
