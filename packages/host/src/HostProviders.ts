import type * as Providers from "@agent-harness/plugin-providers";

/** Narrow host-owned capability over the providers plugin's catalogue lookup. */
export type HostProviders = {
  readonly catalogue: typeof Providers.registryCatalogue;
};
