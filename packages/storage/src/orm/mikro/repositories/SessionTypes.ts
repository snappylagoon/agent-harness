/** `MikroSessionTypeRepository`: `ISessionTypeRepository` over MikroORM (all ten methods). */

import type { SessionType, SessionTypeSettings } from "@agent-harness/sessions";
import type { ISessionTypeRepository } from "@agent-harness/sessions/repositories/SessionTypes";
import { SessionTypeEntity, SessionTypeSettingsEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { select, without } from "./Support";

export class MikroSessionTypeRepository implements ISessionTypeRepository {
  constructor(private readonly unit: MikroUnit) {}

  async get(code: string): Promise<SessionType | null> {
    return await this.unit.one<SessionType>(SessionTypeEntity, { code });
  }

  async list(options: { readonly activeOnly?: boolean } = {}): Promise<readonly SessionType[]> {
    return await this.unit.rows<SessionType>(SessionTypeEntity, options.activeOnly === true ? { active: true } : {}, {
      orderBy: { code: "asc" },
    });
  }

  async add(sessionType: SessionType): Promise<void> {
    await this.unit.insert(SessionTypeEntity, sessionType);
  }

  async ensure(sessionType: SessionType): Promise<void> {
    await this.unit.use(async (em) => {
      await em.createQueryBuilder(SessionTypeEntity).insert(sessionType as never).onConflict("code").ignore().execute();
    });
  }

  async save(sessionType: SessionType): Promise<void> {
    await this.unit.update(SessionTypeEntity, { code: sessionType.code }, without(sessionType, "code"));
  }

  async delete(code: string): Promise<void> {
    await this.unit.delete(SessionTypeSettingsEntity, { sessionType: code });
    await this.unit.delete(SessionTypeEntity, { code });
  }

  async latestSettings(code: string): Promise<SessionTypeSettings | null> {
    const rows = await this.unit.rows<SessionTypeSettings>(
      SessionTypeSettingsEntity,
      { sessionType: code },
      { orderBy: { version: "desc" }, limit: 1 },
    );
    return rows[0] ?? null;
  }

  async latestSettingsOfAll(): Promise<ReadonlyMap<string, SessionTypeSettings>> {
    const latest = await select<{ session_type: string; version: number | string }>(
      this.unit,
      "select session_type, max(version) as version from session_type_settings group by session_type",
    );
    const found = new Map<string, SessionTypeSettings>();
    for (let start = 0; start < latest.length; start += 100) {
      const rows = await this.unit.rows<SessionTypeSettings>(SessionTypeSettingsEntity, {
        $or: latest.slice(start, start + 100).map((one) => ({ sessionType: one.session_type, version: Number(one.version) })),
      });
      for (const row of rows) {
        found.set(row.sessionType, row);
      }
    }
    return found;
  }

  async settingsVersions(code: string): Promise<readonly SessionTypeSettings[]> {
    return await this.unit.rows<SessionTypeSettings>(SessionTypeSettingsEntity, { sessionType: code }, { orderBy: { version: "desc" } });
  }

  async addSettings(settings: SessionTypeSettings): Promise<void> {
    settings.createdAt ??= this.unit.now();
    await this.unit.insert(SessionTypeSettingsEntity, settings);
  }
}
