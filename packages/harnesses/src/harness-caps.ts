import { aiHarnessCapabilities, type AiHarnessCapabilities } from "@agent-harness/agent/Authoring";

/** The CLI harness capabilities: Claude Code and Pi share the CLI capability set. */
export const CLI_CAPABILITIES: AiHarnessCapabilities = aiHarnessCapabilities({
  approvals: "hold",
  needs: new Set(["cli", "filesystem"]),
});

/** Claude Code's CLI harness capabilities. */
export const CLAUDE_CODE_CAPABILITIES: AiHarnessCapabilities = aiHarnessCapabilities({
  approvals: "hold",
  needs: new Set(["cli", "filesystem"]),
});
