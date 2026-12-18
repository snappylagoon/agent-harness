/** `MikroComputerProfileRepository`: `IComputerProfileRepository` over MikroORM. A write that changes the content, or a removal, appends `computer_profiles.changed` in the same unit. */

import { EventType } from "@agent-harness/event-bus";
import type { ComputerProfileRecord, IComputerProfileRepository } from "@agent-harness/sessions";
import { ComputerProfileEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { without } from "./Support";

/** Whether the stored row already holds this content (name, description, mode, patterns: in order). */
function sameContent(a: ComputerProfileRecord, b: ComputerProfileRecord): boolean {
  return a.name === b.name && a.description === b.description && a.mode === b.mode && a.patterns.length === b.patterns.length && a.patterns.every((pattern, index) => pattern === b.patterns[index]);
}

export class MikroComputerProfileRepository implements IComputerProfileRepository {
  constructor(private readonly unit: MikroUnit) {}

  async list(): Promise<readonly ComputerProfileRecord[]> {
    return await this.unit.rows<ComputerProfileRecord>(ComputerProfileEntity, {}, { orderBy: { name: "asc" } });
  }

  async get(id: string): Promise<ComputerProfileRecord | null> {
    return await this.unit.one<ComputerProfileRecord>(ComputerProfileEntity, { id });
  }

  async getByName(name: string): Promise<ComputerProfileRecord | null> {
    return await this.unit.one<ComputerProfileRecord>(ComputerProfileEntity, { name });
  }

  async put(profile: ComputerProfileRecord): Promise<ComputerProfileRecord> {
    const stored = await this.get(profile.id);
    if (stored !== null && sameContent(stored, profile)) {
      return stored;
    }
    const now = this.unit.now();
    let row: ComputerProfileRecord;
    if (stored === null) {
      row = { ...profile, createdAt: profile.createdAt ?? now, updatedAt: now };
      await this.unit.insert(ComputerProfileEntity, row);
    } else {
      row = { ...profile, createdAt: stored.createdAt, updatedAt: now };
      await this.unit.update(ComputerProfileEntity, { id: profile.id }, without(row, "id"));
    }
    await emitEvent(this.unit, EventType.ComputerProfilesChanged, profile.id, { profile_id: profile.id });
    return row;
  }

  async delete(id: string): Promise<boolean> {
    const removed = (await this.unit.delete(ComputerProfileEntity, { id })) > 0;
    if (removed) {
      await emitEvent(this.unit, EventType.ComputerProfilesChanged, id, { profile_id: id });
    }
    return removed;
  }
}
