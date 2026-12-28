import { countFound, liveRedactor, liveSecrets, scrubPatterns } from "@agent-harness/plugin-secrets";
import { deleteSecret, setSecret } from "@agent-harness/plugin-secrets/Db";
import { SecretScope } from "@agent-harness/sessions";

import type { HostSecrets } from "./HostSecrets";

/**
 * The host composition root of the secrets plugin: the one host runtime module
 * that wires the concrete plugin-secrets seam reads, scrubber and tenant-scoped
 * secret writes into the narrow {@link HostSecrets} contract. The seam reads
 * delegate on every call to the plugin's live lookup, so the mounted store and
 * redactor keep their identity across reloads; the writes run on the caller's
 * opened session unit so their transaction stays with the caller's work.
 */
export const hostSecrets = {
  store: liveSecrets,
  redactor: liveRedactor,
  scrub: scrubPatterns,
  countFound,
  async setTenantSecret(env, input) {
    await setSecret(env, { masterKey: input.masterKey }, {
      actor: input.actor,
      scope: SecretScope.Tenant,
      name: input.name,
      value: input.value,
      tenant: input.tenant,
    });
  },
  async deleteTenantSecret(env, input) {
    await deleteSecret(env, { actor: input.actor, scope: SecretScope.Tenant, name: input.name, tenant: input.tenant });
  },
} satisfies HostSecrets;
