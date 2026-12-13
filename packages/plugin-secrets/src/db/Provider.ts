import { AiErrorCode } from "@agent-harness/core";
import type { IClock } from "@agent-harness/core";
import { SecretScope } from "@agent-harness/sessions";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretProvider, ISecretRef, ISecretScope } from "@agent-harness/sessions/secrets/SecretStore";
import { type MasterKeyFn, loadMasterKey } from "../crypto/MasterKey";
import { SECRET_NAME, decryptSecret } from "./Services";

/** `last_used_at` is written at most once a minute. */
export const LAST_USED_INTERVAL_MS = 60_000;

export type DbSecretProviderDeps = {
  /** Open a short unit, run `work`, commit and release it. The provider never holds one across the master key read. */
  readonly withUnit: <T>(work: (uow: ISessionUnitOfWork) => Promise<T>) => Promise<T>;
  readonly masterKey: MasterKeyFn;
  readonly clock: IClock;
};

type Lookup = { readonly scope: (typeof SecretScope)[keyof typeof SecretScope]; readonly name: string };

/**
 * The lookups a reference path asks for, in order: `name` tries the caller's user scope, then the tenant's; `tenant/name` and
 * `user/name` ask for one. A user lookup needs the caller's id. A path that is none of these is a bad reference.
 */
function lookupsOf(path: string, scope: ISecretScope): Lookup[] {
  const slash = path.indexOf("/");
  const prefix = slash < 0 ? null : path.slice(0, slash);
  const name = slash < 0 ? path : path.slice(slash + 1);
  if (!SECRET_NAME.test(name) || (prefix !== null && prefix !== SecretScope.Tenant && prefix !== SecretScope.User)) {
    throw new SecretError(AiErrorCode.BadSecretReference, "a db reference is name, tenant/name or user/name");
  }
  const hasCaller = scope.callerId !== undefined && scope.callerId !== null && scope.callerId !== "";
  const user: Lookup[] = hasCaller ? [{ scope: SecretScope.User, name }] : [];
  if (prefix === null) {
    return [...user, { scope: SecretScope.Tenant, name }];
  }
  return prefix === SecretScope.User ? user : [{ scope: SecretScope.Tenant, name }];
}

/** The provider of `secret:db:` references: decrypts from the tables, in the caller's tenant. Null when nothing matches. */
export function createDbSecretProvider(deps: DbSecretProviderDeps): ISecretProvider {
  return {
    scheme: "db",
    async resolve(ref: ISecretRef, scope: ISecretScope): Promise<string | null> {
      const lookups = lookupsOf(ref.path, scope);
      // the master key may come from anywhere: read it before a unit is open
      const master = await loadMasterKey(deps.masterKey);
      return await deps.withUnit(async (uow) => {
        for (const lookup of lookups) {
          const ownerId = lookup.scope === SecretScope.Tenant ? scope.tenant : (scope.callerId as string);
          const row = await uow.secrets.getForUse({ tenant: scope.tenant, scope: lookup.scope, ownerId, name: lookup.name });
          if (row === null) {
            continue;
          }
          const value = await decryptSecret({ uow }, master, row);
          const now = deps.clock.now();
          if (row.lastUsedAt === null || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_INTERVAL_MS) {
            await uow.secrets.touch(scope.tenant, row.id, now);
          }
          return value;
        }
        return null;
      });
    },
  };
}
