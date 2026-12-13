import type { SecretKeyRow, SecretMeta, SecretRow, SecretScope } from "../records";

/** What names one secret: the tenant, the scope, the owner (the tenant id or the caller id) and the name. */
export type SecretKey = { readonly tenant: string; readonly scope: SecretScope; readonly ownerId: string; readonly name: string };

/** What a replace of a value writes. */
export type SecretValuePatch = Pick<SecretRow, "ciphertext" | "nonce" | "keyVersion"> & { readonly rotatedAt?: Date };

/**
 * `ISecrets`: the encrypted values of the secret store (docs/SECRETS_STORE.md).
 *
 * It only stores; who may set or list is the service's check. **Only `getForUse` returns a value** (the ciphertext and nonce, for the
 * provider and for re-encryption): every list returns `SecretMeta`, never the ciphertext. Every method is bounded by the tenant.
 */
export interface ISecrets {
  /** Add a row; the unique key (tenant, scope, owner, name) refuses a second. Sets `createdAt` when null. */
  add(row: SecretRow): Promise<void>;

  /** The row with its ciphertext and nonce, or null: the one read that returns a value. */
  getForUse(key: SecretKey): Promise<SecretRow | null>;

  /** The secret without its value, or null. */
  find(key: SecretKey): Promise<SecretMeta | null>;

  /** The secrets of an owner in a scope, by name, without values. */
  list(tenant: string, scope: SecretScope, ownerId: string): Promise<SecretMeta[]>;

  /** Every secret of the tenant, any scope, by scope, owner and name, without values (key rotation walks it). */
  listByTenant(tenant: string): Promise<SecretMeta[]>;

  /** Replace the value of a secret by id (and the tenant: a row of another tenant is never touched). False when there is none. */
  replace(tenant: string, id: string, patch: SecretValuePatch): Promise<boolean>;

  /** Remove one secret; false when there was none. */
  delete(key: SecretKey): Promise<boolean>;

  /** Note a use at `at`. */
  touch(tenant: string, id: string, at: Date): Promise<void>;
}

/** `ISecretKeys`: each tenant's data keys, wrapped by the master key. */
export interface ISecretKeys {
  /** Add the row when the tenant has none of that version; return the row that is stored (the other writer's when it lost a race). */
  ensure(row: SecretKeyRow): Promise<SecretKeyRow>;

  get(tenant: string, keyVersion: number): Promise<SecretKeyRow | null>;

  /** The newest version that is not retired, or null: the one new secrets are encrypted under. */
  current(tenant: string): Promise<SecretKeyRow | null>;

  /** The tenant's versions, oldest first. */
  list(tenant: string): Promise<SecretKeyRow[]>;

  /** Every wrapped key of every tenant, by tenant and version: master-key rotation re-wraps them all. */
  listAll(): Promise<SecretKeyRow[]>;

  /** Replace the wrapped key and nonce of one version (the master key changed). */
  rewrap(tenant: string, keyVersion: number, wrappedKey: string, nonce: string): Promise<void>;

  /** Mark a version retired. */
  retire(tenant: string, keyVersion: number, at: Date): Promise<void>;
}
