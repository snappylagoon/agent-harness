import { INTERNAL_HARNESS_CAPABILITIES, INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";
import { harnessPlugin } from "./Support";

/**
 * Our own loop (the graph and its nodes) as a harness plugin, registered as `agent-harness`. As in `AiHarnessRegistry.default()`
 * it builds `null`: the agent runs its own graph, which is what it does when it is given no harness.
 */
export default harnessPlugin({
  name: INTERNAL_HARNESS_NAME,
  description: "our own loop: the graph and its nodes",
  capabilities: INTERNAL_HARNESS_CAPABILITIES,
  own: true,
  build: () => null,
});
