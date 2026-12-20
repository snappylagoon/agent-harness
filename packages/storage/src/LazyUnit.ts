import type { ISessionUnitOfWork } from "@agent-harness/sessions";

/**
 * A unit of work that can be handed out before its storage is open: every repository call waits for `real`. The kept unit tests
 * build their database synchronously (`fresh()`, `fileUnit()`), and a server-backed storage opens asynchronously; this is the seam,
 * so those tests run on any storage unchanged. Works for any ORM adapter: it only forwards calls to the ports, which are all
 * asynchronous (`lostConnection` is the one synchronous port method: false until the storage is open, and nothing can have been
 * lost before then).
 */
export function lazyUnit(real: Promise<ISessionUnitOfWork>): ISessionUnitOfWork {
  let opened: ISessionUnitOfWork | null = null;
  real.then(
    (unit) => {
      opened = unit;
    },
    () => undefined, // the first call that awaits `real` reports it
  );
  const repository = (name: string): object =>
    new Proxy(
      {},
      {
        get: (_target, method) => {
          if (method === "then" || typeof method === "symbol") {
            return undefined;
          }
          return async (...args: unknown[]): Promise<unknown> => {
            const unit = (await real) as unknown as Record<string, Record<string, (...rest: unknown[]) => unknown>>;
            return await unit[name]![method]!(...args);
          };
        },
      },
    );
  const proxy: ISessionUnitOfWork = new Proxy({} as ISessionUnitOfWork, {
    get: (_target, property) => {
      if (property === "then") {
        return undefined;
      }
      if (property === "commit" || property === "rollback") {
        return async (): Promise<void> => await (await real)[property]();
      }
      if (property === Symbol.asyncDispose) {
        return async (): Promise<void> => await (await real).rollback();
      }
      if (property === "lostConnection") {
        return (error: unknown): boolean => opened?.lostConnection(error) ?? false;
      }
      if (property === "afterCommit") {
        return opened?.afterCommit?.bind(opened);
      }
      return typeof property === "string" ? repository(property) : undefined;
    },
  });
  return proxy;
}
