
import type { AiCaller } from "@agent-harness/core";
import type { IHost } from "../Host";

export type HostFeatures = { readonly embedding: string; readonly files: string; readonly extractors: string };

export type Whoami = { readonly caller: AiCaller; readonly tenant: string; readonly features: HostFeatures };

export function whoami(host: IHost, caller: AiCaller): Whoami {
  const { embedding, files, extractors } = host.describe();
  return { caller, tenant: host.tenant, features: { embedding, files, extractors } };
}
