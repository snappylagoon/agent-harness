import { AiErrorCode } from "@agent-harness/core";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";
import { importAesKey } from "./Aead";
import { type KeyMaterial, keyBytes } from "./Encoding";

export const MASTER_KEY_REFERENCE = "secret:env:AGENT_HARNESS_MASTER_KEY";
const MASTER_KEY_VARIABLE = "AGENT_HARNESS_MASTER_KEY";

export type MasterKeyFn = () => Promise<KeyMaterial | null | undefined>;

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

export async function loadMasterKey(masterKey: MasterKeyFn): Promise<CryptoKey> {
  let material: KeyMaterial | null | undefined;
  try {
    material = await masterKey();
  } catch (error) {
    throw error instanceof SecretError && error.code === AiErrorCode.SecretStoreUnavailable ? error : new SecretError(AiErrorCode.SecretStoreUnavailable, "the master key could not be read");
  }
  return await importAesKey(keyBytes(material, "master key"));
}

export async function masterKeyOf(material: KeyMaterial | null | undefined, what: string): Promise<CryptoKey> {
  return await importAesKey(keyBytes(material, what));
}
