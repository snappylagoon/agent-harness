import { AiErrorCode } from "@agent-harness/core";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";
import { importAesKey } from "./Aead";
import { type KeyMaterial, keyBytes } from "./Encoding";

/** Where the master key (the key-encryption key) comes from: never the database. */
export const MASTER_KEY_REFERENCE = "secret:env:AGENT_HARNESS_MASTER_KEY";
const MASTER_KEY_VARIABLE = "AGENT_HARNESS_MASTER_KEY";

/** Returns the master key material: 32 bytes, as bytes or as hex or base64 text. */
export type MasterKeyFn = () => Promise<KeyMaterial | null | undefined>;

/**
 * The default master key: `secret:env:AGENT_HARNESS_MASTER_KEY` through `store` when one is given, else the environment variable
 * directly. A store that cannot find it or throws is `secret_store_unavailable`, with no detail of what it found.
 */
export function defaultMasterKey(store?: Pick<ISecretStore, "tryResolve">, env: Readonly<Record<string, string | undefined>> = process.env): MasterKeyFn {
  return async () => {
    if (store === undefined) {
      return env[MASTER_KEY_VARIABLE];
    }
    try {
      return await store.tryResolve(MASTER_KEY_REFERENCE, { tenant: "", callerId: null });
    } catch {
      throw new SecretError(AiErrorCode.SecretStoreUnavailable, "the master key could not be read from the secret store");
    }
  };
}

/** The master key as a usable key, or `secret_store_unavailable`. */
export async function loadMasterKey(masterKey: MasterKeyFn): Promise<CryptoKey> {
  let material: KeyMaterial | null | undefined;
  try {
    material = await masterKey();
  } catch (error) {
    throw error instanceof SecretError && error.code === AiErrorCode.SecretStoreUnavailable ? error : new SecretError(AiErrorCode.SecretStoreUnavailable, "the master key could not be read");
  }
  return await importAesKey(keyBytes(material, "master key"));
}

/** A key from explicit material (the old or new key of a rotation). */
export async function masterKeyOf(material: KeyMaterial | null | undefined, what: string): Promise<CryptoKey> {
  return await importAesKey(keyBytes(material, what));
}
