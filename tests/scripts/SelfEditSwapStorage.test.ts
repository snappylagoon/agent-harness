import { afterAll, afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { realPorts } from "../../scripts/SelfEditSwap";
import type { StorageWitness } from "../../scripts/selfedit/SwapStorageWorker";
import { closeSwapIoBuild, swapIoCustody } from "./fixtures/SwapIoCustody";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
afterAll(closeSwapIoBuild);
test("cold snapshot includes the last acknowledged WAL commit after confirmed writer exit", async () => {
  const custody = await swapIoCustody(); const root = custody.root; cleanups.push(custody.close);
  const source = join(root, "source.sqlite"); const destination = join(root, "snapshot.sqlite");
  const writer = Bun.spawn([process.execPath, "--no-env-file", resolve("tests/scripts/fixtures/SwapWalWriter.ts"), source], { env: {}, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  try {
    const reader = writer.stdout.getReader();
    const ready = await Promise.race([reader.read(), Bun.sleep(2000).then(() => { throw new Error("STALE: WAL writer acknowledgement"); })]);
    reader.releaseLock();
    const acknowledged = JSON.parse(new TextDecoder().decode(ready.value)) as StorageWitness;
    writer.kill();
    await Promise.race([writer.exited, Bun.sleep(2000).then(() => { throw new Error("STALE: WAL writer exit"); })]);
    expect(existsSync(`${source}-wal`)).toBe(true);
    const io = realPorts({ bunProgram: process.execPath, privateWorkingDirectory: root, sanitizedEnv: custody.environment, fence: custody.fence, sessionId: "fixture-session", timeoutMs: 5000 });
    const proof = await io.storage("snapshot", source, destination, acknowledged, new AbortController().signal);
    expect(proof).toMatchObject(acknowledged);
    const snapshot = new Database(destination, { readonly: true });
    try { expect(snapshot.query("SELECT data FROM events WHERE id='final-ack'").get()).toEqual({ data: "acknowledged-in-WAL" }); }
    finally { snapshot.close(); }
  } finally { if (writer.exitCode === null) { writer.kill(); await writer.exited; } }
}, 30000);
