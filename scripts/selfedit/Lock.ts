/**
 * One promotion at a time (docs/specs/SELF_EDIT_CORE_PLAN.md, S3.6). The lock is the golden lock file (`work/golden/.lock`), so a
 * promotion and a full golden run never overlap. The take-over of a stale pid is the one of `scripts/Golden.ts` (`acquireLock`), not a copy.
 */
import { LOCK_FILE, REAL_LOCK_DEPS, acquireLock, releaseLock } from "../Golden";
import type { LockDeps } from "../Golden";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type PromotionLeaseIdentity = { readonly jobId: string; readonly attempt: number; readonly deploymentId: string };
export type PromotionLeaseReceipt = PromotionLeaseIdentity & {
  readonly receiptId: string; readonly sourceRoot: string; readonly deploymentRoot: string;
  readonly sourceGeneration: number; readonly generation: number; readonly owner: { readonly pid: number; readonly createdAt: string };
};
export function canonicalSelfEditPath(path: string): string {
  for (let p = resolve(path);;) {
    if (lstatSync(p).isSymbolicLink()) throw new Error("promotion_lease_link");
    const parent = dirname(p); if (parent === p) break; p = parent;
  }
  return realpathSync(path);
}
const canonical = canonicalSelfEditPath;
/** An actual kernel owner, not a caller-supplied generation/assertion callback. Hold until handoff/recovery finishes. */
export class NativePromotionFence {
  private readonly reader: { read(): Promise<{ done: boolean; value?: Uint8Array }> };
  private pending = "";
  private chain: Promise<unknown> = Promise.resolve();
  private released = false;
  private constructor(private readonly child: Bun.Subprocess<"pipe", "pipe", "ignore">, readonly receipt: PromotionLeaseReceipt) {
    this.reader = child.stdout.getReader();
  }
  static async acquire(binary: string, commonGitDir: string, deploymentRoot: string, identity: PromotionLeaseIdentity): Promise<NativePromotionFence> {
    if (process.platform !== "win32") throw new Error("native_promotion_fence_unavailable");
    if (!identity.jobId.trim() || !identity.deploymentId.trim() || !Number.isSafeInteger(identity.attempt) || identity.attempt < 1) throw new Error("promotion_lease_identity");
    const common = canonical(commonGitDir);
    const sourceRoot = join(common, "self-edit-source-owner");
    canonical(dirname(deploymentRoot));
    if (existsSync(sourceRoot)) canonical(sourceRoot);
    if (existsSync(deploymentRoot)) canonical(deploymentRoot);
    const child = Bun.spawn([canonical(binary), sourceRoot, resolve(deploymentRoot)], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: {} });
    const fence = new NativePromotionFence(child, {} as PromotionLeaseReceipt);
    try {
      const line = await fence.line();
      const match = /^LEASE ([1-9][0-9]*) ([0-9]+) ([1-9][0-9]*) ([1-9][0-9]*)$/.exec(line);
      if (!match || Number(match[1]) !== child.pid) throw new Error("promotion_lease_owner_mismatch");
      const value = { ...identity, sourceRoot: canonical(sourceRoot), deploymentRoot: canonical(deploymentRoot),
        sourceGeneration: Number(match[3]), generation: Number(match[4]), owner: { pid: child.pid, createdAt: match[2]! } };
      const receiptId = createHash("sha256").update(JSON.stringify(value)).digest("hex");
      Object.assign(fence.receipt, value, { receiptId }); Object.freeze(fence.receipt.owner); Object.freeze(fence.receipt);
      return fence;
    } catch (error) { child.kill(); await child.exited; throw error; }
  }
  async assert(identity: PromotionLeaseIdentity): Promise<void> {
    const action = this.chain.then(async () => {
      const r = this.receipt;
      if (this.released || this.child.exitCode !== null || identity.jobId !== r.jobId || identity.attempt !== r.attempt || identity.deploymentId !== r.deploymentId) throw new Error("promotion_lease_lost");
      this.child.stdin.write("ASSERT\n"); await this.child.stdin.flush();
      if (await this.line() !== `LEASE ${r.owner.pid} ${r.owner.createdAt} ${r.sourceGeneration} ${r.generation}`) throw new Error("promotion_lease_changed");
    });
    this.chain = action.catch(() => undefined); return action;
  }
  async release(): Promise<void> {
    await this.chain; if (this.released) return; this.released = true;
    const deadline = setTimeout(() => this.child.kill(), 3000);
    try {
      if (this.child.exitCode === null) {
        try { this.child.stdin.write("RELEASE\n"); await this.child.stdin.flush(); this.child.stdin.end(); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error; }
      }
      await this.child.exited;
    } finally { clearTimeout(deadline); }
  }
  /** Kernel read-only sharing seals a proof/artifact against write/delete through the promotion window. */
  async pinFile(path: string): Promise<void> {
    const action = this.chain.then(async () => {
      if (this.released || this.child.exitCode !== null || /[\r\n]/.test(path)) throw new Error("promotion_lease_lost");
      this.child.stdin.write(`PIN ${canonical(path)}\n`); await this.child.stdin.flush();
      if (await this.line() !== "PINNED") throw new Error("promotion_pin_failed");
    });
    this.chain = action.catch(() => undefined); return action;
  }
  private async line(): Promise<string> {
    const deadline = setTimeout(() => this.child.kill(), 5000);
    try {
      while (!this.pending.includes("\n")) {
        const next = await this.reader.read(); if (next.done || next.value === undefined) throw new Error("promotion_lease_unavailable");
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
