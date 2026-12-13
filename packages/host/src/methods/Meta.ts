/** The host method of the meta group (docs/specs/PROTOCOL_CATALOGUE.md 4.1): who the caller is here, and what this host offers. */

import type { AiCaller } from "@agent-harness/core";
import type { IHost } from "../Host";

/** What a client may rely on, from `describe()`: the same object `auth.ok` and `meta.info` carry (the server adds `trace`, `feed`, `search_modes`). */
export type HostFeatures = { readonly embedding: string; readonly files: string; readonly extractors: string };

export type Whoami = { readonly caller: AiCaller; readonly tenant: string; readonly features: HostFeatures };

/** The resolved caller, the host's tenant and its features. */
export function whoami(host: IHost, caller: AiCaller): Whoami {
  const { embedding, files, extractors } = host.describe();
  return { caller, tenant: host.tenant, features: { embedding, files, extractors } };
}
