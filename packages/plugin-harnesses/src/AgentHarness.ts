import { INTERNAL_HARNESS_CAPABILITIES, INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";
import { harnessPlugin } from "./Support";

export default harnessPlugin({
  name: INTERNAL_HARNESS_NAME,
  description: "our own loop: the graph and its nodes",
  capabilities: INTERNAL_HARNESS_CAPABILITIES,
  own: true,
  build: () => null,
});
