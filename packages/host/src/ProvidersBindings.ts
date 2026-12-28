import { registryCatalogue } from "@agent-harness/plugin-providers";

import type { HostProviders } from "./HostProviders";

/** The host composition root wiring the concrete providers plugin lookup into HostProviders. */
export const hostProviders = {
  catalogue: registryCatalogue,
} satisfies HostProviders;
