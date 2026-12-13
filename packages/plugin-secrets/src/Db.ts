/**
 * The encrypted database provider of the secrets seam (`secret:db:`, docs/SECRETS_STORE.md): AES-256-GCM values, per-tenant data
 * keys wrapped by a master key that is not in the database, a write-only management API (no function returns a value), and the
 * provider the secret store asks to resolve a `db` reference. Its own entry (`@agent-harness/plugin-secrets/Db`): the seam's entry
 * does not load it.
 */
export { createDbSecretProvider, LAST_USED_INTERVAL_MS } from "./db/Provider";
export type { DbSecretProviderDeps } from "./db/Provider";
export {
  SECRET_NAME,
  SECRET_VALUE_MAX_BYTES,
  deleteSecret,
  listSecrets,
  rotateDataKey,
  rotateMasterKey,
  setSecret,
} from "./db/Services";
export type {
  DeleteSecretInput,
  ListSecretsInput,
  RotateDataKeyInput,
  RotateDataKeyOutput,
  RotateMasterKeyInput,
  RotateMasterKeyOutput,
  SecretListing,
  SecretScopeName,
  SecretsDeps,
  SecretsEnv,
  SetSecretInput,
} from "./db/Services";
export { MASTER_KEY_REFERENCE, defaultMasterKey } from "./crypto/MasterKey";
export type { MasterKeyFn } from "./crypto/MasterKey";
export type { KeyMaterial } from "./crypto/Encoding";
