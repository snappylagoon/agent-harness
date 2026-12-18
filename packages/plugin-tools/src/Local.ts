import { definePlugin, PluginCapability } from "@agent-harness/kernel";

import type { IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime, tool } from "@agent-harness/agent/tools/Local";
import type { AiToolDeclaration } from "@agent-harness/agent/tools/Local";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";

export interface IRuntimeToolsOptions {
  /** Any existing runtime (MCP, code sandbox, router...). */
  readonly runtime?: IAiToolRuntime;
  /** Or functions declared with `tool({...})`, served by a `LocalRuntime`. */
  readonly declarations?: readonly AiToolDeclaration[];
  readonly prefix?: string;
}

export { tool };

/** Plugin `tools-runtime`: registers every tool of the given runtime or declarations. The general form of the tool plugins. */
export default definePlugin<IRuntimeToolsOptions>({
  name: "tools-runtime",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const runtime = options.runtime ?? LocalRuntime.of(...(options.declarations ?? []));
    await registerRuntime(ctx, runtime, options.prefix);
  },
});
