import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NativeManagedOwner } from "../../scripts/selfedit/ManagedOwner";
import { NativePromotionFence, canonicalSelfEditPath } from "../../scripts/selfedit/Lock";

describe.skipIf(process.platform !== "win32")("canonical fence attaches retained native resource custody", () => {
  test.each(["\\\\unreachable-fixture.invalid\\share\\repo", "\\\\?\\UNC\\unreachable-fixture.invalid\\share\\repo"])("remote root %s refuses before filesystem lookup", path => {
    expect(() => canonicalSelfEditPath(path)).toThrow("promotion_nonlocal_path");
  });
  let build: string; let binary: string;
  beforeAll(() => {
    build = mkdtempSync(join(tmpdir(), "managed-fence-build-")); binary = join(build, "owner.exe");
    const compiled = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { timeout: 20000, windowsHide: true });
    if (compiled.exitCode !== 0) throw new Error(compiled.stderr.toString());
  });
  afterAll(() => rmSync(build, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  async function fixture(action: (f: { owner: NativeManagedOwner; common: string; deployment: string; child: Bun.Subprocess<"pipe", "pipe", "ignore"> }) => Promise<void>) {
    const root = mkdtempSync(join(tmpdir(), "managed-fence-"));
    const common = join(root, "git"); const deployment = join(root, "deployment"); mkdirSync(common);
    const child = Bun.spawn([binary, join(common, "self-edit-source-owner"), deployment], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: {} });
    const reader = child.stdout.getReader(); let pending = "";
    async function line() {
      while (!pending.includes("\n")) {
        const next = await Promise.race([reader.read(), Bun.sleep(5000).then(() => { throw new Error("STALE: managed fence fixture"); })]);
        if (next.done) throw new Error("fixture_owner_exited"); pending += new TextDecoder().decode(next.value);
      }
      const at = pending.indexOf("\n"); const value = pending.slice(0, at).trim(); pending = pending.slice(at + 1); return value;
    }
    let owner: NativeManagedOwner | undefined;
    try {
      const initial = (await line()).split(" ");
      if (initial.length !== 5 || initial[0] !== "LEASE") throw new Error("fixture_invalid_lease");
      const pipeName = `managed-fence-${child.pid}`;
      child.stdin.write(`MANAGED ${pipeName}\n`); await child.stdin.flush();
      if (await line() !== "MANAGED") throw new Error("fixture_transfer_failed");
      child.stdin.end();
      owner = new NativeManagedOwner({ binary, pipeName, privateWorkingDirectory: deployment,
        lease: { owner: { pid: Number(initial[1]), createdAt: initial[2]! }, sourceGeneration: Number(initial[3]), generation: Number(initial[4]) },
        credential: async () => { throw new Error("fixture_has_no_credentials"); } });
      await action({ owner, common, deployment, child });
    } finally {
      await owner?.shutdown(AbortSignal.timeout(5000)).catch(() => undefined);
      if (child.exitCode === null) await Promise.race([child.exited, Bun.sleep(2000).then(() => child.kill())]);
      await child.exited; reader.releaseLock();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  test("held roots and file identities fence pins after stdin EOF; ordinary release refuses", () => fixture(async ({ owner, common, deployment, child }) => {
    const identity = { jobId: "job", attempt: 1, deploymentId: "deployment" };
    const fence = await NativePromotionFence.attachManaged(owner, common, deployment, identity, AbortSignal.timeout(10000));
    expect(fence.receipt.sourceFileId).toMatch(/^[a-f0-9]{48}$/);
    expect(fence.receipt.deploymentFileId).not.toBe(fence.receipt.sourceFileId);
    await fence.assert(identity);
    const path = join(deployment, "proof.json"); writeFileSync(path, "synthetic immutable proof");
    await fence.pinFile(path);
    expect(() => writeFileSync(path, "tampered")).toThrow();
    await expect(fence.release()).rejects.toThrow("managed_promotion_requires_explicit_shutdown");
    expect(child.exitCode).toBeNull();
    await fence.assert(identity);
    await expect(fence.assert({ ...identity, attempt: 2 })).rejects.toThrow("promotion_lease_lost");
  }), 30000);
  test("foreign registration roots refuse before rotating the held generation", () => fixture(async ({ owner, common, deployment }) => {
    const other = join(common, "foreign"); mkdirSync(other); mkdirSync(join(other, "self-edit-source-owner"));
    const before = owner.receipt;
    await expect(NativePromotionFence.attachManaged(owner, other, deployment, { jobId: "job", attempt: 1, deploymentId: "deployment" }, AbortSignal.timeout(10000))).rejects.toThrow("promotion_lease_roots_mismatch");
    expect(owner.receipt).toEqual(before);
    await owner.assert(AbortSignal.timeout(5000));
  }), 15000);
  test("later native job rotation invalidates the previously pinned fence", () => fixture(async ({ owner, common, deployment }) => {
    const identity = { jobId: "job", attempt: 1, deploymentId: "deployment" };
    const fence = await NativePromotionFence.attachManaged(owner, common, deployment, identity, AbortSignal.timeout(10000));
    await owner.beginJob("next", 1, "deployment", AbortSignal.timeout(5000));
    await expect(fence.assert(identity)).rejects.toThrow("promotion_lease_changed");
  }), 20000);
});
