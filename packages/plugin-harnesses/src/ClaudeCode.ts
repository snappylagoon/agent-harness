import { CLAUDE_CODE_CAPABILITIES, HarnessProbe } from "@agent-harness/harnesses";
import { ClaudeCodeBinding } from "@agent-harness/harnesses/bindings/index";
import { HarnessAvailability, HarnessId } from "@agent-harness/core";
import { cliHarness } from "./Cli";
import { harnessPlugin } from "./Support";

const probe = new HarnessProbe();

/** How long a probe answer is kept: a turn does not run `claude auth status` every time. */
const PROBE_TTL_MS = 30_000;
let last: { at: number; signedOut: boolean } | null = null;

/** The h1 probe on the person's own login (`claude auth status`); a failure to probe says nothing, so it is not signed out. */
async function signedOut(): Promise<boolean> {
  if (last !== null && Date.now() - last.at < PROBE_TTL_MS) {
    return last.signedOut;
  }
  const state = await probe.probe(HarnessId.ClaudeCode).catch(() => null);
  last = { at: Date.now(), signedOut: state?.kind === HarnessAvailability.SignedOut };
  return last.signedOut;
}

/**
 * The claude CLI as the loop, registered as `claude_code` (the router also finds it as `claude-code`). Naming this harness with
 * no model runs it on the person's own login (the ambient route, docs/HARNESSES.md): no `allowAmbientLogin` is needed, and a
 * signed-out login ends the turn failed (`cli_signed_out`). A row with a `command` (a stub) is never probed.
 */
export default harnessPlugin({
  name: new ClaudeCodeBinding().name,
  description: "the claude CLI as the loop, with our tools reached over MCP",
  capabilities: CLAUDE_CODE_CAPABILITIES,
  build: (options, plugin) =>
    cliHarness(new ClaudeCodeBinding(), options, plugin, {
      ambientWhenNamed: true,
      ...(plugin.command === undefined ? { signedOut } : {}),
    }),
});
