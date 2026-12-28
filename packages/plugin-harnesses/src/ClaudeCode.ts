import { CLAUDE_CODE_CAPABILITIES, HarnessProbe, ClaudeCodeBinding, ClaudeCodeHarness } from "@agent-harness/harnesses";
import { HarnessAvailability, HarnessId } from "@agent-harness/core";
import { cliHarnessConfig } from "./Cli";
import { claudeSessionExists, withoutMissingResume } from "./NativeSession";
import { harnessPlugin } from "./Support";

const probe = new HarnessProbe();

const PROBE_TTL_MS = 30_000;
let last: { at: number; signedOut: boolean } | null = null;

async function signedOut(): Promise<boolean> {
  if (last !== null && Date.now() - last.at < PROBE_TTL_MS) {
    return last.signedOut;
  }
  const state = await probe.probe(HarnessId.ClaudeCode).catch(() => null);
  last = { at: Date.now(), signedOut: state?.kind === HarnessAvailability.SignedOut };
  return last.signedOut;
}

export default harnessPlugin({
  name: new ClaudeCodeBinding().name,
  description: "the claude CLI as the loop, with our tools reached over MCP",
  capabilities: CLAUDE_CODE_CAPABILITIES,
  build: (options, plugin) => {
    const binding = new ClaudeCodeBinding();
    return new ClaudeCodeHarness(cliHarnessConfig(binding, { ...withoutMissingResume(options, (id) => claudeSessionExists(id)), persist: true }, plugin, {
      ambientWhenNamed: true,
      ...(plugin.command === undefined ? { signedOut } : {}),
    }), binding);
  },
});
