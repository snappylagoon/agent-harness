/** Wraps `fn` so each call runs through `unit.outside`: the unit commits, the lease is free while `fn` runs. */
export function leaseSafe<A extends unknown[], R>(
  unit: { outside<T>(fn: () => Promise<T>): Promise<T> },
  fn: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return (...args) => unit.outside(() => fn(...args));
}
