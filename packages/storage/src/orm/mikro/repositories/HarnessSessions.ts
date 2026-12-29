import type { HarnessSession, HarnessSessionKey, HarnessSessionIdentity, HarnessSessionCoverage, IHarnessSessionRepository } from "@agent-harness/sessions";
import { HarnessSessionEntity, SessionEntity, SessionTimelineEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroHarnessSessionRepository implements IHarnessSessionRepository {
  constructor(private readonly unit: MikroUnit) {}

  async find(key: HarnessSessionKey): Promise<HarnessSession | null> {
    return await this.unit.one<HarnessSession>(HarnessSessionEntity, this.key(key));
  }

  async upsert(key: HarnessSessionKey, identity: HarnessSessionIdentity): Promise<HarnessSession> {
    const scope = this.key(key);
    // Serialize first insert and replacement on the owning session, including on PostgreSQL.
    if (await this.unit.one(SessionEntity, { id: scope.sessionId, tenant: scope.tenant }, "update") === null ||
        await this.unit.one(SessionTimelineEntity, { id: scope.timelineId, sessionId: scope.sessionId }) === null) {
      throw new Error("harness session timeline does not belong to tenant/session");
    }
    const existing = await this.find(scope);
    if (existing !== null && existing.nativeSessionId === identity.nativeSessionId && existing.cwd === identity.cwd) return existing;
    const now = this.unit.now();
    const row: HarnessSession = {
      ...scope, nativeSessionId: identity.nativeSessionId, cwd: identity.cwd,
      coveredThroughMessageId: null, createdAt: existing?.createdAt ?? now, updatedAt: now,
    };
    if (existing === null) await this.unit.insert(HarnessSessionEntity, row);
    else await this.unit.update(HarnessSessionEntity, scope, {
      nativeSessionId: row.nativeSessionId, cwd: row.cwd, coveredThroughMessageId: null, updatedAt: now,
    });
    return row;
  }

  async updateCoverage(key: HarnessSessionKey, expected: HarnessSessionCoverage, coveredThroughMessageId: string | null): Promise<boolean> {
    return (await this.unit.race(HarnessSessionEntity, {
      ...this.key(key), nativeSessionId: expected.nativeSessionId, cwd: expected.cwd,
      coveredThroughMessageId: expected.coveredThroughMessageId,
    }, { coveredThroughMessageId, updatedAt: this.unit.now() })) > 0;
  }

  private key(key: HarnessSessionKey): HarnessSessionKey {
    return { tenant: key.tenant, sessionId: key.sessionId, timelineId: key.timelineId, harnessId: key.harnessId };
  }
}
