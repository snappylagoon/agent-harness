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
