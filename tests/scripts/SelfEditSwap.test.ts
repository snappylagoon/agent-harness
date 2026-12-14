import { afterAll, afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { main, parsePreflight, realPorts, runSwapProcess } from "../../scripts/SelfEditSwap";
import { SwapEffects, SwapArtifactKind, swapArtifactInvocation, swapArtifactSchema } from "../../scripts/selfedit/Swap";
import { PREFLIGHT_EVENT } from "@agent-harness/api/PreflightContract";
import type { OwnedObservation, SwapOwner, SwapPlan } from "../../scripts/selfedit/Swap";
import { swapDigest } from "../../scripts/selfedit/SwapFiles";
import { SupervisorEffectKind, SupervisorResultKind } from "../../scripts/selfedit/SupervisorContract";
import type { SupervisorEffect, SupervisorRequest } from "../../scripts/selfedit/SupervisorContract";
import { SelfEditSupervisor } from "../../scripts/selfedit/Supervisor";
import { SupervisorJournal } from "../../scripts/selfedit/SupervisorJournal";
import { closeSwapIoBuild, swapIoCustody } from "./fixtures/SwapIoCustody";

setDefaultTimeout(30000);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
afterAll(closeSwapIoBuild);
const identity = { deploymentId: "fixture", jobId: "job", attempt: 1, leaseGeneration: 1 };
const oldProcess = { pid: 101, createdAt: "12345" };
async function fixture(tier: "compiled" | "trusted_bun_script" = SwapArtifactKind.Compiled) {
  const custody = await swapIoCustody(); const root = custody.root; cleanups.push(custody.close);
  const database = join(root, "data.sqlite");
  const db = new Database(database);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE events(seq INTEGER PRIMARY KEY, id TEXT, data TEXT); CREATE TABLE schema_version(version INTEGER); INSERT INTO schema_version VALUES(1); INSERT INTO events VALUES(1, 'ack-1', 'acknowledged-content')");
  db.close();
  const previous = join(root, tier === SwapArtifactKind.Compiled ? "old.exe" : "old.js"); const candidate = join(root, tier === SwapArtifactKind.Compiled ? "new.exe" : "new.js");
  const script = `import { Database } from "bun:sqlite";const args=process.argv.slice(2);if(!args.includes("--check"))throw Error("expected application check flag");const db=new Database(args[args.indexOf("--check-database")+1],{readonly:true});const stored=db.query("SELECT MAX(version) AS version FROM schema_version").get().version;db.close();console.log(JSON.stringify({event:${JSON.stringify(PREFLIGHT_EVENT)},old_build_tolerates:stored===1,downgrade_refused:false,stored_version:stored,build_version:1,dropped_columns:[]}));`;
  writeFileSync(previous, tier === SwapArtifactKind.Compiled ? "old immutable executable" : `${script}\n// previous`);
  writeFileSync(candidate, tier === SwapArtifactKind.Compiled ? "new immutable executable" : `${script}\n// candidate`);
  const artifact = (path: string, buildId: string): SwapPlan["candidate"] => {
    if (tier === SwapArtifactKind.Compiled) return { kind: tier, path, digest: swapDigest(path), buildId, args: [] };
    const runtime = { program: process.execPath, digest: swapDigest(process.execPath) }, companion = `${path}.asset`;
    writeFileSync(companion, `owned companion of ${buildId}`);
    const manifestPath = `${path}.manifest.json`;
    writeFileSync(manifestPath, JSON.stringify({ version: 1, tier, buildId, runtime,
      entry: { path: basename(path), digest: swapDigest(path), bytes: statSync(path).size },
      assets: [{ path: basename(companion), digest: swapDigest(companion), bytes: statSync(companion).size }] }));
    return { kind: tier, path: manifestPath, digest: swapDigest(manifestPath), buildId, args: [], runtime };
  };
  const plan: SwapPlan = { ...identity, sourceMerged: true, sourceSha: "a".repeat(40), root, database: { provider: "sqlite", path: database, expectedSchemaVersion: 1 }, previous: artifact(previous, "old-build"), candidate: artifact(candidate, "new-build") };
  const request: SupervisorRequest = { ...identity, requestId: "request", deadline: Date.now() + 30000, artifactDigest: plan.candidate.digest, credentialRef: "credential:fixture" };
  const runtime: { previous: OwnedObservation; candidate: OwnedObservation; spawns: number; stops: number; frozen: boolean; health: boolean; compatible: boolean; fence: boolean } = {
    previous: { kind: "running", process: oldProcess, launchId: "initial", admission: "open", acceptedUserWrites: false }, candidate: { kind: "absent" }, spawns: 0, stops: 0, frozen: false, health: true, compatible: true, fence: true,
  };
  const witness = { eventSeq: 1, eventId: "ack-1", schemaVersion: 1 };
  const invocations: { role: string; program: string; args: readonly string[] }[] = [];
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
    launch: async (role, launchId, program, args) => {
      invocations.push({ role, program, args: [...args] });
      const existing = runtime[role];
      if (existing.kind === "running") return existing;
      runtime.spawns++;
      runtime[role] = { kind: "running", process: { pid: 200 + runtime.spawns, createdAt: String(100000 + runtime.spawns) }, launchId, admission: "probation", acceptedUserWrites: false };
      return structuredClone(runtime[role]);
    },
    endpoint: async () => ({ url: "http://127.0.0.1:1", token: "synthetic-private-canary" }),
  };
  const real = realPorts({ bunProgram: process.execPath, privateWorkingDirectory: root, sanitizedEnv: custody.environment, fence: custody.fence, sessionId: "fixture-session", timeoutMs: 5000 });
  const io = { ...real, preflight: tier === SwapArtifactKind.Compiled ? async () => ({ compatible: runtime.compatible, schemaVersion: 1 }) : real.preflight, health: async () => runtime.health };
  const effects = new SwapEffects(plan, owner, io);
  const effect = (kind: SupervisorEffectKind): SupervisorEffect => ({ identity, kind, effectId: kind, deadline: Date.now() + 20000 });
  const run = (kind: SupervisorEffectKind) => effects.execute(request, effect(kind), new AbortController().signal);
  async function through(kind: SupervisorEffectKind) {
    for (const next of [SupervisorEffectKind.Drain, SupervisorEffectKind.StopOld, SupervisorEffectKind.Snapshot, SupervisorEffectKind.Activate, SupervisorEffectKind.StartNew, SupervisorEffectKind.Check]) {
      const result = await run(next); if (result.kind !== SupervisorResultKind.Applied) throw new Error(`fixture_step_failed:${next}`);
      if (next === kind) break;
    }
  }
  return { root, database, plan, request, runtime, owner, io, effects, effect, run, through, invocations };
}

describe("lease-bound Swap effects", () => {
  test("trusted Bun script uses real SQLite preflight, script placement and the exact runtime for candidate and rollback", async () => {
    const f = await fixture(SwapArtifactKind.TrustedBunScript);
    await f.through(SupervisorEffectKind.StartNew);
    const activated = join(f.root, "artifacts", f.plan.candidate.digest, basename(f.plan.candidate.path));
    expect(swapDigest(activated)).toBe(f.plan.candidate.digest);
    expect(existsSync(join(f.root, "artifacts", `${f.plan.candidate.digest}.exe`))).toBe(false);
    const manifest = JSON.parse(readFileSync(activated, "utf8"));
    expect(readFileSync(join(dirname(activated), manifest.assets[0].path), "utf8")).toBe("owned companion of new-build");
    expect(f.invocations[0]).toEqual({ role: "candidate", program: process.execPath, args: ["--no-install", "--no-env-file", join(dirname(activated), manifest.entry.path)] });
    f.runtime.health = false; expect((await f.run(SupervisorEffectKind.Check)).kind).toBe(SupervisorResultKind.Absent);
    f.runtime.health = true; expect((await f.run(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Applied);
    const old = JSON.parse(readFileSync(f.plan.previous.path, "utf8"));
    expect(f.invocations[1]).toEqual({ role: "previous", program: process.execPath, args: ["--no-install", "--no-env-file", join(dirname(f.plan.previous.path), old.entry.path)] });
    expect(swapDigest(f.database)).toBe(swapDigest(join(f.root, "final-snapshot.sqlite")));
  });
  test("script runtime digest and explicit tier are mandatory before any launch", async () => {
    const f = await fixture(SwapArtifactKind.TrustedBunScript);
    const artifact = structuredClone(f.plan.candidate);
    if (artifact.kind !== SwapArtifactKind.TrustedBunScript) throw new Error("fixture tier");
    artifact.runtime.digest = "0".repeat(64);
    expect(() => swapArtifactInvocation(artifact)).toThrow("swap_runtime_digest_mismatch");
    const { kind: _kind, ...untyped } = artifact;
    expect(swapArtifactSchema.safeParse(untyped).success).toBe(false);
    expect(f.runtime.spawns).toBe(0);
  });
  test("changed script companion refuses before draining the previous engine", async () => {
    const f = await fixture(SwapArtifactKind.TrustedBunScript);
    const manifest = JSON.parse(readFileSync(f.plan.candidate.path, "utf8"));
    writeFileSync(join(dirname(f.plan.candidate.path), manifest.assets[0].path), "tampered companion");
    expect((await f.run(SupervisorEffectKind.Drain)).kind).toBe(SupervisorResultKind.Unknown);
    expect(f.runtime).toMatchObject({ frozen: false, spawns: 0, stops: 0 });
  });
  test("a consistently hashed manifest cannot substitute an unregistered script runtime", async () => {
    const f = await fixture(SwapArtifactKind.TrustedBunScript), artifact = structuredClone(f.plan.candidate);
    if (artifact.kind !== SwapArtifactKind.TrustedBunScript) throw new Error("fixture tier");
    const runtime = join(f.root, "foreign-runtime.exe"); writeFileSync(runtime, "synthetic file, never executed");
    const manifest = JSON.parse(readFileSync(artifact.path, "utf8"));
    artifact.runtime = manifest.runtime = { program: runtime, digest: swapDigest(runtime) };
    writeFileSync(artifact.path, JSON.stringify(manifest)); artifact.digest = swapDigest(artifact.path);
    expect(() => swapArtifactInvocation(artifact)).toThrow("script_runtime_not_registered_controller");
    expect(f.runtime.spawns).toBe(0);
  });
  test("supervisor executes the vertical slice in order and preserves the last acknowledged content", async () => {
    const f = await fixture();
    const supervisor = new SelfEditSupervisor(new SupervisorJournal(join(f.root, "supervisor.journal"), () => undefined), { pid: 300, createdAt: "123456789" }, f.effects.ports());
    supervisor.accept(f.request);
    for (const kind of Object.values(SupervisorEffectKind).filter((kind) => kind !== SupervisorEffectKind.Rollback)) await supervisor.run(f.effect(kind));
    const snapshot = new Database(join(f.root, "final-snapshot.sqlite"), { readonly: true });
    try { expect(snapshot.query("SELECT data FROM events WHERE id='ack-1'").get()).toEqual({ data: "acknowledged-content" }); } finally { snapshot.close(); }
    expect(f.runtime.spawns).toBe(1);
    expect(f.effects.outcome()).toMatchObject({ sourceMerged: true, runtime: "probation" });
  });
  test.each(["running", "unknown"])("%s old process cannot authorize a snapshot or new writer", async (kind) => {
    const f = await fixture(); await f.run(SupervisorEffectKind.Drain);
    if (kind === "unknown") f.runtime.previous = { kind: "unknown" };
    expect((await f.run(SupervisorEffectKind.Snapshot)).kind).toBe(SupervisorResultKind.Unknown);
    expect(existsSync(join(f.root, "final-snapshot.sqlite"))).toBe(false);
    expect(f.runtime.spawns).toBe(0);
  });
  test("native artifact pin prevents mutation after drain", async () => {
    const f = await fixture(); await f.through(SupervisorEffectKind.StopOld);
    expect(() => writeFileSync(f.plan.candidate.path, "tampered")).toThrow();
    expect(swapDigest(f.plan.candidate.path)).toBe(f.plan.candidate.digest);
    expect(f.runtime.spawns).toBe(0);
  });
  test.each(["fence", "preflight"])("%s failure cannot activate an unproven candidate", async (failure) => {
    const f = await fixture(); await f.through(SupervisorEffectKind.StopOld);
    if (failure === "fence") f.runtime.fence = false;
    if (failure === "preflight") f.runtime.compatible = false;
    const result = await f.run(SupervisorEffectKind.Snapshot);
    expect(result.kind).not.toBe(SupervisorResultKind.Applied);
    expect(f.runtime.spawns).toBe(0);
  });
  test.each(["snapshot", "restore"] as const)("%s waits for the native data fence and refuses an asynchronous stop failure", async (operation) => {
    const f = await fixture();
    await f.through(operation === "snapshot" ? SupervisorEffectKind.StopOld : SupervisorEffectKind.StartNew);
    const before = swapDigest(f.database);
    let refuse!: () => void;
    f.owner.assertDataFence = () => new Promise<void>((_resolve, reject) => { refuse = () => reject(new Error("native_stop_unconfirmed")); });
    const pending = f.run(operation === "snapshot" ? SupervisorEffectKind.Snapshot : SupervisorEffectKind.Rollback);
    // Let the effect reach the actual fence, without releasing it or admitting filesystem IO.
    const deadline = Date.now() + 2000;
    while (!refuse && Date.now() < deadline) await Bun.sleep(5);
    if (!refuse) throw new Error("STALE: asynchronous data fence");
    expect(existsSync(join(f.root, operation === "snapshot" ? "final-snapshot.sqlite" : "data.sqlite.restore"))).toBe(false);
    refuse();
    expect((await pending).kind).toBe(SupervisorResultKind.Unknown);
    expect(swapDigest(f.database)).toBe(before);
    expect(f.runtime.spawns).toBe(operation === "snapshot" ? 0 : 1);
  });
  test("failed candidate health rolls back only after proven stop and checks the old build", async () => {
    const f = await fixture(); await f.through(SupervisorEffectKind.StartNew);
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
    const f = await fixture(); await f.run(SupervisorEffectKind.Drain);
    const before = swapDigest(f.database);
    expect((await f.run(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Applied);
    expect(f.runtime.stops).toBe(1);
    expect(f.runtime.spawns).toBe(1);
    expect(swapDigest(f.database)).toBe(before);
  });
  test("known artifact refusal before drain leaves the healthy original engine running", async () => {
    const f = await fixture(); writeFileSync(f.plan.candidate.path, "tampered before drain");
    expect((await f.run(SupervisorEffectKind.Drain)).kind).toBe(SupervisorResultKind.Absent);
    expect((await f.run(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Applied);
    expect(f.runtime.spawns).toBe(0);
    expect(f.effects.outcome().runtime).toBe("unchanged");
  });
  test.each(["accepted_writes", "unknown_exit"])("%s retains the rollback fence without restoring or spawning", async (failure) => {
    const f = await fixture(); await f.through(SupervisorEffectKind.StartNew);
    if (failure === "accepted_writes" && f.runtime.candidate.kind === "running") f.runtime.candidate.acceptedUserWrites = true;
    else f.owner.stop = async () => "unknown";
    const before = swapDigest(f.database);
    expect((await f.run(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Unknown);
    expect(swapDigest(f.database)).toBe(before);
    expect(f.runtime.spawns).toBe(1);
  });
  test("start intent/result gap reconciles the exact native launch without a second spawn", async () => {
    const f = await fixture(); await f.through(SupervisorEffectKind.Activate);
    const launch = f.owner.launch;
    f.owner.launch = async (...args) => { await launch(...args); throw new Error("crash_after_spawn"); };
    expect((await f.run(SupervisorEffectKind.StartNew)).kind).toBe(SupervisorResultKind.Unknown);
    const restarted = new SwapEffects(f.plan, f.owner, f.io);
    expect((await restarted.reconcile(f.request, f.effect(SupervisorEffectKind.StartNew), new AbortController().signal)).kind).toBe(SupervisorResultKind.Applied);
    expect(f.runtime.spawns).toBe(1);
  });
  test("torn immutable fact fails closed and never copies its contents into an error", async () => {
    const f = await fixture(); await f.run(SupervisorEffectKind.Drain);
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
    const f = await fixture();
    await expect(runSwapProcess({ program: process.execPath, args: ["--no-env-file", "-e", "setInterval(() => {}, 1000)"], workingDirectory: f.root, env: {}, timeoutMs: 25, signal: new AbortController().signal })).rejects.toThrow("swap_process_stopped");
  });
});
