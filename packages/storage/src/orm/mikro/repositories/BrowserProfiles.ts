/** `MikroBrowserProfileRepository`: `IBrowserProfileRepository` over MikroORM. A write that changes the content, or a removal, appends `browser_profiles.changed` in the same unit. */

import { EventType } from "@agent-harness/event-bus";
import type { BrowserProfileRecord, IBrowserProfileRepository } from "@agent-harness/sessions";
import { BrowserProfileEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { without } from "./Support";

/** Whether the stored row already holds this content (name, description, mode, patterns: in order). */
function sameContent(a: BrowserProfileRecord, b: BrowserProfileRecord): boolean {
  return a.name === b.name && a.description === b.description && a.mode === b.mode && a.patterns.length === b.patterns.length && a.patterns.every((pattern, index) => pattern === b.patterns[index]);
}

export class MikroBrowserProfileRepository implements IBrowserProfileRepository {
  constructor(private readonly unit: MikroUnit) {}

  async list(): Promise<readonly BrowserProfileRecord[]> {
    return await this.unit.rows<BrowserProfileRecord>(BrowserProfileEntity, {}, { orderBy: { name: "asc" } });
  }

  async get(id: string): Promise<BrowserProfileRecord | null> {
    return await this.unit.one<BrowserProfileRecord>(BrowserProfileEntity, { id });
  }

  async getByName(name: string): Promise<BrowserProfileRecord | null> {
    return await this.unit.one<BrowserProfileRecord>(BrowserProfileEntity, { name });
  }

  async put(profile: BrowserProfileRecord): Promise<BrowserProfileRecord> {
    const stored = await this.get(profile.id);
    if (stored !== null && sameContent(stored, profile)) {
      return stored;
    }
    const now = this.unit.now();
    let row: BrowserProfileRecord;
    if (stored === null) {
      row = { ...profile, createdAt: profile.createdAt ?? now, updatedAt: now };
      await this.unit.insert(BrowserProfileEntity, row);
    } else {
      row = { ...profile, createdAt: stored.createdAt, updatedAt: now };
      await this.unit.update(BrowserProfileEntity, { id: profile.id }, without(row, "id"));
    }
    await emitEvent(this.unit, EventType.BrowserProfilesChanged, profile.id, { profile_id: profile.id });
    return row;
  }

  async delete(id: string): Promise<boolean> {
    const removed = (await this.unit.delete(BrowserProfileEntity, { id })) > 0;
    if (removed) {
      await emitEvent(this.unit, EventType.BrowserProfilesChanged, id, { profile_id: id });
    }
    return removed;
  }
}
