/** `MikroSessionSettingsRepository`: `ISessionSettingsRepository` over MikroORM. */

import type { ISessionSettingsRepository, SessionSettings } from "@agent-harness/sessions";
import { SessionSettingsEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroSessionSettingsRepository implements ISessionSettingsRepository {
  constructor(private readonly unit: MikroUnit) {}

  async latest(sessionId: string): Promise<SessionSettings | null> {
    const rows = await this.unit.rows<SessionSettings>(SessionSettingsEntity, { sessionId }, { orderBy: { version: "desc" }, limit: 1 });
    return rows[0] ?? null;
  }

  async versions(sessionId: string): Promise<readonly SessionSettings[]> {
    return await this.unit.rows<SessionSettings>(SessionSettingsEntity, { sessionId }, { orderBy: { version: "desc" } });
  }

  async add(settings: SessionSettings): Promise<void> {
    settings.createdAt ??= this.unit.now();
    await this.unit.insert(SessionSettingsEntity, settings);
  }
}
