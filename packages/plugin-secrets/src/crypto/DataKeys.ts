import { AiErrorCode } from "@agent-harness/core";
import { newSecretKeyRow } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, SecretKeyRow } from "@agent-harness/sessions";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";
import { importAesKey, keyAad, open, seal } from "./Aead";
import { KEY_BYTES } from "./Encoding";

/** A tenant data key: 32 random bytes that encrypt its secrets, stored wrapped (AES-GCM) by the master key and bound to `tenant|version`. */

export type DataKey = { readonly version: number; readonly key: CryptoKey };

/** Wrap a raw data key for a tenant and version. */
export async function wrapDataKey(master: CryptoKey, tenant: string, keyVersion: number, raw: Uint8Array<ArrayBuffer>): Promise<{ wrappedKey: string; nonce: string }> {
  const sealed = await seal(master, raw, keyAad(tenant, keyVersion));
  return { wrappedKey: sealed.ciphertext, nonce: sealed.nonce };
}

/** The raw bytes of a stored data key; `secret_store_unavailable` when the master key is not the one that wrapped it. */
export async function unwrapDataKeyBytes(master: CryptoKey, row: SecretKeyRow): Promise<Uint8Array<ArrayBuffer>> {
  const raw = await open(master, { ciphertext: row.wrappedKey, nonce: row.nonce }, keyAad(row.tenant, row.keyVersion));
  if (raw.byteLength !== KEY_BYTES) {
    throw new SecretError(AiErrorCode.SecretStoreUnavailable, "a stored data key has the wrong length");
  }
  return raw;
}

export async function unwrapDataKey(master: CryptoKey, row: SecretKeyRow): Promise<DataKey> {
  return { version: row.keyVersion, key: await importAesKey(await unwrapDataKeyBytes(master, row)) };
}

/** Make and store a new version of the tenant data key (the next number); the row that is stored wins a race. */
export async function createDataKey(uow: ISessionUnitOfWork, master: CryptoKey, tenant: string): Promise<DataKey> {
  const versions = await uow.secretKeys.list(tenant);
  const keyVersion = (versions.at(-1)?.keyVersion ?? 0) + 1;
  const raw = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const row = await uow.secretKeys.ensure(newSecretKeyRow({ tenant, keyVersion, ...(await wrapDataKey(master, tenant, keyVersion, raw)) }));
  return await unwrapDataKey(master, row);
}

/** The current data key of the tenant, made on first use. */
export async function currentDataKey(uow: ISessionUnitOfWork, master: CryptoKey, tenant: string): Promise<DataKey> {
  const row = await uow.secretKeys.current(tenant);
  return row === null ? await createDataKey(uow, master, tenant) : await unwrapDataKey(master, row);
}

/** A data key by version (a secret says which one encrypted it). */
export async function dataKeyOf(uow: ISessionUnitOfWork, master: CryptoKey, tenant: string, keyVersion: number): Promise<DataKey> {
  const row = await uow.secretKeys.get(tenant, keyVersion);
  if (row === null) {
    throw new SecretError(AiErrorCode.SecretStoreUnavailable, "the data key of a stored secret is missing");
  }
  return await unwrapDataKey(master, row);
}
