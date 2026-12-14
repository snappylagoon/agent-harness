import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * One promotion at a time (docs/specs/SELF_EDIT_CORE_PLAN.md, S3.6). The lock is the golden lock file (`work/golden/.lock`), so a
 * promotion and a full golden run never overlap. The take-over of a stale pid is the one of `scripts/Golden.ts` (`acquireLock`), not a copy.
 */
import { LOCK_FILE, REAL_LOCK_DEPS, acquireLock, releaseLock } from "../Golden";
import type { LockDeps } from "../Golden";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { NativeManagedOwner } from "./ManagedOwner";

export type PromotionLeaseIdentity = { readonly jobId: string; readonly attempt: number; readonly deploymentId: string };
export type PromotionLeaseReceipt = PromotionLeaseIdentity & {
  readonly receiptId: string; readonly sourceRoot: string; readonly deploymentRoot: string;
  readonly sourceGeneration: number; readonly generation: number; readonly owner: { readonly pid: number; readonly createdAt: string };
  readonly sourceFileId?: string; readonly deploymentFileId?: string;
};
export function canonicalSelfEditPath(path: string): string {
  const absolute = resolve(path).replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
  // Refuse remote/UNC roots before any filesystem access; S4 fences cover local volumes only.
  if (process.platform === "win32" && !/^[A-Za-z]:[\\/]/.test(absolute)) throw new Error("promotion_nonlocal_path");
  for (let p = absolute;;) {
    if (lstatSync(p).isSymbolicLink()) throw new Error("promotion_lease_link");
    const parent = dirname(p); if (parent === p) break; p = parent;
  }
  return realpathSync(absolute).replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
}
const canonical = canonicalSelfEditPath;
type PromotionCustody = { kind: "direct"; child: Bun.Subprocess<"pipe", "pipe", "ignore">; reader: { read(): Promise<{ done: boolean; value?: Uint8Array }> } }
  | { kind: "managed"; owner: NativeManagedOwner } | { kind: "released" };
/** An actual kernel owner, not a caller-supplied generation/assertion callback. Hold until handoff/recovery finishes. */
export class NativePromotionFence {
  private pending = "";
  private chain: Promise<unknown> = Promise.resolve();
  private constructor(private custody: PromotionCustody, readonly receipt: PromotionLeaseReceipt) {}
  /** Attach to native custody; never starts a second helper or adopts an OS process. */
  static async attachManaged(owner: NativeManagedOwner, commonGitDir: string, deploymentRoot: string, identity: PromotionLeaseIdentity, signal: AbortSignal): Promise<NativePromotionFence> {
    if (!(owner instanceof NativeManagedOwner) || process.platform !== "win32") throw new Error("native_promotion_fence_unavailable");
    if (!identity.jobId.trim() || !identity.deploymentId.trim() || !Number.isSafeInteger(identity.attempt) || identity.attempt < 1) throw new Error("promotion_lease_identity");
    const capturedIdentity = Object.freeze({ ...identity });
    const sourceRoot = canonical(join(canonical(commonGitDir), "self-edit-source-owner"));
    const deployment = canonical(deploymentRoot);
    // Validate resource identity before rotating a real owner. A registration path alone is no evidence.
    await owner.assert(signal);
    const roots = await owner.roots(signal);
    if (canonical(roots.sourceRoot) !== sourceRoot || canonical(roots.deploymentRoot) !== deployment) throw new Error("promotion_lease_roots_mismatch");
    const lease = await owner.beginJob(capturedIdentity.jobId, capturedIdentity.attempt, capturedIdentity.deploymentId, signal);
    await owner.assert(signal);
    const after = await owner.roots(signal);
    if (JSON.stringify(after) !== JSON.stringify(roots) || JSON.stringify(owner.receipt) !== JSON.stringify(lease)) throw new Error("promotion_lease_roots_changed");
    const value = { ...capturedIdentity, sourceRoot, deploymentRoot: deployment, ...lease, sourceFileId: roots.sourceFileId, deploymentFileId: roots.deploymentFileId };
    const receipt = Object.freeze({ ...value, owner: Object.freeze({ ...value.owner }), receiptId: createHash("sha256").update(JSON.stringify(value)).digest("hex") });
    return new NativePromotionFence({ kind: "managed", owner }, receipt);
  }
  static async acquire(binary: string, commonGitDir: string, deploymentRoot: string, identity: PromotionLeaseIdentity): Promise<NativePromotionFence> {
    if (process.platform !== "win32") throw new Error("native_promotion_fence_unavailable");
    if (!identity.jobId.trim() || !identity.deploymentId.trim() || !Number.isSafeInteger(identity.attempt) || identity.attempt < 1) throw new Error("promotion_lease_identity");
    const capturedIdentity = Object.freeze({ ...identity });
    const common = canonical(commonGitDir);
    const sourceRoot = join(common, "self-edit-source-owner");
    canonical(dirname(deploymentRoot));
    if (existsSync(sourceRoot)) canonical(sourceRoot);
    if (existsSync(deploymentRoot)) canonical(deploymentRoot);
    const child = Bun.spawn([canonical(binary), sourceRoot, resolve(deploymentRoot)], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: {} });
    const fence = new NativePromotionFence({ kind: "direct", child, reader: child.stdout.getReader() }, {} as PromotionLeaseReceipt);
    try {
      const line = await fence.line();
      const match = /^LEASE ([1-9][0-9]*) ([0-9]+) ([1-9][0-9]*) ([1-9][0-9]*)$/.exec(line);
      if (!match || Number(match[1]) !== child.pid) throw new Error("promotion_lease_owner_mismatch");
      const value = { ...capturedIdentity, sourceRoot: canonical(sourceRoot), deploymentRoot: canonical(deploymentRoot),
        sourceGeneration: Number(match[3]), generation: Number(match[4]), owner: { pid: child.pid, createdAt: match[2]! } };
      const receiptId = createHash("sha256").update(JSON.stringify(value)).digest("hex");
      Object.assign(fence.receipt, value, { receiptId }); Object.freeze(fence.receipt.owner); Object.freeze(fence.receipt);
      return fence;
    } catch (error) { child.kill(); await child.exited; throw error; }
  }
  async assert(identity: PromotionLeaseIdentity): Promise<void> {
    const capturedIdentity = { ...identity };
    const action = this.chain.then(async () => {
      const r = this.receipt;
      const custody = this.custody;
      if (custody.kind === "released" || capturedIdentity.jobId !== r.jobId || capturedIdentity.attempt !== r.attempt || capturedIdentity.deploymentId !== r.deploymentId) throw new Error("promotion_lease_lost");
      if (custody.kind === "managed") {
        const signal = AbortSignal.timeout(10000);
        await custody.owner.assert(signal);
        const lease = custody.owner.receipt;
        const roots = await custody.owner.roots(signal);
        if (lease.sourceGeneration !== r.sourceGeneration || lease.generation !== r.generation || lease.owner.pid !== r.owner.pid || lease.owner.createdAt !== r.owner.createdAt ||
          JSON.stringify(custody.owner.receipt) !== JSON.stringify(lease) || canonical(roots.sourceRoot) !== r.sourceRoot || canonical(roots.deploymentRoot) !== r.deploymentRoot || roots.sourceFileId !== r.sourceFileId || roots.deploymentFileId !== r.deploymentFileId) throw new Error("promotion_lease_changed");
        return;
      }
      if (custody.child.exitCode !== null) throw new Error("promotion_lease_lost");
      custody.child.stdin.write("ASSERT\n"); await custody.child.stdin.flush();
      if (await this.line() !== `LEASE ${r.owner.pid} ${r.owner.createdAt} ${r.sourceGeneration} ${r.generation}`) throw new Error("promotion_lease_changed");
    });
    this.chain = action.catch(() => undefined); return action;
  }
  async release(): Promise<void> {
    await this.chain;
    const custody = this.custody;
    if (custody.kind === "released") return;
    if (custody.kind === "managed") throw new Error("managed_promotion_requires_explicit_shutdown");
    this.custody = { kind: "released" };
    const child = custody.child;
    const deadline = setTimeout(() => child.kill(), 3000);
    try {
      if (child.exitCode === null) {
        try { child.stdin.write("RELEASE\n"); await child.stdin.flush(); child.stdin.end(); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error; }
      }
      await child.exited;
    } finally { clearTimeout(deadline); }
  }
  /** Kernel read-only sharing seals a proof/artifact against write/delete through the promotion window. */
  async pinFile(path: string): Promise<void> {
    const action = this.chain.then(async () => {
      const custody = this.custody;
      if (custody.kind === "released" || /[\r\n]/.test(path)) throw new Error("promotion_lease_lost");
      if (custody.kind === "managed") {
        const valid = () => {
          const current = custody.owner.receipt, expected = this.receipt;
          return current.sourceGeneration === expected.sourceGeneration && current.generation === expected.generation && current.owner.pid === expected.owner.pid && current.owner.createdAt === expected.owner.createdAt;
        };
        if (!valid()) throw new Error("promotion_lease_changed");
        await custody.owner.pin(canonical(path), AbortSignal.timeout(10000));
        if (!valid()) throw new Error("promotion_lease_changed");
        return;
      }
      if (custody.child.exitCode !== null) throw new Error("promotion_lease_lost");
      custody.child.stdin.write(`PIN ${canonical(path)}\n`); await custody.child.stdin.flush();
      if (await this.line() !== "PINNED") throw new Error("promotion_pin_failed");
    });
    this.chain = action.catch(() => undefined); return action;
  }
  private async line(): Promise<string> {
    const custody = this.custody;
    if (custody.kind !== "direct") throw new Error("promotion_lease_lost");
    const deadline = setTimeout(() => custody.child.kill(), 5000);
    try {
      while (!this.pending.includes("\n")) {
        const next = await custody.reader.read(); if (next.done || next.value === undefined) throw new Error("promotion_lease_unavailable");
        this.pending += new TextDecoder().decode(next.value); if (this.pending.length > 1024) throw new Error("promotion_lease_protocol");
      }
      const at = this.pending.indexOf("\n"); const line = this.pending.slice(0, at).trim(); this.pending = this.pending.slice(at + 1); return line;
    } finally { clearTimeout(deadline); }
  }
}
/** Short child-creation reservation; root is the trusted per-job directory, never the source/deployment resource. */
export async function reserveSelfEditChild(binary: string, jobRoot: string, identity: PromotionLeaseIdentity): Promise<() => Promise<void>> {
  const root = canonical(jobRoot);
  const fence = await NativePromotionFence.acquire(binary, root, join(root, "child-binding-owner"), identity);
  return () => fence.release();
}
/** Share the established absolute golden file, but never take over a PID-only stale claim for promotion. */
export async function withGoldenPromotionFence<T>(baseCheckout: string, action: () => Promise<T>): Promise<T> {
  const path = resolve(baseCheckout, LOCK_FILE); mkdirSync(dirname(path), { recursive: true });
  canonical(dirname(path));
  let fd: number;
  try { fd = openSync(path, "wx", 0o600); } catch { throw new PromotionBusyError(path); }
  try { writeFileSync(fd, String(process.pid)); fsyncSync(fd); return await action(); }
  finally {
    const owned = fstatSync(fd); closeSync(fd);
    const current = lstatSync(path);
    if (owned.dev !== current.dev || owned.ino !== current.ino || readFileSync(path, "utf8") !== String(process.pid)) throw new Error("promotion_golden_owner_changed");
    unlinkSync(path);
  }
}

export class PromotionBusyError extends Error {
  constructor(path: string) {
    super(`another promotion or golden run holds ${path}`);
    this.name = "PromotionBusyError";
  }
}

/** Runs `fn` holding the lock; throws `PromotionBusyError` when it is held by a live process; the lock is released in `finally`. */
export async function withPromotionLock<T>(fn: () => Promise<T> | T, path: string = LOCK_FILE, deps: LockDeps = REAL_LOCK_DEPS): Promise<T> {
  if (!acquireLock(path, deps)) throw new PromotionBusyError(path);
  try {
    return await fn();
  } finally {
    releaseLock(path, deps);
  }
}

export function canonicalSelfEditPath(path: string): string {
  const absolute = resolve(path).replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
  // Refuse remote/UNC roots before any filesystem access; S4 fences cover local volumes only.
  if (process.platform === "win32" && !/^[A-Za-z]:[\\/]/.test(absolute)) throw new Error("promotion_nonlocal_path");
  for (let p = absolute;;) {
    if (lstatSync(p).isSymbolicLink()) throw new Error("promotion_lease_link");
    const parent = dirname(p); if (parent === p) break; p = parent;
  }
  return realpathSync(absolute).replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
}
