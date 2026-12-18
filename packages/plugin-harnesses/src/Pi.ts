import { CLI_CAPABILITIES, PiBinding } from "@agent-harness/harnesses";
import { cliHarness } from "./Cli";
import { harnessPlugin } from "./Support";

/** The pi CLI as the loop, registered as `pi`. EXPERIMENTAL (docs/EXPERIMENTAL.md): not in the default plugins file. */
export default harnessPlugin({
  name: new PiBinding().name,
  description: "the pi CLI as the loop, with our endpoint as an extension",
  capabilities: CLI_CAPABILITIES,
  build: (options, plugin) => cliHarness(new PiBinding(), options, plugin),
});
