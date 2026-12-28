import { CLI_CAPABILITIES, PiBinding } from "@agent-harness/plugin-sdk";
import { cliHarness } from "./Cli";
import { harnessPlugin } from "./Support";

export default harnessPlugin({
  name: new PiBinding().name,
  description: "the pi CLI as the loop, with our endpoint as an extension",
  capabilities: CLI_CAPABILITIES,
  build: (options, plugin) => cliHarness(new PiBinding(), options, plugin),
});
