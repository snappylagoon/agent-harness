/** Actual retained controller for the registered storage closure boundary, with no Host or model. */
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { withTimeout } from "@agent-harness/core/Async";
import { selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { NativeManagedOwner } from "../../../scripts/selfedit/ManagedOwner";
import { NativePromotionFence } from "../../../scripts/selfedit/Lock";
import { createDriverSwapIo } from "../../../scripts/selfedit/DriverSwapIo";
import { SwapArtifactKind } from "../../../scripts/selfedit/Artifacts";
import { swapDigest } from "../../../scripts/selfedit/SwapFiles";
import type { SelfEditDriverExecution } from "../../../scripts/selfedit/DriverRegistration";
import { Database } from "bun:sqlite";

const reader = Bun.stdin.stream().getReader(); let pending = "";
const frame = () => withTimeout(10, async () => { while (!pending.includes("\n")) { const chunk = await reader.read(); if (chunk.done) throw new Error("fixture_frame_missing"); pending += new TextDecoder().decode(chunk.value); } const at = pending.indexOf("\n"), value = pending.slice(0, at); pending = pending.slice(at + 1); return JSON.parse(value); }, () => new Error("STALE: swap I/O controller frame"));
const config = await frame(), identity = selfEditProcessIdentity();
console.log(`READY ${identity.processId} ${identity.creationTime} ${config.lease.sourceGeneration} ${config.lease.generation}`);
await frame(); console.log(`BOOTSTRAPPED ${identity.processId} ${identity.creationTime} ${config.lease.sourceGeneration} ${config.lease.generation}`);
let stage = "fence";
try {
  const native = new NativeManagedOwner({ binary: config.binary, pipeName: config.pipeName, privateWorkingDirectory: config.root, lease: config.lease, credential: async () => { throw new Error("fixture_no_credential"); } });
  await withTimeout(5, async () => { for (;;) { try { await native.assert(AbortSignal.timeout(1000)); return; } catch { await Bun.sleep(10); } } }, () => new Error("STALE: storage controller bootstrap"));
  const deploymentId = (await native.registeredDirectories(AbortSignal.timeout(5000))).deploymentId;
  const fence = await NativePromotionFence.attachManaged(native, config.common, config.root, { jobId: "storage-job", attempt: 1, deploymentId }, AbortSignal.timeout(10000));
  stage = "closure";
  const directory = join(config.root, "registered"); mkdirSync(directory);
  const entry = join(directory, "storage.js"), companion = join(directory, "companion.js"), manifest = join(directory, "manifest.json");
  writeFileSync(companion, "export const measured = true;");
  writeFileSync(entry, 'import{measured}from"./companion.js";import{readFileSync,copyFileSync}from"node:fs";if(!measured||!process.execArgv.includes("--no-install")||!process.execArgv.includes("--no-env-file")||Object.keys(process.env).some(k=>k!=="SystemRoot"))process.exit(7);const r=JSON.parse(readFileSync(process.argv[3],"utf8"));copyFileSync(r.source,r.destination);');
  const file = (path: string) => ({ path: path === entry ? "storage.js" : "companion.js", digest: swapDigest(path), bytes: readFileSync(path).byteLength });
  writeFileSync(manifest, JSON.stringify({ version: 1, tier: SwapArtifactKind.TrustedBunScript, buildId: "synthetic", runtime: { program: process.execPath, digest: swapDigest(process.execPath) }, entry: file(entry), assets: [file(companion)] }));
  const reference = { path: manifest, digest: swapDigest(manifest) }, execution: SelfEditDriverExecution = { kind: "self_edit", configuration: reference, sourceWorker: reference, runtimeWorker: reference, storageWorker: reference };
  const options = { execution, fence, sessionId: "session", workingDirectory: directory, signal: AbortSignal.timeout(70000) };
  let malformedRefused = 0;
  for (const storageWorker of [{ ...reference, digest: "0".repeat(64) }, { ...reference, path: companion }]) {
    try { await createDriverSwapIo({ ...options, execution: { ...execution, storageWorker } }); } catch (error) { if (error instanceof Error && error.message === "driver_swap_io_unconfirmed") malformedRefused++; else throw error; }
  }
  writeFileSync(companion, "export const measured = false;");
  try { await createDriverSwapIo(options); } catch (error) { if (error instanceof Error && error.message === "driver_swap_io_unconfirmed") malformedRefused++; else throw error; }
  writeFileSync(companion, "export const measured = true;");
  stage = "bind";
  const io = await createDriverSwapIo(options), source = join(directory, "source.txt"), destination = join(directory, "placed.txt"); writeFileSync(source, "native-owned-placement");
  stage = "place";
  await io.place(source, destination, swapDigest(source), options.signal); await io.assertStopped();
  let pinnedFiles = 0;
  for (const path of [manifest, entry, companion]) { try { writeFileSync(path, "changed"); } catch { pinnedFiles++; } }
  stage = "production";
  const production = await createDriverSwapIo({ ...options, execution: { ...execution, storageWorker: { path: config.storageManifest, digest: swapDigest(config.storageManifest) } } });
  const placed = join(directory, "production.txt"); await production.place(source, placed, swapDigest(source), options.signal);
  const database = join(directory, "fixture.sqlite"), snapshot = join(directory, "snapshot.sqlite"), db = new Database(database);
  try { db.exec("CREATE TABLE events(seq INTEGER PRIMARY KEY,id TEXT);INSERT INTO events VALUES(1,'event1');CREATE TABLE schema_version(version INTEGER);INSERT INTO schema_version VALUES(1)"); } finally { db.close(); }
  const proof = await production.storage("snapshot", database, snapshot, { eventSeq: 1, eventId: "event1", schemaVersion: 1 }, options.signal);
  await production.assertStopped();
  writeFileSync(config.output, JSON.stringify({ placement: readFileSync(destination, "utf8") === "native-owned-placement", productionPlacement: readFileSync(placed, "utf8") === "native-owned-placement",
    snapshot: proof.eventSeq === 1 && proof.eventId === "event1" && proof.schemaVersion === 1 && proof.bytes > 0 && proof.digest === swapDigest(snapshot), stopped: true, malformedRefused, pinnedFiles, environment: "minimum" }));
} catch { writeFileSync(config.output, JSON.stringify({ error: "fixture_storage_unconfirmed", stage })); process.exitCode = 1; }
