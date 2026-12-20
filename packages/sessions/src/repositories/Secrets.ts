import type { SecretKeyRow, SecretMeta, SecretRow, SecretScope } from "../records";

export type SecretKey = { readonly tenant: string; readonly scope: SecretScope; readonly ownerId: string; readonly name: string };

export type SecretValuePatch = Pick<SecretRow, "ciphertext" | "nonce" | "keyVersion"> & { readonly rotatedAt?: Date };

export interface ISecrets {
  add(row: SecretRow): Promise<void>;

  getForUse(key: SecretKey): Promise<SecretRow | null>;

  find(key: SecretKey): Promise<SecretMeta | null>;

  list(tenant: string, scope: SecretScope, ownerId: string): Promise<SecretMeta[]>;

  listByTenant(tenant: string): Promise<SecretMeta[]>;

  replace(tenant: string, id: string, patch: SecretValuePatch): Promise<boolean>;

  delete(key: SecretKey): Promise<boolean>;

  touch(tenant: string, id: string, at: Date): Promise<void>;
}

export interface ISecretKeys {
  ensure(row: SecretKeyRow): Promise<SecretKeyRow>;

  get(tenant: string, keyVersion: number): Promise<SecretKeyRow | null>;

  current(tenant: string): Promise<SecretKeyRow | null>;

  list(tenant: string): Promise<SecretKeyRow[]>;

  listAll(): Promise<SecretKeyRow[]>;

  rewrap(tenant: string, keyVersion: number, wrappedKey: string, nonce: string): Promise<void>;

  retire(tenant: string, keyVersion: number, at: Date): Promise<void>;
}
