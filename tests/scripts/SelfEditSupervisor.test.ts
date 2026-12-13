import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SelfEditSupervisor } from "../../scripts/selfedit/Supervisor";
import { SupervisorEffectKind, SupervisorPhase, SupervisorResultKind } from "../../scripts/selfedit/SupervisorContract";
import type { SupervisorEffect, SupervisorEffectResult, SupervisorRequest } from "../../scripts/selfedit/SupervisorContract";
import { SupervisorJournal } from "../../scripts/selfedit/SupervisorJournal";
import { assertManagedSupervisorAvailable } from "../../scripts/selfedit/SupervisorLauncher";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const owner = { pid: 123, createdAt: "123456789" };
const request: SupervisorRequest = { deploymentId: "fixture", jobId: "job", attempt: 1, leaseGeneration: 1, requestId: "request", deadline: Date.now() + 60_000, artifactDigest: "a".repeat(64), credentialRef: "credential:fixture" };
function fixture(execute: () => Promise<SupervisorEffectResult> = async () => ({ kind: SupervisorResultKind.Applied }), suppliedOwner = owner) {
  const root = mkdtempSync(join(tmpdir(), "supervisor-unit-")); roots.push(root);
  const path = join(root, "journal");
  const journal = new SupervisorJournal(path, () => undefined);
  let executions = 0; let reconciliations = 0;
  const ports = { now: Date.now, assertLease: () => undefined,
    execute: async () => { executions++; return execute(); },
    reconcile: async (): Promise<SupervisorEffectResult> => { reconciliations++; return { kind: SupervisorResultKind.Unknown }; },
  };
  const supervisor = new SelfEditSupervisor(journal, suppliedOwner, ports);
  return { path, journal, ports, supervisor, counts: () => ({ executions, reconciliations }) };
}
const drain = (): SupervisorEffect => ({ identity: { deploymentId: request.deploymentId, jobId: request.jobId, attempt: request.attempt, leaseGeneration: request.leaseGeneration }, effectId: "drain-1", kind: SupervisorEffectKind.Drain, deadline: Date.now() + 5_000 });

describe("external supervisor effect ownership", () => {
  test("accept and cancel retry preserve the durable first receipt", () => {
    const f = fixture();
    const receipt = f.supervisor.accept(request);
    expect(f.supervisor.accept({ ...request })).toEqual(receipt);
    const cancelled = f.supervisor.cancel(request, "cancel-1");
    expect(cancelled.phase).toBe(SupervisorPhase.Cancelled);
    expect(f.supervisor.cancel(request, "cancel-2")).toEqual(cancelled);
    expect(f.counts().executions).toBe(0);
  });
  test.each(["attempt", "leaseGeneration", "jobId", "deploymentId", "artifactDigest", "requestId"] as const)("changed %s cannot reacquire an accepted deployment", (key) => {
    const f = fixture(); f.supervisor.accept(request);
    const changed = { ...request, [key]: key === "artifactDigest" ? "b".repeat(64) : typeof request[key] === "number" ? 2 : "different" };
    expect(() => f.supervisor.accept(changed)).toThrow("supervisor_deployment_busy");
  });
  test("effect intent is flushed before execution; duplicate delivery never executes twice", async () => {
    let f: ReturnType<typeof fixture>;
    f = fixture(async () => {
      expect(new SupervisorJournal(f.path, () => undefined).latest?.phase).toBe(SupervisorPhase.Pending);
      return { kind: SupervisorResultKind.Applied };
    });
    f.supervisor.accept(request); const effect = drain();
    await f.supervisor.run(effect); await f.supervisor.run(effect);
    expect(f.counts().executions).toBe(1);
  });
  test("crash between intent and result reconciles without executing another spawn", async () => {
    const f = fixture(); const receipt = f.supervisor.accept(request);
    f.journal.append({ ...receipt, revision: 2, phase: SupervisorPhase.Pending, effect: drain() });
    const restarted = new SelfEditSupervisor(new SupervisorJournal(f.path, () => undefined), { ...owner, createdAt: "987654321" }, f.ports);
    expect((await restarted.recover()).phase).toBe(SupervisorPhase.RecoveryRequired);
    expect(f.counts()).toEqual({ executions: 0, reconciliations: 1 });
    await expect(restarted.run({ ...drain(), effectId: "new" })).rejects.toThrow("supervisor_reconciliation_required");
  });
  test("timeout fences late effect completion rather than permitting retry", async () => {
    const f = fixture(() => new Promise((resolve) => setTimeout(() => resolve({ kind: SupervisorResultKind.Applied }), 35)));
    f.supervisor.accept(request);
    expect((await f.supervisor.run({ ...drain(), deadline: Date.now() + 10 })).phase).toBe(SupervisorPhase.RecoveryRequired);
    await Bun.sleep(45);
    expect(f.journal.latest?.phase).toBe(SupervisorPhase.RecoveryRequired);
  });
  test("cancellation during an effect is retained and requires owned rollback", async () => {
    let finish!: (value: SupervisorEffectResult) => void;
    const f = fixture(() => new Promise((resolve) => { finish = resolve; }));
    f.supervisor.accept(request);
    const pending = f.supervisor.run(drain());
    f.supervisor.cancel(request, "cancel"); finish({ kind: SupervisorResultKind.Applied });
    expect((await pending).cancelRequestId).toBe("cancel");
    await expect(f.supervisor.run({ ...drain(), effectId: "stop", kind: SupervisorEffectKind.StopOld })).rejects.toThrow("supervisor_illegal_effect");
    f.ports.execute = async () => ({ kind: SupervisorResultKind.Applied });
    expect((await f.supervisor.run({ ...drain(), effectId: "rollback", kind: SupervisorEffectKind.Rollback })).phase).toBe(SupervisorPhase.Cancelled);
  });
  test.each(["torn", "checksum", "revision", "blank_row"])("journal %s corruption blocks recovery", (kind) => {
    const f = fixture(); f.supervisor.accept(request);
    const bytes = readFileSync(f.path, "utf8");
    writeFileSync(f.path, kind === "torn" ? bytes.slice(0, -2) : kind === "checksum" ? bytes.replace("credential:fixture", "credential:changed") : kind === "blank_row" ? `${bytes}\n` : bytes.replace('"revision":1', '"revision":9'));
    expect(() => new SupervisorJournal(f.path, () => undefined)).toThrow(/supervisor_journal_/);
  });
  test("lost native lease rejects a durable mutation", () => {
    const f = fixture(); f.supervisor.accept(request);
    f.ports.assertLease = () => { throw new Error("lease_lost"); };
    expect(() => f.supervisor.cancel(request, "cancel")).toThrow("lease_lost");
  });
  test("managed application activation stays blocked", () => {
    expect(assertManagedSupervisorAvailable).toThrow("managed_supervisor_native_integration_unproven");
  });
  test.each(Object.values(SupervisorEffectKind).filter((kind) => kind !== SupervisorEffectKind.Drain))("%s cannot bypass the drain boundary", async (kind) => {
    const f = fixture(); f.supervisor.accept(request);
    await expect(f.supervisor.run({ ...drain(), kind })).rejects.toThrow("supervisor_illegal_effect");
    expect(f.counts().executions).toBe(0);
  });
  test("terminal acceptance permits a later lease generation while preserving old queries", () => {
    const f = fixture(); f.supervisor.accept(request);
    const cancelled = f.supervisor.cancel(request, "cancel");
    const next = { ...request, jobId: "next-job", requestId: "next-request", leaseGeneration: 2 };
    expect(f.supervisor.accept(next).receiptId).not.toBe(cancelled.receiptId);
    expect(f.supervisor.accept(request)).toEqual(cancelled);
    expect(f.supervisor.cancel(request, "late-cancel")).toEqual(cancelled);
  });
  test("unknown request properties cannot leak into durable acceptance", () => {
    const f = fixture();
    expect(() => f.supervisor.accept({ ...request, token: "synthetic-canary" } as SupervisorRequest)).toThrow("supervisor_invalid_request");
    expect(f.journal.latest).toBeNull();
  });
  test("returned receipt mutations cannot alter the accepted identity", () => {
    const f = fixture();
    const receipt = f.supervisor.accept(request);
    receipt.request.jobId = "tampered";
    const queried = f.supervisor.query(request)!;
    queried.request.artifactDigest = "tampered";
    expect(f.supervisor.query(request)?.request).toEqual(request);
  });
  test.each(["constructor", "accepted_receipt", "settled_receipt"])("%s owner mutations cannot change the next durable process identity", async (source) => {
    const suppliedOwner = { ...owner };
    const f = fixture(async () => ({ kind: SupervisorResultKind.Applied, process: { ...owner } }), suppliedOwner);
    const accepted = f.supervisor.accept(request);
    const receipt = source === "settled_receipt" ? await f.supervisor.run(drain()) : accepted;
    const exposedOwner = source === "constructor" ? suppliedOwner : receipt.owner;
    exposedOwner.pid = 456;
    exposedOwner.createdAt = "987654321";
    if (receipt.phase === SupervisorPhase.Settled) {
      receipt.effect.identity.jobId = "tampered";
      if (receipt.result.kind === SupervisorResultKind.Applied && receipt.result.process) {
        receipt.result.process.pid = 789;
        receipt.result.process.createdAt = "111111111";
      }
    }
    f.supervisor.cancel(request, "cancel-after-mutation");
    const persisted = new SupervisorJournal(f.path, () => undefined).latest!;
    expect(persisted.owner).toEqual(owner);
    if (persisted.phase === SupervisorPhase.Settled) {
      expect(persisted.effect.identity.jobId).toBe(request.jobId);
      if (persisted.result.kind === SupervisorResultKind.Applied) expect(persisted.result.process).toEqual(owner);
    }
  });
  test("unknown result fields fence the effect without retaining their values", async () => {
    const f = fixture(async () => ({ kind: SupervisorResultKind.Applied, token: "synthetic-canary" } as SupervisorEffectResult));
    f.supervisor.accept(request);
    expect((await f.supervisor.run(drain())).phase).toBe(SupervisorPhase.RecoveryRequired);
    expect(readFileSync(f.path, "utf8")).not.toContain("synthetic-canary");
  });
  test("a pending intent blocks simultaneous effect dispatch", async () => {
    let finish!: (result: SupervisorEffectResult) => void;
    const f = fixture(() => new Promise((resolve) => { finish = resolve; }));
    f.supervisor.accept(request);
    const running = f.supervisor.run(drain());
    await expect(f.supervisor.run({ ...drain(), effectId: "other" })).rejects.toThrow("supervisor_effect_busy");
    finish({ kind: SupervisorResultKind.Applied }); await running;
  });
  test("reconciliation can record an already applied effect without replaying it", async () => {
    const f = fixture(); const receipt = f.supervisor.accept(request);
    f.journal.append({ ...receipt, revision: 2, phase: SupervisorPhase.Pending, effect: drain() });
    f.ports.reconcile = async () => ({ kind: SupervisorResultKind.Applied });
    expect((await f.supervisor.recover()).phase).toBe(SupervisorPhase.Settled);
    expect(f.counts().executions).toBe(0);
  });
  test("new process acceptance requires a creation identity", async () => {
    const f = fixture(); f.supervisor.accept(request);
    for (const kind of [SupervisorEffectKind.Drain, SupervisorEffectKind.StopOld, SupervisorEffectKind.Snapshot, SupervisorEffectKind.Activate]) {
      await f.supervisor.run({ ...drain(), effectId: kind, kind });
    }
    expect((await f.supervisor.run({ ...drain(), effectId: "launch", kind: SupervisorEffectKind.StartNew })).phase).toBe(SupervisorPhase.RecoveryRequired);
  });
  test.each(["attempt", "leaseGeneration"] as const)("stale effect %s cannot execute against a newer accepted owner", async (key) => {
    const f = fixture(); f.supervisor.accept(request);
    const effect = drain(); effect.identity[key] += 1;
    await expect(f.supervisor.run(effect)).rejects.toThrow("supervisor_stale_identity");
    expect(f.counts().executions).toBe(0);
  });
  test("late cancellation cannot undo an accepted final check", async () => {
    const f = fixture(async () => ({ kind: SupervisorResultKind.Applied, process: owner }));
    f.supervisor.accept(request);
    for (const kind of Object.values(SupervisorEffectKind).filter((kind) => kind !== SupervisorEffectKind.Rollback)) {
      await f.supervisor.run({ ...drain(), effectId: kind, kind });
    }
    const settled = f.supervisor.query(request)!;
    expect(f.supervisor.cancel(request, "late-cancel")).toEqual(settled);
  });
});
