/** `MikroSessionMemoryLabelRepository`: `ISessionMemoryLabelRepository` over MikroORM. */

import type { ISessionMemoryLabelRepository, SessionMemoryLabel } from "@agent-harness/sessions";
import { SessionMemoryLabelEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { without } from "./Support";

export class MikroSessionMemoryLabelRepository implements ISessionMemoryLabelRepository {
  constructor(private readonly unit: MikroUnit) {}

  async list(tenant: string): Promise<readonly SessionMemoryLabel[]> {
    return await this.unit.rows<SessionMemoryLabel>(SessionMemoryLabelEntity, { tenant }, { orderBy: { name: "asc" } });
  }

  async get(tenant: string, name: string): Promise<SessionMemoryLabel | null> {
    return await this.unit.one<SessionMemoryLabel>(SessionMemoryLabelEntity, { tenant, name });
  }

  async getById(id: string): Promise<SessionMemoryLabel | null> {
    return await this.unit.one<SessionMemoryLabel>(SessionMemoryLabelEntity, { id });
  }

  async add(label: SessionMemoryLabel): Promise<void> {
    label.createdAt ??= this.unit.now();
    await this.unit.insert(SessionMemoryLabelEntity, label);
  }

  async ensure(label: SessionMemoryLabel): Promise<void> {
    label.createdAt ??= this.unit.now();
    await this.unit.use(async (em) => {
      await em.createQueryBuilder(SessionMemoryLabelEntity).insert(label as never).onConflict(["tenant", "name"]).ignore().execute();
    });
  }

  async save(label: SessionMemoryLabel): Promise<void> {
    await this.unit.update(SessionMemoryLabelEntity, { id: label.id }, without(label, "id"));
  }

  async delete(id: string): Promise<void> {
    await this.unit.delete(SessionMemoryLabelEntity, { id });
  }
}
