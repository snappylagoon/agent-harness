/** `MikroSessionViewRepository`: `ISessionViewRepository` over MikroORM. */

import type { ISessionViewRepository, SessionView } from "@agent-harness/sessions";
import { SessionViewEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroSessionViewRepository implements ISessionViewRepository {
  constructor(private readonly unit: MikroUnit) {}

  async upsert(view: SessionView): Promise<void> {
    const key = { tenant: view.tenant, sessionId: view.sessionId, viewerId: view.viewerId };
    if ((await this.unit.update(SessionViewEntity, key, { viewedAt: view.viewedAt })) === 0) {
      await this.unit.insert(SessionViewEntity, view);
    }
  }

  async ofSessions(tenant: string, viewerId: string, sessionIds: readonly string[]): Promise<readonly SessionView[]> {
    return sessionIds.length === 0 ? [] : await this.unit.rows<SessionView>(SessionViewEntity, { tenant, viewerId, sessionId: { $in: [...sessionIds] } });
  }
}
