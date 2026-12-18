import { definePlugin, PluginCapability } from "@agent-harness/kernel";

import { AiDelegateRuntime } from "@agent-harness/agent/Delegates";
import type { AiDelegate, AiDelegateHost } from "@agent-harness/agent/Delegates";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";

export interface IDelegateToolsOptions {
  /** The sub-agents: one tool each (`task` in, the answer out). Agents are objects, so mount from code. */
  readonly delegates: readonly AiDelegate[];
  /** Who answers a delegate's asks. Default: nobody. */
  readonly host?: AiDelegateHost;
  readonly prefix?: string;
}

/** Plugin `tools-delegates`: one tool per sub-agent (`AiDelegateRuntime`). */
export default definePlugin<IDelegateToolsOptions>({
  name: "tools-delegates",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const runtime = new AiDelegateRuntime(options.host ?? { approver: () => null }, options.delegates);
    await registerRuntime(ctx, runtime, options.prefix);
  },
});
