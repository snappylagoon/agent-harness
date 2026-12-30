import type { ISessionUnitOfWork } from "@agent-harness/sessions";

export function lazyUnit(real: Promise<ISessionUnitOfWork>): ISessionUnitOfWork {
  let opened: ISessionUnitOfWork | null = null;
  real.then(
    (unit) => {
      opened = unit;
    },
    () => undefined,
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
      if (property === "outside") {
        return async (fn: () => Promise<unknown>): Promise<unknown> => await (await real).outside(fn);
      }
      if (property === Symbol.asyncDispose) {
        return async (): Promise<void> => await (await real).rollback();
      }
      if (property === "lostConnection") {
        return (error: unknown): boolean => opened?.lostConnection(error) ?? false;
      }
      if (property === "leaseTimeout") {
        return (error: unknown): boolean => opened?.leaseTimeout(error) ?? false;
      }
      if (property === "transactionCapabilities") {
        return async () => await (await real).transactionCapabilities?.();
      }
      if (property === "afterCommit") {
        return opened?.afterCommit?.bind(opened);
      }
      return typeof property === "string" ? repository(property) : undefined;
    },
  });
  return proxy;
}
