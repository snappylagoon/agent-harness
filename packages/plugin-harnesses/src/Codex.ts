import { CODEX_CAPABILITIES, CodexAppServerHarness } from "@agent-harness/harnesses";
import { CodexBinding } from "@agent-harness/harnesses/bindings/index";
import { cliHarnessConfig } from "./Cli";
import { harnessPlugin } from "./Support";

/** The codex CLI as the loop, registered as `codex`, over `codex app-server`: approvals held, resume, streamed text. EXPERIMENTAL (docs/EXPERIMENTAL.md): not in the default plugins file. */
export default harnessPlugin({
  name: new CodexBinding().name,
  description: "the codex CLI as the loop, over its app-server, with approvals held",
  capabilities: CODEX_CAPABILITIES,
  build: (options, plugin) => {
    const binding = new CodexBinding();
    return new CodexAppServerHarness(cliHarnessConfig(binding, options, plugin), binding);
  },
});
