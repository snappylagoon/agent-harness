import { CLI_CAPABILITIES } from "@agent-harness/harnesses";
import { ClaudeCodeBinding } from "@agent-harness/harnesses/bindings/index";
import { cliHarness } from "./Cli";
import { harnessPlugin } from "./Support";

/** The claude CLI as the loop, registered as `claude_code` (the router also finds it as `claude-code`). */
export default harnessPlugin({
  name: new ClaudeCodeBinding().name,
  description: "the claude CLI as the loop, with our tools reached over MCP",
  capabilities: CLI_CAPABILITIES,
  build: (options, plugin) => cliHarness(new ClaudeCodeBinding(), options, plugin),
});
