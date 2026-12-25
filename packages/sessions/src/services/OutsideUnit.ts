import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";

/** Runs `fn` with the unit committed and its lease free. A borrowed unit that cannot settle has no `outside`: `fn` runs as is. */
export async function outsideOf<T>(uow: ISessionUnitOfWork, fn: () => Promise<T>): Promise<T> {
  return typeof uow.outside === "function" ? await uow.outside(fn) : await fn();
}

/** Wraps `fn` so each call runs through `outsideOf` (a git runner that never holds the lease). */
export function outsideSafe<A extends unknown[], R>(uow: ISessionUnitOfWork, fn: (...args: A) => R | Promise<R>): (...args: A) => Promise<R> {
  return (...args) => outsideOf(uow, async () => await fn(...args));
}
