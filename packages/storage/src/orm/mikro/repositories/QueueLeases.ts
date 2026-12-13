/** `MikroSessionQueueLeaseRepository`: `ISessionQueueLeaseRepository` over MikroORM. */

import type { ISessionQueueLeaseRepository, SessionQueueLease } from "@agent-harness/sessions";
import { SessionQueueLeaseEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { without } from "./Support";

export class MikroSessionQueueLeaseRepository implements ISessionQueueLeaseRepository {
  constructor(private readonly unit: MikroUnit) {}

  async ofSession(sessionId: string): Promise<SessionQueueLease | null> {
    return await this.unit.one<SessionQueueLease>(SessionQueueLeaseEntity, { sessionId });
  }

  async add(lease: SessionQueueLease): Promise<void> {
    lease.createdAt ??= this.unit.now();
    await this.unit.insert(SessionQueueLeaseEntity, lease);
  }

  async save(lease: SessionQueueLease): Promise<void> {
    await this.unit.update(SessionQueueLeaseEntity, { id: lease.id }, without(lease, "id"));
  }

  async delete(sessionId: string): Promise<void> {
    await this.unit.delete(SessionQueueLeaseEntity, { sessionId });
  }

  async expired(now: Date, options: { readonly limit: number }): Promise<readonly SessionQueueLease[]> {
    return await this.unit.rows<SessionQueueLease>(
      SessionQueueLeaseEntity,
      { expiresAt: { $lte: now } },
      { orderBy: { expiresAt: "asc" }, limit: options.limit },
    );
  }
}
