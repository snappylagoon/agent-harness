import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AiCallerKind, AiErrorCode, AiCallerSchema, SelfEditParentPolicyState as PS, SelfEditParentMetadata, selfEditParentRef } from "@agent-harness/core";
import { SelfEditPhase as P, SelfEditEventKind as E, type SelfEditFact, type SelfEditJob } from "@agent-harness/core/selfedit/State";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { SelfEditJobsService } from "@agent-harness/sessions/services/SelfEditJobs";
import { newIssue } from "@agent-harness/sessions";
import type { IStorage } from "@agent-harness/storage/Storage";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { EventType } from "@agent-harness/event-bus";
import { seedSession } from "../db/support";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";
import { newSessionTurn, SessionTurnState } from "@agent-harness/sessions/records/index";
import { currentSelfEditTestProcess } from "../support/SelfEditProcessSupport";
const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
let store: TestStore;
let storage: IStorage;
let uow: MikroSessionUnitOfWork;
let service: SelfEditJobsService;
let sessionId: string;
const request = () => ({ requestId: "request", sessionId,
  target: { repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "d", deployedBuildId: "old" },
  authorization: { executionMode: "trusted_same_user" as const, commands: [{ purpose: "gate" as const, argv: ["bun", "--no-env-file", "test"], timeoutMs: 60000 }], worktree: true as const, envCopy: false, localMerge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z" });
const fact = (job: SelfEditJob, f: SelfEditFact, eventId = "fact") => ({ ...f, eventId, jobId: job.jobId, attempt: job.attempt,
  expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: "2026-12-13T23:00:00.000Z" });
beforeEach(async () => {
  store = await openTestStore(); storage = store.storage;
  uow = await storage.unitOfWork() as MikroSessionUnitOfWork;
  sessionId = (await seedSession(uow)).session.id;
  await uow.commit();
  service = new SelfEditJobsService({ uow, tenant: "default", access: new OwnerOnly("default") });
});
afterEach(async () => { await uow?.rollback(); await store?.close(); });
describe("durable self-edit jobs", () => {
  test("legacy absent usage history stays absent across committed transitions, never serialized as null", async () => {
    const { usageProvenance: omitted, ...legacy } = await service.create(ann, request());
    expect(omitted).toEqual({ parents: [], children: [] });
    await uow.selfEditJobs.update(legacy, legacy.revision); await uow.commit();
    let job = await service.get(ann, legacy.jobId);
    for (const [index, value] of ([{ kind: E.RequestValidated, payload: { reservationId: "res" } },
      { kind: E.WorkspaceReady, payload: { workspace: { workspaceId: "w", rootPath: "/owned", branch: "job", receiptId: "prepared" } } }] satisfies SelfEditFact[]).entries()) {
      await service.apply(fact(job, value, `legacy:${index}`)); await uow.commit();
      job = await service.get(ann, job.jobId);
      expect(Object.hasOwn(job, "usageProvenance")).toBe(false);
    }
    await expect(service.bindUsageParent(job, { parentTurnId: "unknown", startAttempt: 1, worker: "unknown", process: { pid: 1, createdAt: "1" } })).rejects.toMatchObject({ code: AiErrorCode.SelfEditConflict });
  });
  async function heldParent(job: SelfEditJob) {
    const session = await uow.sessions.get(sessionId);
    const turn = newSessionTurn({ sessionId, originTimelineId: session!.activeTimelineId!, depth: 0, state: SessionTurnState.Pending,
      externalRef: selfEditParentRef(job.jobId, 1), request: { caller: ann },
      metadata: { [SelfEditParentMetadata.JobId]: job.jobId, [SelfEditParentMetadata.StartAttempt]: "1" } });
    await uow.turns.add(turn);
    expect(await uow.turns.claim(turn.id, "usage-worker", new Date())).toBe(true);
    await uow.commit();
    const identity = currentSelfEditTestProcess();
    return { parentTurnId: turn.id, startAttempt: 1, worker: "usage-worker", process: { pid: identity.processId, createdAt: identity.creationTime } };
  }
  test("verified parent history and its notification roll back together and replay only once", async () => {
    if (process.platform !== "win32") return;
    const job = await service.create(ann, request()), parent = await heldParent(job);
    const association = fact(job, { kind: E.ParentTurnBound, payload: parent }, "usage-parent");
    await service.apply(association); await uow.rollback();
    expect((await service.get(ann, job.jobId)).usageProvenance).toEqual({ parents: [], children: [] });
    expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(1);
    await uow.commit();
    const bound = await service.apply(association); await uow.commit();
    const reader = await store.another(), unit = await reader.unitOfWork() as MikroSessionUnitOfWork;
    try {
      const reopened = new SelfEditJobsService({ uow: unit, tenant: "default", access: new OwnerOnly("default") });
      expect(await reopened.apply(association)).toEqual(bound); await unit.commit();
      expect(bound.usageProvenance?.parents).toEqual([{ attempt: 1, ...parent }]);
      expect(await unit.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(2);
    } finally { await unit.rollback(); }
  });
  test.each(["missing_turn", "wrong_holder", "wrong_birth", "wrong_start", "wrong_caller_kind"])("parent usage refuses %s before any history or notification", async kind => {
    if (process.platform !== "win32") return;
    const job = await service.create(ann, request()), original = await heldParent(job);
    const parent = structuredClone(original);
    if (kind === "missing_turn") parent.parentTurnId = "missing";
    if (kind === "wrong_holder") parent.worker = "other";
    if (kind === "wrong_birth") parent.process.createdAt += "1";
    if (kind === "wrong_start") parent.startAttempt = 2;
    if (kind === "wrong_caller_kind") {
      const turn = await uow.turns.get(parent.parentTurnId);
      await uow.turns.save({ ...turn!, request: { caller: { ...ann, kind: AiCallerKind.Service } } }); await uow.commit();
    }
    await expect(service.bindUsageParent(job, parent)).rejects.toMatchObject({ code: AiErrorCode.SelfEditConflict });
    await uow.rollback();
    expect((await service.get(ann, job.jobId)).usageProvenance).toEqual({ parents: [], children: [] });
    expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(1);
  });
  test.each(Object.values(AiCallerKind))("%s caller kind survives storage replay and refuses same-id authority collision", async kind => {
    const caller = AiCallerSchema.parse({ id: ann.id, kind });
    const job = await service.create(caller, request()); await uow.commit();
    const otherKind = kind === AiCallerKind.User ? AiCallerKind.Service : AiCallerKind.User;
    await expect(service.create(AiCallerSchema.parse({ id: ann.id, kind: otherKind }), request())).rejects.toMatchObject({ code: AiErrorCode.SelfEditConflict });
    await uow.rollback();
    expect(await service.create(caller, request())).toMatchObject({ callerKind: kind, parentPolicy: { state: PS.Uncaptured }, revision: 0 });
    expect((await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged]))).toHaveLength(1);
    expect((await service.get(caller, job.jobId)).callerKind).toBe(kind);
  });
  test("policy capture and its notification roll back together, then replay after reopening", async () => {
    let job = await service.create(ann, request());
    job = await service.apply(fact(job, { kind: E.RequestValidated, payload: { reservationId: "reservation" } }, "validated"));
    job = await service.apply(fact(job, { kind: E.WorkspaceReady, payload: { workspace: { workspaceId: "w", rootPath: "/owned", branch: "job", receiptId: "prepared" } } }, "ready"));
    await uow.commit();
    const capture = fact(job, { kind: E.ParentPolicyCaptured, payload: { parentTurnId: "parent", startAttempt: 1, policyDigest: "f".repeat(64) } }, "captured");
    await service.apply(capture); await uow.rollback();
    expect((await service.get(ann, job.jobId)).parentPolicy).toEqual({ state: PS.Uncaptured });
    expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(3);
    await uow.commit();
    const captured = await service.apply(capture); await uow.commit();
    const other = await store.another(), unit = await other.unitOfWork() as MikroSessionUnitOfWork;
    try {
      const reopened = new SelfEditJobsService({ uow: unit, tenant: "default", access: new OwnerOnly("default") });
      expect(await reopened.apply(capture)).toEqual(captured); await unit.commit();
      expect(await unit.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(4);
    } finally { await unit.rollback(); }
  });
  test("a committed request survives reopening and identical create replays once", async () => {
    const first = await service.create(ann, request()); await uow.commit();
    await storage.close(); storage = await store.another();
    uow = await storage.unitOfWork() as MikroSessionUnitOfWork;
    service = new SelfEditJobsService({ uow, tenant: "default", access: new OwnerOnly("default") });
    expect(await service.create(ann, request())).toEqual(first);
    expect((await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged]))).toHaveLength(1);
  });
  test("parallel identical requests return one identity and one event", async () => {
    const results = await Promise.all([service.create(ann, request()), service.create(ann, request())]);
    expect(results[0]!.jobId).toBe(results[1]!.jobId);
    expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(1);
  });
  test("separate connections race for the same request without duplicate publication", async () => {
    const other = await store.another();
    const otherUow = await other.unitOfWork();
    const second = new SelfEditJobsService({ uow: otherUow, tenant: "default", access: new OwnerOnly("default") });
    try {
      const results = await Promise.all([
        service.create(ann, request()).then(async job => { await uow.commit(); return job; }),
        second.create(ann, request()).then(async job => { await otherUow.commit(); return job; }),
      ]);
      expect(results[0]!.jobId).toBe(results[1]!.jobId);
      expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(1);
    } finally { await otherUow.rollback(); }
  });
  test("repository insertion replay does not publish twice", async () => {
    const job = await service.create(ann, request());
    await uow.selfEditJobs.add(job);
    expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(1);
  });
  test("operator policy can narrow session-owner writes", async () => {
    const access = new class extends OwnerOnly { override canConfigureTypes() { return false; } }("default");
    const restricted = new SelfEditJobsService({ uow, tenant: "default", access });
    await expect(restricted.create(ann, request())).rejects.toMatchObject({ code: AiErrorCode.SelfEditNotFound });
  });
  test("reused request id with different scope conflicts", async () => {
    await service.create(ann, request());
    await expect(service.create(ann, { ...request(), authorization: { ...request().authorization, restart: false } })).rejects.toMatchObject({ code: AiErrorCode.SelfEditConflict });
  });
  test.each([
    { executionMode: "enforced_loopback" as const },
    { commands: [{ purpose: "gate" as const, argv: ["bun", "test", "different"], timeoutMs: 60000 }] },
  ])("request replay refuses changed execution authority %j", async scope => {
    await service.create(ann, request());
    await expect(service.create(ann, { ...request(), authorization: { ...request().authorization, ...scope } })).rejects.toMatchObject({ code: AiErrorCode.SelfEditConflict });
  });
  test("execution mode and exact argv remain explicit, with no silent downgrade or trimming", async () => {
    const authorization = { ...request().authorization, executionMode: "enforced_loopback" as const, commands: [{ purpose: "gate" as const, argv: ["bun", "test", " spaced ", ""], timeoutMs: 5000 }] };
    const job = await service.create(ann, { ...request(), authorization });
    expect(job.authorization).toEqual(authorization);
  });
  test.each(["stranger", "other_tenant", "empty_session"])("%s cannot create or read another session's job", async kind => {
    const made = await service.create(ann, request());
    const other = kind === "other_tenant" ? new SelfEditJobsService({ uow, tenant: "other", access: new OwnerOnly() }) : service;
    await expect(other.create(kind === "stranger" ? bob : ann, { ...request(), sessionId: kind === "empty_session" ? " " : sessionId })).rejects.toMatchObject({ code: kind === "empty_session" ? AiErrorCode.SelfEditInvalid : AiErrorCode.SelfEditNotFound });
    if (kind !== "empty_session") await expect(other.get(kind === "stranger" ? bob : ann, made.jobId)).rejects.toMatchObject({ code: AiErrorCode.SelfEditNotFound });
  });
  test("rollback removes state and its bus fact", async () => {
    const job = await service.create(ann, request());
    await uow.rollback();
    expect(await uow.selfEditJobs.get("default", job.jobId)).toBeNull();
    expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toEqual([]);
  });
  test("stale events and failed compare-and-set write no new fact", async () => {
    const job = await service.create(ann, request());
    await service.apply(fact(job, { kind: E.RequestValidated, payload: { reservationId: "res" } }));
    await expect(service.apply({ ...fact(job, { kind: E.StepFailed, payload: { failureCode: "failed" } }), eventId: "stale" })).rejects.toMatchObject({ code: AiErrorCode.SelfEditConflict });
    expect(await uow.selfEditJobs.update({ ...job, revision: 1 }, 0)).toBe(false);
    expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toHaveLength(2);
  });
  test("cancel of unstarted work verifies no effects and is idempotent", async () => {
    const job = await service.create(ann, request());
    const input = { jobId: job.jobId, commandId: "stop", expectedRevision: 0 };
    const result = await service.cancel(ann, input);
    expect(result).toMatchObject({ phase: P.Cancelled, sourceMerged: false, revision: 2 });
    expect(await service.cancel(ann, input)).toEqual(result);
  });
  test("retry increments attempt, preserves scope, and replays without another write", async () => {
    const job = await service.create(ann, request());
    const blocked = await service.apply(fact(job, { kind: E.StepFailed, payload: { failureCode: "capture_failed" } }));
    const input = { jobId: job.jobId, commandId: "again", expectedRevision: blocked.revision };
    const retried = await service.retry(ann, input);
    expect(retried).toMatchObject({ attempt: 2, phase: P.Requested, authorization: job.authorization });
    expect(await service.retry(ann, input)).toEqual(retried);
  });
  test("a failed active effect requires reconciliation before public retry", async () => {
    const job = await service.create(ann, request());
    const preparing = await service.apply(fact(job, { kind: E.RequestValidated, payload: { reservationId: "res" } }));
    const blocked = await service.apply(fact(preparing, { kind: E.StepFailed, payload: { failureCode: "prepare_failed" } }, "failed"));
    await expect(service.retry(ann, { jobId: job.jobId, commandId: "again", expectedRevision: blocked.revision })).rejects.toMatchObject({ code: AiErrorCode.SelfEditConflict });
  });
  test("child binding commits before execution and survives cancellation as a checkpoint", async () => {
    const issue = newIssue({ tenant: "default", projectId: "project", sessionId, title: "fixture", createdByKind: "person", createdByRef: ann.id });
    await uow.issues.create(issue);
    let job = await service.create(ann, { ...request(), issueId: issue.id });
    job = await service.apply(fact(job, { kind: E.RequestValidated, payload: { reservationId: "res" } }, "validated"));
    job = await service.apply(fact(job, { kind: E.WorkspaceReady, payload: { workspace: { workspaceId: "w", rootPath: "/job", branch: "job", receiptId: "receipt" } } }, "ready"));
    const binding = { childSessionId: "child", childTurnId: "turn", parentTurnId: "parent", parentCallId: "call", projectId: "project", workspaceId: "w", issueId: issue.id };
    job = await service.apply(fact(job, { kind: E.ParentPolicyCaptured, payload: { parentTurnId: binding.parentTurnId, startAttempt: 1, policyDigest: "f".repeat(64) } }, "policy"));
    job = await service.apply(fact(job, { kind: E.BuilderBound, payload: binding }, "bound"));
    await uow.commit();
    expect(await service.get(ann, job.jobId)).toMatchObject({ builder: { state: "bound", binding } });
    const cancelled = await service.cancel(ann, { jobId: job.jobId, commandId: "stop", expectedRevision: job.revision });
    await uow.commit();
    expect(cancelled).toMatchObject({ phase: P.Cancelling, checkpoint: { builder: { state: "bound", binding } } });
  });
  test.each([
    { callerKind: AiCallerKind.Service },
    { target: { ...request().target, token: "canary" } }, { authorization: { ...request().authorization, token: "canary" } },
    { sessionId: "\n" }, { target: { ...request().target, baseRef: "HEAD" } }, { deadline: "2020-01-01T00:00:00.000Z" },
    { authorization: { ...request().authorization, executionMode: undefined } },
    { authorization: { ...request().authorization, commands: [] } },
    { authorization: { ...request().authorization, commands: [{ argv: ["bun", "test"], timeoutMs: 100 }] } },
    { authorization: { ...request().authorization, commands: [{ purpose: "candidate", argv: ["git", "commit"], timeoutMs: 100 }] } },
    { authorization: { ...request().authorization, commands: [{ purpose: "unknown", argv: ["bun", "test"], timeoutMs: 100 }] } },
    { authorization: { ...request().authorization, commands: [{ purpose: "gate" as const, argv: ["bun", "\n"], timeoutMs: 100 }] } },
    { authorization: { ...request().authorization, commands: [{ purpose: "gate" as const, argv: ["bun"], timeoutMs: 0 }] } },
  ])("rejects unsafe input %j before persistence", async override => {
    await expect(service.create(ann, { ...request(), ...override } as never)).rejects.toMatchObject({ code: AiErrorCode.SelfEditInvalid });
    expect(await uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged])).toEqual([]);
  });
});
