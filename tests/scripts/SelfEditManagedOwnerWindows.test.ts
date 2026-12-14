import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NativeManagedOwner } from "../../scripts/selfedit/ManagedOwner";
import { AiCallerSchema } from "@agent-harness/core";

describe.skipIf(process.platform !== "win32")("retained Windows promotion owner private pipe", () => {
  let build: string; let binary: string;
  beforeAll(() => {
    build = mkdtempSync(join(tmpdir(), "managed-owner-build-")); binary = join(build, "owner.exe");
    const result = spawnSync("rustc", ["--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { timeout: 15000, windowsHide: true, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
  });
  afterAll(() => { if (build) rmSync(build, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  async function fixture(run: (f: { owner: NativeManagedOwner; root: string; child: Bun.Subprocess<"pipe", "pipe", "pipe">; stale: NativeManagedOwner }) => Promise<void>) {
    const container = mkdtempSync(join(tmpdir(), "managed-owner-")); const root = join(container, "deployment");
    const child = Bun.spawn([binary, join(container, "source"), root], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader(); let pending = "";
    const line = async () => {
      const end = Date.now() + 5000;
      while (!pending.includes("\n")) {
        const chunk = await Promise.race([reader.read(), Bun.sleep(Math.max(1, end - Date.now())).then(() => { throw new Error("STALE: managed owner receipt"); })]);
        if (chunk.done) throw new Error("managed_owner_fixture_exited"); pending += new TextDecoder().decode(chunk.value);
      }
      const at = pending.indexOf("\n"); const text = pending.slice(0, at).trim(); pending = pending.slice(at + 1); return text;
    };
    let owner: NativeManagedOwner | undefined;
    try {
      const receipt = (await line()).split(" "); expect(receipt[0]).toBe("LEASE");
      const lease = { owner: { pid: Number(receipt[1]), createdAt: receipt[2]! }, sourceGeneration: Number(receipt[3]), generation: Number(receipt[4]) };
      const pipeName = `managed-owner-${lease.owner.pid}-${lease.owner.createdAt}`;
      child.stdin.write(`MANAGED ${pipeName}\n`); await child.stdin.flush(); expect(await line()).toBe("MANAGED");
      child.stdin.end(); // External engine/session stdio disappearance must leave native custody intact.
      const options = { binary, pipeName, privateWorkingDirectory: root, lease, credential: async () => "synthetic-owner-secret" };
      owner = new NativeManagedOwner(options);
      await run({ owner, root, child, stale: new NativeManagedOwner(options) });
    } finally {
      if (owner && child.exitCode === null) await owner.shutdown(AbortSignal.timeout(5000)).catch(() => undefined);
      if (child.exitCode === null) await Promise.race([child.exited, Bun.sleep(2000).then(() => child.kill())]);
      await child.exited; reader.releaseLock();
      rmSync(container, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  test("real API probe and ACK survive controller EOF while writes stay closed until explicit release", () => fixture(async ({ owner, root }) => {
    const signal = AbortSignal.timeout(20000);
    await owner.assert(signal);
    const roots = await owner.roots(signal);
    expect(roots.sourceRoot.toLowerCase()).toBe(resolve(root, "..", "source").toLowerCase());
    expect(roots.deploymentRoot.toLowerCase()).toBe(resolve(root).toLowerCase());
    expect(roots.sourceFileId).toMatch(/^[a-f0-9]{48}$/);
    expect(roots.deploymentFileId).not.toBe(roots.sourceFileId);
    const spec = { launchId: "candidate:fixture", program: process.execPath, args: [resolve("tests/scripts/fixtures/ManagedApiEngine.ts"), root], workingDirectory: root, connectionRef: "connection:fixture", credentialRef: "fixture-secret-ref" };
    const birth = await owner.launch(spec, signal);
    expect(await owner.launch(spec, signal)).toEqual(birth);
    expect(await owner.queryLaunch(spec.launchId, signal)).toEqual(birth);
    await expect(owner.launch({ ...spec, args: [...spec.args, "--different-spec"] }, signal)).rejects.toThrow("managed_owner_request_refused");
    const { sessionId } = JSON.parse(readFileSync(join(root, "session.json"), "utf8")) as { sessionId: string };
    const base = { receipt_id: spec.connectionRef, generation: birth.generation, deadline: Date.now() + 5000 };
    const probe = await owner.control(spec.launchId, { ...base, request_id: "probe", kind: "probe", caller: AiCallerSchema.parse({ id: "fixture" }), session_id: sessionId, cursor: 0 }, signal);
    if (!probe.ok || probe.kind !== "probe") throw new Error("native_probe_failed");
    expect(await owner.control(spec.launchId, { ...base, request_id: "ack", kind: "ack", session_id: sessionId, cursor: probe.data.cursor }, signal)).toMatchObject({ ok: true });
    expect(await owner.control(spec.launchId, { ...base, request_id: "closed", kind: "observe" }, signal)).toMatchObject({ ok: true, data: { phase: "probation", accepted_user_writes: false, verification: "acknowledged" } });
    // The full driver must commit journal/canonical completion here before making this explicit call.
    expect(await owner.control(spec.launchId, { ...base, request_id: "release", kind: "release" }, signal)).toMatchObject({ ok: true, data: { phase: "open" } });
    await expect(owner.stop(spec.launchId, { ...birth.process, createdAt: "1" }, signal)).rejects.toThrow("managed_owner_request_refused");
    await owner.stop(spec.launchId, birth.process, signal);
    await expect(owner.launch(spec, signal)).rejects.toThrow("managed_owner_request_refused");
    expect(await owner.observe(spec.launchId, signal)).toMatchObject({ kind: "stopped", process: birth.process });
    const metadata = readdirSync(root).filter((file) => file.endsWith(".birth")).map((file) => readFileSync(join(root, file), "utf8")).join("");
    expect(metadata).not.toContain("synthetic-owner-secret");
    expect(metadata).not.toContain("127.0.0.1");
  }), 30000);
  test("job rotation persists held generations and rejects stale scope and forged server birth", () => fixture(async ({ owner, stale, root, child }) => {
    const signal = AbortSignal.timeout(10000);
    const before = owner.receipt;
    const receipt = await owner.beginJob("next-job", 1, "deployment", signal);
    console.info("managed rotation: persisted");
    expect(receipt).toMatchObject({ owner: before.owner, generation: before.generation + 1, sourceGeneration: before.sourceGeneration + 1 });
    await expect(stale.assert(signal)).rejects.toThrow("managed_owner_request_refused");
    expect(await stale.queryJob("next-job", 1, "deployment", signal)).toEqual(receipt);
    expect(await owner.beginJob("next-job", 1, "deployment", signal)).toEqual(receipt);
    console.info("managed rotation: replay and stale scope verified");
    const invalid = new NativeManagedOwner({ binary, pipeName: `managed-owner-${receipt.owner.pid}-${receipt.owner.createdAt}`, privateWorkingDirectory: root, lease: { ...receipt, owner: { ...receipt.owner, createdAt: "1" } }, credential: async () => "synthetic-unused-secret" });
    await expect(invalid.assert(signal)).rejects.toThrow("managed_owner_request_refused");
    console.info("managed rotation: forged server refused");
    // queryJob advanced this client's receipt only after observing the exact sealed job scope.
    await owner.assert(signal);
    console.info("managed rotation: pipe reused");
    const competing = spawnSync(binary, [join(root, "..", "source"), root], { timeout: 2000, windowsHide: true, encoding: "utf8" });
    expect(competing.status).not.toBe(0);
    expect(() => writeFileSync(join(root, "generation"), "1")).toThrow();
    await owner.shutdown(signal); await child.exited;
    console.info("managed rotation: owner closed");
    const reopened = spawnSync(binary, [join(root, "..", "source"), root], { input: "RELEASE\n", timeout: 2000, windowsHide: true, encoding: "utf8" });
    expect(reopened.status).toBe(0);
    expect(Number(reopened.stdout.trim().split(" ")[4])).toBe(receipt.generation + 1);
    expect(Number(reopened.stdout.trim().split(" ")[3])).toBe(receipt.sourceGeneration + 1);
  }), 15000);
  test("torn native birth record refuses another launch and retains the deployment fence", () => fixture(async ({ owner, root }) => {
    const signal = AbortSignal.timeout(10000);
    const spec = { launchId: "old", program: process.execPath, args: [resolve("tests/scripts/fixtures/ManagedEngineChild.ts"), root], workingDirectory: root, connectionRef: "connection-old", credentialRef: "fixture-secret-ref" };
    const birth = await owner.launch(spec, signal); await owner.stop(spec.launchId, birth.process, signal);
    const path = join(root, readdirSync(root).find((file) => file.endsWith(".birth"))!);
    writeFileSync(path, readFileSync(path, "utf8").slice(0, -1));
    await expect(owner.observe(spec.launchId, signal)).rejects.toThrow("managed_owner_request_refused");
    await expect(owner.launch({ ...spec, launchId: "new" }, signal)).rejects.toThrow("managed_owner_request_refused");
    expect(readdirSync(root).filter((file) => file.endsWith(".birth"))).toHaveLength(1);
    expect(spawnSync(binary, [join(root, "..", "source"), root], { timeout: 2000, windowsHide: true }).status).not.toBe(0);
  }), 15000);
  test.each(["digit_prefix", "torn_tail", "checksum"])("counter %s refuses reopen without rewriting a lower generation", (damage) => {
    const container = mkdtempSync(join(tmpdir(), "managed-owner-counter-")); const source = join(container, "source"); const deployment = join(container, "deployment");
    try {
      expect(spawnSync(binary, [source, deployment], { input: "RELEASE\n", timeout: 2000, windowsHide: true }).status).toBe(0);
      const path = join(source, "generation"); const original = readFileSync(path, "utf8");
      const corrupt = damage === "digit_prefix" ? "1" : damage === "torn_tail" ? `${original}COUNTER1\t2` : original.replace("COUNTER1\t1", "COUNTER1\t0");
      writeFileSync(path, corrupt);
      const result = spawnSync(binary, [source, deployment], { input: "RELEASE\n", timeout: 2000, windowsHide: true, encoding: "utf8" });
      expect(result.status).not.toBe(0); expect(result.stderr).toContain("unsupported_or_torn_counter");
      expect(readFileSync(path, "utf8")).toBe(corrupt);
    } finally { rmSync(container, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
});
