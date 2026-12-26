import { definePlugin, PluginCapability } from "@agent-harness/kernel";

import { AiDelegateRuntime as AgentAssignmentRuntime } from "@agent-harness/agent/Delegates";
import type { AiDelegate as AgentAssignment, AiDelegateHost as AgentAssignmentHost } from "@agent-harness/agent/Delegates";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";

export interface IAssignmentToolsOptions {
  readonly assignments: readonly AgentAssignment[];
  readonly host?: AgentAssignmentHost;
  readonly prefix?: string;
}

export type IDelegateToolsOptions = Omit<IAssignmentToolsOptions, "assignments"> & { readonly delegates: readonly AgentAssignment[] };

export default definePlugin<IAssignmentToolsOptions | IDelegateToolsOptions>({
  name: "tools-delegates",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const runtime = new AgentAssignmentRuntime(options.host ?? { approver: () => null }, "assignments" in options ? options.assignments : options.delegates);
    await registerRuntime(ctx, runtime, options.prefix);
  },
});
