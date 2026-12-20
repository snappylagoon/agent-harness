import { PluginCapability, definePlugin } from "@agent-harness/kernel";

export default definePlugin({
  name: "cap-decl",
  capabilities: [PluginCapability.ContributeTools, `${PluginCapability.Network}:example.com`],
  apply() {},
});
