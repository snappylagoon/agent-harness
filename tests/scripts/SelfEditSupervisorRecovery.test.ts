import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SelfEditSupervisor } from "../../scripts/selfedit/Supervisor";
import { SupervisorEffectKind, SupervisorPhase, SupervisorResultKind } from "../../scripts/selfedit/SupervisorContract";
import type { SupervisorEffect, SupervisorEffectResult, SupervisorRequest } from "../../scripts/selfedit/SupervisorContract";
import { SupervisorJournal } from "../../scripts/selfedit/SupervisorJournal";
import { recoverSupervisorOnStart, SupervisorRecoveryKind } from "../../scripts/selfedit/SupervisorRecovery";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const owner = { pid: 123, createdAt: "123456789" };
const request = (): SupervisorRequest => ({ deploymentId: "fixture", jobId: "job", attempt: 1, leaseGeneration: 1, requestId: "request", deadline: Date.now() + 60_000, artifactDigest: "a".repeat(64), credentialRef: "credential:fixture" });
const effect = (kind: SupervisorEffectKind, effectId: string): SupervisorEffect => ({ identity: { deploymentId: "fixture", jobId: "job", attempt: 1, leaseGeneration: 1 }, effectId, kind, deadline: Date.now() + 5_000 });

function fixture(reconcile: (e: SupervisorEffect) => SupervisorEffectResult = () => ({ kind: SupervisorResultKind.Unknown })) {
  const root = mkdtempSync(join(tmpdir(), "supervisor-recovery-")); roots.push(root);
  const path = join(root, "journal"), log = { executes: [] as string[], reconciles: [] as string[], quarantined: [] as string[] };
  const ports = { now: Date.now, assertLease: () => undefined,
    execute: async (_r: SupervisorRequest, e: SupervisorEffect): Promise<SupervisorEffectResult> => { log.executes.push(e.kind); return { kind: SupervisorResultKind.Applied }; },
    reconcile: async (_r: SupervisorRequest, e: SupervisorEffect) => { log.reconciles.push(e.kind); return reconcile(e); } };
  const seed = new SupervisorJournal(path, () => undefined), supervisor = new SelfEditSupervisor(seed, owner, ports);
  const start = () => recoverSupervisorOnStart({ now: Date.now, lease: { assert: () => undefined },
    journal: { open: () => new SupervisorJournal(path, () => undefined), quarantine: reason => { log.quarantined.push(reason); } },
    supervisor: journal => new SelfEditSupervisor(journal, { ...owner, createdAt: "987654321" }, ports) });
  return { path, log, supervisor, seed, start, ports };
}

describe("supervisor startup recovery", () => {
  test("empty journal and terminal receipts are left alone", async () => {
    const f = fixture(); expect((await f.start()).kind).toBe(SupervisorRecoveryKind.None);
    f.supervisor.accept(request()); f.supervisor.cancel(request(), "cancel-1");
    expect((await f.start()).kind).toBe(SupervisorRecoveryKind.None); expect(f.log).toMatchObject({ executes: [], reconciles: [] });
  });
  test("a pending effect is reconciled, never executed again", async () => {
    const f = fixture(() => ({ kind: SupervisorResultKind.Applied })); const accepted = f.supervisor.accept(request());
    f.seed.append({ ...accepted, revision: 2, phase: SupervisorPhase.Pending, effect: effect(SupervisorEffectKind.Drain, "drain-1") });
    const result = await f.start();
    expect(result.kind).toBe(SupervisorRecoveryKind.Resumed); expect(f.log).toMatchObject({ executes: [], reconciles: ["drain"] });
  });
  test("an unknown reconciliation stays recovery_required and a second start does not respawn", async () => {
    const f = fixture(); const accepted = f.supervisor.accept(request());
    f.seed.append({ ...accepted, revision: 2, phase: SupervisorPhase.Pending, effect: effect(SupervisorEffectKind.StartNew, "start-1") });
    expect((await f.start()).kind).toBe(SupervisorRecoveryKind.RecoveryRequired);
    expect((await f.start()).kind).toBe(SupervisorRecoveryKind.RecoveryRequired);
    expect(f.log).toMatchObject({ executes: [], reconciles: ["start_new"] });
  });
  test("PID reuse (same pid, different creation time) is decided by the reconcile identity, not by the pid", async () => {
    const recorded = { pid: 77, createdAt: "1000" };
    const f = fixture(() => ({ kind: SupervisorResultKind.Unknown }));
    const accepted = f.supervisor.accept(request());
    f.seed.append({ ...accepted, revision: 2, phase: SupervisorPhase.Pending, effect: effect(SupervisorEffectKind.StartNew, "start-1") });
    const observed = { pid: 77, createdAt: "2000" };
    f.ports.reconcile = async () => observed.pid === recorded.pid && observed.createdAt === recorded.createdAt ? { kind: SupervisorResultKind.Applied, process: recorded } : { kind: SupervisorResultKind.Unknown };
    expect((await f.start()).kind).toBe(SupervisorRecoveryKind.RecoveryRequired); expect(f.log.executes).toEqual([]);
  });
  test("a cancel requested after settled effects resumes rollback", async () => {
    const f = fixture(); f.supervisor.accept(request()); await f.supervisor.run(effect(SupervisorEffectKind.Drain, "drain-1"));
    f.supervisor.cancel(request(), "cancel-1");
    const result = await f.start();
    expect(result.kind).toBe(SupervisorRecoveryKind.Resumed);
    expect(result.kind !== SupervisorRecoveryKind.Quarantined && result.receipt?.phase).toBe(SupervisorPhase.Cancelled);
    expect(f.log.executes).toEqual(["drain", "rollback"]);
  });
  test.each([["torn", "supervisor_journal_torn"], ["corrupt", "supervisor_journal_corrupt"]] as const)("a %s tail is quarantined, fails closed and is never truncated", async (kind, reason) => {
    const f = fixture(); f.supervisor.accept(request());
    if (kind === "torn") appendFileSync(f.path, "{\"half\":"); else appendFileSync(f.path, "not json\n");
    const before = readFileSync(f.path, "utf8");
    expect(await f.start()).toEqual({ kind: SupervisorRecoveryKind.Quarantined, reason });
    expect(f.log.quarantined).toEqual([reason]); expect(readFileSync(f.path, "utf8")).toBe(before);
    expect(f.log).toMatchObject({ executes: [], reconciles: [] });
  });
  test("a failing quarantine keeps the fence closed by throwing", async () => {
    const f = fixture(); writeFileSync(f.path, "garbage");
    await expect(recoverSupervisorOnStart({ now: Date.now, lease: { assert: () => undefined }, supervisor: () => { throw new Error("unreachable"); },
      journal: { open: () => new SupervisorJournal(f.path, () => undefined), quarantine: () => { throw new Error("rename_failed"); } } })).rejects.toThrow("rename_failed");
  });
  test("a lost lease throws before the journal is opened", async () => {
    let opened = false;
    await expect(recoverSupervisorOnStart({ now: Date.now, lease: { assert: () => { throw new Error("lease_lost"); } }, supervisor: () => { throw new Error(); },
      journal: { open: () => { opened = true; throw new Error(); }, quarantine: () => undefined } })).rejects.toThrow("lease_lost");
    expect(opened).toBe(false);
  });
  test("duplicate handoff returns the same receipt; a different request while busy is refused", () => {
    const f = fixture(), req = request(), first = f.supervisor.accept(req);
    expect(f.supervisor.accept({ ...req })).toEqual(first);
    expect(() => f.supervisor.accept({ ...req, requestId: "other" })).toThrow("supervisor_deployment_busy");
  });
});
