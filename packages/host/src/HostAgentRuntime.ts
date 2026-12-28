import type { AiToolAccess } from "@agent-harness/agent";
import type { Context } from "@agent-harness/kernel";
import type * as AgentPlugin from "@agent-harness/plugin-agent";
import type * as ToolsPlugin from "@agent-harness/plugin-tools";

/** Narrow host-owned capability over plugin-agent and plugin-tools runtime wiring. */
export type HostAgentRuntime = {
  readonly promptSource: typeof AgentPlugin.registryPromptSource;
  readonly toolRuntime: (
    ctx: Context,
    only?: readonly string[] | null,
    access?: AiToolAccess | null,
  ) => InstanceType<typeof AgentPlugin.RegistryToolRuntime>;
  readonly registerRuntime: typeof ToolsPlugin.registerRuntime;
};
