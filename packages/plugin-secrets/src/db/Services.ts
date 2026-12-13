import { AiErrorCode, type AiCaller } from "@agent-harness/core";
import { SecretScope, newSecretRow } from "@agent-harness/sessions";
import type { SecretMeta, SecretRow } from "@agent-harness/sessions";
import { SessionForbidden, SessionNotFound, SessionRefused, canAdminTenant } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { open, secretAad, seal } from "../crypto/Aead";
import { createDataKey, currentDataKey, dataKeyOf, unwrapDataKeyBytes, wrapDataKey } from "../crypto/DataKeys";
import { type KeyMaterial, fromUtf8, utf8 } from "../crypto/Encoding";
import { type MasterKeyFn, loadMasterKey, masterKeyOf } from "../crypto/MasterKey";

/**
 * The write-only management of the encrypted store (docs/SECRETS_STORE.md): set, delete, list names, rotate keys. **No function here
 * returns a value.** Each runs on the caller's unit (the host wraps each in a unit of its own and commits).
 *
 * - Tenant scope needs `canAdminTenant`; user scope is only ever the actor's own (the owner is the actor's id).
 * - A secret lives in the tenant the call names; the host fills its own tenant when the caller names none.
 * - The master key is read (an external call) before any row is touched.
 */

/** What the services read of an env: the unit, the clock and the access policy. */
export type SecretsEnv = Pick<SessionEnv, "uow" | "clock" | "access">;

export type SecretsDeps = { readonly masterKey: MasterKeyFn };

/** A name is a conservative token: no slash (it separates the `tenant/` and `user/` forms of a reference), no space, 1 to 128 characters. */
export const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A value is at most 16 KB. */
export const SECRET_VALUE_MAX_BYTES = 16 * 1024;

export type SecretScopeName = (typeof SecretScope)[keyof typeof SecretScope];

export type SetSecretInput = {
  readonly actor: AiCaller;
  readonly scope: SecretScopeName;
  readonly name: string;
  readonly value: string;
  readonly tenant: string;
};

export type DeleteSecretInput = Omit<SetSecretInput, "value">;

export type ListSecretsInput = { readonly actor: AiCaller; readonly scope: SecretScopeName; readonly tenant: string };

/** What a list says about a secret: names and metadata, never a value. */
export type SecretListing = Pick<SecretMeta, "scope" | "name" | "createdAt" | "rotatedAt" | "lastUsedAt">;

export type RotateMasterKeyInput = {
  readonly actor: AiCaller;
  /** The key that wraps the data keys now; default: the configured master key. */
  readonly oldKey?: KeyMaterial;
  /** The key that will wrap them. */
  readonly newKey: KeyMaterial;
  readonly tenant: string;
};
export type RotateMasterKeyOutput = { readonly rewrapped: number };

export type RotateDataKeyInput = { readonly actor: AiCaller; readonly tenant: string };
export type RotateDataKeyOutput = { readonly keyVersion: number; readonly reencrypted: number };

function listing(row: SecretMeta): SecretListing {
  return { scope: row.scope, name: row.name, createdAt: row.createdAt, rotatedAt: row.rotatedAt, lastUsedAt: row.lastUsedAt };
}

function refuse(message: string): SessionRefused {
  return new SessionRefused(AiErrorCode.InvalidRequest, message);
}

function forbidden(message: string): SessionForbidden {
  return new SessionForbidden(AiErrorCode.ForbiddenScope, message);
}

/** Who owns a secret of this scope, or a refusal: tenant scope needs the right to administer the tenant, user scope is the actor's own. */
function ownerOf(env: SecretsEnv, actor: AiCaller, scope: SecretScopeName, tenant: string): string {
  if (tenant === "") {
    throw refuse("a secret needs a tenant");
  }
  if (scope === SecretScope.Tenant) {
    if (!canAdminTenant(env.access, actor, tenant)) {
      throw forbidden("only an administrator of the tenant may manage its secrets");
    }
    return tenant;
  }
  if (scope !== SecretScope.User) {
    throw refuse("the scope is tenant or user");
  }
  return actor.id;
}

function checkName(name: string): void {
  if (!SECRET_NAME.test(name)) {
    throw refuse("a secret name is 1 to 128 letters, digits, dots, dashes and underscores, and starts with a letter or a digit");
  }
}

/** Store a value, encrypted: creates the secret, or replaces it and records `rotatedAt`. The tenant data key is made on first use. */
export async function setSecret(env: SecretsEnv, deps: SecretsDeps, input: SetSecretInput): Promise<SecretListing> {
  const ownerId = ownerOf(env, input.actor, input.scope, input.tenant);
  checkName(input.name);
  const plain = utf8(input.value);
  if (plain.byteLength === 0) {
    throw refuse("a secret value is not empty");
  }
  if (plain.byteLength > SECRET_VALUE_MAX_BYTES) {
    throw refuse(`a secret value is at most ${SECRET_VALUE_MAX_BYTES} bytes`);
  }
  const master = await loadMasterKey(deps.masterKey);
  const { tenant, scope, name } = input;
  const dataKey = await currentDataKey(env.uow, master, tenant);
  const sealed = await seal(dataKey.key, plain, secretAad(tenant, scope, ownerId, name, dataKey.version));
  const key = { tenant, scope, ownerId, name };
  const existing = await env.uow.secrets.find(key);
  if (existing === null) {
    await env.uow.secrets.add(newSecretRow({ ...key, ...sealed, keyVersion: dataKey.version, createdBy: input.actor.id, createdAt: env.clock.now() }));
  } else {
    await env.uow.secrets.replace(tenant, existing.id, { ...sealed, keyVersion: dataKey.version, rotatedAt: env.clock.now() });
  }
  return listing((await env.uow.secrets.find(key))!);
}

/** Remove a secret. Refused `secret_not_found` when there is none. */
export async function deleteSecret(env: SecretsEnv, input: DeleteSecretInput): Promise<void> {
  const ownerId = ownerOf(env, input.actor, input.scope, input.tenant);
  checkName(input.name);
  if (!(await env.uow.secrets.delete({ tenant: input.tenant, scope: input.scope, ownerId, name: input.name }))) {
    throw new SessionNotFound(AiErrorCode.SecretNotFound, "no such secret");
  }
}

/** The names and metadata of the secrets of one scope: a person's own, or (an administrator) the tenant's. */
export async function listSecrets(env: SecretsEnv, input: ListSecretsInput): Promise<SecretListing[]> {
  const ownerId = ownerOf(env, input.actor, input.scope, input.tenant);
  return (await env.uow.secrets.list(input.tenant, input.scope, ownerId)).map(listing);
}

/**
 * Re-wrap every tenant data key from `oldKey` to `newKey`: cheap, the secrets are not touched. Whole deployment, so the actor must
 * administer every tenant (a policy bound to one tenant is refused). The caller then switches the configured master key to `newKey`.
 */
export async function rotateMasterKey(env: SecretsEnv, deps: SecretsDeps, input: RotateMasterKeyInput): Promise<RotateMasterKeyOutput> {
  if (!canAdminTenant(env.access, input.actor, input.tenant) || env.access.visibility(input.actor).tenant !== null) {
    throw forbidden("only a deployment administrator may rotate the master key");
  }
  const next = await masterKeyOf(input.newKey, "new master key");
  const previous = input.oldKey === undefined ? await loadMasterKey(deps.masterKey) : await masterKeyOf(input.oldKey, "old master key");
  const rows = await env.uow.secretKeys.listAll();
  const rewrapped = await Promise.all(
    rows.map(async (row) => ({ row, wrapped: await wrapDataKey(next, row.tenant, row.keyVersion, await unwrapDataKeyBytes(previous, row)) })),
  );
  for (const { row, wrapped } of rewrapped) {
    await env.uow.secretKeys.rewrap(row.tenant, row.keyVersion, wrapped.wrappedKey, wrapped.nonce);
  }
  return { rewrapped: rewrapped.length };
}

/**
 * A new data key version for the tenant; every secret of the tenant is re-encrypted under it (a new nonce, the new version in the
 * additional data), and the versions it replaces are retired. An administrator of the tenant.
 */
export async function rotateDataKey(env: SecretsEnv, deps: SecretsDeps, input: RotateDataKeyInput): Promise<RotateDataKeyOutput> {
  if (!canAdminTenant(env.access, input.actor, input.tenant)) {
    throw forbidden("only an administrator of the tenant may rotate its data key");
  }
  const { tenant } = input;
  const master = await loadMasterKey(deps.masterKey);
  const next = await createDataKey(env.uow, master, tenant);
  const olds = new Map<number, Awaited<ReturnType<typeof dataKeyOf>>>();
  let reencrypted = 0;
  for (const meta of await env.uow.secrets.listByTenant(tenant)) {
    if (meta.keyVersion === next.version) {
      continue;
    }
    const row = await env.uow.secrets.getForUse({ tenant, scope: meta.scope, ownerId: meta.ownerId, name: meta.name });
    if (row === null) {
      continue;
    }
    if (!olds.has(row.keyVersion)) {
      olds.set(row.keyVersion, await dataKeyOf(env.uow, master, tenant, row.keyVersion));
    }
    const plain = await open(olds.get(row.keyVersion)!.key, row, secretAad(tenant, row.scope, row.ownerId, row.name, row.keyVersion));
    const sealed = await seal(next.key, plain, secretAad(tenant, row.scope, row.ownerId, row.name, next.version));
    await env.uow.secrets.replace(tenant, row.id, { ...sealed, keyVersion: next.version });
    reencrypted += 1;
  }
  const at = env.clock.now();
  for (const version of await env.uow.secretKeys.list(tenant)) {
    if (version.keyVersion < next.version && version.retiredAt === null) {
      await env.uow.secretKeys.retire(tenant, version.keyVersion, at);
    }
  }
  return { keyVersion: next.version, reencrypted };
}

/** Decrypt a stored value (the provider's use; not exported from the entry as a management function). */
export async function decryptSecret(
  env: Pick<SessionEnv, "uow">,
  master: CryptoKey,
  row: SecretRow,
): Promise<string> {
  const dataKey = await dataKeyOf(env.uow, master, row.tenant, row.keyVersion);
  return fromUtf8(await open(dataKey.key, row, secretAad(row.tenant, row.scope, row.ownerId, row.name, row.keyVersion)));
}
