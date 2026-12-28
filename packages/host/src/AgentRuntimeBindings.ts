import { RegistryToolRuntime, registryPromptSource } from "@agent-harness/plugin-agent";
import { registerRuntime } from "@agent-harness/plugin-tools";

import type { HostAgentRuntime } from "./HostAgentRuntime";

/** The host composition root wiring concrete agent runtime and tool registration into HostAgentRuntime. */
export const hostAgentRuntime = {
  promptSource: registryPromptSource,
  toolRuntime: (ctx, only = null, access = null) => new RegistryToolRuntime(ctx, only, access),
  registerRuntime,
} satisfies HostAgentRuntime;
