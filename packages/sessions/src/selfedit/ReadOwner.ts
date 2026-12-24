import { AsyncLock } from "@agent-harness/core";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";

export type SelfEditRead = <T>(inspect: (unit: ISessionUnitOfWork) => Promise<T>) => Promise<T>;
export class SelfEditReadOwner {
  private readonly lock = new AsyncLock();
  constructor(private readonly journal: ISessionUnitOfWork, private readonly unitOfWork: (label?: string) => Promise<ISessionUnitOfWork>) {}
  readonly read: SelfEditRead = inspect => this.lock.run(async () => {
    const unit = await this.unitOfWork("selfedit.read_owner");
    if (unit === this.journal) throw new Error("Committed validation requires a separate read connection");
    try { const result = await inspect(unit); await unit.commit(); return result; }
    finally { await unit[Symbol.asyncDispose](); }
  });
}
