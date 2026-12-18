import { PluginCapability, definePlugin } from "@agent-harness/kernel";

// A path plugin that declares one enforced and one not enforced capability and does nothing else.
export default definePlugin({
  name: "cap-decl",
  capabilities: [PluginCapability.ContributeTools, `${PluginCapability.Network}:example.com`],
  apply() {},
});
