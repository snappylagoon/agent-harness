/**
 * `MikroPluginGrantsRepository`: the plugin capability grants (`plugin_grants`), host only. `applyGrant` is the ONE writer of the table
 * (tests/guards/PluginGrantsWritePath.test.ts). It stores plain data: the host maps it to its `GrantState` (the kernel is not a
 * dependency of storage). A write that names a request id other than the stored one is stale and changes nothing.
 */

import type { MikroUnit } from "../Unit";
import { PluginGrantEntity } from "../Entities";

/** What one row holds, in the host's words. `state` is a `GrantStatus` wire value. */
export interface PluginGrantRecord {
  readonly state: string;
  readonly requestId: string | null;
  readonly grantedBy: string | null;
  readonly grantedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly textHash: string | null;
}

export interface PluginGrantRow extends PluginGrantRecord {
  readonly tenant: string;
  readonly pluginId: string;
  readonly bundleHash: string;
  readonly capability: string;
  readonly updatedAt: Date;
}

export interface PluginGrantKey {
  readonly plugin: string;
  readonly bundleHash: string;
  readonly capability: string;
}

export interface ApplyGrant extends PluginGrantKey {
  readonly next: PluginGrantRecord;
  /** When given, the write applies only if the stored request id is this one (null: no row, or a row without a request). */
  readonly expectRequestId?: string | null;
}

export class MikroPluginGrantsRepository {
  constructor(
    private readonly unit: MikroUnit,
    private readonly tenant = "default",
  ) {}

  async getGrant(plugin: string, bundleHash: string, capability: string): Promise<PluginGrantRow | null> {
    return await this.unit.one<PluginGrantRow>(PluginGrantEntity, this.where({ plugin, bundleHash, capability }));
  }

  async listGrants(plugin: string): Promise<readonly PluginGrantRow[]> {
    return await this.unit.rows<PluginGrantRow>(PluginGrantEntity, { tenant: this.tenant, pluginId: plugin }, { orderBy: { bundleHash: "asc", capability: "asc" } });
  }

  async applyGrant(input: ApplyGrant): Promise<{ readonly applied: boolean }> {
    const stored = await this.getGrant(input.plugin, input.bundleHash, input.capability);
    if (input.expectRequestId !== undefined && (stored?.requestId ?? null) !== input.expectRequestId) {
      return { applied: false };
    }
    const now = this.unit.now();
    if (stored === null) {
      await this.unit.insert(PluginGrantEntity, { ...this.where(input), ...input.next, updatedAt: now });
    } else {
      await this.unit.update(PluginGrantEntity, this.where(input), { ...input.next, updatedAt: now });
    }
    return { applied: true };
  }

  /** A new bundle hash has no rows, so its capabilities are requested again: the key does the work and nothing is removed. */
  async resetForNewHash(plugin: string, newHash: string): Promise<readonly PluginGrantRow[]> {
    return (await this.listGrants(plugin)).filter((row) => row.bundleHash === newHash);
  }

  /** Delete the rows of every other hash of the plugin. Returns how many. */
  async purgeOldHashes(plugin: string, keepHash: string): Promise<number> {
    return await this.unit.delete(PluginGrantEntity, { tenant: this.tenant, pluginId: plugin, bundleHash: { $ne: keepHash } });
  }

  private where(key: PluginGrantKey): Record<string, string> {
    return { tenant: this.tenant, pluginId: key.plugin, bundleHash: key.bundleHash, capability: key.capability };
  }
}
