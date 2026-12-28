import { toChangeEvent } from "@agent-harness/plugin-data";

import type { HostPluginData } from "./HostPluginData";

/** The host composition root wiring the concrete plugin-data converter into HostPluginData. */
export const hostPluginData = {
  toChangeEvent,
} satisfies HostPluginData;
