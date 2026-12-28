import { definePlugin, PluginCapability } from "@agent-harness/plugin-sdk";
import type { AgentAssignment, AgentAssignmentHost } from "@agent-harness/plugin-sdk";
import { getToolBindings } from "./HostBindings";
import { registerRuntime } from "./Runtime";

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
    const { assignmentRuntime } = getToolBindings();
    const runtime = assignmentRuntime(options.host ?? { approver: () => null }, "assignments" in options ? options.assignments : options.delegates);
    await registerRuntime(ctx, runtime, options.prefix);
  },
});
