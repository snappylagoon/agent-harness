import { AsyncLock } from "@agent-harness/core";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";

export type SelfEditRead = <T>(inspect: (unit: ISessionUnitOfWork) => Promise<T>) => Promise<T>;
/** A dedicated connection, serialized because SQLite storage caches its unit; never the active journal unit. */
export class SelfEditReadOwner {
  private readonly lock = new AsyncLock();
  constructor(private readonly journal: ISessionUnitOfWork, private readonly unitOfWork: () => Promise<ISessionUnitOfWork>) {}
  readonly read: SelfEditRead = inspect => this.lock.run(async () => {
    const unit = await this.unitOfWork();
    if (unit === this.journal) throw new Error("Committed validation requires a separate read connection");
    try { const result = await inspect(unit); await unit.commit(); return result; }
    finally { await unit[Symbol.asyncDispose](); }
  });
}
