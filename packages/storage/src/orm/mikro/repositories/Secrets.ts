/** `MikroSecrets` and `MikroSecretKeys`: the encrypted secret store's ports over MikroORM. Leaf rows keyed by tenant; no lock beyond the unit's. */

import type { ISessionUnitOfWork, SecretKeyRow, SecretMeta, SecretRow, SecretScope } from "@agent-harness/sessions";
import { SecretEntity, SecretKeyEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { run } from "./Support";

type ISecrets = ISessionUnitOfWork["secrets"];
type ISecretKeys = ISessionUnitOfWork["secretKeys"];
type SecretKey = Parameters<ISecrets["getForUse"]>[0];
type SecretValuePatch = Parameters<ISecrets["replace"]>[2];

/** The row without its value: a list never carries `ciphertext` or `nonce`. */
function meta(row: SecretRow): SecretMeta {
  const { ciphertext: _ciphertext, nonce: _nonce, ...rest } = row;
  return rest;
}

export class MikroSecrets implements ISecrets {
  constructor(private readonly unit: MikroUnit) {}

  async add(row: SecretRow): Promise<void> {
    row.createdAt ??= this.unit.now();
    await this.unit.insert(SecretEntity, row);
  }

  async getForUse(key: SecretKey): Promise<SecretRow | null> {
    return await this.unit.one<SecretRow>(SecretEntity, { ...key });
  }

  async find(key: SecretKey): Promise<SecretMeta | null> {
    const row = await this.getForUse(key);
    return row === null ? null : meta(row);
  }

  async list(tenant: string, scope: SecretScope, ownerId: string): Promise<SecretMeta[]> {
    const rows = await this.unit.rows<SecretRow>(SecretEntity, { tenant, scope, ownerId }, { orderBy: { name: "asc" } });
    return rows.map(meta);
  }

  async listByTenant(tenant: string): Promise<SecretMeta[]> {
    const rows = await this.unit.rows<SecretRow>(SecretEntity, { tenant }, { orderBy: [{ scope: "asc" }, { ownerId: "asc" }, { name: "asc" }] });
    return rows.map(meta);
  }

  async replace(tenant: string, id: string, patch: SecretValuePatch): Promise<boolean> {
    return (await this.unit.update(SecretEntity, { tenant, id }, patch)) > 0;
  }

  async delete(key: SecretKey): Promise<boolean> {
    return (await this.unit.delete(SecretEntity, { ...key })) > 0;
  }

  async touch(tenant: string, id: string, at: Date): Promise<void> {
    await this.unit.update(SecretEntity, { tenant, id }, { lastUsedAt: at });
  }
}

export class MikroSecretKeys implements ISecretKeys {
  constructor(private readonly unit: MikroUnit) {}

  async ensure(row: SecretKeyRow): Promise<SecretKeyRow> {
    const at = (row.createdAt ??= this.unit.now()).getTime();
    await run(
      this.unit,
      "insert into secret_keys (tenant, key_version, wrapped_key, nonce, created_at, retired_at) values (?, ?, ?, ?, ?, ?) on conflict (tenant, key_version) do nothing",
      [row.tenant, row.keyVersion, row.wrappedKey, row.nonce, at, null],
    );
    return (await this.get(row.tenant, row.keyVersion))!;
  }

  async get(tenant: string, keyVersion: number): Promise<SecretKeyRow | null> {
    return await this.unit.one<SecretKeyRow>(SecretKeyEntity, { tenant, keyVersion });
  }

  async current(tenant: string): Promise<SecretKeyRow | null> {
    const rows = await this.unit.rows<SecretKeyRow>(SecretKeyEntity, { tenant, retiredAt: null }, { orderBy: { keyVersion: "desc" }, limit: 1 });
    return rows[0] ?? null;
  }

  async list(tenant: string): Promise<SecretKeyRow[]> {
    return await this.unit.rows<SecretKeyRow>(SecretKeyEntity, { tenant }, { orderBy: { keyVersion: "asc" } });
  }

  async listAll(): Promise<SecretKeyRow[]> {
    return await this.unit.rows<SecretKeyRow>(SecretKeyEntity, {}, { orderBy: [{ tenant: "asc" }, { keyVersion: "asc" }] });
  }

  async rewrap(tenant: string, keyVersion: number, wrappedKey: string, nonce: string): Promise<void> {
    await this.unit.update(SecretKeyEntity, { tenant, keyVersion }, { wrappedKey, nonce });
  }

  async retire(tenant: string, keyVersion: number, at: Date): Promise<void> {
    await this.unit.update(SecretKeyEntity, { tenant, keyVersion }, { retiredAt: at });
  }
}
