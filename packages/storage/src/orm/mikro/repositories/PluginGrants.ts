
import type { MikroUnit } from "../Unit";
import { PluginGrantEntity } from "../Entities";

export type PluginGrantRecord =
  | { readonly state: "requested"; readonly requestId: string }
  | { readonly state: "granted"; readonly requestId: string; readonly grantedBy: string; readonly grantedAt: Date; readonly expiresAt?: Date }
  | { readonly state: "denied" | "revoked" | "expired"; readonly at: Date };

export interface PluginGrantColumns {
  readonly requestId: string | null;
  readonly grantedBy: string | null;
  readonly grantedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly textHash: string | null;
}

export type PluginGrantRow = PluginGrantColumns & {
  readonly state: string;
  readonly tenant: string;
  readonly pluginId: string;
  readonly bundleHash: string;
  readonly capability: string;
  readonly updatedAt: Date;
};

function columnsOf(next: PluginGrantRecord): PluginGrantColumns & { readonly state: string } {
  const none = { requestId: null, grantedBy: null, grantedAt: null, expiresAt: null, textHash: null };
  switch (next.state) {
    case "requested":
      return { ...none, state: next.state, requestId: next.requestId };
    case "granted":
      return { ...none, state: next.state, requestId: next.requestId, grantedBy: next.grantedBy, grantedAt: next.grantedAt, expiresAt: next.expiresAt ?? null };
    default:
      return { ...none, state: next.state, grantedAt: next.at };
  }
}

export interface PluginGrantKey {
  readonly plugin: string;
  readonly bundleHash: string;
  readonly capability: string;
}

export interface ApplyGrant extends PluginGrantKey {
  readonly next: PluginGrantRecord;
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
      await this.unit.insert(PluginGrantEntity, { ...this.where(input), ...columnsOf(input.next), updatedAt: now });
    } else {
      await this.unit.update(PluginGrantEntity, this.where(input), { ...input.next, updatedAt: now });
    }
    return { applied: true };
  }

  async resetForNewHash(plugin: string, newHash: string): Promise<readonly PluginGrantRow[]> {
    return (await this.listGrants(plugin)).filter((row) => row.bundleHash === newHash);
  }

  async purgeOldHashes(plugin: string, keepHash: string): Promise<number> {
    return await this.unit.delete(PluginGrantEntity, { tenant: this.tenant, pluginId: plugin, bundleHash: { $ne: keepHash } });
  }

  private where(key: PluginGrantKey): Record<string, string> {
    return { tenant: this.tenant, pluginId: key.plugin, bundleHash: key.bundleHash, capability: key.capability };
  }
}
