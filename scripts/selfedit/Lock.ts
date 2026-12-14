import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * One promotion at a time (docs/specs/SELF_EDIT_CORE_PLAN.md, S3.6). The lock is the golden lock file (`work/golden/.lock`), so a
 * promotion and a full golden run never overlap. The take-over of a stale pid is the one of `scripts/Golden.ts` (`acquireLock`), not a copy.
 */
import { LOCK_FILE, REAL_LOCK_DEPS, acquireLock, releaseLock } from "../Golden";
import type { LockDeps } from "../Golden";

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
