import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { realPorts } from "../../scripts/SelfEditSwap";
import { SwapEffects } from "../../scripts/selfedit/Swap";
import type { FreezeProof, OwnedObservation, SwapOwner, SwapPlan } from "../../scripts/selfedit/Swap";
import { swapDigest } from "../../scripts/selfedit/SwapFiles";
import { exchangeSupervisorPipe } from "../../scripts/selfedit/SupervisorLauncher";
import { SupervisorEffectKind, SupervisorResultKind } from "../../scripts/selfedit/SupervisorContract";
import type { SupervisorEffect, SupervisorRequest } from "../../scripts/selfedit/SupervisorContract";
import { SYNTHETIC_SWAP_TOKEN } from "./fixtures/SwapFixtureContract";
import { z } from "zod";
import { closeSwapIoBuild, swapIoCustody } from "./fixtures/SwapIoCustody";

// Defender quarantined the automatically packed fixture on this host. Never rebuild or restore it in a test.
// This acceptance matrix requires an explicitly reviewed disposable artifact, not a production/user executable.
const reviewedManifest = process.env["SELF_EDIT_REVIEWED_FIXTURE_MANIFEST"];
if (process.platform === "win32" && !reviewedManifest) console.log("BLOCKED: Windows packed Swap acceptance requires an explicitly reviewed fixture manifest; Defender quarantine remains an acceptance blocker");
describe.skipIf(process.platform !== "win32" || !reviewedManifest)("Windows Swap effect adapter", () => {
  let buildRoot: string; let ownerProgram: string; let engineProgram: string;
  beforeAll(() => {
    buildRoot = mkdtempSync(join(tmpdir(), "swap-native-build-"));
    ownerProgram = join(buildRoot, "owner.exe");
    const manifest = z.object({ path: z.string(), digest: z.string().regex(/^[a-f0-9]{64}$/), purpose: z.literal("disposable_swap_fixture") }).strict().parse(JSON.parse(readFileSync(reviewedManifest!, "utf8")));
    if (swapDigest(manifest.path) !== manifest.digest) throw new Error("reviewed_fixture_digest_mismatch");
    engineProgram = manifest.path;
    console.log("Windows Swap fixture: compiling native handle owner");
    const native = spawnSync("rustc", ["--edition", "2021", "tests/scripts/fixtures/SwapOwner.rs", "-o", ownerProgram], { timeout: 15000, windowsHide: true, encoding: "utf8" });
    if (native.status !== 0) throw new Error(native.stderr);
    console.log("Windows Swap fixture: native owner and explicitly reviewed SQLite fixture ready");
  }, 50000);
  afterAll(async () => { closeSwapIoBuild(); if (buildRoot) await removeFixtureRoot(buildRoot); });
  async function removeFixtureRoot(path: string) {
    if (resolve(dirname(path)) !== resolve(tmpdir()) || !/^swap-(windows|native-build)-/.test(basename(path))) throw new Error("fixture_cleanup_path_refused");
    const end = Date.now() + 3000;
    for (;;) {
      try { rmSync(path, { recursive: true, force: true }); return; }
      catch (error) { if (Date.now() >= end) throw error; await Bun.sleep(50); }
    }
  }

  async function fixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
    const f = await setup();
    try { await run(f); }
    catch (error) {
      if (existsSync(join(f.root, "fixture-boot.json"))) console.log("fixture runtime diagnostic", readFileSync(join(f.root, "fixture-boot.json"), "utf8"));
      console.log("fixture native slots", await f.send("STATUS\tprevious"), await f.send("STATUS\tcandidate"));
      throw error;
    }
    finally {
      try {
        expect(await f.send("SHUTDOWN")).toBe("STOPPED");
        expect(await Promise.race([f.native.exited, Bun.sleep(2000).then(() => { throw new Error("STALE: fixture_owner_cleanup"); })])).toBe(0);
      } finally {
        if (f.native.exitCode === null) { f.native.kill(); await f.native.exited; }
        await f.ioCustody.close();
        await removeFixtureRoot(f.container);
      }
    }
  }
  async function setup() {
    const container = mkdtempSync(join(tmpdir(), "swap-windows-")); const root = join(container, "private");
    expect(spawnSync(ownerProgram, ["--create-root", root], { timeout: 2000, windowsHide: true }).status).toBe(0);
    const database = join(root, "data.sqlite");
    const db = new Database(database);
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE events(seq INTEGER PRIMARY KEY,id TEXT,data TEXT); CREATE TABLE schema_version(version INTEGER); INSERT INTO schema_version VALUES(1); INSERT INTO events VALUES(1,'ack-1','initial-value')"); db.close();
    const oldProgram = join(root, "old.exe"); const newProgram = join(root, "new.exe");
    copyFileSync(engineProgram, oldProgram); copyFileSync(engineProgram, newProgram);
    const endpoint = { url: "http://127.0.0.1:1", token: SYNTHETIC_SWAP_TOKEN };
    const pipe = `swap-native-${crypto.randomUUID()}`;
    const native = Bun.spawn([ownerProgram, "--serve", root, pipe], { env: { SELF_EDIT_UNRELATED_CANARY: "synthetic-unrelated-environment-canary" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    let ioCustody: Awaited<ReturnType<typeof swapIoCustody>> | undefined;
    try {
    const reader = native.stdout.getReader();
    const ready = await Promise.race([reader.read(), Bun.sleep(3000).then(() => { throw new Error("STALE: native_owner_ready"); })]); reader.releaseLock();
    expect(new TextDecoder().decode(ready.value)).toStartWith("READY ");
    const send = (message: string) => exchangeSupervisorPipe(pipe, message, 10000);
    const identity = { deploymentId: "fixture", jobId: "job", attempt: 1, leaseGeneration: 1 };
    const args = (build: string, probation: boolean) => ["--database", database, "--port", "0", "--build-id", build, ...(probation ? ["--receipt", "fixture-probation"] : [])];
    const plan: SwapPlan = { ...identity, sourceMerged: true, sourceSha: "a".repeat(40), root, database: { provider: "sqlite", path: database, expectedSchemaVersion: 1 }, previous: { kind: "compiled", path: oldProgram, digest: swapDigest(oldProgram), buildId: "old-build", args: args("old-build", true) }, candidate: { kind: "compiled", path: newProgram, digest: swapDigest(newProgram), buildId: "new-build", args: args("new-build", true) } };
    const request: SupervisorRequest = { ...identity, requestId: "request", deadline: Date.now() + 45000, artifactDigest: plan.candidate.digest, credentialRef: "credential:fixture" };
    // The packed-engine fixture retains its independent native data fence. Its S6 workers
    // additionally hold actual native I/O custody; this is not installed desktop acceptance.
    ioCustody = await swapIoCustody();
    const io = realPorts({ bunProgram: process.execPath, privateWorkingDirectory: ioCustody.root, sanitizedEnv: ioCustody.environment, fence: ioCustody.fence, sessionId: "fixture-session", timeoutMs: 5000, storageWorker: resolve("scripts/selfedit/SwapStorageWorker.ts") });
    const parse = (text: string): OwnedObservation => {
      const [kind, pid, birth, launchId, admitted] = text.split("\t");
      if (kind === "ABSENT") return { kind: "absent" };
      if (kind !== "RUNNING" && kind !== "STOPPED") return { kind: "unknown" };
      const process = { pid: Number(pid), createdAt: birth! };
      return kind === "STOPPED" ? { kind: "stopped", process, acceptedUserWrites: admitted === "1" } : { kind: "running", process, launchId: launchId!, admission: admitted === "1" ? "open" : "probation", acceptedUserWrites: admitted === "1" };
    };
    const call = (path: string, body?: unknown) => fetch(new URL(path, endpoint.url), { method: path === "/read" ? "GET" : "POST", headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(2000) });
    const waitHealth = async (build: string) => {
      const end = Date.now() + 8000;
      let diagnostic = "";
      while (Date.now() < end) {
        if (existsSync(join(root, "fixture-boot.json"))) {
          const boot = JSON.parse(readFileSync(join(root, "fixture-boot.json"), "utf8")) as { step: string; port?: number; buildId?: string };
          if (boot.step === "listening" && boot.buildId === build && Number.isInteger(boot.port)) endpoint.url = `http://127.0.0.1:${boot.port}`;
        }
        await send("PING"); if (await io.health(endpoint, build, new AbortController().signal)) return;
        try { const h = await fetch(new URL("/healthz", endpoint.url), { headers: { authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.timeout(500) }); diagnostic = JSON.stringify({ status: h.status, body: await h.json() }); } catch (error) { diagnostic = error instanceof Error ? error.name : "fixture_http_error"; }
        await Bun.sleep(20);
      }
      console.log("fixture health diagnostic", diagnostic);
      throw new Error("STALE: fixture_engine_health");
    };
    const owner: SwapOwner = {
      assertRestricted: () => { if (native.exitCode !== null) throw new Error("native_owner_lost"); },
      assertLease: (wanted) => { if (native.exitCode !== null || wanted.leaseGeneration !== 1) throw new Error("native_lease_lost"); },
      assertDataFence: () => { if (native.exitCode !== null) throw new Error("native_data_fence_lost"); },
      freeze: async (_reference, operationId) => {
        const witness = await (await call("/control/freeze")).json() as FreezeProof["witness"];
        const observed = parse(await send("STATUS\tprevious")); if (observed.kind !== "running") throw new Error("freeze_process_unknown");
        expect(await send(["FREEZE", "previous", operationId, witness.eventSeq, witness.eventId, witness.schemaVersion].join("\t"))).toBe("FROZEN");
        return { process: observed.process, witness };
      },
      frozen: async (operationId) => {
        const frozen = (await send(`FROZEN\tprevious\t${operationId}`)).split("\t");
        const old = parse(await send("STATUS\tprevious"));
        return frozen[0] === "FROZEN" && (old.kind === "running" || old.kind === "stopped") ? { process: old.process, witness: { eventSeq: Number(frozen[2]), eventId: frozen[3]!, schemaVersion: Number(frozen[4]) } } : null;
      },
      observe: async (role) => parse(await send(`STATUS\t${role}`)),
      stop: async (role, expected) => parse(await send(["STOP", role, expected.pid, expected.createdAt].join("\t"))).kind === "stopped" ? "stopped" : "unknown",
      launch: async (role, launchId, program, launchArgs) => {
        const observed = parse(await send(["LAUNCH", role, launchId, program, ...launchArgs].join("\t")));
        if (observed.kind === "running") await waitHealth(plan[role].buildId);
        return observed;
      },
      endpoint: async () => ({ ...endpoint }),
    };
    expect(parse(await send(["LAUNCH", "previous", "initial", oldProgram, ...args("old-build", false)].join("\t"))).kind).toBe("running");
    await waitHealth("old-build");
    expect((await call("/write")).status).toBe(200);
    const effects = new SwapEffects(plan, owner, io);
    const effect = (kind: SupervisorEffectKind): SupervisorEffect => ({ identity, kind, effectId: kind, deadline: Date.now() + 30000 });
    const execute = (kind: SupervisorEffectKind) => effects.execute(request, effect(kind), new AbortController().signal);
    const through = async (last: SupervisorEffectKind) => {
      for (const kind of [SupervisorEffectKind.Drain, SupervisorEffectKind.StopOld, SupervisorEffectKind.Snapshot, SupervisorEffectKind.Activate, SupervisorEffectKind.StartNew, SupervisorEffectKind.Check]) {
        const result = await execute(kind); if (result.kind !== SupervisorResultKind.Applied) throw new Error(`fixture_effect_failed:${kind}`);
        if (kind === last) break;
      }
    };
    return { container, root, database, native, send, plan, request, io, owner, effects, effect, execute, through, call, waitHealth, ioCustody };
    } catch (error) {
      for (const diagnostic of ["launch.argv", "fixture-boot.json"]) if (existsSync(join(root, diagnostic))) console.log(diagnostic, readFileSync(join(root, diagnostic), "utf8"));
      try { await exchangeSupervisorPipe(pipe, "SHUTDOWN", 2500); } catch { if (native.exitCode === null) native.kill(); }
      await Promise.race([native.exited, Bun.sleep(2000).then(() => native.kill())]);
      await ioCustody?.close();
      await removeFixtureRoot(container);
      throw error;
    }
  }

  test("real stop/snapshot/probation failure restores acknowledged SQLite writes and authenticated old health", () => fixture(async (f) => {
    await f.through(SupervisorEffectKind.Check);
    expect(JSON.parse(readFileSync(join(f.root, "fixture-boot.json"), "utf8")).unrelatedEnvironmentAbsent).toBe(true);
    expect((await f.call("/write")).status).toBe(503);
    const running = await f.owner.observe("candidate", new AbortController().signal);
    expect((await f.execute(SupervisorEffectKind.StartNew)).kind).toBe(SupervisorResultKind.Applied);
    expect(await f.owner.observe("candidate", new AbortController().signal)).toEqual(running);
    await f.call("/control/internal-write");
    expect((await f.execute(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Applied);
    await f.waitHealth("old-build");
    const rows = await (await f.call("/read")).json() as { id: string; data: string }[];
    expect(rows.map((row) => row.id)).toEqual(["ack-1", "ack-2"]);
    expect(rows[1]?.data).toBe("last-acknowledged-value");
    expect(f.effects.outcome().runtime).toBe("rolled_back");
    for (const file of readdirSync(f.root).filter((name) => name.endsWith(".json"))) expect(readFileSync(join(f.root, file), "utf8")).not.toContain(SYNTHETIC_SWAP_TOKEN);
  }), 30000);

  test("admitted candidate writes forbid restore and retain the same native process", () => fixture(async (f) => {
    await f.through(SupervisorEffectKind.StartNew);
    const proof = await (await f.call("/control/probe")).json(); await f.call("/control/ack", proof);
    await f.send("ADMITTED\tcandidate"); await f.call("/control/release");
    expect((await f.call("/write")).status).toBe(200);
    const running = await f.owner.observe("candidate", new AbortController().signal);
    expect((await f.execute(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Unknown);
    expect(await f.owner.observe("candidate", new AbortController().signal)).toEqual(running);
    expect(existsSync(join(f.root, "rollback_restore.result.json"))).toBe(false);
  }), 30000);

  test.each(["snapshot", "activation", "spawn"])("interrupted %s reconciles physical facts before any new writer", (window) => fixture(async (f) => {
    await f.through(SupervisorEffectKind.StopOld);
    if (window === "snapshot") {
      const storage = f.io.storage;
      f.io.storage = async (...args) => { const result = await storage(...args); if (args[0] === "snapshot") throw new Error("fixture_after_partial_snapshot"); return result; };
      expect((await f.execute(SupervisorEffectKind.Snapshot)).kind).toBe(SupervisorResultKind.Unknown);
      expect(existsSync(join(f.root, "final-snapshot.sqlite"))).toBe(false);
      f.io.storage = storage;
      const recovered = new SwapEffects(f.plan, f.owner, f.io);
      expect((await recovered.reconcile(f.request, f.effect(SupervisorEffectKind.Snapshot), new AbortController().signal)).kind).toBe(SupervisorResultKind.Absent);
      expect((await f.execute(SupervisorEffectKind.Rollback)).kind).toBe(SupervisorResultKind.Applied);
    } else {
      await f.execute(SupervisorEffectKind.Snapshot);
      if (window === "activation") {
        const restricted = f.owner.assertRestricted;
        f.owner.assertRestricted = () => { restricted(); if (existsSync(join(f.root, "deployment-active.json")) && !existsSync(join(f.root, "effect_activate.result.json"))) throw new Error("fixture_after_pointer_publish"); };
        expect((await f.execute(SupervisorEffectKind.Activate)).kind).toBe(SupervisorResultKind.Unknown);
        f.owner.assertRestricted = restricted;
        expect((await new SwapEffects(f.plan, f.owner, f.io).reconcile(f.request, f.effect(SupervisorEffectKind.Activate), new AbortController().signal)).kind).toBe(SupervisorResultKind.Applied);
        expect((await f.owner.observe("candidate", new AbortController().signal)).kind).toBe("absent");
      } else {
        await f.execute(SupervisorEffectKind.Activate);
        const launch = f.owner.launch;
        f.owner.launch = async (...args) => { await launch(...args); throw new Error("fixture_after_owned_spawn"); };
        expect((await f.execute(SupervisorEffectKind.StartNew)).kind).toBe(SupervisorResultKind.Unknown);
        const before = await f.owner.observe("candidate", new AbortController().signal);
        expect((await new SwapEffects(f.plan, f.owner, f.io).reconcile(f.request, f.effect(SupervisorEffectKind.StartNew), new AbortController().signal)).kind).toBe(SupervisorResultKind.Applied);
        expect(await f.owner.observe("candidate", new AbortController().signal)).toEqual(before);
      }
    }
  }), 30000);
});
