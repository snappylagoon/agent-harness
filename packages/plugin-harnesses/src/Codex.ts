import { CLI_CAPABILITIES } from "@agent-harness/harnesses";
import { CodexBinding } from "@agent-harness/harnesses/bindings/index";
import { cliHarness } from "./Cli";
import { harnessPlugin } from "./Support";

/** The codex CLI as the loop, registered as `codex`: on any model, through the local model gateway. EXPERIMENTAL (docs/EXPERIMENTAL.md): not in the default plugins file. */
export default harnessPlugin({
  name: new CodexBinding().name,
  description: "the codex CLI as the loop, on any model through the model gateway",
  capabilities: CLI_CAPABILITIES,
  build: (options, plugin) => cliHarness(new CodexBinding(), options, plugin),
});
