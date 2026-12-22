import { definePlugin, PluginCapability } from "@agent-harness/kernel";

import { CODE_GRAPH_PLUGIN } from "./Names";

export interface ICodeGraphOptions {
  readonly dataDir?: string;
  readonly prefix?: string;
}

export default definePlugin<ICodeGraphOptions>({
  name: CODE_GRAPH_PLUGIN,
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  apply(_ctx, _options) {
    // Wired in Wave 2 (Tool.ts + CodeGraphService.ts).
  },
});
