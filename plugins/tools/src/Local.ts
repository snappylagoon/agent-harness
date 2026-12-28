import { definePlugin, PluginCapability } from "@agent-harness/plugin-sdk";
import type { AiToolDeclaration, IAiToolRuntime, ToolsHostBindings } from "@agent-harness/plugin-sdk";
import { getToolBindings } from "./HostBindings";
import { registerRuntime } from "./Runtime";

export interface IRuntimeToolsOptions {
  readonly runtime?: IAiToolRuntime;
  readonly declarations?: readonly AiToolDeclaration[];
  readonly prefix?: string;
}

export const tool: ToolsHostBindings["tool"] = (options) => getToolBindings().tool(options);

export default definePlugin<IRuntimeToolsOptions>({
  name: "tools-runtime",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const { localRuntime } = getToolBindings();
    const runtime = options.runtime ?? localRuntime(...(options.declarations ?? []));
    await registerRuntime(ctx, runtime, options.prefix);
  },
});
