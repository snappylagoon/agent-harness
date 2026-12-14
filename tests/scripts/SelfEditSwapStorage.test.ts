import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { realPorts } from "../../scripts/SelfEditSwap";
import type { StorageWitness } from "../../scripts/selfedit/SwapStorageWorker";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
test("cold snapshot includes the last acknowledged WAL commit after confirmed writer exit", async () => {
  const root = mkdtempSync(join(tmpdir(), "swap-wal-")); roots.push(root);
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
    const io = realPorts({ bunProgram: process.execPath, privateWorkingDirectory: root, sanitizedEnv: {}, timeoutMs: 2000 });
    const proof = await io.storage("snapshot", source, destination, acknowledged, new AbortController().signal);
    expect(proof).toMatchObject(acknowledged);
    const snapshot = new Database(destination, { readonly: true });
    try { expect(snapshot.query("SELECT data FROM events WHERE id='final-ack'").get()).toEqual({ data: "acknowledged-in-WAL" }); }
    finally { snapshot.close(); }
  } finally { if (writer.exitCode === null) { writer.kill(); await writer.exited; } }
}, 10000);
