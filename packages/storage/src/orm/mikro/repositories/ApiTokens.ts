/** `MikroApiTokens`: `IApiTokens` over MikroORM. A leaf table: nothing points at it. */

import type { ApiToken, ApiTokenInfo } from "@agent-harness/sessions";
import { ApiTokenEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroApiTokens {
  constructor(private readonly unit: MikroUnit) {}

  async create(token: ApiToken): Promise<void> {
    token.createdAt ??= this.unit.now();
    await this.unit.insert(ApiTokenEntity, token);
  }

  async getForAuth(id: string): Promise<ApiToken | null> {
    return await this.unit.one<ApiToken>(ApiTokenEntity, { id });
  }

  async list(tenant: string, options: { readonly callerId?: string } = {}): Promise<ApiTokenInfo[]> {
    const where = options.callerId === undefined ? { tenant } : { tenant, callerId: options.callerId };
    const rows = await this.unit.rows<ApiToken>(ApiTokenEntity, where, { orderBy: { createdAt: "asc", id: "asc" } });
    return rows.map(({ secretHash: _hash, ...info }) => info);
  }

  async touch(id: string, at: Date): Promise<void> {
    await this.unit.update(ApiTokenEntity, { id }, { lastUsedAt: at });
  }

  async revoke(id: string, at: Date): Promise<boolean> {
    return (await this.unit.update(ApiTokenEntity, { id, revokedAt: null }, { revokedAt: at })) > 0;
  }
}
