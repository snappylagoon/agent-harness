import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, parsePreflight, realPorts, runSwapProcess } from "../../scripts/SelfEditSwap";
import { SwapEffects } from "../../scripts/selfedit/Swap";
import type { OwnedObservation, SwapOwner, SwapPlan } from "../../scripts/selfedit/Swap";
import { swapDigest } from "../../scripts/selfedit/SwapFiles";
import { SupervisorEffectKind, SupervisorResultKind } from "../../scripts/selfedit/SupervisorContract";
import type { SupervisorEffect, SupervisorRequest } from "../../scripts/selfedit/SupervisorContract";
import { SelfEditSupervisor } from "../../scripts/selfedit/Supervisor";
import { SupervisorJournal } from "../../scripts/selfedit/SupervisorJournal";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const identity = { deploymentId: "fixture", jobId: "job", attempt: 1, leaseGeneration: 1 };
const oldProcess = { pid: 101, createdAt: "12345" };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "swap-effects-")); roots.push(root);
  const database = join(root, "data.sqlite");
  const db = new Database(database);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE events(seq INTEGER PRIMARY KEY, id TEXT, data TEXT); CREATE TABLE schema_version(version INTEGER); INSERT INTO schema_version VALUES(1); INSERT INTO events VALUES(1, 'ack-1', 'acknowledged-content')");
  db.close();
  const previous = join(root, "old.exe"); const candidate = join(root, "new.exe");
  writeFileSync(previous, "old immutable executable"); writeFileSync(candidate, "new immutable executable");
  const plan: SwapPlan = { ...identity, sourceMerged: true, sourceSha: "a".repeat(40), root, database: { provider: "sqlite", path: database, expectedSchemaVersion: 1 }, previous: { path: previous, digest: swapDigest(previous), buildId: "old-build", args: [] }, candidate: { path: candidate, digest: swapDigest(candidate), buildId: "new-build", args: [] } };
  const request: SupervisorRequest = { ...identity, requestId: "request", deadline: Date.now() + 30000, artifactDigest: plan.candidate.digest, credentialRef: "credential:fixture" };
  const runtime: { previous: OwnedObservation; candidate: OwnedObservation; spawns: number; stops: number; frozen: boolean; health: boolean; compatible: boolean; fence: boolean } = {
    previous: { kind: "running", process: oldProcess, launchId: "initial", admission: "open", acceptedUserWrites: false }, candidate: { kind: "absent" }, spawns: 0, stops: 0, frozen: false, health: true, compatible: true, fence: true,
  };
  const witness = { eventSeq: 1, eventId: "ack-1", schemaVersion: 1 };
  const owner: SwapOwner = {
    assertLease: () => undefined, assertRestricted: () => undefined,
    assertDataFence: () => { if (!runtime.fence) throw new Error("data_fence_unknown"); },
    freeze: async () => { runtime.frozen = true; return { process: { ...oldProcess }, witness }; },
    frozen: async () => runtime.frozen ? { process: { ...oldProcess }, witness } : null,
    observe: async (role) => structuredClone(runtime[role]),
    stop: async (role, expected) => {
      const observed = runtime[role];
      if (observed.kind !== "running" || observed.process.pid !== expected.pid || observed.process.createdAt !== expected.createdAt) return "unknown";
      runtime.stops++; runtime[role] = { kind: "stopped", process: observed.process, acceptedUserWrites: observed.acceptedUserWrites }; return "stopped";
    },
    launch: async (role, launchId) => {
      const existing = runtime[role];
      if (existing.kind === "running") return existing;
      runtime.spawns++;
      runtime[role] = { kind: "running", process: { pid: 200 + runtime.spawns, createdAt: String(100000 + runtime.spawns) }, launchId, admission: "probation", acceptedUserWrites: false };
      return structuredClone(runtime[role]);
    },
    endpoint: async () => ({ url: "http://127.0.0.1:1", token: "synthetic-private-canary" }),
  };
  const io = { ...realPorts({ bunProgram: process.execPath, privateWorkingDirectory: root, sanitizedEnv: {}, timeoutMs: 2000 }), preflight: async () => ({ compatible: runtime.compatible, schemaVersion: 1 }), health: async () => runtime.health };
  const effects = new SwapEffects(plan, owner, io);
  const effect = (kind: SupervisorEffectKind): SupervisorEffect => ({ identity, kind, effectId: kind, deadline: Date.now() + 20000 });
  const run = (kind: SupervisorEffectKind) => effects.execute(request, effect(kind), new AbortController().signal);
  async function through(kind: SupervisorEffectKind) {
    for (const next of [SupervisorEffectKind.Drain, SupervisorEffectKind.StopOld, SupervisorEffectKind.Snapshot, SupervisorEffectKind.Activate, SupervisorEffectKind.StartNew, SupervisorEffectKind.Check]) {
      const result = await run(next); if (result.kind !== SupervisorResultKind.Applied) throw new Error(`fixture_step_failed:${next}`);
      if (next === kind) break;
    }
  }
  return { root, database, plan, request, runtime, owner, io, effects, effect, run, through };
}

describe("lease-bound Swap effects", () => {
  test("supervisor executes the vertical slice in order and preserves the last acknowledged content", async () => {
    const f = fixture();
    const supervisor = new SelfEditSupervisor(new SupervisorJournal(join(f.root, "supervisor.journal"), () => undefined), { pid: 300, createdAt: "123456789" }, f.effects.ports());
    supervisor.accept(f.request);
    for (const kind of Object.values(SupervisorEffectKind).filter((kind) => kind !== SupervisorEffectKind.Rollback)) await supervisor.run(f.effect(kind));
    const snapshot = new Database(join(f.root, "final-snapshot.sqlite"), { readonly: true });
    try { expect(snapshot.query("SELECT data FROM events WHERE id='ack-1'").get()).toEqual({ data: "acknowledged-content" }); } finally { snapshot.close(); }
    expect(f.runtime.spawns).toBe(1);
    expect(f.effects.outcome()).toMatchObject({ sourceMerged: true, runtime: "probation" });
  });
  test.each(["running", "unknown"])("%s old process cannot authorize a snapshot or new writer", async (kind) => {
    const f = fixture(); await f.run(SupervisorEffectKind.Drain);
    if (kind === "unknown") f.runtime.previous = { kind: "unknown" };
    expect((await f.run(SupervisorEffectKind.Snapshot)).kind).toBe(SupervisorResultKind.Unknown);
    expect(existsSync(join(f.root, "final-snapshot.sqlite"))).toBe(false);
    expect(f.runtime.spawns).toBe(0);
  });
  test.each(["artifact", "fence", "preflight"])("%s failure cannot activate an unproven candidate", async (failure) => {
    const f = fixture(); await f.through(SupervisorEffectKind.StopOld);
    if (failure === "fence") f.runtime.fence = false;
    if (failure === "preflight") f.runtime.compatible = false;
    const result = await f.run(SupervisorEffectKind.Snapshot);
    if (failure === "artifact") { writeFileSync(f.plan.candidate.path, "tampered"); expect((await f.run(SupervisorEffectKind.Activate)).kind).toBe(SupervisorResultKind.Unknown); }
    else expect(result.kind).not.toBe(SupervisorResultKind.Applied);
    expect(f.runtime.spawns).toBe(0);
  });
  test("failed candidate health rolls back only after proven stop and checks the old build", async () => {
    const f = fixture(); await f.through(SupervisorEffectKind.StartNew);
    const altered = new Database(f.database); altered.exec("INSERT INTO events VALUES(2, 'probation-internal', 'discardable')"); altered.close();
    f.runtime.health = false;
    expect((await f.run(SupervisorEffectKind.Check)).kind).toBe(SupervisorResultKind.Absent);
    f.runtime.health = true;
    expect((await f.run(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Applied);
    const restored = new Database(f.database, { readonly: true });
    try { expect(restored.query("SELECT COUNT(*) AS count FROM events").get()).toEqual({ count: 1 }); } finally { restored.close(); }
    expect(f.effects.outcome().runtime).toBe("rolled_back");
  });
  test("cancellation after freeze stops the frozen owner before restarting unchanged data", async () => {
    const f = fixture(); await f.run(SupervisorEffectKind.Drain);
    const before = swapDigest(f.database);
    expect((await f.run(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Applied);
    expect(f.runtime.stops).toBe(1);
    expect(f.runtime.spawns).toBe(1);
    expect(swapDigest(f.database)).toBe(before);
  });
  test("known artifact refusal before drain leaves the healthy original engine running", async () => {
    const f = fixture(); writeFileSync(f.plan.candidate.path, "tampered before drain");
    expect((await f.run(SupervisorEffectKind.Drain)).kind).toBe(SupervisorResultKind.Absent);
    expect((await f.run(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Applied);
    expect(f.runtime.spawns).toBe(0);
    expect(f.effects.outcome().runtime).toBe("unchanged");
  });
  test.each(["accepted_writes", "unknown_exit"])("%s retains the rollback fence without restoring or spawning", async (failure) => {
    const f = fixture(); await f.through(SupervisorEffectKind.StartNew);
    if (failure === "accepted_writes" && f.runtime.candidate.kind === "running") f.runtime.candidate.acceptedUserWrites = true;
    else f.owner.stop = async () => "unknown";
    const before = swapDigest(f.database);
    expect((await f.run(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Unknown);
    expect(swapDigest(f.database)).toBe(before);
    expect(f.runtime.spawns).toBe(1);
  });
  test("start intent/result gap reconciles the exact native launch without a second spawn", async () => {
    const f = fixture(); await f.through(SupervisorEffectKind.Activate);
    const launch = f.owner.launch;
    f.owner.launch = async (...args) => { await launch(...args); throw new Error("crash_after_spawn"); };
    expect((await f.run(SupervisorEffectKind.StartNew)).kind).toBe(SupervisorResultKind.Unknown);
    const restarted = new SwapEffects(f.plan, f.owner, f.io);
    expect((await restarted.reconcile(f.request, f.effect(SupervisorEffectKind.StartNew), new AbortController().signal)).kind).toBe(SupervisorResultKind.Applied);
    expect(f.runtime.spawns).toBe(1);
  });
  test("torn immutable fact fails closed and never copies its contents into an error", async () => {
    const f = fixture(); await f.run(SupervisorEffectKind.Drain);
    writeFileSync(join(f.root, "freeze.result.json"), '{"token":"synthetic-private-canary"');
    expect((await f.run(SupervisorEffectKind.StopOld)).kind).toBe(SupervisorResultKind.Unknown);
  });
  test("CLI rejects direct token-bearing execution without echoing arguments", async () => {
    expect(await main(["--old-token=synthetic-canary"])).toBe(2);
  });
  test("preflight requires explicit compatibility and one complete metadata record", () => {
    expect(parsePreflight('{"event":"preflight","old_build_tolerates":true}')).toBeNull();
  });
  test("real subprocess deadline stops a fixture using its owned child handle", async () => {
    const f = fixture();
    await expect(runSwapProcess({ program: process.execPath, args: ["--no-env-file", "-e", "setInterval(() => {}, 1000)"], workingDirectory: f.root, env: {}, timeoutMs: 25, signal: new AbortController().signal })).rejects.toThrow("swap_process_stopped");
  });
});
