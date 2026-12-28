import { expect, test } from "bun:test";

import { bootHarness } from "@agent-harness/kernel";
import claudeCode from "@agent-harness/plugin-harnesses/ClaudeCode";

// Without persistence the CLI saves no session, so a turn a restart cut short could not be resumed.
test("the Claude Code plugin keeps the CLI session", async () => {
  const kernel = await bootHarness({ plugins: [] });
  try {
    await kernel.root.plugin(claudeCode, { command: ["claude"] });
    const harness = await kernel.root.harnesses.require("claude_code").factory({ cwd: ".", model: null });
    expect((harness as { options: Record<string, unknown> }).options.persist).toBe(true);
  } finally {
    await kernel.dispose();
  }
});
