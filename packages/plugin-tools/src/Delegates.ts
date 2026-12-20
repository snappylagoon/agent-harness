import { definePlugin, PluginCapability } from "@agent-harness/kernel";

import { AiDelegateRuntime } from "@agent-harness/agent/Delegates";
import type { AiDelegate, AiDelegateHost } from "@agent-harness/agent/Delegates";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";

export interface IDelegateToolsOptions {
  readonly delegates: readonly AiDelegate[];
  readonly host?: AiDelegateHost;
  readonly prefix?: string;
}

export default definePlugin<IDelegateToolsOptions>({
  name: "tools-delegates",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const runtime = new AiDelegateRuntime(options.host ?? { approver: () => null }, options.delegates);
    await registerRuntime(ctx, runtime, options.prefix);
  },
});
